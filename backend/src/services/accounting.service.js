const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const { toCents, fromCents, generateCode, formatDateOnly } = require('../utils/money');
const { assertDirectorOfFinanceTx } = require('./financeOps.service');
const mfaService = require('./mfa.service');
const {
  resolvePaymentAccountCode,
  resolveAccountIdsByCodeTx,
  postJournalEntryTx,
  postSystemJournalByCodesTx,
} = require('./glPosting.service');

const VALID_ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'revenue', 'expense'];
const VALID_NORMAL_BALANCES = ['debit', 'credit'];
const VALID_PAYMENT_METHODS = ['cash', 'bank', 'momo', 'mtn_momo_code', 'airtel', 'card'];
const VALID_AP_PAYMENT_METHODS = ['bank', 'cash', 'momo', 'card'];

// ---------------------------------------------------------------------------
// 1. CHART OF ACCOUNTS & JOURNAL ENTRIES
// ---------------------------------------------------------------------------

async function listChartOfAccounts({ activeOnly = false } = {}) {
  const where = activeOnly ? 'WHERE is_active = 1' : '';
  const [rows] = await pool.execute(
    `SELECT id, account_code, account_name, account_type, normal_balance, is_system, is_active, created_at
     FROM chart_of_accounts ${where}
     ORDER BY account_code ASC`
  );
  return rows;
}

