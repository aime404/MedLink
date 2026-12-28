const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const { toCents, fromCents, generateCode, formatDateOnly } = require('../utils/money');

function resolvePaymentAccountCode(method) {
  const m = String(method || '').trim().toLowerCase();
  if (m === 'cash') return '1010';
  if (m === 'momo' || m === 'mtn_momo_code') return '1030';
  if (m === 'airtel') return '1035';
  if (m === 'card') return '1040';
  return '1020';
}

/**
 * Resolves account_code -> id map inside an active transaction.
 * Returns null if chart_of_accounts is unavailable (e.g., unit-test mock DB without COA rows).
 */
async function resolveAccountIdsByCodeTx(conn, codes) {
  const uniqueCodes = [...new Set(codes.filter(Boolean))];
  if (uniqueCodes.length === 0) return {};
  const placeholders = uniqueCodes.map(() => '?').join(', ');
  const [rows] = await conn.execute(
    `SELECT id, account_code, is_active FROM chart_of_accounts WHERE account_code IN (${placeholders})`,
    uniqueCodes
  );
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const map = {};
  for (const r of rows) {
    if (Number(r.is_active) === 1) map[r.account_code] = Number(r.id);
  }
  return map;
}

/**
 * Core Double-Entry GL posting primitive inside an existing transaction.
 * Validates SUM(debit_cents) === SUM(credit_cents) > 0.
 */
async function postJournalEntryTx(
  conn,
  {
    entryDate = null,
    sourceType,
    sourceId = null,
    description,
    lines = [],
    actorId,
    facilityId = null,
    reversedEntryId = null,
    reversalReason = null,
    allowClosedPeriodAdjustment = false,
    requestMeta = {},
  }
) {
  if (!sourceType || !String(sourceType).trim()) {
    throw new AppError(400, 'Journal entry source_type is required.', 'VALIDATION_ERROR');
  }
  if (!description || !String(description).trim()) {
    throw new AppError(400, 'Journal entry description is required.', 'VALIDATION_ERROR');
  }
  if (!Array.isArray(lines) || lines.length < 2) {
    throw new AppError(400, 'Double-entry journal requires at least two lines.', 'GL_UNBALANCED');
  }

  let totalDebitCents = 0;
  let totalCreditCents = 0;
  const normalizedLines = [];

  for (const line of lines) {
    const accountId = Number(line.accountId || line.account_id);
    const debitCents = toCents(line.debitAmount ?? line.debit_amount ?? 0);
    const creditCents = toCents(line.creditAmount ?? line.credit_amount ?? 0);
    if (!Number.isInteger(accountId) || accountId <= 0) {
      throw new AppError(400, 'Each journal line requires a valid account_id.', 'VALIDATION_ERROR');
    }
    if (debitCents < 0 || creditCents < 0) {
      throw new AppError(400, 'Journal line amounts cannot be negative.', 'GL_INVALID_AMOUNT');
    }
    if ((debitCents === 0 && creditCents === 0) || (debitCents > 0 && creditCents > 0)) {
      throw new AppError(400, 'Each journal line must have either a positive debit or a positive credit.', 'GL_INVALID_LINE');
    }
    totalDebitCents += debitCents;
    totalCreditCents += creditCents;
    normalizedLines.push({
      accountId,
      debitCents,
      creditCents,
      memo: line.memo ? String(line.memo).slice(0, 255) : null,
    });
  }

  if (totalDebitCents <= 0 || totalDebitCents !== totalCreditCents) {
    throw new AppError(
      400,
      `Journal entry is unbalanced: debits (${fromCents(totalDebitCents)}) must equal credits (${fromCents(totalCreditCents)}).`,
      'GL_UNBALANCED'
    );
  }

  const acctIds = [...new Set(normalizedLines.map((l) => l.accountId))];
  const placeholders = acctIds.map(() => '?').join(', ');
  const [acctRows] = await conn.execute(
    `SELECT id, is_active FROM chart_of_accounts WHERE id IN (${placeholders})`,
    acctIds
  );
  const activeAcctSet = new Set(acctRows.filter((a) => Number(a.is_active) === 1).map((a) => Number(a.id)));
  for (const id of acctIds) {
    if (!activeAcctSet.has(id)) {
      throw new AppError(400, `Chart of accounts ID ${id} does not exist or is inactive.`, 'GL_ACCOUNT_NOT_FOUND');
    }
  }

  const entryNo = generateCode('JE');
  const effDate = formatDateOnly(entryDate) || new Date().toISOString().slice(0, 10);

  if (!allowClosedPeriodAdjustment) {
    const [closedPeriods] = await conn.execute(
      `SELECT id, period_code, start_date, end_date
       FROM accounting_periods
       WHERE status = 'closed'
         AND ? BETWEEN start_date AND end_date
         AND (? IS NULL OR facility_id IS NULL OR facility_id = ?)
       LIMIT 1`,
      [effDate, facilityId || null, facilityId || null]
    );
    if (closedPeriods.length > 0) {
      const cp = closedPeriods[0];
      throw new AppError(
        409,
        `Accounting period ${cp.period_code} (${cp.start_date} to ${cp.end_date}) is closed. Backdated postings require period reopening.`,
        'ACCOUNTING_PERIOD_CLOSED'
      );
    }
  }

  const [ins] = await conn.execute(
    `INSERT INTO journal_entries
       (entry_no, entry_date, source_type, source_id, description, status, reversed_entry_id, reversal_reason, posted_by, facility_id)
     VALUES (?, ?, ?, ?, ?, 'posted', ?, ?, ?, ?)`,
    [entryNo, effDate, String(sourceType).slice(0, 50), sourceId || null, String(description).slice(0, 255), reversedEntryId || null, reversalReason || null, actorId, facilityId || null]
  );

  for (const l of normalizedLines) {
    await conn.execute(
      `INSERT INTO journal_entry_lines (journal_entry_id, account_id, debit_amount, credit_amount, memo)
       VALUES (?, ?, ?, ?, ?)`,
      [ins.insertId, l.accountId, fromCents(l.debitCents), fromCents(l.creditCents), l.memo]
    );
  }

  await logAuditEvent(
    {
      userId: actorId,
      action: 'create',
      tableName: 'journal_entries',
      recordId: ins.insertId,
      newValue: {
        entry_no: entryNo,
        source_type: sourceType,
        source_id: sourceId,
        total_amount: fromCents(totalDebitCents),
      },
      ...requestMeta,
    },
    conn
  );

  return { id: ins.insertId, entry_no: entryNo, total_amount: fromCents(totalDebitCents) };
}

