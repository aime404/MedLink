const { pool } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { toCents, fromCents } = require('../utils/money');
const accountingService = require('./accounting.service');
const paymentGateService = require('./paymentGate.service');

function normalizeDateRange(from, to) {
  const cleanFrom = from && /^\d{4}-\d{2}-\d{2}$/.test(String(from).trim()) ? String(from).trim() : null;
  const cleanTo = to && /^\d{4}-\d{2}-\d{2}$/.test(String(to).trim()) ? String(to).trim() : null;
  if (cleanFrom && cleanTo && cleanFrom > cleanTo) {
    throw new AppError(400, '"from" date cannot be after "to" date.', 'VALIDATION_ERROR');
  }
  return { from: cleanFrom, to: cleanTo };
}

function buildDateAndFacilityFilter(alias, dateCol, { from, to, facilityId = null, joinInvAlias = null } = {}) {
  const conds = [];
  const params = [];
  if (from) {
    conds.push(`DATE(${alias}.${dateCol}) >= ?`);
    params.push(from);
  }
  if (to) {
    conds.push(`DATE(${alias}.${dateCol}) <= ?`);
    params.push(to);
  }
  if (facilityId) {
    const facAlias = joinInvAlias || alias;
    conds.push(`${facAlias}.facility_id = ?`);
    params.push(Number(facilityId));
  }
  return {
    sql: conds.length ? ` AND ${conds.join(' AND ')}` : '',
    params,
  };
}