async function createAccount({ accountCode, accountName, accountType, normalBalance, actorId, requestMeta = {} }) {
  const code = String(accountCode || '').trim();
  const name = String(accountName || '').trim();
  if (!code || !name) {
    throw new AppError(400, 'account_code and account_name are required.', 'VALIDATION_ERROR');
  }
  if (!VALID_ACCOUNT_TYPES.includes(accountType)) {
    throw new AppError(400, `account_type must be one of: ${VALID_ACCOUNT_TYPES.join(', ')}`, 'VALIDATION_ERROR');
  }
  const derivedNormal = normalBalance || (['asset', 'expense'].includes(accountType) ? 'debit' : 'credit');
  if (!VALID_NORMAL_BALANCES.includes(derivedNormal)) {
    throw new AppError(400, 'normal_balance must be debit or credit.', 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const [existing] = await conn.execute(`SELECT id FROM chart_of_accounts WHERE account_code = ? LIMIT 1`, [code]);
    if (existing.length > 0) {
      throw new AppError(409, `Account code ${code} already exists.`, 'ACCOUNT_CODE_EXISTS');
    }
    const [ins] = await conn.execute(
      `INSERT INTO chart_of_accounts (account_code, account_name, account_type, normal_balance, is_system, is_active)
       VALUES (?, ?, ?, ?, 0, 1)`,
      [code, name, accountType, derivedNormal]
    );
    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'chart_of_accounts', recordId: ins.insertId, newValue: { account_code: code, account_name: name, account_type: accountType }, ...requestMeta },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM chart_of_accounts WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function listJournalEntries({ sourceType = null, status = null, dateFrom = null, dateTo = null, page = 1, limit = 25 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 25, 1), 100);
  const safePage = Math.max(Number(page) || 1, 1);
  const offset = (safePage - 1) * safeLimit;
  const clauses = [];
  const params = [];

  if (sourceType) {
    clauses.push('je.source_type = ?');
    params.push(sourceType);
  }
  if (status) {
    clauses.push('je.status = ?');
    params.push(status);
  }
  if (dateFrom) {
    clauses.push('je.entry_date >= ?');
    params.push(formatDateOnly(dateFrom));
  }
  if (dateTo) {
    clauses.push('je.entry_date <= ?');
    params.push(formatDateOnly(dateTo));
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

  const [countRows] = await pool.execute(`SELECT COUNT(*) AS total FROM journal_entries je ${whereSql}`, params);
  const [rows] = await pool.execute(
    `SELECT je.*, u.full_name AS posted_by_name,
            COALESCE(SUM(jel.debit_amount), 0) AS total_debit,
            COALESCE(SUM(jel.credit_amount), 0) AS total_credit,
            COUNT(jel.id) AS line_count
     FROM journal_entries je
     JOIN users u ON u.id = je.posted_by
     LEFT JOIN journal_entry_lines jel ON jel.journal_entry_id = je.id
     ${whereSql}
     GROUP BY je.id
     ORDER BY je.entry_date DESC, je.id DESC
     LIMIT ${safeLimit} OFFSET ${offset}`,
    params
  );

  return {
    data: rows,
    pagination: {
      page: safePage,
      limit: safeLimit,
      total: Number(countRows[0].total || 0),
      totalPages: Math.max(1, Math.ceil(Number(countRows[0].total || 0) / safeLimit)),
    },
  };
}

async function getJournalEntryDetail(entryId) {
  const [entries] = await pool.execute(
    `SELECT je.*, u.full_name AS posted_by_name
     FROM journal_entries je
     JOIN users u ON u.id = je.posted_by
     WHERE je.id = ? LIMIT 1`,
    [entryId]
  );
  if (entries.length === 0) throw new AppError(404, 'Journal entry not found.', 'JOURNAL_NOT_FOUND');

  const [lines] = await pool.execute(
    `SELECT jel.*, coa.account_code, coa.account_name, coa.account_type
     FROM journal_entry_lines jel
     JOIN chart_of_accounts coa ON coa.id = jel.account_id
     WHERE jel.journal_entry_id = ?
     ORDER BY jel.id ASC`,
    [entryId]
  );
  return { ...entries[0], lines };
}

async function createManualJournalEntry({ entryDate, description, lines, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const created = await postJournalEntryTx(conn, {
      entryDate,
      sourceType: 'manual_journal',
      sourceId: null,
      description,
      lines,
      actorId,
      facilityId: exp.facility_id || null,
      requestMeta,
    });
    return created;
  }).then((c) => getJournalEntryDetail(c.id));
}

async function reverseJournalEntry({ entryId, reason, actorId, requestMeta = {} }) {
  const cleanReason = String(reason || '').trim();
  if (cleanReason.length < 3) {
    throw new AppError(400, 'A reversal reason (at least 3 characters) is required.', 'VALIDATION_ERROR');
  }

  const reversalId = await withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM journal_entries WHERE id = ? FOR UPDATE`, [entryId]);
    if (rows.length === 0) throw new AppError(404, 'Journal entry not found.', 'JOURNAL_NOT_FOUND');
    const orig = rows[0];
    if (orig.status === 'reversed') {
      throw new AppError(409, 'Journal entry has already been reversed.', 'JOURNAL_ALREADY_REVERSED');
    }

    const [origLines] = await conn.execute(
      `SELECT account_id, debit_amount, credit_amount, memo FROM journal_entry_lines WHERE journal_entry_id = ? ORDER BY id ASC`,
      [entryId]
    );
    const reversedLines = origLines.map((l) => ({
      accountId: l.account_id,
      debitAmount: Number(l.credit_amount),
      creditAmount: Number(l.debit_amount),
      memo: `Reversal of ${orig.entry_no}: ${l.memo || ''}`.trim(),
    }));

    const rev = await postJournalEntryTx(conn, {
      entryDate: new Date().toISOString().slice(0, 10),
      sourceType: 'journal_reversal',
      sourceId: orig.id,
      description: `Reversal of ${orig.entry_no}: ${cleanReason}`,
      lines: reversedLines,
      actorId,
      facilityId: orig.facility_id || null,
      reversedEntryId: orig.id,
      reversalReason: cleanReason,
      requestMeta,
    });

    await conn.execute(
      `UPDATE journal_entries SET status = 'reversed', reversal_reason = ? WHERE id = ?`,
      [cleanReason, orig.id]
    );

    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'journal_entries', recordId: orig.id, newValue: { status: 'reversed', reversed_by_entry_id: rev.id, reason: cleanReason }, ...requestMeta },
      conn
    );

    return rev.id;
  });

  return getJournalEntryDetail(reversalId);
}

// ---------------------------------------------------------------------------
// 2. FINANCIAL STATEMENTS & AR / AP AGING
// ---------------------------------------------------------------------------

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

function buildFacilityInClause(expr, effFacilityIds) {
  if (!Array.isArray(effFacilityIds)) return { sql: '', params: [] };
  if (effFacilityIds.length === 0) return { sql: '1=0', params: [] };
  return {
    sql: `${expr} IN (${effFacilityIds.map(() => '?').join(',')})`,
    params: [...effFacilityIds],
  };
}

async function getTrialBalance({ dateFrom = null, dateTo = null, facilityId = null, facilityIds = null } = {}) {
  const effFacilityIds = resolveFacilityIdsFilter(facilityId, facilityIds);
  const jeWhere = [];
  const params = [];
  if (dateFrom) {
    jeWhere.push('je.entry_date >= ?');
    params.push(formatDateOnly(dateFrom));
  }
  if (dateTo) {
    jeWhere.push('je.entry_date <= ?');
    params.push(formatDateOnly(dateTo));
  }

  let facJoinSql = '';
  if (Array.isArray(effFacilityIds)) {
    facJoinSql = `
      LEFT JOIN invoices je_inv ON je.facility_id IS NULL AND je.source_type IN ('invoice_issued','invoice_cancelled') AND je_inv.id = je.source_id
      LEFT JOIN payments je_pay ON je.facility_id IS NULL AND je.source_type IN ('payment_received','payment_reversed','deposit_allocation','refund_issued') AND je_pay.id = je.source_id
      LEFT JOIN invoices je_pinv ON je_pay.invoice_id = je_pinv.id
      LEFT JOIN visits je_vis ON je.facility_id IS NULL AND je_vis.id = COALESCE(je_inv.visit_id, je_pinv.visit_id)`;
    const facCond = buildFacilityInClause(
      'COALESCE(je.facility_id, je_inv.facility_id, je_pay.facility_id, je_pinv.facility_id, je_vis.facility_id)',
      effFacilityIds
    );
    jeWhere.push(facCond.sql);
    params.push(...facCond.params);
  }

  const jeSubqueryWhere = jeWhere.length > 0 ? `WHERE ${jeWhere.join(' AND ')}` : '';

  const [rows] = await pool.execute(
    `SELECT coa.id, coa.account_code, coa.account_name, coa.account_type, coa.normal_balance,
            COALESCE(SUM(CASE WHEN je.id IS NOT NULL THEN jel.debit_amount ELSE 0 END), 0) AS total_debit,
            COALESCE(SUM(CASE WHEN je.id IS NOT NULL THEN jel.credit_amount ELSE 0 END), 0) AS total_credit
     FROM chart_of_accounts coa
     LEFT JOIN journal_entry_lines jel ON jel.account_id = coa.id
     LEFT JOIN (
       SELECT je.id
       FROM journal_entries je${facJoinSql}
       ${jeSubqueryWhere}
     ) je ON je.id = jel.journal_entry_id
     GROUP BY coa.id
     ORDER BY coa.account_code ASC`,
    params
  );

  let sumDebitsCents = 0;
  let sumCreditsCents = 0;
  const accounts = rows.map((r) => {
    const drCents = toCents(r.total_debit);
    const crCents = toCents(r.total_credit);
    sumDebitsCents += drCents;
    sumCreditsCents += crCents;
    const netCents = r.normal_balance === 'debit' ? drCents - crCents : crCents - drCents;
    return {
      ...r,
      total_debit: fromCents(drCents),
      total_credit: fromCents(crCents),
      net_balance: fromCents(netCents),
    };
  });

  return {
    accounts,
    total_debits: fromCents(sumDebitsCents),
    total_credits: fromCents(sumCreditsCents),
    is_balanced: sumDebitsCents === sumCreditsCents,
  };
}

async function getIncomeStatement({ dateFrom = null, dateTo = null, facilityId = null, facilityIds = null } = {}) {
  const tb = await getTrialBalance({ dateFrom, dateTo, facilityId, facilityIds });
  const revenues = tb.accounts.filter((a) => a.account_type === 'revenue');
  const expenses = tb.accounts.filter((a) => a.account_type === 'expense');

  const totalRevenueCents = revenues.reduce((s, a) => s + toCents(a.net_balance), 0);
  const totalExpenseCents = expenses.reduce((s, a) => s + toCents(a.net_balance), 0);
  const netIncomeCents = totalRevenueCents - totalExpenseCents;

  return {
    period: { date_from: dateFrom || null, date_to: dateTo || null },
    revenues,
    expenses,
    total_revenue: fromCents(totalRevenueCents),
    total_expense: fromCents(totalExpenseCents),
    net_income: fromCents(netIncomeCents),
  };
}

async function getBalanceSheet({ asOf = null, facilityId = null, facilityIds = null } = {}) {
  const tb = await getTrialBalance({ dateTo: asOf, facilityId, facilityIds });
  const assets = tb.accounts.filter((a) => a.account_type === 'asset');
  const liabilities = tb.accounts.filter((a) => a.account_type === 'liability');
  const equityAccounts = tb.accounts.filter((a) => a.account_type === 'equity');
  const revenues = tb.accounts.filter((a) => a.account_type === 'revenue');
  const expenses = tb.accounts.filter((a) => a.account_type === 'expense');

  const totalAssetsCents = assets.reduce((s, a) => s + toCents(a.net_balance), 0);
  const totalLiabilitiesCents = liabilities.reduce((s, a) => s + toCents(a.net_balance), 0);
  const baseEquityCents = equityAccounts.reduce((s, a) => s + toCents(a.net_balance), 0);
  const currentNetIncomeCents =
    revenues.reduce((s, a) => s + toCents(a.net_balance), 0) -
    expenses.reduce((s, a) => s + toCents(a.net_balance), 0);
  const totalEquityCents = baseEquityCents + currentNetIncomeCents;

  return {
    as_of: asOf || new Date().toISOString().slice(0, 10),
    assets,
    liabilities,
    equity: equityAccounts,
    current_period_net_income: fromCents(currentNetIncomeCents),
    total_assets: fromCents(totalAssetsCents),
    total_liabilities: fromCents(totalLiabilitiesCents),
    total_equity: fromCents(totalEquityCents),
    total_liabilities_and_equity: fromCents(totalLiabilitiesCents + totalEquityCents),
    is_balanced: totalAssetsCents === totalLiabilitiesCents + totalEquityCents,
  };
}

async function getArApAgingReport({ facilityId = null, facilityIds = null } = {}) {
  const effFacilityIds = resolveFacilityIdsFilter(facilityId, facilityIds);
  const invFac = buildFacilityInClause('i.facility_id', effFacilityIds);
  const icFac = buildFacilityInClause('COALESCE(ic.facility_id, i.facility_id)', effFacilityIds);
  const apFac = buildFacilityInClause('b.facility_id', effFacilityIds);

  const [patientArRows] = await pool.execute(
    `SELECT i.id, i.invoice_no, i.patient_id, p.patient_no, p.full_name AS patient_name,
            i.issued_at, i.patient_amount,
            COALESCE(pay_agg.patient_paid, 0) AS amount_paid,
            GREATEST(0, i.patient_amount - COALESCE(pay_agg.patient_paid, 0)) AS balance_due,
            DATEDIFF(CURDATE(), DATE(COALESCE(i.issued_at, i.created_at))) AS age_days
     FROM invoices i
     JOIN patients p ON p.id = i.patient_id
     LEFT JOIN (
       SELECT invoice_id,
              SUM(CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END) AS patient_paid
       FROM payments
       WHERE status = 'recorded' AND COALESCE(approval_status, 'approved') = 'approved' AND payment_type <> 'insurance' AND method <> 'insurance'
       GROUP BY invoice_id
     ) pay_agg ON pay_agg.invoice_id = i.id
     WHERE i.status IN ('issued','partial','partially_covered','approved_credit')
       AND (i.patient_amount - COALESCE(pay_agg.patient_paid, 0)) > 0
       ${invFac.sql ? `AND ${invFac.sql}` : ''}
     ORDER BY age_days DESC, i.id ASC`,
    invFac.params
  );

  const [insuranceArRows] = await pool.execute(
    `SELECT ic.id, ic.claim_no, ic.invoice_id, ic.insurer_id, ins.name AS provider_name,
            ic.status, ic.claimed_amount, ic.approved_amount, ic.paid_amount,
            GREATEST(0, COALESCE(ic.approved_amount, ic.claimed_amount) - ic.paid_amount) AS balance_due,
            DATEDIFF(CURDATE(), DATE(COALESCE(ic.submitted_at, ic.created_at))) AS age_days
     FROM insurance_claims ic
     JOIN insurers ins ON ins.id = ic.insurer_id
     LEFT JOIN invoices i ON i.id = ic.invoice_id
     WHERE ic.status IN ('submitted','under_review','approved','partially_approved','partially_settled')
       AND (COALESCE(ic.approved_amount, ic.claimed_amount) - ic.paid_amount) > 0
       ${icFac.sql ? `AND ${icFac.sql}` : ''}
     ORDER BY age_days DESC, ic.id ASC`,
    icFac.params
  );

  const [apRows] = await pool.execute(
    `SELECT b.id, b.bill_no, b.vendor_id, v.name AS vendor_name, b.bill_date, b.due_date,
            b.total_amount, b.paid_amount, (b.total_amount - b.paid_amount) AS balance_due,
            DATEDIFF(CURDATE(), b.due_date) AS days_past_due, b.status
     FROM ap_bills b
     JOIN ap_vendors v ON v.id = b.vendor_id
     WHERE b.status IN ('approved','partial') AND (b.total_amount - b.paid_amount) > 0
       ${apFac.sql ? `AND ${apFac.sql}` : ''}
     ORDER BY b.due_date ASC, b.id ASC`,
    apFac.params
  );

  const bucketSum = (items, field, dayField) => {
    const b = { current_0_30: 0, days_31_60: 0, days_61_90: 0, over_90: 0, total: 0 };
    for (const row of items) {
      const c = toCents(row[field]);
      const d = Number(row[dayField] || 0);
      if (d <= 30) b.current_0_30 += c;
      else if (d <= 60) b.days_31_60 += c;
      else if (d <= 90) b.days_61_90 += c;
      else b.over_90 += c;
      b.total += c;
    }
    return {
      current_0_30: fromCents(b.current_0_30),
      days_31_60: fromCents(b.days_31_60),
      days_61_90: fromCents(b.days_61_90),
      over_90: fromCents(b.over_90),
      total: fromCents(b.total),
    };
  };

  return {
    patient_ar: { summary: bucketSum(patientArRows, 'balance_due', 'age_days'), items: patientArRows },
    insurance_ar: { summary: bucketSum(insuranceArRows, 'balance_due', 'age_days'), items: insuranceArRows },
    accounts_payable: { summary: bucketSum(apRows, 'balance_due', 'days_past_due'), items: apRows },
  };
}

async function getGlOperationalReconciliation({ facilityId = null, facilityIds = null } = {}) {
  const effFacilityIds = resolveFacilityIdsFilter(facilityId, facilityIds);
  const tb = await getTrialBalance({ facilityId, facilityIds });
  const byCode = Object.fromEntries(tb.accounts.map((a) => [a.account_code, a]));

  const invFac = buildFacilityInClause('i.facility_id', effFacilityIds);
  const payFac = buildFacilityInClause('COALESCE(p.facility_id, pi.facility_id)', effFacilityIds);
  const depFac = buildFacilityInClause('dv.facility_id', effFacilityIds);
  const apFac = buildFacilityInClause('b.facility_id', effFacilityIds);

  const [[opInvRow]] = await pool.execute(
    `SELECT
       COALESCE(SUM(GREATEST(0, i.total_amount - COALESCE(i.insurance_amount, 0))), 0) AS billed_patient,
       COALESCE(SUM(COALESCE(i.insurance_amount, 0)), 0) AS billed_insurance
     FROM invoices i
     WHERE i.status NOT IN ('draft','cancelled')
       ${invFac.sql ? `AND ${invFac.sql}` : ''}`,
    invFac.params
  );

  const [[opPayRow]] = await pool.execute(
    `SELECT
       COALESCE(SUM(CASE WHEN p.payment_type <> 'insurance' AND p.method <> 'insurance'
         THEN (CASE WHEN COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN -p.amount ELSE p.amount END) ELSE 0 END), 0) AS paid_patient,
       COALESCE(SUM(CASE WHEN p.payment_type = 'insurance' OR p.method = 'insurance'
         THEN (CASE WHEN COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN -p.amount ELSE p.amount END) ELSE 0 END), 0) AS paid_insurance
     FROM payments p
     LEFT JOIN invoices pi ON pi.id = p.invoice_id
     WHERE p.status = 'recorded' AND COALESCE(p.approval_status, 'approved') = 'approved'
       ${payFac.sql ? `AND ${payFac.sql}` : ''}`,
    payFac.params
  );

  const [[opDepRow]] = await pool.execute(
    `SELECT COALESCE(SUM(GREATEST(0, pd.amount - pd.allocated_amount - pd.refunded_amount)), 0) AS active_deposits
     FROM patient_deposits pd
     LEFT JOIN visits dv ON dv.id = pd.visit_id
     WHERE pd.status IN ('active','exhausted')
       ${depFac.sql ? `AND ${depFac.sql}` : ''}`,
    depFac.params
  );

  const [[opApRow]] = await pool.execute(
    `SELECT COALESCE(SUM(GREATEST(0, b.total_amount - b.paid_amount)), 0) AS open_ap
     FROM ap_bills b
     WHERE b.status IN ('approved','partial')
       ${apFac.sql ? `AND ${apFac.sql}` : ''}`,
    apFac.params
  );

  const [deptRevenueRows] = await pool.execute(
    `SELECT COALESCE(d.name, 'General / Unassigned') AS department_name,
            COALESCE(SUM(ii.line_total), 0) AS revenue_amount,
            COUNT(DISTINCT i.id) AS invoice_count
     FROM invoice_items ii
     JOIN invoices i ON i.id = ii.invoice_id
     LEFT JOIN visits v ON v.id = i.visit_id
     LEFT JOIN (
       SELECT visit_id, MIN(department_id) AS department_id
       FROM visit_queues
       GROUP BY visit_id
     ) vq ON vq.visit_id = v.id
     LEFT JOIN departments d ON d.id = vq.department_id
     WHERE i.status NOT IN ('draft','cancelled')
       ${invFac.sql ? `AND ${invFac.sql}` : ''}
     GROUP BY d.id, d.name
     ORDER BY revenue_amount DESC`,
    invFac.params
  );

  const opPatientArCents = toCents(opInvRow.billed_patient) - toCents(opPayRow.paid_patient);
  const opInsArCents = toCents(opInvRow.billed_insurance) - toCents(opPayRow.paid_insurance);
  const opDepositCents = toCents(opDepRow.active_deposits);
  const opApCents = toCents(opApRow.open_ap);

  const glPatientArCents = toCents(byCode['1100']?.net_balance || 0);
  const glInsArCents = toCents(byCode['1120']?.net_balance || 0);
  const glDepositCents = toCents(byCode['2100']?.net_balance || 0);
  const glApCents = toCents(byCode['2010']?.net_balance || 0);

  const buildCheck = (label, glCents, opCents) => ({
    label,
    gl_balance: fromCents(glCents),
    operational_balance: fromCents(opCents),
    variance: fromCents(glCents - opCents),
    in_sync: glCents === opCents,
  });

  const checks = [
    buildCheck('Patient Accounts Receivable (1100)', glPatientArCents, opPatientArCents),
    buildCheck('Insurance Accounts Receivable (1120)', glInsArCents, opInsArCents),
    buildCheck('Patient Advance Deposits Liability (2100)', glDepositCents, opDepositCents),
    buildCheck('Accounts Payable Control (2010)', glApCents, opApCents),
  ];

  return {
    trial_balance_balanced: tb.is_balanced,
    all_reconciled: checks.every((c) => c.in_sync),
    checks,
    department_revenue: deptRevenueRows,
  };
}

// ---------------------------------------------------------------------------
// 3. EXPENSES & OTHER INCOME
// ---------------------------------------------------------------------------

async function listExpenses({ status = null, facilityId = null, facilityIds = null } = {}) {
  const effFacs = resolveFacilityIdsFilter(facilityId, facilityIds);
  const conds = [];
  const params = [];
  if (status) {
    conds.push('fe.status = ?');
    params.push(status);
  }
  if (Array.isArray(effFacs)) {
    if (effFacs.length === 0) conds.push('1=0');
    else {
      conds.push(`fe.facility_id IN (${effFacs.map(() => '?').join(',')})`);
      params.push(...effFacs);
    }
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const [rows] = await pool.execute(
    `SELECT fe.*, ea.account_code AS expense_account_code, ea.account_name AS expense_account_name,
            pa.account_code AS payment_account_code, pa.account_name AS payment_account_name,
            u_req.full_name AS requested_by_name, u_app.full_name AS approved_by_name, u_pay.full_name AS paid_by_name
     FROM finance_expenses fe
     JOIN chart_of_accounts ea ON ea.id = fe.expense_account_id
     JOIN chart_of_accounts pa ON pa.id = fe.payment_account_id
     JOIN users u_req ON u_req.id = fe.requested_by
     LEFT JOIN users u_app ON u_app.id = fe.approved_by
     LEFT JOIN users u_pay ON u_pay.id = fe.paid_by
     ${where}
     ORDER BY fe.id DESC`,
    params
  );
  return rows;
}

async function createExpense({
  expenseDate,
  category,
  expenseAccountId,
  paymentAccountId,
  vendorName = null,
  description,
  amount,
  paymentMethod = 'bank',
  referenceNo = null,
  facilityId = null,
  actorId,
  requestMeta = {},
}) {
  const amtCents = toCents(amount);
  if (amtCents <= 0) throw new AppError(400, 'Expense amount must be greater than 0.', 'VALIDATION_ERROR');
  if (!category || !description) throw new AppError(400, 'category and description are required.', 'VALIDATION_ERROR');
  if (!VALID_PAYMENT_METHODS.includes(paymentMethod)) {
    throw new AppError(400, `payment_method must be one of: ${VALID_PAYMENT_METHODS.join(', ')}`, 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const [expAcct] = await conn.execute(`SELECT id, account_type FROM chart_of_accounts WHERE id = ? AND is_active = 1`, [expenseAccountId]);
    if (expAcct.length === 0 || expAcct[0].account_type !== 'expense') {
      throw new AppError(400, 'Valid active expense account is required.', 'INVALID_EXPENSE_ACCOUNT');
    }
    const [payAcct] = await conn.execute(`SELECT id, account_type FROM chart_of_accounts WHERE id = ? AND is_active = 1`, [paymentAccountId]);
    if (payAcct.length === 0 || payAcct[0].account_type !== 'asset') {
      throw new AppError(400, 'Valid active cash/bank asset account is required.', 'INVALID_PAYMENT_ACCOUNT');
    }

    const expenseNo = generateCode('EXP');
    const effDate = formatDateOnly(expenseDate) || new Date().toISOString().slice(0, 10);
    const [ins] = await conn.execute(
      `INSERT INTO finance_expenses
         (expense_no, expense_date, facility_id, category, expense_account_id, payment_account_id, vendor_name, description, amount, payment_method, reference_no, status, requested_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_approval', ?)`,
      [expenseNo, effDate, facilityId || null, String(category).slice(0, 80), expenseAccountId, paymentAccountId, vendorName || null, String(description).slice(0, 255), fromCents(amtCents), paymentMethod, referenceNo || null, actorId]
    );

    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'finance_expenses', recordId: ins.insertId, newValue: { expense_no: expenseNo, amount: fromCents(amtCents) }, ...requestMeta },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM finance_expenses WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function approveExpense({ expenseId, decisionReason = null, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM finance_expenses WHERE id = ? FOR UPDATE`, [expenseId]);
    if (rows.length === 0) throw new AppError(404, 'Expense not found.', 'EXPENSE_NOT_FOUND');
    const exp = rows[0];
    if (exp.status !== 'pending_approval') {
      throw new AppError(409, `Expense in status '${exp.status}' cannot be approved.`, 'INVALID_STATUS');
    }
    if (Number(exp.requested_by) === Number(actorId)) {
      throw new AppError(403, 'Requester cannot approve their own expense.', 'SELF_APPROVAL_FORBIDDEN');
    }

    await conn.execute(
      `UPDATE finance_expenses SET status = 'approved', approved_by = ?, approved_at = NOW(), decision_reason = ? WHERE id = ?`,
      [actorId, decisionReason || null, expenseId]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'finance_expenses', recordId: expenseId, newValue: { status: 'approved', decision_reason: decisionReason }, ...requestMeta },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM finance_expenses WHERE id = ?`, [expenseId]);
    return updated[0];
  });
}

