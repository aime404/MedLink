const crypto = require('node:crypto');
const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { toCents, fromCents, generateCode, formatDateOnly } = require('../utils/money');
const { logAuditEvent } = require('./audit.service');
const { postJournalEntryTx, postSystemJournalByCodesTx } = require('./glPosting.service');
const accountingService = require('./accounting.service');

const CASH_ACCOUNT_CODES = new Set(['1010', '1020']);

function resolveFacilityIdsFilter(facilityId = null, facilityIds = null) {
  if (Array.isArray(facilityIds)) {
    return facilityIds.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  }
  const facId = facilityId ? Number(facilityId) : null;
  if (facId && Number.isInteger(facId) && facId > 0) {
    return [facId];
  }
  return null;
}

function buildJeFacilityFilter(effFacilityIds) {
  if (!Array.isArray(effFacilityIds)) {
    return { joinSql: '', whereSql: '', params: [] };
  }
  const joinSql = `
    LEFT JOIN invoices je_inv ON je.facility_id IS NULL AND je.source_type IN ('invoice_issued','invoice_cancelled') AND je_inv.id = je.source_id
    LEFT JOIN payments je_pay ON je.facility_id IS NULL AND je.source_type IN ('payment_received','payment_reversed','deposit_allocation','refund_issued') AND je_pay.id = je.source_id
    LEFT JOIN invoices je_pinv ON je_pay.invoice_id = je_pinv.id
    LEFT JOIN visits je_vis ON je.facility_id IS NULL AND je_vis.id = COALESCE(je_inv.visit_id, je_pinv.visit_id)`;
  if (effFacilityIds.length === 0) {
    return { joinSql, whereSql: '1=0', params: [] };
  }
  return {
    joinSql,
    whereSql: `COALESCE(je.facility_id, je_inv.facility_id, je_pay.facility_id, je_pinv.facility_id, je_vis.facility_id) IN (${effFacilityIds.map(() => '?').join(',')})`,
    params: [...effFacilityIds],
  };
}

function hashLine(parts) {
  return crypto.createHash('sha256').update(parts.map((x) => String(x ?? '').trim()).join('|')).digest('hex');
}

// ============================================================================
// 1. CASH FLOW STATEMENT
// ============================================================================

async function computeCashFlowPeriod({ dateFrom = null, dateTo = null, effFacilityIds = null } = {}) {
  const fac = buildJeFacilityFilter(effFacilityIds);
  const start = dateFrom ? formatDateOnly(dateFrom) : null;
  const end = dateTo ? formatDateOnly(dateTo) : null;

  // Opening cash & cash equivalents (1010, 1020) before start date
  let openingCashCents = 0;
  if (start) {
    const openConds = [`je.entry_date < ?`, `coa.account_code IN ('1010', '1020')`];
    const openParams = [start];
    if (fac.whereSql) {
      openConds.push(fac.whereSql);
      openParams.push(...fac.params);
    }
    const [[openRow]] = await pool.execute(
      `SELECT COALESCE(SUM(jel.debit_amount - jel.credit_amount), 0) AS opening_cash
       FROM journal_entry_lines jel
       JOIN journal_entries je ON je.id = jel.journal_entry_id
       JOIN chart_of_accounts coa ON coa.id = jel.account_id
       ${fac.joinSql}
       WHERE ${openConds.join(' AND ')}`,
      openParams
    );
    openingCashCents = toCents(openRow?.opening_cash || 0);
  }

  // All journal entries in period that touch a cash/bank account (1010, 1020)
  const jeConds = [
    `EXISTS (
       SELECT 1 FROM journal_entry_lines jel_c
       JOIN chart_of_accounts coa_c ON coa_c.id = jel_c.account_id
       WHERE jel_c.journal_entry_id = je.id AND coa_c.account_code IN ('1010', '1020')
     )`,
  ];
  const jeParams = [];
  if (start) {
    jeConds.push('je.entry_date >= ?');
    jeParams.push(start);
  }
  if (end) {
    jeConds.push('je.entry_date <= ?');
    jeParams.push(end);
  }
  if (fac.whereSql) {
    jeConds.push(fac.whereSql);
    jeParams.push(...fac.params);
  }

  const [lines] = await pool.execute(
    `SELECT je.id AS journal_entry_id, je.entry_no, je.entry_date, je.source_type, je.source_id, je.description,
            jel.account_id, jel.debit_amount, jel.credit_amount,
            coa.account_code, coa.account_name, coa.account_type
     FROM journal_entries je
     JOIN journal_entry_lines jel ON jel.journal_entry_id = je.id
     JOIN chart_of_accounts coa ON coa.id = jel.account_id
     ${fac.joinSql}
     WHERE ${jeConds.join(' AND ')}
     ORDER BY je.entry_date ASC, je.id ASC, jel.id ASC`,
    jeParams
  );

  // Group lines by journal_entry_id
  const byJe = new Map();
  for (const l of lines) {
    const jid = Number(l.journal_entry_id);
    if (!byJe.has(jid)) {
      byJe.set(jid, {
        journal_entry_id: jid,
        entry_no: l.entry_no,
        entry_date: formatDateOnly(l.entry_date),
        source_type: l.source_type,
        source_id: l.source_id ? Number(l.source_id) : null,
        description: l.description,
        lines: [],
      });
    }
    byJe.get(jid).lines.push(l);
  }

  // Resolve payment method/type for payment_received entries to distinguish patient vs insurance collections
  const paySourceIds = [...byJe.values()]
    .filter((j) => j.source_type === 'payment_received' && j.source_id)
    .map((j) => j.source_id);
  const payMap = new Map();
  if (paySourceIds.length > 0) {
    const [pRows] = await pool.execute(
      `SELECT id, method, payment_type FROM payments WHERE id IN (${paySourceIds.map(() => '?').join(',')})`,
      paySourceIds
    );
    for (const pr of pRows) payMap.set(Number(pr.id), pr);
  }

  const operating = {
    patient_collections_cents: 0,
    insurance_collections_cents: 0,
    other_operating_receipts_cents: 0,
    supplier_and_operational_payments_cents: 0,
    payroll_payments_cents: 0,
    refunds_cents: 0,
    other_operating_cents: 0,
  };
  const investing = {
    equipment_and_asset_purchases_cents: 0,
    asset_disposal_proceeds_cents: 0,
    other_investing_cents: 0,
  };
  const financing = {
    loans_received_cents: 0,
    loan_principal_repayments_cents: 0,
    capital_contributions_cents: 0,
    other_financing_cents: 0,
  };
  const internalTransfers = [];
  const unclassifiedMovements = [];
  const transactions = [];

  for (const je of byJe.values()) {
    let cashDeltaCents = 0;
    const counterparties = [];
    let allCashLines = true;

    for (const l of je.lines) {
      const dr = toCents(l.debit_amount || 0);
      const cr = toCents(l.credit_amount || 0);
      if (CASH_ACCOUNT_CODES.has(l.account_code)) {
        cashDeltaCents += dr - cr;
      } else {
        allCashLines = false;
        counterparties.push(l);
      }
    }

    if (allCashLines || cashDeltaCents === 0) {
      internalTransfers.push({
        journal_entry_id: je.journal_entry_id,
        entry_no: je.entry_no,
        entry_date: je.entry_date,
        description: je.description,
        net_cash_effect: 0,
      });
      continue;
    }

    const cpCodes = counterparties.map((c) => c.account_code);
    const st = String(je.source_type || '').toLowerCase();
    let section = 'unclassified';
    let lineKey = 'unclassified';

    if (st === 'asset_purchase' || cpCodes.some((c) => c.startsWith('15') || c.startsWith('16'))) {
      section = 'investing';
      if (cashDeltaCents < 0) {
        lineKey = 'equipment_and_asset_purchases';
        investing.equipment_and_asset_purchases_cents += cashDeltaCents;
      } else {
        lineKey = 'asset_disposal_proceeds';
        investing.asset_disposal_proceeds_cents += cashDeltaCents;
      }
    } else if (st === 'asset_disposal') {
      section = 'investing';
      lineKey = 'asset_disposal_proceeds';
      investing.asset_disposal_proceeds_cents += cashDeltaCents;
    } else if (st === 'loan_repayment' && cpCodes.some((c) => c.startsWith('22') || c.startsWith('25')) && (cpCodes.includes('5050') || cpCodes.includes('2250'))) {
      const prinCents = counterparties
        .filter((c) => (c.account_code.startsWith('22') || c.account_code.startsWith('25')) && c.account_code !== '2250')
        .reduce((s, c) => s + (toCents(c.credit_amount) - toCents(c.debit_amount)), 0);
      const intCents = cashDeltaCents - prinCents;
      section = 'financing';
      lineKey = 'loan_principal_repayments';
      financing.loan_principal_repayments_cents += prinCents;
      operating.supplier_and_operational_payments_cents += intCents;
    } else if (st === 'borrowing_interest_payment' || st === 'borrowing_fee' || cpCodes.includes('5050') || cpCodes.includes('2250')) {
      section = 'operating';
      lineKey = 'supplier_and_operational_payments';
      operating.supplier_and_operational_payments_cents += cashDeltaCents;
    } else if (st === 'loan_proceeds' || st === 'loan_repayment' || cpCodes.some((c) => c.startsWith('22') || c.startsWith('25'))) {
      section = 'financing';
      if (cashDeltaCents > 0) {
        lineKey = 'loans_received';
        financing.loans_received_cents += cashDeltaCents;
      } else {
        lineKey = 'loan_principal_repayments';
        financing.loan_principal_repayments_cents += cashDeltaCents;
      }
    } else if (st === 'capital_contribution' || cpCodes.some((c) => c.startsWith('30'))) {
      section = 'financing';
      if (cashDeltaCents > 0) {
        lineKey = 'capital_contributions';
        financing.capital_contributions_cents += cashDeltaCents;
      } else {
        lineKey = 'other_financing';
        financing.other_financing_cents += cashDeltaCents;
      }
    } else if (st === 'payment_received' || st === 'settlement_clearing') {
      section = 'operating';
      const pInfo = st === 'payment_received' && je.source_id ? payMap.get(je.source_id) : null;
      const isIns = pInfo && (pInfo.method === 'insurance' || pInfo.payment_type === 'insurance');
      if (isIns || cpCodes.includes('1120')) {
        lineKey = 'insurance_collections';
        operating.insurance_collections_cents += cashDeltaCents;
      } else {
        lineKey = 'patient_collections';
        operating.patient_collections_cents += cashDeltaCents;
      }
    } else if (st === 'patient_deposit' || st === 'deposit_allocation') {
      section = 'operating';
      lineKey = 'patient_collections';
      operating.patient_collections_cents += cashDeltaCents;
    } else if (st === 'other_income') {
      section = 'operating';
      lineKey = 'other_operating_receipts';
      operating.other_operating_receipts_cents += cashDeltaCents;
    } else if (st === 'payment_reversed' || st === 'refund_issued') {
      section = 'operating';
      lineKey = 'refunds';
      operating.refunds_cents += cashDeltaCents;
    } else if (cpCodes.includes('5030') || st === 'payroll_payment') {
      section = 'operating';
      lineKey = 'payroll_payments';
      operating.payroll_payments_cents += cashDeltaCents;
    } else if (
      st === 'ap_payment' ||
      st === 'expense_paid' ||
      st === 'bank_charge' ||
      cpCodes.some((c) => ['2010', '5010', '5020', '5090'].includes(c))
    ) {
      section = 'operating';
      lineKey = 'supplier_and_operational_payments';
      operating.supplier_and_operational_payments_cents += cashDeltaCents;
    } else if (cpCodes.some((c) => ['4010', '4020', '4030', '4090'].includes(c))) {
      section = 'operating';
      lineKey = 'other_operating_receipts';
      operating.other_operating_receipts_cents += cashDeltaCents;
    } else {
      unclassifiedMovements.push({
        journal_entry_id: je.journal_entry_id,
        entry_no: je.entry_no,
        entry_date: je.entry_date,
        source_type: je.source_type,
        description: je.description,
        counterparty_accounts: cpCodes,
        amount: Number(fromCents(cashDeltaCents)),
        reason: `Unclassified source_type '${je.source_type}' with counterparty accounts [${cpCodes.join(', ')}]`,
      });
    }

    transactions.push({
      journal_entry_id: je.journal_entry_id,
      entry_no: je.entry_no,
      entry_date: je.entry_date,
      source_type: je.source_type,
      description: je.description,
      section,
      classification: lineKey,
      net_cash_amount: Number(fromCents(cashDeltaCents)),
    });
  }

  const operatingNetCents =
    operating.patient_collections_cents +
    operating.insurance_collections_cents +
    operating.other_operating_receipts_cents +
    operating.supplier_and_operational_payments_cents +
    operating.payroll_payments_cents +
    operating.refunds_cents +
    operating.other_operating_cents;

  const investingNetCents =
    investing.equipment_and_asset_purchases_cents +
    investing.asset_disposal_proceeds_cents +
    investing.other_investing_cents;

  const financingNetCents =
    financing.loans_received_cents +
    financing.loan_principal_repayments_cents +
    financing.capital_contributions_cents +
    financing.other_financing_cents;

  const unclassifiedNetCents = unclassifiedMovements.reduce((s, u) => s + toCents(u.amount), 0);
  const netChangeCents = operatingNetCents + investingNetCents + financingNetCents + unclassifiedNetCents;
  const computedClosingCents = openingCashCents + netChangeCents;

  // GL Closing Cash & Bank Balance (1010 + 1020) as of end date
  const tb = await accountingService.getTrialBalance({ dateTo: end, facilityIds: effFacilityIds });
  const glCashAccounts = (tb.accounts || []).filter((a) => CASH_ACCOUNT_CODES.has(a.account_code));
  const glClosingCashCents = glCashAccounts.reduce((s, a) => s + toCents(a.net_balance || 0), 0);

  return {
    period: { date_from: start, date_to: end },
    opening_cash_and_equivalents: Number(fromCents(openingCashCents)),
    operating_activities: {
      patient_collections: Number(fromCents(operating.patient_collections_cents)),
      insurance_collections: Number(fromCents(operating.insurance_collections_cents)),
      other_operating_receipts: Number(fromCents(operating.other_operating_receipts_cents)),
      supplier_and_operational_payments: Number(fromCents(operating.supplier_and_operational_payments_cents)),
      payroll_payments: Number(fromCents(operating.payroll_payments_cents)),
      refunds: Number(fromCents(operating.refunds_cents)),
      net_cash_from_operating_activities: Number(fromCents(operatingNetCents)),
    },
    investing_activities: {
      equipment_and_asset_purchases: Number(fromCents(investing.equipment_and_asset_purchases_cents)),
      asset_disposal_proceeds: Number(fromCents(investing.asset_disposal_proceeds_cents)),
      other_investing: Number(fromCents(investing.other_investing_cents)),
      net_cash_from_investing_activities: Number(fromCents(investingNetCents)),
    },
    financing_activities: {
      loans_received: Number(fromCents(financing.loans_received_cents)),
      loan_principal_repayments: Number(fromCents(financing.loan_principal_repayments_cents)),
      capital_contributions: Number(fromCents(financing.capital_contributions_cents)),
      other_financing: Number(fromCents(financing.other_financing_cents)),
      net_cash_from_financing_activities: Number(fromCents(financingNetCents)),
    },
    unclassified_cash_movements: unclassifiedMovements,
    unclassified_net_cash: Number(fromCents(unclassifiedNetCents)),
    internal_cash_bank_transfers: internalTransfers,
    net_change_in_cash: Number(fromCents(netChangeCents)),
    closing_cash_and_equivalents: Number(fromCents(computedClosingCents)),
    gl_reconciliation: {
      gl_cash_and_bank_accounts: glCashAccounts.map((a) => ({
        account_code: a.account_code,
        account_name: a.account_name,
        balance: Number(a.net_balance || 0),
      })),
      gl_closing_cash_balance: Number(fromCents(glClosingCashCents)),
      cash_flow_closing_balance: Number(fromCents(computedClosingCents)),
      variance: Number(fromCents(glClosingCashCents - computedClosingCents)),
      is_reconciled: glClosingCashCents === computedClosingCents,
    },
    transactions,
  };
}