async function getManagementOverview({ from = null, to = null, facilityId = null } = {}) {
  const range = normalizeDateRange(from, to);
  const facId = facilityId ? Number(facilityId) : null;

  const invFilter = buildDateAndFacilityFilter('i', 'created_at', { ...range, facilityId: facId });
  const [[invRow]] = await pool.execute(
    `SELECT
       COUNT(*) AS invoice_count,
       COALESCE(SUM(i.total_amount), 0) AS total_invoiced,
       COALESCE(SUM(i.patient_amount), 0) AS patient_responsibility,
       COALESCE(SUM(i.insurance_amount), 0) AS insurer_responsibility
     FROM invoices i
     WHERE i.status NOT IN ('draft', 'cancelled', 'refunded')
     ${invFilter.sql}`,
    invFilter.params
  );

  const payFilter = buildDateAndFacilityFilter('p', 'paid_at', { ...range, facilityId: facId, joinInvAlias: 'i' });
  const [[payAgg]] = await pool.execute(
    `SELECT
       COALESCE(SUM(CASE WHEN p.status = 'recorded' AND COALESCE(p.payment_direction, 'inflow') = 'inflow' AND p.method <> 'insurance' AND p.payment_type <> 'insurance' THEN p.amount ELSE 0 END), 0) AS patient_collections,
       COALESCE(SUM(CASE WHEN p.status = 'recorded' AND COALESCE(p.payment_direction, 'inflow') = 'inflow' AND (p.method = 'insurance' OR p.payment_type = 'insurance') THEN p.amount ELSE 0 END), 0) AS insurer_collections,
       COALESCE(SUM(CASE WHEN p.status = 'recorded' AND COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN p.amount ELSE 0 END), 0) AS refunds_total,
       COALESCE(SUM(CASE WHEN p.status = 'reversed' THEN p.amount ELSE 0 END), 0) AS reversals_total,
       SUM(CASE WHEN p.status = 'recorded' AND COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN 1 ELSE 0 END) AS refunds_count,
       SUM(CASE WHEN p.status = 'reversed' THEN 1 ELSE 0 END) AS reversals_count
     FROM payments p
     JOIN invoices i ON i.id = p.invoice_id
     WHERE 1=1
     ${payFilter.sql}`,
    payFilter.params
  );

  const patientCollectionsCents = toCents(payAgg?.patient_collections || 0);
  const insurerCollectionsCents = toCents(payAgg?.insurer_collections || 0);
  const refundsTotalCents = toCents(payAgg?.refunds_total || 0);
  const reversalsTotalCents = toCents(payAgg?.reversals_total || 0);
  const netCollectionsCents = patientCollectionsCents + insurerCollectionsCents - refundsTotalCents;

  // As-of outstanding balances per invoice (strictly separating patient vs insurer share)
  const outFacSql = facId ? ' AND i.facility_id = ?' : '';
  const outFacParams = facId ? [facId] : [];
  const [[outRow]] = await pool.execute(
    `SELECT
       COALESCE(SUM(GREATEST(0, i.patient_amount - COALESCE(pp.pat_paid, 0))), 0) AS outstanding_patient_balances,
       COALESCE(SUM(GREATEST(0, i.insurance_amount - COALESCE(pp.ins_paid, 0))), 0) AS outstanding_insurer_receivables
     FROM invoices i
     LEFT JOIN (
       SELECT invoice_id,
              COALESCE(SUM(CASE WHEN status = 'recorded' AND method <> 'insurance' AND payment_type <> 'insurance'
                THEN (CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END) ELSE 0 END), 0) AS pat_paid,
              COALESCE(SUM(CASE WHEN status = 'recorded' AND (method = 'insurance' OR payment_type = 'insurance')
                THEN (CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END) ELSE 0 END), 0) AS ins_paid
       FROM payments
       GROUP BY invoice_id
     ) pp ON pp.invoice_id = i.id
     WHERE i.status NOT IN ('draft', 'cancelled', 'refunded')
     ${outFacSql}`,
    outFacParams
  );

  // Payment method breakdown (recorded inflows)
  const [methodRows] = await pool.execute(
    `SELECT p.method,
            COUNT(*) AS transaction_count,
            COALESCE(SUM(p.amount), 0) AS total_amount
     FROM payments p
     JOIN invoices i ON i.id = p.invoice_id
     WHERE p.status = 'recorded'
       AND COALESCE(p.payment_direction, 'inflow') = 'inflow'
       ${payFilter.sql}
     GROUP BY p.method
     ORDER BY total_amount DESC`,
    payFilter.params
  );

  // Daily, weekly, and monthly collection trends (net of recorded refund outflows)
  const [dailyRows] = await pool.execute(
    `SELECT DATE_FORMAT(p.paid_at, '%Y-%m-%d') AS period_key,
            COALESCE(SUM(CASE WHEN COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN -p.amount ELSE p.amount END), 0) AS net_collected,
            COUNT(*) AS transaction_count
     FROM payments p
     JOIN invoices i ON i.id = p.invoice_id
     WHERE p.status = 'recorded'
       ${payFilter.sql}
     GROUP BY DATE_FORMAT(p.paid_at, '%Y-%m-%d')
     ORDER BY period_key ASC
     LIMIT 60`,
    payFilter.params
  );

  const [weeklyRows] = await pool.execute(
    `SELECT DATE_FORMAT(DATE_SUB(DATE(p.paid_at), INTERVAL WEEKDAY(p.paid_at) DAY), '%Y-%m-%d') AS week_start,
            COALESCE(SUM(CASE WHEN COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN -p.amount ELSE p.amount END), 0) AS net_collected,
            COUNT(*) AS transaction_count
     FROM payments p
     JOIN invoices i ON i.id = p.invoice_id
     WHERE p.status = 'recorded'
       ${payFilter.sql}
     GROUP BY DATE_FORMAT(DATE_SUB(DATE(p.paid_at), INTERVAL WEEKDAY(p.paid_at) DAY), '%Y-%m-%d')
     ORDER BY week_start ASC
     LIMIT 26`,
    payFilter.params
  );

  const [monthlyRows] = await pool.execute(
    `SELECT DATE_FORMAT(p.paid_at, '%Y-%m') AS month_key,
            COALESCE(SUM(CASE WHEN COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN -p.amount ELSE p.amount END), 0) AS net_collected,
            COUNT(*) AS transaction_count
     FROM payments p
     JOIN invoices i ON i.id = p.invoice_id
     WHERE p.status = 'recorded'
       ${payFilter.sql}
     GROUP BY DATE_FORMAT(p.paid_at, '%Y-%m')
     ORDER BY month_key ASC
     LIMIT 24`,
    payFilter.params
  );

  // Collections by Department & Service Category (respecting explicit allocations & never double-counting one payment)
  const [lineRows] = await pool.execute(
    `SELECT ii.id AS invoice_item_id, ii.invoice_id, ii.item_type, ii.line_total, ii.patient_share,
            COALESCE(d.name, 'Unassigned / General') AS department_name,
            i.total_amount AS invoice_total, i.patient_amount AS invoice_patient_amount,
            COALESCE(alloc.alloc_amt, 0) AS explicit_alloc_amt,
            COALESCE(inv_alloc.total_alloc_amt, 0) AS invoice_total_alloc_amt,
            COALESCE(inv_pay.net_paid, 0) AS invoice_net_paid
     FROM invoice_items ii
     JOIN invoices i ON i.id = ii.invoice_id
     LEFT JOIN departments d ON d.id = ii.department_id
     LEFT JOIN (
       SELECT invoice_item_id, COALESCE(SUM(allocated_amount), 0) AS alloc_amt
       FROM invoice_item_payment_allocations
       WHERE status = 'active'
       GROUP BY invoice_item_id
     ) alloc ON alloc.invoice_item_id = ii.id
     LEFT JOIN (
       SELECT invoice_id, COALESCE(SUM(allocated_amount), 0) AS total_alloc_amt
       FROM invoice_item_payment_allocations
       WHERE status = 'active'
       GROUP BY invoice_id
     ) inv_alloc ON inv_alloc.invoice_id = i.id
     LEFT JOIN (
       SELECT invoice_id,
              COALESCE(SUM(CASE WHEN status = 'recorded'
                THEN (CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END) ELSE 0 END), 0) AS net_paid
       FROM payments
       GROUP BY invoice_id
     ) inv_pay ON inv_pay.invoice_id = i.id
     WHERE i.status NOT IN ('draft', 'cancelled', 'refunded')
       ${invFilter.sql}`,
    invFilter.params
  );

  const byDeptMap = new Map();
  const byCategoryMap = new Map();
  for (const lr of lineRows) {
    const lineCents = toCents(lr.line_total || 0);
    const invTotalCents = toCents(lr.invoice_total || 0);
    const invNetPaidCents = Math.max(0, toCents(lr.invoice_net_paid || 0));
    const explicitAllocCents = toCents(lr.explicit_alloc_amt || 0);
    const invTotalAllocCents = toCents(lr.invoice_total_alloc_amt || 0);

    let collectedLineCents = 0;
    if (invTotalAllocCents > 0) {
      // Invoice uses explicit line allocations; distribute any remaining unallocated insurance/other net payment proportionally
      const residualUnallocCents = Math.max(0, invNetPaidCents - invTotalAllocCents);
      const residualShareCents =
        invTotalCents > 0 && residualUnallocCents > 0 ? Math.round((residualUnallocCents * lineCents) / invTotalCents) : 0;
      collectedLineCents = explicitAllocCents + residualShareCents;
    } else if (invNetPaidCents > 0 && invTotalCents > 0) {
      collectedLineCents = Math.min(lineCents, Math.round((invNetPaidCents * lineCents) / invTotalCents));
    }

    const deptKey = lr.department_name || 'Unassigned / General';
    const curD = byDeptMap.get(deptKey) || { department_name: deptKey, billed_cents: 0, collected_cents: 0 };
    curD.billed_cents += lineCents;
    curD.collected_cents += collectedLineCents;
    byDeptMap.set(deptKey, curD);

    const catKey = lr.item_type || 'service';
    const curC = byCategoryMap.get(catKey) || { service_category: catKey, billed_cents: 0, collected_cents: 0 };
    curC.billed_cents += lineCents;
    curC.collected_cents += collectedLineCents;
    byCategoryMap.set(catKey, curC);
  }

  const collectionsByDepartment = [...byDeptMap.values()]
    .map((d) => ({
      department_name: d.department_name,
      billed_amount: Number(fromCents(d.billed_cents)),
      collected_amount: Number(fromCents(d.collected_cents)),
    }))
    .sort((a, b) => b.collected_amount - a.collected_amount);

  const collectionsByCategory = [...byCategoryMap.values()]
    .map((c) => ({
      service_category: c.service_category,
      billed_amount: Number(fromCents(c.billed_cents)),
      collected_amount: Number(fromCents(c.collected_cents)),
    }))
    .sort((a, b) => b.collected_amount - a.collected_amount);

  // Unbilled events & Emergency followups
  const [[unbilledRow]] = await pool.execute(
    `SELECT COUNT(*) AS event_count, COALESCE(SUM(gross_amount), 0) AS gross_amount
     FROM billing_events
     WHERE status IN ('pending_tariff', 'pending_invoice')`
  );
  const emergencyList = await paymentGateService.listEmergencyExceptionFollowups();
  const pendingEmergencies = emergencyList.filter((e) => !['reconciled', 'settled', 'waived'].includes(e.followup_status));

  let glRecon = null;
  try {
    glRecon = await accountingService.getGlOperationalReconciliation();
  } catch {
    glRecon = null;
  }

  const [facilities] = await pool.execute(`SELECT id, code, name FROM facilities WHERE is_active = 1 ORDER BY name ASC`);

  return {
    reporting_period: {
      from: range.from || 'All time',
      to: range.to || new Date().toISOString().slice(0, 10),
      as_of_date: new Date().toISOString().slice(0, 10),
    },
    currency: 'RWF',
    calculation_basis:
      'Invoicing sums active non-cancelled/non-draft invoices; collections sum recorded inflows net of recorded refund outflows (reversed payments excluded); receivables strictly separate patient_amount from insurance_amount.',
    facility_id: facId,
    facilities,
    kpis: {
      invoice_count: Number(invRow?.invoice_count || 0),
      total_invoiced: Number(fromCents(toCents(invRow?.total_invoiced || 0))),
      patient_responsibility: Number(fromCents(toCents(invRow?.patient_responsibility || 0))),
      insurer_responsibility: Number(fromCents(toCents(invRow?.insurer_responsibility || 0))),
      patient_collections: Number(fromCents(patientCollectionsCents)),
      insurer_collections: Number(fromCents(insurerCollectionsCents)),
      total_collections: Number(fromCents(netCollectionsCents)),
      refunds_total: Number(fromCents(refundsTotalCents)),
      refunds_count: Number(payAgg?.refunds_count || 0),
      reversals_total: Number(fromCents(reversalsTotalCents)),
      reversals_count: Number(payAgg?.reversals_count || 0),
      outstanding_patient_balances: Number(fromCents(toCents(outRow?.outstanding_patient_balances || 0))),
      outstanding_insurer_receivables: Number(fromCents(toCents(outRow?.outstanding_insurer_receivables || 0))),
      unbilled_events_count: Number(unbilledRow?.event_count || 0),
      unbilled_events_amount: Number(fromCents(toCents(unbilledRow?.gross_amount || 0))),
      pending_emergency_followups_count: pendingEmergencies.length,
      pending_emergency_followups_amount: Number(
        pendingEmergencies.reduce((s, e) => s + Number(e.total_outstanding_amount ?? (Number(e.unbilled_events_amount || 0) + Number(e.unpaid_invoice_patient_balance || 0))), 0).toFixed(2)
      ),
    },
    payment_method_breakdown: methodRows.map((m) => ({
      method: m.method,
      transaction_count: Number(m.transaction_count || 0),
      total_amount: Number(fromCents(toCents(m.total_amount || 0))),
    })),
    trends: {
      daily: dailyRows.map((r) => ({ period: r.period_key, net_collected: Number(r.net_collected || 0), transaction_count: Number(r.transaction_count || 0) })),
      weekly: weeklyRows.map((r) => ({ period: r.week_start, net_collected: Number(r.net_collected || 0), transaction_count: Number(r.transaction_count || 0) })),
      monthly: monthlyRows.map((r) => ({ period: r.month_key, net_collected: Number(r.net_collected || 0), transaction_count: Number(r.transaction_count || 0) })),
    },
    collections_by_department: collectionsByDepartment,
    collections_by_service_category: collectionsByCategory,
    reconciliation_status: glRecon,
  };
}