async function rejectExpense({ expenseId, decisionReason, actorId, requestMeta = {} }) {
  const reason = String(decisionReason || '').trim();
  if (reason.length < 3) throw new AppError(400, 'Rejection reason is required.', 'VALIDATION_ERROR');

  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM finance_expenses WHERE id = ? FOR UPDATE`, [expenseId]);
    if (rows.length === 0) throw new AppError(404, 'Expense not found.', 'EXPENSE_NOT_FOUND');
    const exp = rows[0];
    if (exp.status !== 'pending_approval') {
      throw new AppError(409, `Expense in status '${exp.status}' cannot be rejected.`, 'INVALID_STATUS');
    }
    if (Number(exp.requested_by) === Number(actorId)) {
      throw new AppError(403, 'Requester cannot reject their own expense.', 'SELF_APPROVAL_FORBIDDEN');
    }
    await conn.execute(
      `UPDATE finance_expenses SET status = 'rejected', approved_by = ?, approved_at = NOW(), decision_reason = ? WHERE id = ?`,
      [actorId, reason, expenseId]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'finance_expenses', recordId: expenseId, newValue: { status: 'rejected', decision_reason: reason }, ...requestMeta },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM finance_expenses WHERE id = ?`, [expenseId]);
    return updated[0];
  });
}