async function getCashFlowStatement({ dateFrom = null, dateTo = null, compareFrom = null, compareTo = null, facilityId = null, facilityIds = null } = {}) {
  const effFacilityIds = resolveFacilityIdsFilter(facilityId, facilityIds);
  const current = await computeCashFlowPeriod({ dateFrom, dateTo, effFacilityIds });
  let comparative = null;
  if (compareFrom || compareTo) {
    comparative = await computeCashFlowPeriod({ dateFrom: compareFrom, dateTo: compareTo, effFacilityIds });
  }
  return {
    ...current,
    comparative,
    currency: 'RWF',
  };
}

// ============================================================================
// 2. BANK RECONCILIATION (EXTENDED)
// ============================================================================

async function createOrOpenBankReconciliation({
  bankAccountId,
  periodFrom = null,
  statementDate,
  statementOpeningBalance = 0,
  statementClosingBalance,
  facilityId = null,
  notes = null,
  actorId,
  requestMeta = {},
}) {
  return withTransaction(async (conn) => {
    const [banks] = await conn.execute(`SELECT * FROM bank_accounts WHERE id = ? LIMIT 1`, [bankAccountId]);
    if (banks.length === 0) throw new AppError(404, 'Bank account not found.', 'BANK_ACCOUNT_NOT_FOUND');
    const bank = banks[0];

    const effDate = formatDateOnly(statementDate) || new Date().toISOString().slice(0, 10);
    const effFrom = formatDateOnly(periodFrom) || effDate;

    const [dup] = await conn.execute(
      `SELECT id FROM bank_reconciliations
       WHERE bank_account_id = ? AND statement_date = ? AND status IN ('draft','in_progress','reconciled','approved')
       LIMIT 1`,
      [bankAccountId, effDate]
    );
    if (dup.length > 0) {
      throw new AppError(409, 'A reconciliation for this bank account and statement date already exists.', 'DUPLICATE_RECONCILIATION');
    }

    const [[balRow]] = await conn.execute(
      `SELECT COALESCE(SUM(jel.debit_amount - jel.credit_amount), 0) AS gl_net
       FROM journal_entry_lines jel
       JOIN journal_entries je ON je.id = jel.journal_entry_id
       WHERE jel.account_id = ? AND je.entry_date <= ?`,
      [bank.gl_account_id, effDate]
    );
    const bookCents = toCents(balRow?.gl_net || 0);
    const closeCents = toCents(statementClosingBalance);
    const openCents = toCents(statementOpeningBalance || 0);
    const varCents = closeCents - bookCents;
    const recNo = generateCode('BREC');

    const [ins] = await conn.execute(
      `INSERT INTO bank_reconciliations
         (reconciliation_no, bank_account_id, facility_id, statement_date, period_from, statement_opening_balance,
          statement_closing_balance, book_balance, adjusted_book_balance, adjusted_statement_balance, variance_amount,
          notes, status, prepared_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'in_progress', ?)`,
      [
        recNo,
        bankAccountId,
        facilityId || null,
        effDate,
        effFrom,
        fromCents(openCents),
        fromCents(closeCents),
        fromCents(bookCents),
        fromCents(bookCents),
        fromCents(closeCents),
        fromCents(varCents),
        notes ? String(notes).slice(0, 500) : null,
        actorId,
      ]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'bank_reconciliations',
        recordId: ins.insertId,
        newValue: { reconciliation_no: recNo, bank_account_id: bankAccountId, statement_date: effDate, facility_id: facilityId || null },
        ...requestMeta,
      },
      conn
    );

    return getBankReconciliationDetail(ins.insertId, conn);
  });
}