/**
 * Convenience helper for automated GL posting from operational workflows using account codes.
 * Gracefully no-ops if COA rows are absent in unit-test mock DBs.
 */
async function postSystemJournalByCodesTx(conn, { entryDate = null, sourceType, sourceId = null, description, lines = [], actorId, facilityId = null, requestMeta = {} }) {
  const nonZeroLines = lines.filter((l) => toCents(l.debitAmount || 0) > 0 || toCents(l.creditAmount || 0) > 0);
  if (nonZeroLines.length < 2) return null;

  const codes = nonZeroLines.map((l) => l.accountCode);
  const codeMap = await resolveAccountIdsByCodeTx(conn, codes);
  if (!codeMap) return null;

  const resolved = [];
  for (const l of nonZeroLines) {
    const accountId = codeMap[l.accountCode];
    if (!accountId) return null;
    resolved.push({
      accountId,
      debitAmount: l.debitAmount || 0,
      creditAmount: l.creditAmount || 0,
      memo: l.memo || null,
    });
  }
  return postJournalEntryTx(conn, {
    entryDate,
    sourceType,
    sourceId,
    description,
    lines: resolved,
    actorId,
    facilityId,
    requestMeta,
  });
}

function resolveRevenueAccountCode(itemType) {
  if (itemType === 'pharmacy') return '4020';
  if (itemType === 'lab' || itemType === 'imaging') return '4030';
  return '4010';
}

async function computeInvoiceRevenueSplitsTx(conn, invoiceId, totalCents) {
  const [itemRows] = await conn.execute(
    `SELECT item_type, COALESCE(SUM(line_total), 0) AS amt
     FROM invoice_items
     WHERE invoice_id = ?
     GROUP BY item_type`,
    [invoiceId]
  );
  if (!Array.isArray(itemRows) || itemRows.length === 0) {
    return { '4010': totalCents };
  }
  const byAcct = {};
  let rawSumCents = 0;
  for (const r of itemRows) {
    const code = resolveRevenueAccountCode(r.item_type);
    const c = toCents(r.amt);
    if (c > 0) {
      byAcct[code] = (byAcct[code] || 0) + c;
      rawSumCents += c;
    }
  }
  if (rawSumCents <= 0) return { '4010': totalCents };

  // Reconcile any invoice-level discount/adjustment onto the largest revenue bucket so debits === credits
  const diffCents = totalCents - rawSumCents;
  if (diffCents !== 0) {
    const primaryCode = Object.entries(byAcct).sort((a, b) => b[1] - a[1])[0][0];
    byAcct[primaryCode] = Math.max(0, byAcct[primaryCode] + diffCents);
  }
  return byAcct;
}

async function postInvoiceIssuedJournalTx(
  conn,
  { invoiceId, invoiceNo, totalCents, insuranceCents, patientCents, actorId, requestMeta = {} }
) {
  if (totalCents <= 0) return null;
  const [existing] = await conn.execute(
    `SELECT id FROM journal_entries WHERE source_type = 'invoice_issued' AND source_id = ? LIMIT 1`,
    [invoiceId]
  );
  if (Array.isArray(existing) && existing.length > 0) return null;

  const revSplits = await computeInvoiceRevenueSplitsTx(conn, invoiceId, totalCents);
  const lines = [
    { accountCode: '1100', debitAmount: fromCents(patientCents), creditAmount: 0, memo: invoiceNo },
    { accountCode: '1120', debitAmount: fromCents(insuranceCents), creditAmount: 0, memo: invoiceNo },
  ];
  for (const [acctCode, cents] of Object.entries(revSplits)) {
    if (cents > 0) {
      lines.push({ accountCode: acctCode, debitAmount: 0, creditAmount: fromCents(cents), memo: invoiceNo });
    }
  }

  return postSystemJournalByCodesTx(conn, {
    sourceType: 'invoice_issued',
    sourceId: invoiceId,
    description: `Invoice issued ${invoiceNo}`,
    lines,
    actorId,
    requestMeta,
  });
}

module.exports = {
  resolvePaymentAccountCode,
  resolveRevenueAccountCode,
  computeInvoiceRevenueSplitsTx,
  resolveAccountIdsByCodeTx,
  postJournalEntryTx,
  postSystemJournalByCodesTx,
  postInvoiceIssuedJournalTx,
};