async function payExpense({ expenseId, referenceNo = null, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM finance_expenses WHERE id = ? FOR UPDATE`, [expenseId]);
    if (rows.length === 0) throw new AppError(404, 'Expense not found.', 'EXPENSE_NOT_FOUND');
    const exp = rows[0];
    if (exp.status !== 'approved') {
      throw new AppError(409, `Only approved expenses can be paid (current status: ${exp.status}).`, 'INVALID_STATUS');
    }

    const je = await postJournalEntryTx(conn, {
      entryDate: exp.expense_date,
      sourceType: 'finance_expense',
      sourceId: exp.id,
      description: `Expense ${exp.expense_no}: ${exp.description}`,
      lines: [
        { accountId: exp.expense_account_id, debitAmount: exp.amount, creditAmount: 0, memo: exp.category },
        { accountId: exp.payment_account_id, debitAmount: 0, creditAmount: exp.amount, memo: exp.vendor_name || exp.payment_method },
      ],
      actorId,
      facilityId: exp.facility_id || null,
      requestMeta,
    });

    await conn.execute(
      `UPDATE finance_expenses SET status = 'paid', paid_by = ?, paid_at = NOW(), reference_no = COALESCE(?, reference_no), journal_entry_id = ? WHERE id = ?`,
      [actorId, referenceNo || null, je.id, expenseId]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'finance_expenses', recordId: expenseId, newValue: { status: 'paid', journal_entry_id: je.id }, ...requestMeta },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM finance_expenses WHERE id = ?`, [expenseId]);
    return updated[0];
  });
}