async function importBankStatementLines({ reconciliationId, lines = [], actorId, requestMeta = {} }) {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new AppError(400, 'At least one statement line is required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [recs] = await conn.execute(`SELECT * FROM bank_reconciliations WHERE id = ? FOR UPDATE`, [reconciliationId]);
    if (recs.length === 0) throw new AppError(404, 'Bank reconciliation not found.', 'RECONCILIATION_NOT_FOUND');
    const rec = recs[0];
    if (rec.status === 'approved') {
      throw new AppError(409, 'Cannot import lines into an approved bank reconciliation.', 'RECONCILIATION_LOCKED');
    }

    let inserted = 0;
    let duplicates = 0;
    for (const ln of lines) {
      const txnDate = formatDateOnly(ln.txn_date || ln.date);
      const amountCents = toCents(ln.amount);
      const direction = String(ln.direction || 'credit').toLowerCase() === 'debit' ? 'debit' : 'credit';
      const lineType = ['deposit', 'withdrawal', 'bank_charge', 'interest', 'other'].includes(ln.line_type)
        ? ln.line_type
        : 'other';
      const desc = String(ln.description || '').trim();
      const ref = ln.reference_no ? String(ln.reference_no).trim().slice(0, 100) : null;
      if (!txnDate || amountCents <= 0 || !desc) {
        throw new AppError(400, 'Each statement line requires txn_date, positive amount, and description.', 'VALIDATION_ERROR');
      }
      const lineHash = hashLine([rec.bank_account_id, txnDate, ref || '', desc, direction, fromCents(amountCents)]);
      try {
        await conn.execute(
          `INSERT INTO bank_statement_lines
             (reconciliation_id, bank_account_id, facility_id, line_hash, txn_date, reference_no, description, direction, amount, line_type, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [reconciliationId, rec.bank_account_id, rec.facility_id, lineHash, txnDate, ref, desc.slice(0, 255), direction, fromCents(amountCents), lineType, actorId]
        );
        inserted += 1;
      } catch (err) {
        if (err.code === 'ER_DUP_ENTRY') {
          duplicates += 1;
        } else {
          throw err;
        }
      }
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'bank_statement_lines',
        recordId: reconciliationId,
        newValue: { reconciliation_id: reconciliationId, inserted, duplicates_skipped: duplicates },
        ...requestMeta,
      },
      conn
    );

    return { reconciliation_id: Number(reconciliationId), inserted, duplicates_skipped: duplicates };
  });
}

async function getBankReconciliationDetail(reconciliationId, connOverride = null) {
  const exec = connOverride || pool;
  const [recs] = await exec.execute(
    `SELECT br.*, ba.account_code, ba.bank_name, ba.account_number, ba.gl_account_id,
            u_p.full_name AS prepared_by_name, u_a.full_name AS approved_by_name
     FROM bank_reconciliations br
     JOIN bank_accounts ba ON ba.id = br.bank_account_id
     LEFT JOIN users u_p ON u_p.id = br.prepared_by
     LEFT JOIN users u_a ON u_a.id = br.approved_by
     WHERE br.id = ? LIMIT 1`,
    [reconciliationId]
  );
  if (recs.length === 0) throw new AppError(404, 'Bank reconciliation not found.', 'RECONCILIATION_NOT_FOUND');
  const rec = recs[0];

  const [stmtLines] = await exec.execute(
    `SELECT * FROM bank_statement_lines WHERE reconciliation_id = ? ORDER BY txn_date ASC, id ASC`,
    [reconciliationId]
  );
  const [matches] = await exec.execute(
    `SELECT brm.*, je.entry_no, je.entry_date, je.description AS je_description
     FROM bank_reconciliation_matches brm
     JOIN journal_entries je ON je.id = brm.journal_entry_id
     WHERE brm.reconciliation_id = ?
     ORDER BY brm.id ASC`,
    [reconciliationId]
  );
  const [adjustments] = await exec.execute(
    `SELECT bra.*, coa.account_code, coa.account_name
     FROM bank_reconciliation_adjustments bra
     JOIN chart_of_accounts coa ON coa.id = bra.gl_account_id
     WHERE bra.reconciliation_id = ?
     ORDER BY bra.id ASC`,
    [reconciliationId]
  );

  // Unmatched MEDLINK GL transactions for this bank's GL account up to statement_date
  const [unmatchedBook] = await exec.execute(
    `SELECT je.id AS journal_entry_id, je.entry_no, je.entry_date, je.source_type, je.description,
            (jel.debit_amount - jel.credit_amount) AS net_amount
     FROM journal_entries je
     JOIN journal_entry_lines jel ON jel.journal_entry_id = je.id
     WHERE jel.account_id = ?
       AND je.entry_date <= ?
       AND je.status = 'posted'
       AND NOT EXISTS (
         SELECT 1 FROM bank_reconciliation_matches brm
         WHERE brm.reconciliation_id = ? AND brm.journal_entry_id = je.id AND brm.status = 'approved'
       )
     ORDER BY je.entry_date ASC, je.id ASC`,
    [rec.gl_account_id, rec.statement_date, reconciliationId]
  );

  return {
    ...rec,
    statement_lines: stmtLines,
    matches,
    adjustments,
    unmatched_statement_lines: stmtLines.filter((l) => l.match_status === 'unmatched'),
    unmatched_book_transactions: unmatchedBook,
  };
}

async function suggestBankMatches(reconciliationId) {
  const detail = await getBankReconciliationDetail(reconciliationId);
  const suggestions = [];
  for (const sl of detail.unmatched_statement_lines) {
    const slAmt = toCents(sl.amount) * (sl.direction === 'debit' ? -1 : 1);
    const slDate = new Date(sl.txn_date).getTime();
    const candidates = detail.unmatched_book_transactions
      .map((bk) => {
        const bkAmt = toCents(bk.net_amount);
        if (bkAmt !== slAmt) return null;
        const diffDays = Math.abs(new Date(bk.entry_date).getTime() - slDate) / 86400000;
        if (diffDays > 7) return null;
        const refMatch = sl.reference_no && bk.description && bk.description.includes(sl.reference_no);
        return {
          statement_line_id: Number(sl.id),
          journal_entry_id: Number(bk.journal_entry_id),
          entry_no: bk.entry_no,
          matched_amount: Number(sl.amount),
          confidence: refMatch ? 'high' : diffDays <= 1 ? 'medium' : 'low',
          date_diff_days: Math.round(diffDays),
        };
      })
      .filter(Boolean);
    if (candidates.length > 0) suggestions.push(...candidates);
  }
  return suggestions;
}

async function matchBankStatementLine({ reconciliationId, statementLineId, journalEntryId, matchType = 'manual', notes = null, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [recs] = await conn.execute(`SELECT * FROM bank_reconciliations WHERE id = ? FOR UPDATE`, [reconciliationId]);
    if (recs.length === 0) throw new AppError(404, 'Bank reconciliation not found.', 'RECONCILIATION_NOT_FOUND');
    if (recs[0].status === 'approved') throw new AppError(409, 'Reconciliation is already approved.', 'RECONCILIATION_LOCKED');

    const [lines] = await conn.execute(
      `SELECT * FROM bank_statement_lines WHERE id = ? AND reconciliation_id = ? FOR UPDATE`,
      [statementLineId, reconciliationId]
    );
    if (lines.length === 0) throw new AppError(404, 'Statement line not found.', 'STATEMENT_LINE_NOT_FOUND');
    if (lines[0].match_status !== 'unmatched') {
      throw new AppError(409, 'Statement line is already matched or adjusted.', 'ALREADY_MATCHED');
    }

    const [jes] = await conn.execute(`SELECT id FROM journal_entries WHERE id = ? LIMIT 1`, [journalEntryId]);
    if (jes.length === 0) throw new AppError(404, 'Journal entry not found.', 'JOURNAL_NOT_FOUND');

    try {
      await conn.execute(
        `INSERT INTO bank_reconciliation_matches
           (reconciliation_id, statement_line_id, journal_entry_id, matched_amount, match_type, status, matched_by, approved_by, approved_at, notes)
         VALUES (?, ?, ?, ?, ?, 'approved', ?, ?, NOW(), ?)`,
        [reconciliationId, statementLineId, journalEntryId, lines[0].amount, matchType === 'auto_suggested' ? 'auto_suggested' : 'manual', actorId, actorId, notes ? String(notes).slice(0, 255) : null]
      );
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') {
        throw new AppError(409, 'Duplicate match: statement line or journal entry is already matched.', 'DUPLICATE_MATCH');
      }
      throw err;
    }

    await conn.execute(`UPDATE bank_statement_lines SET match_status = 'matched' WHERE id = ?`, [statementLineId]);

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'bank_reconciliation_matches',
        recordId: statementLineId,
        newValue: { reconciliation_id: reconciliationId, statement_line_id: statementLineId, journal_entry_id: journalEntryId },
        ...requestMeta,
      },
      conn
    );

    return getBankReconciliationDetail(reconciliationId, conn);
  });
}

async function requestBankAdjustment({ reconciliationId, statementLineId = null, adjustmentType, glAccountId, amount, direction, reason, actorId, requestMeta = {} }) {
  const cleanReason = String(reason || '').trim();
  if (cleanReason.length < 3) throw new AppError(400, 'Adjustment reason is required.', 'VALIDATION_ERROR');
  const amtCents = toCents(amount);
  if (amtCents <= 0) throw new AppError(400, 'Adjustment amount must be positive.', 'VALIDATION_ERROR');

  return withTransaction(async (conn) => {
    const [recs] = await conn.execute(`SELECT * FROM bank_reconciliations WHERE id = ? FOR UPDATE`, [reconciliationId]);
    if (recs.length === 0) throw new AppError(404, 'Bank reconciliation not found.', 'RECONCILIATION_NOT_FOUND');
    if (recs[0].status === 'approved') throw new AppError(409, 'Reconciliation is already approved.', 'RECONCILIATION_LOCKED');

    const [ins] = await conn.execute(
      `INSERT INTO bank_reconciliation_adjustments
         (reconciliation_id, statement_line_id, adjustment_type, gl_account_id, amount, direction, reason, status, requested_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending_approval', ?)`,
      [reconciliationId, statementLineId || null, adjustmentType, glAccountId, fromCents(amtCents), direction, cleanReason.slice(0, 500), actorId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'bank_reconciliation_adjustments',
        recordId: ins.insertId,
        newValue: { reconciliation_id: reconciliationId, adjustment_type: adjustmentType, amount: fromCents(amtCents), reason: cleanReason },
        ...requestMeta,
      },
      conn
    );

    const [rows] = await conn.execute(`SELECT * FROM bank_reconciliation_adjustments WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function approveBankAdjustment({ adjustmentId, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT bra.*, br.bank_account_id, br.statement_date, br.facility_id, ba.gl_account_id AS bank_gl_account_id
       FROM bank_reconciliation_adjustments bra
       JOIN bank_reconciliations br ON br.id = bra.reconciliation_id
       JOIN bank_accounts ba ON ba.id = br.bank_account_id
       WHERE bra.id = ? FOR UPDATE`,
      [adjustmentId]
    );
    if (rows.length === 0) throw new AppError(404, 'Bank adjustment not found.', 'ADJUSTMENT_NOT_FOUND');
    const adj = rows[0];
    if (adj.status !== 'pending_approval') {
      throw new AppError(409, 'Bank adjustment is already processed.', 'CONFLICT');
    }
    if (Number(adj.requested_by) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: preparer cannot approve their own bank adjustment.', 'SELF_APPROVAL_BLOCKED');
    }

    const amt = Number(adj.amount);
    const lines = adj.direction === 'debit_bank'
      ? [
          { accountId: adj.bank_gl_account_id, debitAmount: amt, creditAmount: 0, memo: adj.reason },
          { accountId: adj.gl_account_id, debitAmount: 0, creditAmount: amt, memo: adj.reason },
        ]
      : [
          { accountId: adj.gl_account_id, debitAmount: amt, creditAmount: 0, memo: adj.reason },
          { accountId: adj.bank_gl_account_id, debitAmount: 0, creditAmount: amt, memo: adj.reason },
        ];

    const je = await postJournalEntryTx(conn, {
      entryDate: adj.statement_date,
      sourceType: adj.adjustment_type,
      sourceId: adj.id,
      description: `Bank recon adjustment (${adj.adjustment_type}): ${adj.reason}`,
      lines,
      actorId,
      facilityId: adj.facility_id || null,
      requestMeta,
    });

    await conn.execute(
      `UPDATE bank_reconciliation_adjustments
       SET status = 'approved', journal_entry_id = ?, approved_by = ?, approved_at = NOW()
       WHERE id = ?`,
      [je.id, actorId, adjustmentId]
    );
    if (adj.statement_line_id) {
      await conn.execute(`UPDATE bank_statement_lines SET match_status = 'adjusted' WHERE id = ?`, [adj.statement_line_id]);
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'bank_reconciliation_adjustments',
        recordId: adjustmentId,
        newValue: { status: 'approved', journal_entry_id: je.id },
        ...requestMeta,
      },
      conn
    );

    const [updated] = await conn.execute(`SELECT * FROM bank_reconciliation_adjustments WHERE id = ?`, [adjustmentId]);
    return updated[0];
  });
}

async function completeBankReconciliation({ reconciliationId, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [recs] = await conn.execute(
      `SELECT br.*, ba.gl_account_id FROM bank_reconciliations br JOIN bank_accounts ba ON ba.id = br.bank_account_id WHERE br.id = ? FOR UPDATE`,
      [reconciliationId]
    );
    if (recs.length === 0) throw new AppError(404, 'Bank reconciliation not found.', 'RECONCILIATION_NOT_FOUND');
    const rec = recs[0];
    if (rec.status === 'approved') throw new AppError(409, 'Bank reconciliation is already approved.', 'RECONCILIATION_LOCKED');

    const [[pendAdj]] = await conn.execute(
      `SELECT COUNT(*) AS cnt FROM bank_reconciliation_adjustments WHERE reconciliation_id = ? AND status = 'pending_approval'`,
      [reconciliationId]
    );
    if (Number(pendAdj.cnt) > 0) {
      throw new AppError(409, 'Approve or reject all pending bank adjustments before completing reconciliation.', 'PENDING_ADJUSTMENTS');
    }

    const [[balRow]] = await conn.execute(
      `SELECT COALESCE(SUM(jel.debit_amount - jel.credit_amount), 0) AS gl_net
       FROM journal_entry_lines jel
       JOIN journal_entries je ON je.id = jel.journal_entry_id
       WHERE jel.account_id = ? AND je.entry_date <= ?`,
      [rec.gl_account_id, rec.statement_date]
    );
    const bookCents = toCents(balRow?.gl_net || 0);
    const stmtCloseCents = toCents(rec.statement_closing_balance || 0);

    // Unmatched statement lines adjust statement balance vs book balance
    const [unmatchedStmt] = await conn.execute(
      `SELECT direction, amount FROM bank_statement_lines WHERE reconciliation_id = ? AND match_status = 'unmatched'`,
      [reconciliationId]
    );
    let unmatchedStmtNetCents = 0;
    for (const u of unmatchedStmt) {
      unmatchedStmtNetCents += (u.direction === 'credit' ? 1 : -1) * toCents(u.amount);
    }

    const varCents = stmtCloseCents - bookCents;
    await conn.execute(
      `UPDATE bank_reconciliations
       SET book_balance = ?, adjusted_book_balance = ?, adjusted_statement_balance = ?,
           variance_amount = ?, status = 'reconciled', completed_by = ?, completed_at = NOW()
       WHERE id = ?`,
      [fromCents(bookCents), fromCents(bookCents), fromCents(stmtCloseCents), fromCents(varCents), actorId, reconciliationId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'bank_reconciliations',
        recordId: reconciliationId,
        newValue: { status: 'reconciled', book_balance: fromCents(bookCents), statement_closing_balance: fromCents(stmtCloseCents), variance_amount: fromCents(varCents) },
        ...requestMeta,
      },
      conn
    );

    return getBankReconciliationDetail(reconciliationId, conn);
  });
}