async function getPatientOutstandingBalances({ from = null, to = null, facilityId = null, agingBucket = null, status = null } = {}) {
  const range = normalizeDateRange(from, to);
  const facId = facilityId ? Number(facilityId) : null;
  const invFilter = buildDateAndFacilityFilter('i', 'created_at', { ...range, facilityId: facId });
  const statusCond = status ? ' AND i.status = ?' : '';
  const params = [...invFilter.params, ...(status ? [status] : [])];

  const [rows] = await pool.execute(
    `SELECT i.id AS invoice_id, i.invoice_no, i.visit_id, v.visit_no, i.patient_id, p.patient_no, p.full_name AS patient_name,
            i.total_amount, i.patient_amount, i.insurance_amount, i.status, i.due_date, i.issued_at, i.created_at,
            COALESCE(pp.pat_paid, 0) AS amount_paid,
            COALESCE(al.alloc_paid, 0) AS allocated_line_paid,
            GREATEST(0, DATEDIFF(CURDATE(), COALESCE(i.due_date, DATE(i.issued_at), DATE(i.created_at)))) AS days_past_due
     FROM invoices i
     JOIN patients p ON p.id = i.patient_id
     LEFT JOIN visits v ON v.id = i.visit_id
     LEFT JOIN (
       SELECT invoice_id,
              COALESCE(SUM(CASE WHEN status = 'recorded' AND method <> 'insurance' AND payment_type <> 'insurance'
                THEN (CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END) ELSE 0 END), 0) AS pat_paid
       FROM payments
       GROUP BY invoice_id
     ) pp ON pp.invoice_id = i.id
     LEFT JOIN (
       SELECT invoice_id, COALESCE(SUM(allocated_amount), 0) AS alloc_paid
       FROM invoice_item_payment_allocations
       WHERE status = 'active'
       GROUP BY invoice_id
     ) al ON al.invoice_id = i.id
     WHERE i.status NOT IN ('draft', 'cancelled', 'refunded')
       ${invFilter.sql}
       ${statusCond}
     HAVING (i.patient_amount - amount_paid) > 0
     ORDER BY days_past_due DESC, i.id DESC
     LIMIT 250`,
    params
  );

  const buckets = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, over_90: 0 };
  const items = [];
  for (const r of rows) {
    const patRespCents = toCents(r.patient_amount || 0);
    const paidCents = Math.max(0, toCents(r.amount_paid || 0));
    const remCents = Math.max(0, patRespCents - paidCents);
    if (remCents <= 0) continue;

    const days = Number(r.days_past_due || 0);
    let bucket = 'current';
    if (days >= 1 && days <= 30) bucket = '1_30';
    else if (days >= 31 && days <= 60) bucket = '31_60';
    else if (days >= 61 && days <= 90) bucket = '61_90';
    else if (days > 90) bucket = 'over_90';

    if (bucket === 'current') buckets.current += remCents;
    else if (bucket === '1_30') buckets.d1_30 += remCents;
    else if (bucket === '31_60') buckets.d31_60 += remCents;
    else if (bucket === '61_90') buckets.d61_90 += remCents;
    else buckets.over_90 += remCents;

    if (agingBucket && agingBucket !== bucket) continue;

    items.push({
      invoice_id: Number(r.invoice_id),
      invoice_no: r.invoice_no,
      visit_id: r.visit_id ? Number(r.visit_id) : null,
      visit_no: r.visit_no || null,
      patient_id: Number(r.patient_id),
      patient_no: r.patient_no,
      patient_name: r.patient_name,
      original_invoice_amount: Number(fromCents(toCents(r.total_amount || 0))),
      patient_responsibility: Number(fromCents(patRespCents)),
      insurer_responsibility: Number(fromCents(toCents(r.insurance_amount || 0))),
      amount_paid: Number(fromCents(paidCents)),
      allocated_line_paid: Number(fromCents(toCents(r.allocated_line_paid || 0))),
      remaining_patient_balance: Number(fromCents(remCents)),
      due_date: r.due_date || null,
      days_past_due: days,
      aging_bucket: bucket,
      payment_status: r.status,
    });
  }

  const totalRemCents = buckets.current + buckets.d1_30 + buckets.d31_60 + buckets.d61_90 + buckets.over_90;
  return {
    reporting_period: { from: range.from || 'All time', to: range.to || new Date().toISOString().slice(0, 10), as_of_date: new Date().toISOString().slice(0, 10) },
    currency: 'RWF',
    summary: {
      invoice_count: items.length,
      total_remaining_patient_balance: Number(fromCents(totalRemCents)),
      buckets: {
        current: Number(fromCents(buckets.current)),
        d1_30: Number(fromCents(buckets.d1_30)),
        d31_60: Number(fromCents(buckets.d31_60)),
        d61_90: Number(fromCents(buckets.d61_90)),
        over_90: Number(fromCents(buckets.over_90)),
      },
    },
    items,
  };
}