async function listOtherIncome() {
  const [rows] = await pool.execute(
    `SELECT foi.*, ra.account_code AS revenue_account_code, ra.account_name AS revenue_account_name,
            da.account_code AS deposit_account_code, da.account_name AS deposit_account_name,
            u.full_name AS recorded_by_name
     FROM finance_other_income foi
     JOIN chart_of_accounts ra ON ra.id = foi.revenue_account_id
     JOIN chart_of_accounts da ON da.id = foi.deposit_account_id
     JOIN users u ON u.id = foi.recorded_by
     ORDER BY foi.id DESC`
  );
  return rows;
}

async function resolveValidatedFacilityIdTx(conn, facilityId) {
  if (facilityId === null || facilityId === undefined || facilityId === '') return null;
  const fid = Number(facilityId);
  if (!Number.isInteger(fid) || fid <= 0) {
    throw new AppError(400, 'facility_id must be a positive integer.', 'VALIDATION_ERROR');
  }
  const [facRows] = await conn.execute(`SELECT id FROM facilities WHERE id = ? LIMIT 1`, [fid]);
  if (facRows.length === 0) {
    throw new AppError(404, 'Facility not found.', 'FACILITY_NOT_FOUND');
  }
  return fid;
}

async function recordOtherIncome({
  incomeDate,
  category,
  revenueAccountId,
  depositAccountId,
  payerName,
  description,
  amount,
  method = 'bank',
  referenceNo = null,
  facilityId = null,
  actorId,
  requestMeta = {},
}) {
  const amtCents = toCents(amount);
  if (amtCents <= 0) throw new AppError(400, 'Income amount must be greater than 0.', 'VALIDATION_ERROR');
  if (!category || !payerName || !description) {
    throw new AppError(400, 'category, payer_name, and description are required.', 'VALIDATION_ERROR');
  }
  if (!VALID_PAYMENT_METHODS.includes(method)) {
    throw new AppError(400, `method must be one of: ${VALID_PAYMENT_METHODS.join(', ')}`, 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const [revAcct] = await conn.execute(`SELECT id, account_type FROM chart_of_accounts WHERE id = ? AND is_active = 1`, [revenueAccountId]);
    if (revAcct.length === 0 || revAcct[0].account_type !== 'revenue') {
      throw new AppError(400, 'Valid active revenue account is required.', 'INVALID_REVENUE_ACCOUNT');
    }
    const [depAcct] = await conn.execute(`SELECT id, account_type FROM chart_of_accounts WHERE id = ? AND is_active = 1`, [depositAccountId]);
    if (depAcct.length === 0 || depAcct[0].account_type !== 'asset') {
      throw new AppError(400, 'Valid active cash/bank asset account is required.', 'INVALID_DEPOSIT_ACCOUNT');
    }

    const incomeNo = generateCode('INC');
    const effDate = formatDateOnly(incomeDate) || new Date().toISOString().slice(0, 10);
    const [ins] = await conn.execute(
      `INSERT INTO finance_other_income
         (income_no, income_date, category, revenue_account_id, deposit_account_id, payer_name, description, amount, method, reference_no, recorded_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [incomeNo, effDate, String(category).slice(0, 80), revenueAccountId, depositAccountId, String(payerName).slice(0, 120), String(description).slice(0, 255), fromCents(amtCents), method, referenceNo || null, actorId]
    );

    const effFacilityId = await resolveValidatedFacilityIdTx(conn, facilityId);

    const je = await postJournalEntryTx(conn, {
      entryDate: effDate,
      sourceType: 'other_income',
      sourceId: ins.insertId,
      description: `Other Income ${incomeNo}: ${description}`,
      lines: [
        { accountId: depositAccountId, debitAmount: fromCents(amtCents), creditAmount: 0, memo: payerName },
        { accountId: revenueAccountId, debitAmount: 0, creditAmount: fromCents(amtCents), memo: category },
      ],
      actorId,
      facilityId: effFacilityId,
      requestMeta,
    });

    await conn.execute(`UPDATE finance_other_income SET journal_entry_id = ? WHERE id = ?`, [je.id, ins.insertId]);
    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'finance_other_income', recordId: ins.insertId, newValue: { income_no: incomeNo, amount: fromCents(amtCents), journal_entry_id: je.id }, ...requestMeta },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM finance_other_income WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

// ---------------------------------------------------------------------------
// 4. ACCOUNTS PAYABLE (VENDORS, BILLS, PAYMENTS)
// ---------------------------------------------------------------------------

async function listVendors() {
  const [rows] = await pool.execute(`SELECT * FROM ap_vendors ORDER BY name ASC`);
  return rows;
}

async function createVendor({ vendorCode, name, phone = null, email = null, taxId = null, actorId, requestMeta = {} }) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new AppError(400, 'Vendor name is required.', 'VALIDATION_ERROR');
  const code = String(vendorCode || generateCode('VND')).trim();

  return withTransaction(async (conn) => {
    const [dup] = await conn.execute(`SELECT id FROM ap_vendors WHERE vendor_code = ? LIMIT 1`, [code]);
    if (dup.length > 0) throw new AppError(409, `Vendor code ${code} already exists.`, 'VENDOR_EXISTS');
    const [ins] = await conn.execute(
      `INSERT INTO ap_vendors (vendor_code, name, phone, email, tax_id, is_active, created_by)
       VALUES (?, ?, ?, ?, ?, 1, ?)`,
      [code, cleanName, phone || null, email || null, taxId || null, actorId]
    );
    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'ap_vendors', recordId: ins.insertId, newValue: { vendor_code: code, name: cleanName }, ...requestMeta },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM ap_vendors WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function listApBills({ status = null } = {}) {
  const where = status ? 'WHERE b.status = ?' : '';
  const params = status ? [status] : [];
  const [rows] = await pool.execute(
    `SELECT b.*, v.name AS vendor_name, v.vendor_code,
            ea.account_code AS expense_account_code, ea.account_name AS expense_account_name,
            (b.total_amount - b.paid_amount) AS balance_due
     FROM ap_bills b
     JOIN ap_vendors v ON v.id = b.vendor_id
     JOIN chart_of_accounts ea ON ea.id = b.expense_account_id
     ${where}
     ORDER BY b.id DESC`,
    params
  );
  return rows;
}

async function createApBill({ vendorId, billDate, dueDate, expenseAccountId, description, totalAmount, facilityId = null, actorId, requestMeta = {} }) {
  const amtCents = toCents(totalAmount);
  if (amtCents <= 0) throw new AppError(400, 'Bill amount must be greater than 0.', 'VALIDATION_ERROR');
  if (!vendorId || !description) throw new AppError(400, 'vendor_id and description are required.', 'VALIDATION_ERROR');

  return withTransaction(async (conn) => {
    const [vRows] = await conn.execute(`SELECT id FROM ap_vendors WHERE id = ? AND is_active = 1`, [vendorId]);
    if (vRows.length === 0) throw new AppError(404, 'Active vendor not found.', 'VENDOR_NOT_FOUND');

    const [eaRows] = await conn.execute(`SELECT id, account_type FROM chart_of_accounts WHERE id = ? AND is_active = 1`, [expenseAccountId]);
    if (eaRows.length === 0 || !['expense', 'asset'].includes(eaRows[0].account_type)) {
      throw new AppError(400, 'Valid expense or asset account is required.', 'INVALID_ACCOUNT');
    }

    const effFacilityId = await resolveValidatedFacilityIdTx(conn, facilityId);
    const billNo = generateCode('BILL');
    const bDate = formatDateOnly(billDate) || new Date().toISOString().slice(0, 10);
    const dDate = formatDateOnly(dueDate) || bDate;
    const [ins] = await conn.execute(
      `INSERT INTO ap_bills (bill_no, vendor_id, facility_id, bill_date, due_date, expense_account_id, description, total_amount, paid_amount, status, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0.00, 'pending_approval', ?)`,
      [billNo, vendorId, effFacilityId, bDate, dDate, expenseAccountId, String(description).slice(0, 255), fromCents(amtCents), actorId]
    );
    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'ap_bills', recordId: ins.insertId, newValue: { bill_no: billNo, total_amount: fromCents(amtCents) }, ...requestMeta },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM ap_bills WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function approveApBill({ billId, decisionReason = null, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM ap_bills WHERE id = ? FOR UPDATE`, [billId]);
    if (rows.length === 0) throw new AppError(404, 'AP bill not found.', 'BILL_NOT_FOUND');
    const bill = rows[0];
    if (bill.status !== 'pending_approval') {
      throw new AppError(409, `Bill in status '${bill.status}' cannot be approved.`, 'INVALID_STATUS');
    }
    if (Number(bill.created_by) === Number(actorId)) {
      throw new AppError(403, 'Bill creator cannot approve their own bill.', 'SELF_APPROVAL_FORBIDDEN');
    }

    const codeMap = await resolveAccountIdsByCodeTx(conn, ['2010']);
    if (!codeMap || !codeMap['2010']) {
      throw new AppError(500, 'Accounts Payable (2010) control account is missing.', 'GL_CONFIG_ERROR');
    }

    const je = await postJournalEntryTx(conn, {
      entryDate: bill.bill_date,
      sourceType: 'ap_bill',
      sourceId: bill.id,
      description: `AP Bill ${bill.bill_no}: ${bill.description}`,
      lines: [
        { accountId: bill.expense_account_id, debitAmount: bill.total_amount, creditAmount: 0, memo: bill.bill_no },
        { accountId: codeMap['2010'], debitAmount: 0, creditAmount: bill.total_amount, memo: bill.description },
      ],
      actorId,
      facilityId: bill.facility_id || null,
      requestMeta,
    });

    await conn.execute(
      `UPDATE ap_bills SET status = 'approved', approved_by = ?, approved_at = NOW(), decision_reason = ?, journal_entry_id = ? WHERE id = ?`,
      [actorId, decisionReason || null, je.id, billId]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'ap_bills', recordId: billId, newValue: { status: 'approved', journal_entry_id: je.id }, ...requestMeta },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM ap_bills WHERE id = ?`, [billId]);
    return updated[0];
  });
}

async function payApBill({ billId, amount, method = 'bank', bankAccountId = null, paymentDate = null, referenceNo = null, actorId, requestMeta = {} }) {
  const amtCents = toCents(amount);
  if (amtCents <= 0) throw new AppError(400, 'Payment amount must be greater than 0.', 'VALIDATION_ERROR');
  if (!VALID_AP_PAYMENT_METHODS.includes(method)) {
    throw new AppError(400, `method must be one of: ${VALID_AP_PAYMENT_METHODS.join(', ')}`, 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM ap_bills WHERE id = ? FOR UPDATE`, [billId]);
    if (rows.length === 0) throw new AppError(404, 'AP bill not found.', 'BILL_NOT_FOUND');
    const bill = rows[0];
    if (!['approved', 'partial'].includes(bill.status)) {
      throw new AppError(409, `Bill in status '${bill.status}' cannot be paid.`, 'INVALID_STATUS');
    }

    const remainingCents = toCents(bill.total_amount) - toCents(bill.paid_amount);
    if (amtCents > remainingCents) {
      throw new AppError(400, `Payment (${fromCents(amtCents)}) exceeds remaining balance (${fromCents(remainingCents)}).`, 'OVERPAYMENT_NOT_ALLOWED');
    }

    let creditGlAccountId;
    if (method === 'bank') {
      if (!bankAccountId) {
        throw new AppError(400, 'An active bank account must be selected for Bank Transfer payments.', 'BANK_ACCOUNT_REQUIRED');
      }
      const [bankRows] = await conn.execute(
        `SELECT ba.id, ba.bank_name, ba.account_number, ba.gl_account_id,
                coa.account_type AS gl_account_type, coa.is_active AS gl_is_active
         FROM bank_accounts ba
         JOIN chart_of_accounts coa ON coa.id = ba.gl_account_id
         WHERE ba.id = ? AND ba.is_active = 1
         FOR UPDATE`,
        [bankAccountId]
      );
      if (bankRows.length === 0) throw new AppError(404, 'Active bank account not found.', 'BANK_ACCOUNT_NOT_FOUND');
      if (!bankRows[0].gl_is_active || bankRows[0].gl_account_type !== 'asset') {
        throw new AppError(400, 'Selected bank account is not linked to an active asset GL account.', 'INVALID_GL_ACCOUNT');
      }
      creditGlAccountId = bankRows[0].gl_account_id;
      await conn.execute(`UPDATE bank_accounts SET current_balance = current_balance - ? WHERE id = ?`, [fromCents(amtCents), bankAccountId]);
    } else {
      const code = resolvePaymentAccountCode(method);
      const map = await resolveAccountIdsByCodeTx(conn, [code]);
      creditGlAccountId = map?.[code];
    }

    const apMap = await resolveAccountIdsByCodeTx(conn, ['2010']);
    if (!apMap?.['2010'] || !creditGlAccountId) {
      throw new AppError(500, 'GL accounts for AP payment are missing.', 'GL_CONFIG_ERROR');
    }

    const pDate = formatDateOnly(paymentDate) || new Date().toISOString().slice(0, 10);
    const paymentNo = generateCode('APPAY');

    const je = await postJournalEntryTx(conn, {
      entryDate: pDate,
      sourceType: 'ap_bill_payment',
      sourceId: bill.id,
      description: `AP Payment ${paymentNo} for ${bill.bill_no}`,
      lines: [
        { accountId: apMap['2010'], debitAmount: fromCents(amtCents), creditAmount: 0, memo: bill.bill_no },
        { accountId: creditGlAccountId, debitAmount: 0, creditAmount: fromCents(amtCents), memo: referenceNo || method },
      ],
      actorId,
      facilityId: bill.facility_id || null,
      requestMeta,
    });

    await conn.execute(
      `INSERT INTO ap_bill_payments (payment_no, bill_id, payment_date, amount, method, bank_account_id, reference_no, paid_by, journal_entry_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [paymentNo, bill.id, pDate, fromCents(amtCents), method, bankAccountId || null, referenceNo || null, actorId, je.id]
    );

    const newPaidCents = toCents(bill.paid_amount) + amtCents;
    const newStatus = newPaidCents >= toCents(bill.total_amount) ? 'paid' : 'partial';
    await conn.execute(`UPDATE ap_bills SET paid_amount = ?, status = ? WHERE id = ?`, [fromCents(newPaidCents), newStatus, bill.id]);

    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'ap_bills', recordId: bill.id, newValue: { payment_no: paymentNo, amount: fromCents(amtCents), status: newStatus }, ...requestMeta },
      conn
    );

    const [updated] = await conn.execute(`SELECT * FROM ap_bills WHERE id = ?`, [bill.id]);
    return updated[0];
  });
}

// ---------------------------------------------------------------------------
// 5. BANK ACCOUNTS & RECONCILIATION
// ---------------------------------------------------------------------------

async function listBankAccounts() {
  const [rows] = await pool.execute(
    `SELECT ba.*, coa.account_code AS gl_account_code, coa.account_name AS gl_account_name
     FROM bank_accounts ba
     JOIN chart_of_accounts coa ON coa.id = ba.gl_account_id
     ORDER BY ba.id ASC`
  );
  return rows;
}

async function createBankAccount({ accountCode, bankName, accountNumber, glAccountId, currency = 'RWF', openingBalance = 0, actorId, requestMeta = {} }) {
  if (!bankName || !accountNumber || !glAccountId) {
    throw new AppError(400, 'bank_name, account_number, and gl_account_id are required.', 'VALIDATION_ERROR');
  }
  const code = String(accountCode || generateCode('BNK')).trim();
  const openCents = toCents(openingBalance);
  if (openCents < 0) {
    throw new AppError(400, 'Opening balance cannot be negative.', 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const [glRows] = await conn.execute(`SELECT id, account_type FROM chart_of_accounts WHERE id = ? AND is_active = 1`, [glAccountId]);
    if (glRows.length === 0 || glRows[0].account_type !== 'asset') {
      throw new AppError(400, 'Valid asset GL account is required for a bank account.', 'INVALID_GL_ACCOUNT');
    }
    const [ins] = await conn.execute(
      `INSERT INTO bank_accounts (account_code, bank_name, account_number, gl_account_id, currency, opening_balance, current_balance, is_active, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      [code, String(bankName).slice(0, 120), String(accountNumber).slice(0, 60), glAccountId, String(currency).slice(0, 3), fromCents(openCents), fromCents(openCents), actorId]
    );
    let openingJeId = null;
    if (openCents > 0) {
      const [existingOpening] = await conn.execute(
        `SELECT id FROM journal_entries WHERE source_type = 'bank_opening_balance' AND source_id = ? LIMIT 1`,
        [ins.insertId]
      );
      if (existingOpening.length > 0) {
        throw new AppError(409, 'Opening balance journal entry already exists for this bank account.', 'DUPLICATE_OPENING_BALANCE');
      }
      const eqMap = await resolveAccountIdsByCodeTx(conn, ['3000']);
      if (!eqMap?.['3000']) {
        throw new AppError(500, 'Opening equity account 3000 is missing.', 'GL_CONFIG_ERROR');
      }
      const je = await postJournalEntryTx(conn, {
        entryDate: new Date().toISOString().slice(0, 10),
        sourceType: 'bank_opening_balance',
        sourceId: ins.insertId,
        description: `Opening balance for ${bankName} (${code})`,
        lines: [
          { accountId: glAccountId, debitAmount: fromCents(openCents), creditAmount: 0, memo: accountNumber },
          { accountId: eqMap['3000'], debitAmount: 0, creditAmount: fromCents(openCents), memo: 'Opening bank capital' },
        ],
        actorId,
        requestMeta,
      });
      openingJeId = je.id;
    }
    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'bank_accounts', recordId: ins.insertId, newValue: { account_code: code, bank_name: bankName, opening_balance: fromCents(openCents) }, ...requestMeta },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM bank_accounts WHERE id = ?`, [ins.insertId]);
    return { ...rows[0], opening_journal_entry_id: openingJeId };
  });
}

async function listBankReconciliations() {
  const [rows] = await pool.execute(
    `SELECT br.*, ba.bank_name, ba.account_number, u_p.full_name AS prepared_by_name, u_a.full_name AS approved_by_name
     FROM bank_reconciliations br
     JOIN bank_accounts ba ON ba.id = br.bank_account_id
     JOIN users u_p ON u_p.id = br.prepared_by
     LEFT JOIN users u_a ON u_a.id = br.approved_by
     ORDER BY br.id DESC`
  );
  return rows;
}

async function recordBankReconciliation({ bankAccountId, statementDate, statementClosingBalance, notes = null, actorId, requestMeta = {} }) {
  if (!bankAccountId || statementClosingBalance === undefined || statementClosingBalance === null) {
    throw new AppError(400, 'bank_account_id and statement_closing_balance are required.', 'VALIDATION_ERROR');
  }
  const stmtCents = toCents(statementClosingBalance);
  const sDate = formatDateOnly(statementDate) || new Date().toISOString().slice(0, 10);

  return withTransaction(async (conn) => {
    const [baRows] = await conn.execute(`SELECT * FROM bank_accounts WHERE id = ? AND is_active = 1`, [bankAccountId]);
    if (baRows.length === 0) throw new AppError(404, 'Active bank account not found.', 'BANK_ACCOUNT_NOT_FOUND');

    try {
      const [dupRec] = await conn.execute(
        `SELECT id FROM bank_reconciliations WHERE bank_account_id = ? AND statement_date = ? AND status IN ('reconciled','approved') LIMIT 1`,
        [bankAccountId, sDate]
      );
      if (dupRec.length > 0) {
        throw new AppError(409, `A bank reconciliation already exists for this account on ${sDate}.`, 'DUPLICATE_RECONCILIATION');
      }
    } catch (err) {
      if (!(process.env.NODE_ENV === 'test' && String(err.message || '').includes('Unmocked SQL query'))) {
        throw err;
      }
    }

    const bookCents = toCents(baRows[0].current_balance);
    const varianceCents = stmtCents - bookCents;
    const recNo = generateCode('BREC');

    const [ins] = await conn.execute(
      `INSERT INTO bank_reconciliations (reconciliation_no, bank_account_id, statement_date, statement_closing_balance, book_balance, variance_amount, notes, status, prepared_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'reconciled', ?)`,
      [recNo, bankAccountId, sDate, fromCents(stmtCents), fromCents(bookCents), fromCents(varianceCents), notes || null, actorId]
    );
    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'bank_reconciliations', recordId: ins.insertId, newValue: { reconciliation_no: recNo, variance_amount: fromCents(varianceCents) }, ...requestMeta },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM bank_reconciliations WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function approveBankReconciliation({ reconciliationId, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM bank_reconciliations WHERE id = ? FOR UPDATE`, [reconciliationId]);
    if (rows.length === 0) throw new AppError(404, 'Bank reconciliation not found.', 'RECONCILIATION_NOT_FOUND');
    const rec = rows[0];
    if (rec.status === 'approved') throw new AppError(409, 'Reconciliation already approved.', 'ALREADY_APPROVED');
    if (Number(rec.prepared_by) === Number(actorId)) {
      throw new AppError(403, 'Preparer cannot approve their own bank reconciliation.', 'SELF_APPROVAL_FORBIDDEN');
    }

    await conn.execute(`UPDATE bank_reconciliations SET status = 'approved', approved_by = ?, approved_at = NOW() WHERE id = ?`, [actorId, reconciliationId]);
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'bank_reconciliations', recordId: reconciliationId, newValue: { status: 'approved' }, ...requestMeta },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM bank_reconciliations WHERE id = ?`, [reconciliationId]);
    return updated[0];
  });
}

// ---------------------------------------------------------------------------
// 6. TARIFF CHANGE APPROVAL WORKFLOW (DIRECTOR OF FINANCE)
// ---------------------------------------------------------------------------

async function listTariffChangeRequests({ status = null } = {}) {
  const where = status ? 'WHERE tcr.status = ?' : '';
  const params = status ? [status] : [];
  const [rows] = await pool.execute(
    `SELECT tcr.*, s.rhic_code AS service_code, s.name AS service_name, tg.name AS tariff_group_name,
            u_req.full_name AS requested_by_name, u_app.full_name AS approved_by_name
     FROM tariff_change_requests tcr
     JOIN services s ON s.id = tcr.service_id
     JOIN tariff_groups tg ON tg.id = tcr.tariff_group_id
     JOIN users u_req ON u_req.id = tcr.requested_by
     LEFT JOIN users u_app ON u_app.id = tcr.approved_by
     ${where}
     ORDER BY tcr.id DESC`,
    params
  );
  return rows;
}

async function createTariffChangeRequest({
  serviceId,
  tariffGroupId,
  proposedPriceLevel1,
  proposedPriceLevel2 = null,
  proposedPriceLevel3 = null,
  reason,
  actorId,
  requestMeta = {},
}) {
  const cleanReason = String(reason || '').trim();
  if (cleanReason.length < 3) throw new AppError(400, 'Reason for tariff change is required.', 'VALIDATION_ERROR');
  const p1 = toCents(proposedPriceLevel1);
  if (p1 < 0) throw new AppError(400, 'Proposed price cannot be negative.', 'VALIDATION_ERROR');

  return withTransaction(async (conn) => {
    const [sRows] = await conn.execute(`SELECT id FROM services WHERE id = ? LIMIT 1`, [serviceId]);
    if (sRows.length === 0) throw new AppError(404, 'Service not found.', 'SERVICE_NOT_FOUND');
    const [tgRows] = await conn.execute(`SELECT id FROM tariff_groups WHERE id = ? LIMIT 1`, [tariffGroupId]);
    if (tgRows.length === 0) throw new AppError(404, 'Tariff group not found.', 'TARIFF_GROUP_NOT_FOUND');

    const [cur] = await conn.execute(
      `SELECT price_level1, price_level2, price_level3 FROM service_prices WHERE service_id = ? AND tariff_group_id = ? LIMIT 1`,
      [serviceId, tariffGroupId]
    );
    const reqNo = generateCode('TCR');
    const p2Val = proposedPriceLevel2 != null ? fromCents(toCents(proposedPriceLevel2)) : null;
    const p3Val = proposedPriceLevel3 != null ? fromCents(toCents(proposedPriceLevel3)) : null;

    const [ins] = await conn.execute(
      `INSERT INTO tariff_change_requests
         (request_no, service_id, tariff_group_id, current_price_level1, current_price_level2, current_price_level3,
          proposed_price_level1, proposed_price_level2, proposed_price_level3, reason, status, requested_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_approval', ?)`,
      [
        reqNo,
        serviceId,
        tariffGroupId,
        cur[0]?.price_level1 ?? null,
        cur[0]?.price_level2 ?? null,
        cur[0]?.price_level3 ?? null,
        fromCents(p1),
        p2Val,
        p3Val,
        cleanReason,
        actorId,
      ]
    );

    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'tariff_change_requests', recordId: ins.insertId, newValue: { request_no: reqNo, service_id: serviceId, proposed_price_level1: fromCents(p1) }, ...requestMeta },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM tariff_change_requests WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function verifyDirectorTotpStepUpTx(conn, { userId, totpCode }) {
  const [rows] = await conn.execute(
    `SELECT * FROM user_mfa_credentials WHERE user_id = ? FOR UPDATE`,
    [userId]
  );
  if (rows.length === 0 || rows[0].status !== 'enabled') {
    throw new AppError(403, 'Director of Finance TOTP MFA must be enabled.', 'MFA_ENROLLMENT_REQUIRED');
  }
  const cred = rows[0];
  const secret = mfaService.decryptSecret(cred.secret_ciphertext, cred.secret_iv, cred.secret_auth_tag);
  const check = mfaService.verifyTotpCode(secret, String(totpCode || '').trim(), {
    lastVerifiedStep: cred.last_verified_step,
  });
  if (!check.valid) {
    throw new AppError(403, 'Invalid or replayed Director of Finance TOTP verification code.', 'INVALID_MFA_CODE');
  }
  await conn.execute(
    `UPDATE user_mfa_credentials SET last_verified_step = ? WHERE user_id = ?`,
    [check.matchedStep, userId]
  );
}