// ============================================================================
// 3. MOBILE MONEY, PAYMENT GATEWAY & INSURANCE SETTLEMENT RECONCILIATIONS
// ============================================================================

async function listSettlementReconciliations({ channelType = null, facilityId = null, facilityIds = null } = {}) {
  const effFacIds = resolveFacilityIdsFilter(facilityId, facilityIds);
  const conds = [];
  const params = [];
  if (channelType) {
    conds.push('sr.channel_type = ?');
    params.push(channelType);
  }
  if (Array.isArray(effFacIds)) {
    if (effFacIds.length === 0) conds.push('1=0');
    else {
      conds.push(`sr.facility_id IN (${effFacIds.map(() => '?').join(',')})`);
      params.push(...effFacIds);
    }
  }
  const whereSql = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const [rows] = await pool.execute(
    `SELECT sr.*, u_p.full_name AS prepared_by_name, u_a.full_name AS approved_by_name
     FROM settlement_reconciliations sr
     LEFT JOIN users u_p ON u_p.id = sr.prepared_by
     LEFT JOIN users u_a ON u_a.id = sr.approved_by
     ${whereSql}
     ORDER BY sr.id DESC`,
    params
  );
  return rows;
}

async function createSettlementReconciliation({ channelType, providerName, insurerId = null, facilityId = null, periodFrom, periodTo, notes = null, actorId, requestMeta = {} }) {
  if (!['momo', 'airtel', 'card_gateway', 'insurance'].includes(channelType)) {
    throw new AppError(400, 'Invalid channel_type.', 'VALIDATION_ERROR');
  }
  const pFrom = formatDateOnly(periodFrom);
  const pTo = formatDateOnly(periodTo);
  if (!pFrom || !pTo || pFrom > pTo) {
    throw new AppError(400, 'Valid period_from and period_to are required.', 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const recNo = generateCode('SREC');
    const [ins] = await conn.execute(
      `INSERT INTO settlement_reconciliations
         (reconciliation_no, channel_type, provider_name, insurer_id, facility_id, period_from, period_to, status, notes, prepared_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'in_progress', ?, ?)`,
      [recNo, channelType, String(providerName || channelType).slice(0, 120), insurerId || null, facilityId || null, pFrom, pTo, notes ? String(notes).slice(0, 500) : null, actorId]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'settlement_reconciliations',
        recordId: ins.insertId,
        newValue: { reconciliation_no: recNo, channel_type: channelType, facility_id: facilityId || null },
        ...requestMeta,
      },
      conn
    );
    return getSettlementReconciliationDetail(ins.insertId, conn);
  });
}

async function getSettlementReconciliationDetail(id, connOverride = null) {
  const exec = connOverride || pool;
  const [rows] = await exec.execute(
    `SELECT sr.*, u_p.full_name AS prepared_by_name, u_a.full_name AS approved_by_name
     FROM settlement_reconciliations sr
     LEFT JOIN users u_p ON u_p.id = sr.prepared_by
     LEFT JOIN users u_a ON u_a.id = sr.approved_by
     WHERE sr.id = ? LIMIT 1`,
    [id]
  );
  if (rows.length === 0) throw new AppError(404, 'Settlement reconciliation not found.', 'SETTLEMENT_RECON_NOT_FOUND');
  const [lines] = await exec.execute(
    `SELECT * FROM settlement_reconciliation_lines WHERE settlement_reconciliation_id = ? ORDER BY settlement_date ASC, id ASC`,
    [id]
  );
  return { ...rows[0], lines };
}