async function getInsuranceReceivables({ from = null, to = null, insurerId = null, status = null, facilityId = null, canViewPatientIdentity = true } = {}) {
  const range = normalizeDateRange(from, to);
  const conds = [];
  const params = [];
  if (range.from) {
    conds.push('DATE(COALESCE(ic.submitted_at, ic.created_at)) >= ?');
    params.push(range.from);
  }
  if (range.to) {
    conds.push('DATE(COALESCE(ic.submitted_at, ic.created_at)) <= ?');
    params.push(range.to);
  }
  if (insurerId) {
    conds.push('ic.insurer_id = ?');
    params.push(Number(insurerId));
  }
  if (status) {
    conds.push('ic.status = ?');
    params.push(status);
  }
  if (facilityId) {
    conds.push('i.facility_id = ?');
    params.push(Number(facilityId));
  }
  const whereSql = conds.length ? `WHERE ${conds.join(' AND ')}` : '';

  const [rows] = await pool.execute(
    `SELECT ic.id AS claim_id, ic.claim_no, ic.insurer_id, ins.name AS insurer_name,
            ic.invoice_id, i.invoice_no, i.visit_id, v.visit_no, i.patient_id, p.patient_no, p.full_name AS patient_name,
            ic.claimed_amount, ic.approved_amount, ic.paid_amount, ic.status AS claim_status,
            ic.submitted_at, ic.reviewed_at, ic.decision_reason,
            (SELECT MAX(pay.paid_at) FROM payments pay WHERE pay.claim_id = ic.id AND pay.status = 'recorded') AS last_settlement_at
     FROM insurance_claims ic
     JOIN insurers ins ON ins.id = ic.insurer_id
     JOIN invoices i ON i.id = ic.invoice_id
     JOIN patients p ON p.id = i.patient_id
     LEFT JOIN visits v ON v.id = i.visit_id
     ${whereSql}
     ORDER BY ic.id DESC
     LIMIT 250`,
    params
  );

  const [insurers] = await pool.execute(`SELECT id, name FROM insurers WHERE is_active = 1 ORDER BY name ASC`);

  let totalSubmittedCents = 0;
  let totalApprovedCents = 0;
  let totalRejectedCents = 0;
  let totalReceivedCents = 0;
  let totalRemainingCents = 0;

  const items = rows.map((r) => {
    const subCents = toCents(r.claimed_amount || 0);
    const appCents = toCents(r.approved_amount || 0);
    const recCents = toCents(r.paid_amount || 0);
    const rejCents =
      r.claim_status === 'rejected'
        ? subCents
        : r.claim_status === 'partially_approved'
          ? Math.max(0, subCents - appCents)
          : 0;
    const expectedCollectibleCents = ['rejected', 'cancelled'].includes(r.claim_status)
      ? 0
      : ['approved', 'partially_approved', 'partially_settled', 'settled'].includes(r.claim_status)
        ? appCents
        : subCents;
    const remCents = Math.max(0, expectedCollectibleCents - recCents);

    totalSubmittedCents += subCents;
    totalApprovedCents += appCents;
    totalRejectedCents += rejCents;
    totalReceivedCents += recCents;
    totalRemainingCents += remCents;

    return {
      claim_id: Number(r.claim_id),
      claim_no: r.claim_no,
      insurer_id: Number(r.insurer_id),
      insurer_name: r.insurer_name,
      invoice_id: Number(r.invoice_id),
      invoice_no: r.invoice_no,
      visit_id: r.visit_id ? Number(r.visit_id) : null,
      visit_no: r.visit_no || null,
      patient_id: canViewPatientIdentity ? Number(r.patient_id) : null,
      patient_no: canViewPatientIdentity ? r.patient_no : 'Restricted',
      patient_name: canViewPatientIdentity ? r.patient_name : 'Restricted',
      submitted_amount: Number(fromCents(subCents)),
      approved_amount: Number(fromCents(appCents)),
      rejected_amount: Number(fromCents(rejCents)),
      amount_received: Number(fromCents(recCents)),
      remaining_insurer_balance: Number(fromCents(remCents)),
      submitted_at: r.submitted_at,
      settled_at: r.last_settlement_at || (r.claim_status === 'settled' ? r.reviewed_at : null),
      claim_status: r.claim_status,
      decision_reason: r.decision_reason || null,
    };
  });

  return {
    reporting_period: { from: range.from || 'All time', to: range.to || new Date().toISOString().slice(0, 10) },
    currency: 'RWF',
    note: 'Rejected insurance claims remain separate and never convert automatically into patient debt.',
    summary: {
      claim_count: items.length,
      total_submitted: Number(fromCents(totalSubmittedCents)),
      total_approved: Number(fromCents(totalApprovedCents)),
      total_rejected: Number(fromCents(totalRejectedCents)),
      total_received: Number(fromCents(totalReceivedCents)),
      total_remaining_receivable: Number(fromCents(totalRemainingCents)),
    },
    insurers,
    items,
  };
}