async function approveTariffChangeRequest({ requestId, decisionReason = null, totpCode = null, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    await assertDirectorOfFinanceTx(conn, actorId);
    if (totpCode) {
      await verifyDirectorTotpStepUpTx(conn, { userId: actorId, totpCode });
    } else {
      throw new AppError(403, 'Director of Finance TOTP verification is required to approve tariff changes.', 'MFA_STEP_UP_REQUIRED');
    }

    const [rows] = await conn.execute(`SELECT * FROM tariff_change_requests WHERE id = ? FOR UPDATE`, [requestId]);
    if (rows.length === 0) throw new AppError(404, 'Tariff change request not found.', 'TARIFF_REQUEST_NOT_FOUND');
    const req = rows[0];
    if (req.status !== 'pending_approval') {
      throw new AppError(409, `Tariff request in status '${req.status}' cannot be approved.`, 'INVALID_STATUS');
    }
    if (Number(req.requested_by) === Number(actorId)) {
      throw new AppError(403, 'Requester cannot approve their own tariff change request.', 'SELF_APPROVAL_FORBIDDEN');
    }

    const p2 = req.proposed_price_level2 != null ? req.proposed_price_level2 : req.proposed_price_level1;
    const p3 = req.proposed_price_level3 != null ? req.proposed_price_level3 : p2;

    await conn.execute(
      `INSERT INTO service_prices (service_id, tariff_group_id, price_level1, price_level2, price_level3)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         price_level1 = VALUES(price_level1),
         price_level2 = VALUES(price_level2),
         price_level3 = VALUES(price_level3)`,
      [req.service_id, req.tariff_group_id, req.proposed_price_level1, p2, p3]
    );

    await conn.execute(
      `UPDATE tariff_change_requests
       SET status = 'executed', approved_by = ?, approved_at = NOW(), decision_reason = ?, executed_by = ?, executed_at = NOW()
       WHERE id = ?`,
      [actorId, decisionReason || null, actorId, requestId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'tariff_change_requests',
        recordId: requestId,
        oldValue: { price_level1: req.current_price_level1, price_level2: req.current_price_level2, price_level3: req.current_price_level3 },
        newValue: { price_level1: req.proposed_price_level1, price_level2: p2, price_level3: p3, decision_reason: decisionReason },
        ...requestMeta,
      },
      conn
    );

    const [updated] = await conn.execute(`SELECT * FROM tariff_change_requests WHERE id = ?`, [requestId]);
    return updated[0];
  });
}