async function importSettlementLines({ reconciliationId, lines = [], actorId, requestMeta = {} }) {
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new AppError(400, 'At least one settlement line is required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [recs] = await conn.execute(`SELECT * FROM settlement_reconciliations WHERE id = ? FOR UPDATE`, [reconciliationId]);
    if (recs.length === 0) throw new AppError(404, 'Settlement reconciliation not found.', 'SETTLEMENT_RECON_NOT_FOUND');
    const rec = recs[0];
    if (rec.status === 'approved') throw new AppError(409, 'Settlement reconciliation is already approved.', 'RECONCILIATION_LOCKED');

    let inserted = 0;
    let duplicates = 0;
    for (const ln of lines) {
      const sDate = formatDateOnly(ln.settlement_date || ln.date);
      const expCents = toCents(ln.expected_amount || 0);
      const setCents = toCents(ln.settled_amount || 0);
      const feeCents = toCents(ln.fee_amount || 0);
      const dedCents = toCents(ln.deduction_amount || 0);
      const extRef = ln.external_reference ? String(ln.external_reference).trim().slice(0, 100) : null;
      if (!sDate) throw new AppError(400, 'settlement_date is required on every line.', 'VALIDATION_ERROR');

      const lHash = hashLine([rec.channel_type, sDate, extRef || '', fromCents(expCents), fromCents(setCents), ln.payment_id || '', ln.claim_id || '']);
      const status =
        ln.payment_id || ln.claim_id
          ? (setCents + feeCents + dedCents >= expCents && expCents > 0 ? 'matched' : setCents > 0 ? 'partial' : 'unmatched')
          : 'unmatched';
      try {
        await conn.execute(
          `INSERT INTO settlement_reconciliation_lines
             (settlement_reconciliation_id, line_hash, settlement_date, external_reference, expected_amount, settled_amount,
              fee_amount, deduction_amount, payment_id, claim_id, match_status, adjustment_reason, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            reconciliationId,
            lHash,
            sDate,
            extRef,
            fromCents(expCents),
            fromCents(setCents),
            fromCents(feeCents),
            fromCents(dedCents),
            ln.payment_id || null,
            ln.claim_id || null,
            status,
            ln.adjustment_reason ? String(ln.adjustment_reason).slice(0, 255) : null,
            actorId,
          ]
        );
        inserted += 1;
      } catch (err) {
        if (err.code === 'ER_DUP_ENTRY') duplicates += 1;
        else throw err;
      }
    }

    await recomputeSettlementTotalsTx(conn, reconciliationId);
    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'settlement_reconciliation_lines',
        recordId: reconciliationId,
        newValue: { inserted, duplicates_skipped: duplicates },
        ...requestMeta,
      },
      conn
    );
    return { reconciliation_id: Number(reconciliationId), inserted, duplicates_skipped: duplicates };
  });
}

async function recomputeSettlementTotalsTx(conn, reconciliationId) {
  const [[agg]] = await conn.execute(
    `SELECT COALESCE(SUM(expected_amount), 0) AS exp_tot,
            COALESCE(SUM(settled_amount), 0) AS set_tot,
            COALESCE(SUM(fee_amount), 0) AS fee_tot,
            COALESCE(SUM(deduction_amount), 0) AS ded_tot
     FROM settlement_reconciliation_lines
     WHERE settlement_reconciliation_id = ?`,
    [reconciliationId]
  );
  const expCents = toCents(agg?.exp_tot || 0);
  const setCents = toCents(agg?.set_tot || 0);
  const feeCents = toCents(agg?.fee_tot || 0);
  const dedCents = toCents(agg?.ded_tot || 0);
  const outCents = Math.max(0, expCents - setCents - feeCents - dedCents);
  await conn.execute(
    `UPDATE settlement_reconciliations
     SET expected_gross_amount = ?, actual_settled_amount = ?, total_fees_amount = ?, total_deductions_amount = ?, outstanding_balance = ?
     WHERE id = ?`,
    [fromCents(expCents), fromCents(setCents), fromCents(feeCents), fromCents(dedCents), fromCents(outCents), reconciliationId]
  );
}

async function matchSettlementLine({ reconciliationId, lineId, paymentId = null, claimId = null, adjustmentReason = null, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [recs] = await conn.execute(`SELECT * FROM settlement_reconciliations WHERE id = ? FOR UPDATE`, [reconciliationId]);
    if (recs.length === 0) throw new AppError(404, 'Settlement reconciliation not found.', 'SETTLEMENT_RECON_NOT_FOUND');
    if (recs[0].status === 'approved') throw new AppError(409, 'Settlement reconciliation is already approved.', 'RECONCILIATION_LOCKED');

    const [lines] = await conn.execute(
      `SELECT * FROM settlement_reconciliation_lines WHERE id = ? AND settlement_reconciliation_id = ? FOR UPDATE`,
      [lineId, reconciliationId]
    );
    if (lines.length === 0) throw new AppError(404, 'Settlement line not found.', 'LINE_NOT_FOUND');
    const ln = lines[0];

    const settledPlusAdj = toCents(ln.settled_amount) + toCents(ln.fee_amount) + toCents(ln.deduction_amount);
    const expCents = toCents(ln.expected_amount);
    const newStatus = settledPlusAdj >= expCents && expCents > 0 ? 'matched' : toCents(ln.settled_amount) > 0 ? 'partial' : 'unmatched';

    try {
      await conn.execute(
        `UPDATE settlement_reconciliation_lines
         SET payment_id = ?, claim_id = ?, match_status = ?, adjustment_reason = ?
         WHERE id = ?`,
        [paymentId || ln.payment_id || null, claimId || ln.claim_id || null, newStatus, adjustmentReason ? String(adjustmentReason).slice(0, 255) : ln.adjustment_reason, lineId]
      );
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') {
        throw new AppError(409, 'Payment is already matched in this settlement reconciliation.', 'DUPLICATE_MATCH');
      }
      throw err;
    }

    await recomputeSettlementTotalsTx(conn, reconciliationId);
    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'settlement_reconciliation_lines',
        recordId: lineId,
        newValue: { payment_id: paymentId, claim_id: claimId, match_status: newStatus },
        ...requestMeta,
      },
      conn
    );
    return getSettlementReconciliationDetail(reconciliationId, conn);
  });
}

async function approveSettlementReconciliation({ reconciliationId, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [recs] = await conn.execute(`SELECT * FROM settlement_reconciliations WHERE id = ? FOR UPDATE`, [reconciliationId]);
    if (recs.length === 0) throw new AppError(404, 'Settlement reconciliation not found.', 'SETTLEMENT_RECON_NOT_FOUND');
    const rec = recs[0];
    if (rec.status === 'approved') throw new AppError(409, 'Settlement reconciliation is already approved.', 'CONFLICT');
    if (Number(rec.prepared_by) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: preparer cannot approve their own settlement reconciliation.', 'SELF_APPROVAL_BLOCKED');
    }

    let jeId = rec.journal_entry_id || null;
    const clearingCodeMap = { momo: '1030', airtel: '1035', card_gateway: '1040' };
    const clearingCode = clearingCodeMap[rec.channel_type] || null;
    if (clearingCode && !jeId) {
      const settledCents = toCents(rec.actual_settled_amount || 0);
      const feesCents = toCents(rec.total_fees_amount || 0) + toCents(rec.total_deductions_amount || 0);
      const grossClearedCents = settledCents + feesCents;
      if (grossClearedCents > 0) {
        const lines = [];
        if (settledCents > 0) lines.push({ accountCode: '1020', debitAmount: fromCents(settledCents), creditAmount: 0, memo: rec.reconciliation_no });
        if (feesCents > 0) lines.push({ accountCode: '5020', debitAmount: fromCents(feesCents), creditAmount: 0, memo: `${rec.reconciliation_no} fees/deductions` });
        lines.push({ accountCode: clearingCode, debitAmount: 0, creditAmount: fromCents(grossClearedCents), memo: rec.reconciliation_no });
        const je = await postSystemJournalByCodesTx(conn, {
          entryDate: rec.period_to,
          sourceType: 'settlement_clearing',
          sourceId: rec.id,
          description: `Settlement clearing ${rec.reconciliation_no} (${rec.channel_type})`,
          lines,
          actorId,
          facilityId: rec.facility_id || null,
          requestMeta,
        });
        jeId = je?.id || null;
      }
    }

    await conn.execute(
      `UPDATE settlement_reconciliations SET status = 'approved', approved_by = ?, approved_at = NOW(), journal_entry_id = ? WHERE id = ?`,
      [actorId, jeId, reconciliationId]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'settlement_reconciliations',
        recordId: reconciliationId,
        newValue: { status: 'approved', outstanding_balance: rec.outstanding_balance, journal_entry_id: jeId },
        ...requestMeta,
      },
      conn
    );
    return getSettlementReconciliationDetail(reconciliationId, conn);
  });
}

// ============================================================================
// 4. NOTES TO FINANCIAL STATEMENTS
// ============================================================================

const NOTE_CATEGORIES = [
  { key: 'accounting_policies', title: 'Note 1 — Basis of Preparation & Accounting Policies' },
  { key: 'revenue_recognition', title: 'Note 2 — Revenue Recognition' },
  { key: 'patient_receivables', title: 'Note 3 — Patient Accounts Receivable' },
  { key: 'insurance_receivables', title: 'Note 4 — Insurance Accounts Receivable' },
  { key: 'inventory', title: 'Note 5 — Inventory & Medical Supplies' },
  { key: 'property_equipment', title: 'Note 6 — Property, Equipment & Other Assets' },
  { key: 'payables', title: 'Note 7 — Accounts Payable & Accrued Liabilities' },
  { key: 'borrowings', title: 'Note 8 — Borrowings & Credit Facilities' },
  { key: 'cash_bank_balances', title: 'Note 9 — Cash & Bank Balances' },
  { key: 'related_parties_contingencies', title: 'Note 10 — Related Parties, Commitments & Contingencies' },
];

async function buildSystemNoteFigures({ periodFrom = null, periodTo = null, facilityId = null, facilityIds = null } = {}) {
  const effFacIds = resolveFacilityIdsFilter(facilityId, facilityIds);
  const tb = await accountingService.getTrialBalance({ dateFrom: periodFrom, dateTo: periodTo, facilityIds: effFacIds });
  const bs = await accountingService.getBalanceSheet({ asOf: periodTo, facilityIds: effFacIds });
  const is = await accountingService.getIncomeStatement({ dateFrom: periodFrom, dateTo: periodTo, facilityIds: effFacIds });
  const aging = await accountingService.getArApAgingReport({ facilityIds: effFacIds });
  const byCode = Object.fromEntries((tb.accounts || []).map((a) => [a.account_code, a]));

  const [[polRow]] = await pool.execute(
    `SELECT * FROM facility_accounting_policies WHERE (facility_id <=> ?) OR facility_id IS NULL ORDER BY CASE WHEN facility_id IS NULL THEN 1 ELSE 0 END ASC LIMIT 1`,
    [facilityId ? Number(facilityId) : null]
  ).catch(() => [[null]]);

  const [[drugStock]] = await pool.execute(
    `SELECT COUNT(*) AS sku_count,
            COALESCE(SUM(stock_qty), 0) AS total_units,
            SUM(CASE WHEN unit_cost IS NULL THEN 1 ELSE 0 END) AS unvalued_skus,
            COALESCE(SUM(CASE WHEN unit_cost IS NOT NULL THEN stock_qty * unit_cost ELSE 0 END), 0) AS est_value
     FROM drugs WHERE is_active = 1`
  ).catch(() => [[{ sku_count: 0, total_units: 0, unvalued_skus: 0, est_value: 0 }]]);

  const consParams = [];
  const consFacSql = Array.isArray(effFacIds) && effFacIds.length
    ? ` AND st.facility_id IN (${effFacIds.map(() => '?').join(',')})`
    : Array.isArray(effFacIds) ? ' AND 1=0' : '';
  if (Array.isArray(effFacIds) && effFacIds.length) consParams.push(...effFacIds);
  const [[consStock]] = await pool.execute(
    `SELECT COUNT(*) AS sku_count,
            COALESCE(SUM(ci.stock_qty), 0) AS total_units,
            SUM(CASE WHEN ci.unit_cost IS NULL THEN 1 ELSE 0 END) AS unvalued_skus,
            COALESCE(SUM(CASE WHEN ci.unit_cost IS NOT NULL THEN ci.stock_qty * ci.unit_cost ELSE 0 END), 0) AS est_value
     FROM consumable_items ci
     LEFT JOIN stores st ON st.id = ci.store_id
     WHERE ci.is_active = 1${consFacSql}`,
    consParams
  ).catch(() => [[{ sku_count: 0, total_units: 0, unvalued_skus: 0, est_value: 0 }]]);

  const facCond = (col, paramsArr) => {
    if (!Array.isArray(effFacIds)) return '';
    if (effFacIds.length === 0) return ' AND 1=0';
    paramsArr.push(...effFacIds);
    return ` AND ${col} IN (${effFacIds.map(() => '?').join(',')})`;
  };

  const faParams = [];
  const faFacSql = facCond('facility_id', faParams);
  const [[faAgg]] = await pool.execute(
    `SELECT COUNT(*) AS total_assets,
            SUM(CASE WHEN status IN ('capitalized','disposal_pending','impaired') THEN 1 ELSE 0 END) AS active_assets,
            SUM(CASE WHEN status = 'disposed' THEN 1 ELSE 0 END) AS disposed_assets,
            COALESCE(SUM(CASE WHEN status IN ('capitalized','disposal_pending','impaired') THEN acquisition_cost ELSE 0 END), 0) AS gross_cost,
            COALESCE(SUM(CASE WHEN status IN ('capitalized','disposal_pending','impaired') THEN accumulated_depreciation ELSE 0 END), 0) AS accum_dep,
            COALESCE(SUM(CASE WHEN status IN ('capitalized','disposal_pending','impaired') THEN net_book_value ELSE 0 END), 0) AS net_book_value
     FROM fixed_assets WHERE 1=1${faFacSql}`,
    faParams
  ).catch(() => [[{ total_assets: 0, active_assets: 0, disposed_assets: 0, gross_cost: 0, accum_dep: 0, net_book_value: 0 }]]);

  const borParams = [];
  const borFacSql = facCond('facility_id', borParams);
  const [[borAgg]] = await pool.execute(
    `SELECT COUNT(*) AS loan_count,
            COALESCE(SUM(CASE WHEN status IN ('active','settled') THEN outstanding_principal ELSE 0 END), 0) AS outstanding_principal,
            COALESCE(SUM(CASE WHEN status IN ('active','settled') THEN accrued_interest ELSE 0 END), 0) AS accrued_interest,
            COALESCE(SUM(CASE WHEN status = 'active' THEN current_portion ELSE 0 END), 0) AS current_portion,
            COALESCE(SUM(CASE WHEN status = 'active' THEN non_current_portion ELSE 0 END), 0) AS non_current_portion
     FROM borrowings WHERE 1=1${borFacSql}`,
    borParams
  ).catch(() => [[{ loan_count: 0, outstanding_principal: 0, accrued_interest: 0, current_portion: 0, non_current_portion: 0 }]]);

  const rpParams = [];
  const rpFacSql = facCond('facility_id', rpParams);
  const [[rpAgg]] = await pool.execute(
    `SELECT COUNT(*) AS party_count FROM related_parties WHERE status = 'approved'${rpFacSql}`,
    rpParams
  ).catch(() => [[{ party_count: 0 }]]);
  const rptParams = [];
  const rptFacSql = facCond('facility_id', rptParams);
  const [[rptAgg]] = await pool.execute(
    `SELECT COUNT(*) AS tx_count, COALESCE(SUM(amount), 0) AS total_amount, COALESCE(SUM(outstanding_balance), 0) AS outstanding_balance
     FROM related_party_transactions WHERE status = 'approved'${rptFacSql}`,
    rptParams
  ).catch(() => [[{ tx_count: 0, total_amount: 0, outstanding_balance: 0 }]]);

  const unvaluedSkus = Number(drugStock?.unvalued_skus || 0) + Number(consStock?.unvalued_skus || 0);
  const invSubTotal = Number((Number(drugStock?.est_value || 0) + Number(consStock?.est_value || 0)).toFixed(2));
  const glInv = Number(byCode['1200']?.net_balance || 0);

  return {
    accounting_policies: {
      currency: 'RWF',
      basis: 'Accrual double-entry accounting per MEDLINK Guidebook',
      trial_balance_is_balanced: tb.is_balanced,
      configured_policy: polRow || null,
      missing_information: !polRow || !polRow.capitalization_threshold || !polRow.inventory_costing_method
        ? 'Facility capitalization threshold and/or inventory costing method not yet configured by Finance.'
        : null,
    },
    revenue_recognition: {
      total_revenue: is.total_revenue,
      accounts: is.revenues,
    },
    patient_receivables: {
      gl_1100_balance: Number(byCode['1100']?.net_balance || 0),
      subledger_aging_summary: aging.patient_ar?.summary || null,
    },
    insurance_receivables: {
      gl_1120_balance: Number(byCode['1120']?.net_balance || 0),
      subledger_aging_summary: aging.insurance_ar?.summary || null,
    },
    inventory: {
      active_drug_skus: Number(drugStock?.sku_count || 0),
      total_drug_units: Number(drugStock?.total_units || 0),
      estimated_pharmacy_stock_value: Number(drugStock?.est_value || 0),
      active_consumable_skus: Number(consStock?.sku_count || 0),
      total_consumable_units: Number(consStock?.total_units || 0),
      estimated_consumable_stock_value: Number(consStock?.est_value || 0),
      subledger_valued_total: invSubTotal,
      gl_1200_inventory: glInv,
      unvalued_skus: unvaluedSkus,
      missing_information: unvaluedSkus > 0
        ? `${unvaluedSkus} active stock SKU(s) lack unit_cost; physical quantities preserved without fabricated valuation.`
        : null,
    },
    property_equipment: {
      active_assets: Number(faAgg?.active_assets || 0),
      disposed_assets: Number(faAgg?.disposed_assets || 0),
      subledger_gross_cost: Number(faAgg?.gross_cost || 0),
      subledger_accum_dep: Number(faAgg?.accum_dep || 0),
      subledger_nbv: Number(faAgg?.net_book_value || 0),
      gl_fixed_assets: (tb.accounts || []).filter((a) => a.account_code.startsWith('15') || a.account_code.startsWith('16')),
      missing_information: Number(faAgg?.total_assets || 0) === 0
        ? 'No fixed assets registered in subledger for this scope; confirm zero or register assets.'
        : null,
    },
    payables: {
      gl_2010_ap_control: Number(byCode['2010']?.net_balance || 0),
      gl_2100_patient_deposits: Number(byCode['2100']?.net_balance || 0),
      ap_aging_summary: aging.accounts_payable?.summary || null,
    },
    borrowings: {
      loan_count: Number(borAgg?.loan_count || 0),
      outstanding_principal: Number(borAgg?.outstanding_principal || 0),
      accrued_interest: Number(borAgg?.accrued_interest || 0),
      current_portion: Number(borAgg?.current_portion || 0),
      non_current_portion: Number(borAgg?.non_current_portion || 0),
      gl_borrowings: (tb.accounts || []).filter((a) => a.account_code.startsWith('22') || a.account_code.startsWith('25')),
      missing_information: Number(borAgg?.loan_count || 0) === 0
        ? 'No borrowings registered in subledger for this scope; confirm zero or record documented loans.'
        : null,
    },
    cash_bank_balances: {
      gl_1010_cash_on_hand: Number(byCode['1010']?.net_balance || 0),
      gl_1020_bank_operating: Number(byCode['1020']?.net_balance || 0),
      total_cash_and_bank: Number((Number(byCode['1010']?.net_balance || 0) + Number(byCode['1020']?.net_balance || 0)).toFixed(2)),
      balance_sheet_total_assets: bs.total_assets,
    },
    related_parties_contingencies: {
      approved_related_parties: Number(rpAgg?.party_count || 0),
      approved_transactions: Number(rptAgg?.tx_count || 0),
      total_transaction_amount: Number(rptAgg?.total_amount || 0),
      outstanding_balance: Number(rptAgg?.outstanding_balance || 0),
      missing_information: Number(rpAgg?.party_count || 0) === 0
        ? 'No approved related-party disclosures recorded; confirm zero or record verified disclosures.'
        : 'Legal contingencies require manual narrative confirmation where applicable.',
    },
  };
}

async function listFinancialNotes({ periodFrom = null, periodTo = null, facilityId = null, facilityIds = null } = {}) {
  const effFacIds = resolveFacilityIdsFilter(facilityId, facilityIds);
  const sysFigures = await buildSystemNoteFigures({ periodFrom, periodTo, facilityId, facilityIds: effFacIds });

  const conds = [];
  const params = [];
  if (Array.isArray(effFacIds)) {
    if (effFacIds.length === 0) conds.push('1=0');
    else {
      conds.push(`(fsn.facility_id IN (${effFacIds.map(() => '?').join(',')}) OR fsn.facility_id IS NULL)`);
      params.push(...effFacIds);
    }
  }
  if (periodFrom) {
    conds.push('(fsn.period_from IS NULL OR fsn.period_from >= ?)');
    params.push(formatDateOnly(periodFrom));
  }
  if (periodTo) {
    conds.push('(fsn.period_to IS NULL OR fsn.period_to <= ?)');
    params.push(formatDateOnly(periodTo));
  }
  const whereSql = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const [savedRows] = await pool.execute(
    `SELECT fsn.*, u_p.full_name AS prepared_by_name, u_r.full_name AS reviewed_by_name, u_a.full_name AS approved_by_name
     FROM financial_statement_notes fsn
     LEFT JOIN users u_p ON u_p.id = fsn.prepared_by
     LEFT JOIN users u_r ON u_r.id = fsn.reviewed_by
     LEFT JOIN users u_a ON u_a.id = fsn.approved_by
     ${whereSql}
     ORDER BY fsn.id ASC`,
    params
  );

  return {
    categories: NOTE_CATEGORIES,
    system_figures: sysFigures,
    notes: savedRows.map((r) => ({
      ...r,
      system_figures: r.system_figures_json ? JSON.parse(r.system_figures_json) : sysFigures[r.note_category] || null,
    })),
  };
}

async function upsertFinancialNote({ noteCategory, title = null, narrative, facilityId = null, facilityIds = null, periodFrom = null, periodTo = null, changeReason = null, actorId, requestMeta = {} }) {
  if (!NOTE_CATEGORIES.some((c) => c.key === noteCategory)) {
    throw new AppError(400, 'Invalid note_category.', 'VALIDATION_ERROR');
  }
  const sysFigures = await buildSystemNoteFigures({ periodFrom, periodTo, facilityId, facilityIds });
  const catFigures = sysFigures[noteCategory] || {};
  const catMeta = NOTE_CATEGORIES.find((c) => c.key === noteCategory);

  return withTransaction(async (conn) => {
    const pFrom = periodFrom ? formatDateOnly(periodFrom) : null;
    const pTo = periodTo ? formatDateOnly(periodTo) : null;
    const [existing] = await conn.execute(
      `SELECT * FROM financial_statement_notes
       WHERE note_category = ?
         AND (facility_id <=> ?)
         AND (period_from <=> ?)
         AND (period_to <=> ?)
       FOR UPDATE`,
      [noteCategory, facilityId || null, pFrom, pTo]
    );

    let noteId;
    let versionNo = 1;
    if (existing.length > 0) {
      const cur = existing[0];
      if (cur.status === 'approved') {
        throw new AppError(409, 'Approved financial note cannot be overwritten; create a new period note or reopen.', 'NOTE_APPROVED');
      }
      noteId = cur.id;
      versionNo = Number(cur.version_no || 1) + 1;
      await conn.execute(
        `UPDATE financial_statement_notes
         SET title = ?, narrative = ?, system_figures_json = ?, version_no = ?, status = 'draft'
         WHERE id = ?`,
        [title || cur.title, narrative || '', JSON.stringify(catFigures), versionNo, noteId]
      );
    } else {
      const noteNo = generateCode('FNOTE');
      const [ins] = await conn.execute(
        `INSERT INTO financial_statement_notes
           (note_no, facility_id, period_from, period_to, note_category, title, narrative, system_figures_json, version_no, status, prepared_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 'draft', ?)`,
        [noteNo, facilityId || null, pFrom, pTo, noteCategory, title || catMeta.title, narrative || '', JSON.stringify(catFigures), actorId]
      );
      noteId = ins.insertId;
    }

    await conn.execute(
      `INSERT INTO financial_statement_note_versions
         (note_id, version_no, narrative, system_figures_json, status, changed_by, change_reason)
       VALUES (?, ?, ?, ?, 'draft', ?, ?)`,
      [noteId, versionNo, narrative || '', JSON.stringify(catFigures), actorId, changeReason || 'Draft updated']
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: existing.length > 0 ? 'update' : 'create',
        tableName: 'financial_statement_notes',
        recordId: noteId,
        newValue: { note_category: noteCategory, version_no: versionNo },
        ...requestMeta,
      },
      conn
    );

    const [rows] = await conn.execute(`SELECT * FROM financial_statement_notes WHERE id = ?`, [noteId]);
    return rows[0];
  });
}

async function approveFinancialNote({ noteId, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM financial_statement_notes WHERE id = ? FOR UPDATE`, [noteId]);
    if (rows.length === 0) throw new AppError(404, 'Financial note not found.', 'NOTE_NOT_FOUND');
    const note = rows[0];
    if (note.status === 'approved') throw new AppError(409, 'Financial note is already approved.', 'CONFLICT');
    if (Number(note.prepared_by) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: preparer cannot approve their own financial statement note.', 'SELF_APPROVAL_BLOCKED');
    }

    await conn.execute(
      `UPDATE financial_statement_notes SET status = 'approved', approved_by = ?, approved_at = NOW() WHERE id = ?`,
      [actorId, noteId]
    );
    await conn.execute(
      `INSERT INTO financial_statement_note_versions
         (note_id, version_no, narrative, system_figures_json, status, changed_by, change_reason)
       VALUES (?, ?, ?, ?, 'approved', ?, 'Approved for final statements')`,
      [noteId, note.version_no, note.narrative, note.system_figures_json, actorId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'financial_statement_notes',
        recordId: noteId,
        newValue: { status: 'approved', version_no: note.version_no },
        ...requestMeta,
      },
      conn
    );

    const [updated] = await conn.execute(`SELECT * FROM financial_statement_notes WHERE id = ?`, [noteId]);
    return updated[0];
  });
}

async function getFinancialNoteVersions(noteId) {
  const [rows] = await pool.execute(
    `SELECT fsnv.*, u.full_name AS changed_by_name
     FROM financial_statement_note_versions fsnv
     LEFT JOIN users u ON u.id = fsnv.changed_by
     WHERE fsnv.note_id = ?
     ORDER BY fsnv.version_no ASC, fsnv.id ASC`,
    [noteId]
  );
  return rows;
}

// ============================================================================
// 5. ACCOUNTING PERIOD MANAGEMENT & PERIOD CLOSE
// ============================================================================

async function listAccountingPeriods({ facilityId = null, facilityIds = null } = {}) {
  const effFacIds = resolveFacilityIdsFilter(facilityId, facilityIds);
  const conds = [];
  const params = [];
  if (Array.isArray(effFacIds)) {
    if (effFacIds.length === 0) conds.push('1=0');
    else {
      conds.push(`(ap.facility_id IN (${effFacIds.map(() => '?').join(',')}) OR ap.facility_id IS NULL)`);
      params.push(...effFacIds);
    }
  }
  const whereSql = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const [rows] = await pool.execute(
    `SELECT ap.*, u_o.full_name AS opened_by_name, u_c.full_name AS closed_by_name
     FROM accounting_periods ap
     LEFT JOIN users u_o ON u_o.id = ap.opened_by
     LEFT JOIN users u_c ON u_c.id = ap.closed_by
     ${whereSql}
     ORDER BY ap.start_date DESC, ap.id DESC`,
    params
  );
  return rows;
}

async function createAccountingPeriod({ periodCode, periodName, facilityId = null, startDate, endDate, actorId, requestMeta = {} }) {
  const sDate = formatDateOnly(startDate);
  const eDate = formatDateOnly(endDate);
  if (!periodCode || !periodName || !sDate || !eDate || sDate > eDate) {
    throw new AppError(400, 'period_code, period_name, start_date, and end_date (start <= end) are required.', 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const [overlap] = await conn.execute(
      `SELECT id, period_code FROM accounting_periods
       WHERE (facility_id <=> ?) AND start_date <= ? AND end_date >= ? LIMIT 1`,
      [facilityId || null, eDate, sDate]
    );
    if (overlap.length > 0) {
      throw new AppError(409, `Overlaps existing accounting period ${overlap[0].period_code}.`, 'PERIOD_OVERLAP');
    }

    const [ins] = await conn.execute(
      `INSERT INTO accounting_periods (period_code, period_name, facility_id, start_date, end_date, status, opened_by)
       VALUES (?, ?, ?, ?, ?, 'open', ?)`,
      [String(periodCode).trim().slice(0, 32), String(periodName).trim().slice(0, 100), facilityId || null, sDate, eDate, actorId]
    );
    await conn.execute(
      `INSERT INTO accounting_period_events (period_id, event_type, actor_id, reason, previous_status, resulting_status)
       VALUES (?, 'opened', ?, 'Accounting period created', NULL, 'open')`,
      [ins.insertId, actorId]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'accounting_periods',
        recordId: ins.insertId,
        newValue: { period_code: periodCode, start_date: sDate, end_date: eDate, facility_id: facilityId || null },
        ...requestMeta,
      },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM accounting_periods WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function computePreCloseChecks(period, exec = pool) {
  const effFacIds = period.facility_id ? [Number(period.facility_id)] : null;
  const tb = await accountingService.getTrialBalance({ dateFrom: period.start_date, dateTo: period.end_date, facilityIds: effFacIds });
  const glRecon = await accountingService.getGlOperationalReconciliation({ facilityIds: effFacIds });

  const facCond = period.facility_id ? ' AND i.facility_id = ?' : '';
  const facParams = period.facility_id ? [Number(period.facility_id)] : [];

  const [[pendPay]] = await exec.execute(
    `SELECT COUNT(*) AS cnt FROM payments p JOIN invoices i ON i.id = p.invoice_id
     WHERE p.status = 'recorded' AND p.approval_status = 'pending_approval'
       AND DATE(p.paid_at) BETWEEN ? AND ?${facCond}`,
    [period.start_date, period.end_date, ...facParams]
  );

  const [[pendBankAdj]] = await exec.execute(
    `SELECT COUNT(*) AS cnt FROM bank_reconciliation_adjustments bra
     JOIN bank_reconciliations br ON br.id = bra.reconciliation_id
     WHERE bra.status = 'pending_approval' AND br.statement_date BETWEEN ? AND ?
       ${period.facility_id ? 'AND br.facility_id = ?' : ''}`,
    [period.start_date, period.end_date, ...facParams]
  );

  const blockers = [];
  if (!tb.is_balanced) {
    blockers.push(`Trial balance is unbalanced (debits=${tb.total_debits}, credits=${tb.total_credits}).`);
  }
  if (Number(pendPay?.cnt || 0) > 0) {
    blockers.push(`${pendPay.cnt} payment(s) remain pending finance approval in this period.`);
  }
  if (Number(pendBankAdj?.cnt || 0) > 0) {
    blockers.push(`${pendBankAdj.cnt} bank reconciliation adjustment(s) remain pending approval.`);
  }

  return {
    ready_to_close: blockers.length === 0,
    blockers,
    checks: {
      trial_balance_balanced: tb.is_balanced,
      total_debits: tb.total_debits,
      total_credits: tb.total_credits,
      pending_payment_approvals: Number(pendPay?.cnt || 0),
      pending_bank_adjustments: Number(pendBankAdj?.cnt || 0),
      gl_reconciliation: glRecon,
    },
  };
}

async function runPreCloseValidation(periodId, { actorId, requestMeta = {} }) {
  const [rows] = await pool.execute(`SELECT * FROM accounting_periods WHERE id = ? LIMIT 1`, [periodId]);
  if (rows.length === 0) throw new AppError(404, 'Accounting period not found.', 'PERIOD_NOT_FOUND');
  const period = rows[0];
  const validation = await computePreCloseChecks(period, pool);

  await pool.execute(
    `INSERT INTO accounting_period_events (period_id, event_type, actor_id, reason, validation_snapshot_json, previous_status, resulting_status)
     VALUES (?, 'pre_close_check', ?, 'Pre-close validation executed', ?, ?, ?)`,
    [periodId, actorId, JSON.stringify(validation), period.status, period.status]
  );
  await logAuditEvent(
    {
      userId: actorId,
      action: 'view',
      tableName: 'accounting_periods',
      recordId: periodId,
      newValue: { ready_to_close: validation.ready_to_close, blockers: validation.blockers },
      ...requestMeta,
    },
    null,
    { throwOnError: true }
  );
  return { period, ...validation };
}

async function closeAccountingPeriod(periodId, { closeNotes = null, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM accounting_periods WHERE id = ? FOR UPDATE`, [periodId]);
    if (rows.length === 0) throw new AppError(404, 'Accounting period not found.', 'PERIOD_NOT_FOUND');
    const period = rows[0];
    if (period.status === 'closed') throw new AppError(409, 'Accounting period is already closed.', 'CONFLICT');

    const validation = await computePreCloseChecks(period, conn);
    if (!validation.ready_to_close) {
      throw new AppError(409, `Period close blocked: ${validation.blockers.join(' ')}`, 'PERIOD_CLOSE_BLOCKED');
    }

    await conn.execute(
      `UPDATE accounting_periods SET status = 'closed', closed_by = ?, closed_at = NOW(), close_notes = ? WHERE id = ?`,
      [actorId, closeNotes ? String(closeNotes).slice(0, 500) : null, periodId]
    );
    await conn.execute(
      `INSERT INTO accounting_period_events (period_id, event_type, actor_id, approved_by, reason, validation_snapshot_json, previous_status, resulting_status)
       VALUES (?, 'closed', ?, ?, ?, ?, ?, 'closed')`,
      [periodId, actorId, actorId, closeNotes || 'Period closed', JSON.stringify(validation), period.status]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'accounting_periods',
        recordId: periodId,
        newValue: { status: 'closed', period_code: period.period_code },
        ...requestMeta,
      },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM accounting_periods WHERE id = ?`, [periodId]);
    return updated[0];
  });
}

async function requestPeriodReopen(periodId, { reason, actorId, requestMeta = {} }) {
  const cleanReason = String(reason || '').trim();
  if (cleanReason.length < 5) throw new AppError(400, 'Mandatory reopening reason (at least 5 characters) is required.', 'VALIDATION_ERROR');

  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM accounting_periods WHERE id = ? FOR UPDATE`, [periodId]);
    if (rows.length === 0) throw new AppError(404, 'Accounting period not found.', 'PERIOD_NOT_FOUND');
    const period = rows[0];
    if (period.status !== 'closed') throw new AppError(409, 'Only closed periods can be requested for reopening.', 'CONFLICT');

    await conn.execute(
      `INSERT INTO accounting_period_events (period_id, event_type, actor_id, reason, previous_status, resulting_status)
       VALUES (?, 'reopen_requested', ?, ?, 'closed', 'closed')`,
      [periodId, actorId, cleanReason.slice(0, 500)]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'reopen',
        tableName: 'accounting_periods',
        recordId: periodId,
        newValue: { event: 'reopen_requested', reason: cleanReason },
        ...requestMeta,
      },
      conn
    );
    return { period_id: Number(periodId), status: 'reopen_requested', reason: cleanReason };
  });
}

async function approvePeriodReopen(periodId, { reason = null, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM accounting_periods WHERE id = ? FOR UPDATE`, [periodId]);
    if (rows.length === 0) throw new AppError(404, 'Accounting period not found.', 'PERIOD_NOT_FOUND');
    const period = rows[0];
    if (period.status !== 'closed') throw new AppError(409, 'Only closed periods can be reopened.', 'CONFLICT');

    const [reqs] = await conn.execute(
      `SELECT * FROM accounting_period_events WHERE period_id = ? AND event_type = 'reopen_requested' ORDER BY id DESC LIMIT 1`,
      [periodId]
    );
    if (reqs.length === 0) {
      throw new AppError(409, 'A reopening request must be submitted before approval.', 'REOPEN_REQUEST_REQUIRED');
    }
    if (Number(reqs[0].actor_id) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: requester cannot approve their own period reopening request.', 'SELF_APPROVAL_BLOCKED');
    }

    const effReason = String(reason || reqs[0].reason || '').trim();
    await conn.execute(
      `UPDATE accounting_periods SET status = 'reopened', reopen_count = reopen_count + 1 WHERE id = ?`,
      [periodId]
    );
    await conn.execute(
      `INSERT INTO accounting_period_events (period_id, event_type, actor_id, approved_by, reason, previous_status, resulting_status)
       VALUES (?, 'reopened', ?, ?, ?, 'closed', 'reopened')`,
      [periodId, reqs[0].actor_id, actorId, effReason.slice(0, 500)]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'reopen',
        tableName: 'accounting_periods',
        recordId: periodId,
        newValue: { status: 'reopened', reason: effReason },
        ...requestMeta,
      },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM accounting_periods WHERE id = ?`, [periodId]);
    return updated[0];
  });
}

async function getPeriodEvents(periodId) {
  const [rows] = await pool.execute(
    `SELECT ape.*, u_a.full_name AS actor_name, u_p.full_name AS approved_by_name
     FROM accounting_period_events ape
     LEFT JOIN users u_a ON u_a.id = ape.actor_id
     LEFT JOIN users u_p ON u_p.id = ape.approved_by
     WHERE ape.period_id = ?
     ORDER BY ape.id ASC`,
    [periodId]
  );
  return rows;
}

module.exports = {
  getCashFlowStatement,
  createOrOpenBankReconciliation,
  importBankStatementLines,
  getBankReconciliationDetail,
  suggestBankMatches,
  matchBankStatementLine,
  requestBankAdjustment,
  approveBankAdjustment,
  completeBankReconciliation,
  listSettlementReconciliations,
  createSettlementReconciliation,
  getSettlementReconciliationDetail,
  importSettlementLines,
  matchSettlementLine,
  approveSettlementReconciliation,
  listFinancialNotes,
  upsertFinancialNote,
  approveFinancialNote,
  getFinancialNoteVersions,
  listAccountingPeriods,
  createAccountingPeriod,
  runPreCloseValidation,
  closeAccountingPeriod,
  requestPeriodReopen,
  approvePeriodReopen,
  getPeriodEvents,
};