async function getCashierPerformance({ from = null, to = null, cashierId = null, facilityId = null } = {}) {
  const range = normalizeDateRange(from, to);
  const payConds = [];
  const payParams = [];
  if (range.from) {
    payConds.push('DATE(p.paid_at) >= ?');
    payParams.push(range.from);
  }
  if (range.to) {
    payConds.push('DATE(p.paid_at) <= ?');
    payParams.push(range.to);
  }
  if (cashierId) {
    payConds.push('p.received_by = ?');
    payParams.push(Number(cashierId));
  }
  if (facilityId) {
    payConds.push('i.facility_id = ?');
    payParams.push(Number(facilityId));
  }
  const payWhere = payConds.length ? `WHERE ${payConds.join(' AND ')}` : '';

  const [payRows] = await pool.execute(
    `SELECT p.received_by AS cashier_id, u.full_name AS cashier_name,
            p.method, p.status, COALESCE(p.payment_direction, 'inflow') AS payment_direction,
            COUNT(*) AS txn_count, COALESCE(SUM(p.amount), 0) AS total_amount
     FROM payments p
     JOIN users u ON u.id = p.received_by
     JOIN invoices i ON i.id = p.invoice_id
     ${payWhere}
     GROUP BY p.received_by, u.full_name, p.method, p.status, COALESCE(p.payment_direction, 'inflow')`,
    payParams
  );

  const cashierMap = new Map();
  const ensureCashier = (id, name) => {
    const key = Number(id);
    if (!cashierMap.has(key)) {
      cashierMap.set(key, {
        cashier_id: key,
        cashier_name: name,
        collections_cents: 0,
        transaction_count: 0,
        by_method: { cash: 0, momo: 0, airtel: 0, card: 0, bank: 0, insurance: 0 },
        refunds_count: 0,
        approved_refunds_cents: 0,
        reversals_count: 0,
        reversals_cents: 0,
        refund_requests_count: 0,
      });
    }
    return cashierMap.get(key);
  };

  for (const r of payRows) {
    const c = ensureCashier(r.cashier_id, r.cashier_name);
    const amtCents = toCents(r.total_amount || 0);
    const cnt = Number(r.txn_count || 0);
    if (r.status === 'recorded' && r.payment_direction === 'inflow') {
      c.collections_cents += amtCents;
      c.transaction_count += cnt;
      if (Object.prototype.hasOwnProperty.call(c.by_method, r.method)) {
        c.by_method[r.method] = Number(fromCents(toCents(c.by_method[r.method]) + amtCents));
      }
    } else if (r.status === 'recorded' && r.payment_direction === 'outflow') {
      c.refunds_count += cnt;
      c.approved_refunds_cents += amtCents;
    } else if (r.status === 'reversed') {
      c.reversals_count += cnt;
      c.reversals_cents += amtCents;
    }
  }

  // Refund requests per requester
  const rrConds = [];
  const rrParams = [];
  if (range.from) {
    rrConds.push('DATE(rr.created_at) >= ?');
    rrParams.push(range.from);
  }
  if (range.to) {
    rrConds.push('DATE(rr.created_at) <= ?');
    rrParams.push(range.to);
  }
  if (cashierId) {
    rrConds.push('rr.requested_by = ?');
    rrParams.push(Number(cashierId));
  }
  const rrWhere = rrConds.length ? `WHERE ${rrConds.join(' AND ')}` : '';
  const [rrRows] = await pool.execute(
    `SELECT rr.requested_by AS cashier_id, u.full_name AS cashier_name,
            COUNT(*) AS req_count,
            COALESCE(SUM(CASE WHEN rr.status IN ('approved','executed') THEN rr.requested_amount ELSE 0 END), 0) AS approved_amount
     FROM refund_requests rr
     JOIN users u ON u.id = rr.requested_by
     ${rrWhere}
     GROUP BY rr.requested_by, u.full_name`,
    rrParams
  );
  for (const r of rrRows) {
    const c = ensureCashier(r.cashier_id, r.cashier_name);
    c.refund_requests_count = Number(r.req_count || 0);
    if (c.approved_refunds_cents === 0) {
      c.approved_refunds_cents = toCents(r.approved_amount || 0);
    }
  }

  // Cashier shifts
  const shConds = [];
  const shParams = [];
  if (range.from) {
    shConds.push('DATE(cs.opened_at) >= ?');
    shParams.push(range.from);
  }
  if (range.to) {
    shConds.push('DATE(cs.opened_at) <= ?');
    shParams.push(range.to);
  }
  if (cashierId) {
    shConds.push('cs.cashier_id = ?');
    shParams.push(Number(cashierId));
  }
  const shWhere = shConds.length ? `WHERE ${shConds.join(' AND ')}` : '';
  const [shiftRows] = await pool.execute(
    `SELECT cs.*, u.full_name AS cashier_name, u_rev.full_name AS reviewed_by_name
     FROM cashier_shifts cs
     JOIN users u ON u.id = cs.cashier_id
     LEFT JOIN users u_rev ON u_rev.id = cs.reviewed_by
     ${shWhere}
     ORDER BY cs.id DESC
     LIMIT 100`,
    shParams
  );

  for (const sh of shiftRows) {
    ensureCashier(sh.cashier_id, sh.cashier_name);
  }

  const cashiers = [...cashierMap.values()].map((c) => ({
    cashier_id: c.cashier_id,
    cashier_name: c.cashier_name,
    collections_total: Number(fromCents(c.collections_cents)),
    transaction_count: c.transaction_count,
    by_method: c.by_method,
    refund_requests_count: c.refund_requests_count,
    approved_refunds_total: Number(fromCents(c.approved_refunds_cents)),
    reversals_count: c.reversals_count,
    reversals_total: Number(fromCents(c.reversals_cents)),
  }));

  return {
    reporting_period: { from: range.from || 'All time', to: range.to || new Date().toISOString().slice(0, 10) },
    currency: 'RWF',
    cashiers,
    shifts: shiftRows.map((sh) => ({
      id: Number(sh.id),
      shift_no: sh.shift_no,
      cashier_id: Number(sh.cashier_id),
      cashier_name: sh.cashier_name,
      opening_cash: Number(sh.opening_cash || 0),
      total_cash_in: Number(sh.total_cash_in || 0),
      total_other_in: Number(sh.total_other_in || 0),
      total_refunds: Number(sh.total_refunds || 0),
      expected_cash_closing: Number(sh.expected_cash_closing || 0),
      actual_cash_closing: sh.actual_cash_closing !== null ? Number(sh.actual_cash_closing) : null,
      variance_amount: sh.variance_amount !== null ? Number(sh.variance_amount) : null,
      status: sh.status,
      opened_at: sh.opened_at,
      closed_at: sh.closed_at,
      reviewed_by_name: sh.reviewed_by_name || null,
    })),
  };
}

module.exports = {
  getManagementOverview,
  getPatientOutstandingBalances,
  getInsuranceReceivables,
  getCashierPerformance,
};