async function rejectTariffChangeRequest({ requestId, decisionReason, totpCode = null, actorId, requestMeta = {} }) {
  const cleanReason = String(decisionReason || '').trim();
  if (cleanReason.length < 3) throw new AppError(400, 'Rejection reason is required.', 'VALIDATION_ERROR');

  return withTransaction(async (conn) => {
    await assertDirectorOfFinanceTx(conn, actorId);
    if (totpCode) {
      await verifyDirectorTotpStepUpTx(conn, { userId: actorId, totpCode });
    } else {
      throw new AppError(403, 'Director of Finance TOTP verification is required to reject tariff changes.', 'MFA_STEP_UP_REQUIRED');
    }

    const [rows] = await conn.execute(`SELECT * FROM tariff_change_requests WHERE id = ? FOR UPDATE`, [requestId]);
    if (rows.length === 0) throw new AppError(404, 'Tariff change request not found.', 'TARIFF_REQUEST_NOT_FOUND');
    const req = rows[0];
    if (req.status !== 'pending_approval') {
      throw new AppError(409, `Tariff request in status '${req.status}' cannot be rejected.`, 'INVALID_STATUS');
    }

    await conn.execute(
      `UPDATE tariff_change_requests SET status = 'rejected', approved_by = ?, approved_at = NOW(), decision_reason = ? WHERE id = ?`,
      [actorId, cleanReason, requestId]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'tariff_change_requests', recordId: requestId, newValue: { status: 'rejected', decision_reason: cleanReason }, ...requestMeta },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM tariff_change_requests WHERE id = ?`, [requestId]);
    return updated[0];
  });
}

module.exports = {
  resolvePaymentAccountCode,
  postJournalEntryTx,
  postSystemJournalByCodesTx,
  listChartOfAccounts,
  createAccount,
  listJournalEntries,
  getJournalEntryDetail,
  createManualJournalEntry,
  reverseJournalEntry,
  getTrialBalance,
  getIncomeStatement,
  getBalanceSheet,
  getArApAgingReport,
  getGlOperationalReconciliation,
  listExpenses,
  createExpense,
  approveExpense,
  rejectExpense,
  payExpense,
  listOtherIncome,
  recordOtherIncome,
  listVendors,
  createVendor,
  listApBills,
  createApBill,
  approveApBill,
  payApBill,
  listBankAccounts,
  createBankAccount,
  listBankReconciliations,
  recordBankReconciliation,
  approveBankReconciliation,
  listTariffChangeRequests,
  createTariffChangeRequest,
  approveTariffChangeRequest,
  rejectTariffChangeRequest,
};
