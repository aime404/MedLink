const { pool } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { toCents, fromCents, generateCode, formatDateOnly } = require('../utils/money');
const { logAuditEvent } = require('./audit.service');
const { resolveReportFacilityScope, getUserRoleNames } = require('./reportScope.service');
const { getUserAssignedDepartments } = require('./managementOperations.service');
const accountingService = require('./accounting.service');
const managementFinanceService = require('./managementFinance.service');
const stage4cService = require('./stage4cFinance.service');

const REPORT_REQUIRED_PERMS = {
  management_overview: ['finance.reports.view', 'finance.approve', 'billing.manage'],
  patient_ar: ['finance.patient_ar.view', 'finance.approve', 'billing.manage'],
  insurance_receivables: ['finance.reports.view', 'finance.patient_ar.view', 'finance.approve', 'billing.manage', 'insurance.view'],
  cashier_performance: ['finance.cashier_reports.view', 'finance.approve', 'billing.manage', 'finance.payments.collect', 'finance.shifts.manage'],
  doctor_attribution: ['finance.doctor_analytics.view', 'finance.reports.view', 'finance.approve'],
  doctor_comparisons: ['finance.doctor_analytics.view', 'finance.reports.view', 'finance.approve'],
  consolidated_dashboard: ['finance.reports.view', 'finance.approve', 'billing.manage'],
  cash_flow: ['finance.cash_flow.view', 'finance.reports.view', 'finance.approve'],
  trial_balance: ['finance.reports.view', 'finance.invoices.view', 'finance.approve'],
  income_statement: ['finance.reports.view', 'finance.invoices.view', 'finance.approve'],
  balance_sheet: ['finance.reports.view', 'finance.invoices.view', 'finance.approve'],
};

function buildScopeSql(alias, facilityId, facilityIds, departmentId, departmentIds) {
  const conds = [];
  const params = [];
  const effFacs = Array.isArray(facilityIds)
    ? facilityIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : (facilityId ? [Number(facilityId)] : null);
  if (Array.isArray(effFacs)) {
    if (effFacs.length === 0) conds.push('1=0');
    else {
      conds.push(`${alias}.facility_id IN (${effFacs.map(() => '?').join(',')})`);
      params.push(...effFacs);
    }
  }
  const effDepts = Array.isArray(departmentIds)
    ? departmentIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : (departmentId ? [Number(departmentId)] : null);
  if (Array.isArray(effDepts)) {
    if (effDepts.length === 0) conds.push('1=0');
    else {
      conds.push(`ii.department_id IN (${effDepts.map(() => '?').join(',')})`);
      params.push(...effDepts);
    }
  }
  return { sql: conds.length ? ` AND ${conds.join(' AND ')}` : '', params };
}

// ============================================================================
// 1. DOCTOR REVENUE ATTRIBUTION & PERFORMANCE COMPARISONS
// ============================================================================

async function getDoctorRevenueAttribution({
  from = null,
  to = null,
  facilityId = null,
  facilityIds = null,
  departmentId = null,
  departmentIds = null,
  doctorId = null,
} = {}) {
  const cleanFrom = from ? formatDateOnly(from) : null;
  const cleanTo = to ? formatDateOnly(to) : null;
  if (cleanFrom && cleanTo && cleanFrom > cleanTo) {
    throw new AppError(400, '"from" date cannot be after "to" date.', 'VALIDATION_ERROR');
  }

  const scope = buildScopeSql('i', facilityId, facilityIds, departmentId, departmentIds);
  const conds = [`i.status NOT IN ('draft', 'cancelled', 'refunded')`];
  const params = [];
  if (cleanFrom) {
    conds.push(`i.created_at >= CONCAT(?, ' 00:00:00')`);
    params.push(cleanFrom);
  }
  if (cleanTo) {
    conds.push(`i.created_at < DATE_ADD(CONCAT(?, ' 00:00:00'), INTERVAL 1 DAY)`);
    params.push(cleanTo);
  }
  if (doctorId) {
    conds.push(`COALESCE(ii.provider_user_id, c.doctor_id, so.ordered_by, rx.prescribed_by) = ?`);
    params.push(Number(doctorId));
  }
  params.push(...scope.params);

  // Each invoice_item has at most ONE attributed clinician -> ZERO duplicate attribution
  const [rows] = await pool.execute(
    `SELECT
       ii.id AS invoice_item_id,
       ii.invoice_id,
       ii.item_type,
       ii.line_total,
       ii.patient_share,
       ii.insurance_share,
       ii.service_id,
       COALESCE(s.name, ii.description) AS service_name,
       ii.department_id,
       COALESCE(d.name, 'Unassigned / General') AS department_name,
       i.facility_id,
       COALESCE(f.name, 'Unspecified Facility') AS facility_name,
       i.total_amount AS invoice_total,
       COALESCE(ii.provider_user_id, c.doctor_id, so.ordered_by, rx.prescribed_by) AS attributed_doctor_id,
       COALESCE(doc.full_name, 'Unattributed Clinical Service') AS doctor_name,
       COALESCE(al.alloc_paid, 0) AS explicit_alloc_paid,
       COALESCE(inv_al.inv_alloc_paid, 0) AS invoice_alloc_paid,
       COALESCE(inv_pay.net_inflow, 0) AS invoice_net_inflow,
       COALESCE(inv_pay.refund_outflow, 0) AS invoice_refunds,
       COALESCE(inv_pay.reversed_amt, 0) AS invoice_reversals
     FROM invoice_items ii
     JOIN invoices i ON i.id = ii.invoice_id
     LEFT JOIN consultations c ON c.id = ii.consultation_id
     LEFT JOIN service_orders so ON so.id = ii.service_order_id
     LEFT JOIN prescriptions rx ON rx.id = ii.prescription_id
     LEFT JOIN users doc ON doc.id = COALESCE(ii.provider_user_id, c.doctor_id, so.ordered_by, rx.prescribed_by)
     LEFT JOIN departments d ON d.id = ii.department_id
     LEFT JOIN services s ON s.id = ii.service_id
     LEFT JOIN facilities f ON f.id = i.facility_id
     LEFT JOIN (
       SELECT a.invoice_item_id, COALESCE(SUM(a.allocated_amount), 0) AS alloc_paid
       FROM invoice_item_payment_allocations a
       JOIN payments p ON p.id = a.payment_id
       WHERE a.status = 'active' AND p.status = 'recorded' AND COALESCE(p.approval_status, 'approved') = 'approved'
       GROUP BY a.invoice_item_id
     ) al ON al.invoice_item_id = ii.id
     LEFT JOIN (
       SELECT a.invoice_id, COALESCE(SUM(a.allocated_amount), 0) AS inv_alloc_paid
       FROM invoice_item_payment_allocations a
       JOIN payments p ON p.id = a.payment_id
       WHERE a.status = 'active' AND p.status = 'recorded' AND COALESCE(p.approval_status, 'approved') = 'approved'
       GROUP BY a.invoice_id
     ) inv_al ON inv_al.invoice_id = i.id
     LEFT JOIN (
       SELECT invoice_id,
              COALESCE(SUM(CASE WHEN status = 'recorded' AND COALESCE(approval_status, 'approved') = 'approved' AND COALESCE(payment_direction, 'inflow') = 'inflow' THEN amount ELSE 0 END), 0) AS net_inflow,
              COALESCE(SUM(CASE WHEN status = 'recorded' AND COALESCE(approval_status, 'approved') = 'approved' AND COALESCE(payment_direction, 'inflow') = 'outflow' THEN amount ELSE 0 END), 0) AS refund_outflow,
              COALESCE(SUM(CASE WHEN status = 'reversed' THEN amount ELSE 0 END), 0) AS reversed_amt
       FROM payments
       GROUP BY invoice_id
     ) inv_pay ON inv_pay.invoice_id = i.id
     WHERE ${conds.join(' AND ')}${scope.sql}
     ORDER BY ii.id DESC`,
    params
  );

  const byDoctor = new Map();
  const byService = new Map();
  const byDept = new Map();
  const byFacility = new Map();

  let totInvoicedCents = 0;
  let totPatCents = 0;
  let totInsCents = 0;
  let totCollectedCents = 0;
  let totOutstandingCents = 0;
  let totRefundsCents = 0;
  let totReversalsCents = 0;

  for (const r of rows) {
    const lineCents = toCents(r.line_total || 0);
    const patCents = toCents(r.patient_share || 0);
    const insCents = toCents(r.insurance_share || 0);
    const invTotalCents = toCents(r.invoice_total || 0);
    const expAllocCents = toCents(r.explicit_alloc_paid || 0);
    const invAllocCents = toCents(r.invoice_alloc_paid || 0);
    const invInflowCents = toCents(r.invoice_net_inflow || 0);
    const invRefCents = toCents(r.invoice_refunds || 0);
    const invRevCents = toCents(r.invoice_reversals || 0);

    let collectedCents = 0;
    if (invAllocCents > 0) {
      const residual = Math.max(0, invInflowCents - invAllocCents);
      const residualShare = invTotalCents > 0 && residual > 0 ? Math.round((residual * lineCents) / invTotalCents) : 0;
      collectedCents = Math.min(lineCents, expAllocCents + residualShare);
    } else if (invInflowCents > 0 && invTotalCents > 0) {
      collectedCents = Math.min(lineCents, Math.round((invInflowCents * lineCents) / invTotalCents));
    }
    const refShareCents = invTotalCents > 0 ? Math.round((invRefCents * lineCents) / invTotalCents) : 0;
    const revShareCents = invTotalCents > 0 ? Math.round((invRevCents * lineCents) / invTotalCents) : 0;
    const netCollectedCents = collectedCents - refShareCents;
    const outstandingCents = Math.max(0, lineCents - Math.max(0, netCollectedCents));

    totInvoicedCents += lineCents;
    totPatCents += patCents;
    totInsCents += insCents;
    totCollectedCents += netCollectedCents;
    totOutstandingCents += outstandingCents;
    totRefundsCents += refShareCents;
    totReversalsCents += revShareCents;

    const addBucket = (map, key, labelObj) => {
      if (!map.has(key)) {
        map.set(key, {
          ...labelObj,
          item_count: 0,
          invoiced_cents: 0,
          patient_cents: 0,
          insurer_cents: 0,
          collected_cents: 0,
          outstanding_cents: 0,
          refunds_cents: 0,
          reversals_cents: 0,
        });
      }
      const b = map.get(key);
      b.item_count += 1;
      b.invoiced_cents += lineCents;
      b.patient_cents += patCents;
      b.insurer_cents += insCents;
      b.collected_cents += netCollectedCents;
      b.outstanding_cents += outstandingCents;
      b.refunds_cents += refShareCents;
      b.reversals_cents += revShareCents;
    };

    const docKey = r.attributed_doctor_id ? Number(r.attributed_doctor_id) : 0;
    addBucket(byDoctor, docKey, { doctor_id: docKey || null, doctor_name: r.doctor_name });
    addBucket(byService, r.service_name, { service_id: r.service_id ? Number(r.service_id) : null, service_name: r.service_name, item_type: r.item_type });
    addBucket(byDept, r.department_name, { department_id: r.department_id ? Number(r.department_id) : null, department_name: r.department_name });
    addBucket(byFacility, r.facility_id ? Number(r.facility_id) : 0, { facility_id: r.facility_id ? Number(r.facility_id) : null, facility_name: r.facility_name });
  }

  const fmtBuckets = (map) =>
    [...map.values()]
      .map((b) => ({
        ...b,
        attributed_revenue: Number(fromCents(b.invoiced_cents)),
        patient_responsibility: Number(fromCents(b.patient_cents)),
        insurer_responsibility: Number(fromCents(b.insurer_cents)),
        amount_collected: Number(fromCents(b.collected_cents)),
        outstanding_receivable: Number(fromCents(b.outstanding_cents)),
        refunds_attributed: Number(fromCents(b.refunds_cents)),
        reversals_attributed: Number(fromCents(b.reversals_cents)),
      }))
      .sort((a, b) => b.attributed_revenue - a.attributed_revenue);

  return {
    reporting_period: { from: cleanFrom || 'All time', to: cleanTo || new Date().toISOString().slice(0, 10) },
    currency: 'RWF',
    attribution_policy:
      'Line-item attribution via COALESCE(provider_user_id, consultation.doctor_id, service_order.ordered_by, prescription.doctor_id). Invoice creator is never used. Attributed revenue is not salary, commission, or personal earnings.',
    summary: {
      line_item_count: rows.length,
      total_attributed_revenue: Number(fromCents(totInvoicedCents)),
      patient_responsibility: Number(fromCents(totPatCents)),
      insurer_responsibility: Number(fromCents(totInsCents)),
      amount_collected: Number(fromCents(totCollectedCents)),
      outstanding_receivable: Number(fromCents(totOutstandingCents)),
      refunds_attributed: Number(fromCents(totRefundsCents)),
      reversals_attributed: Number(fromCents(totReversalsCents)),
    },
    by_doctor: fmtBuckets(byDoctor),
    by_service: fmtBuckets(byService),
    by_department: fmtBuckets(byDept),
    by_facility: fmtBuckets(byFacility),
  };
}

async function getDoctorPerformanceComparisons({
  from = null,
  to = null,
  compareFrom = null,
  compareTo = null,
  facilityId = null,
  facilityIds = null,
  departmentId = null,
  departmentIds = null,
} = {}) {
  const currentAttr = await getDoctorRevenueAttribution({ from, to, facilityId, facilityIds, departmentId, departmentIds });
  const effFacs = Array.isArray(facilityIds) ? facilityIds.map(Number) : (facilityId ? [Number(facilityId)] : null);

  const vFacCond = Array.isArray(effFacs)
    ? (effFacs.length ? ` AND v.facility_id IN (${effFacs.map(() => '?').join(',')})` : ' AND 1=0')
    : '';
  const vFacParams = Array.isArray(effFacs) ? effFacs : [];

  const [conRows] = await pool.execute(
    `SELECT c.doctor_id, u.full_name AS doctor_name, COUNT(*) AS consultation_count
     FROM consultations c
     JOIN visits v ON v.id = c.visit_id
     JOIN users u ON u.id = c.doctor_id
     WHERE 1=1${vFacCond}
       ${from ? `AND c.created_at >= CONCAT(?, ' 00:00:00')` : ''}
       ${to ? `AND c.created_at < DATE_ADD(CONCAT(?, ' 00:00:00'), INTERVAL 1 DAY)` : ''}
     GROUP BY c.doctor_id, u.full_name`,
    [...vFacParams, ...(from ? [formatDateOnly(from)] : []), ...(to ? [formatDateOnly(to)] : [])]
  );

  const [ordRows] = await pool.execute(
    `SELECT so.ordered_by AS doctor_id, COUNT(*) AS service_order_count
     FROM service_orders so
     JOIN visits v ON v.id = so.visit_id
     WHERE so.ordered_by IS NOT NULL${vFacCond}
       ${from ? `AND so.created_at >= CONCAT(?, ' 00:00:00')` : ''}
       ${to ? `AND so.created_at < DATE_ADD(CONCAT(?, ' 00:00:00'), INTERVAL 1 DAY)` : ''}
     GROUP BY so.ordered_by`,
    [...vFacParams, ...(from ? [formatDateOnly(from)] : []), ...(to ? [formatDateOnly(to)] : [])]
  );

  const map = new Map();
  const ensure = (id, name) => {
    const key = Number(id || 0);
    if (!map.has(key)) {
      map.set(key, {
        doctor_id: key || null,
        doctor_name: name || 'Unattributed',
        consultation_volume: 0,
        service_order_volume: 0,
        billed_item_volume: 0,
        attributed_revenue: 0,
        amount_collected: 0,
        outstanding_receivable: 0,
      });
    }
    return map.get(key);
  };

  for (const d of currentAttr.by_doctor) {
    const row = ensure(d.doctor_id, d.doctor_name);
    row.billed_item_volume = d.item_count;
    row.attributed_revenue = d.attributed_revenue;
    row.amount_collected = d.amount_collected;
    row.outstanding_receivable = d.outstanding_receivable;
  }
  for (const c of conRows) ensure(c.doctor_id, c.doctor_name).consultation_volume = Number(c.consultation_count || 0);
  for (const o of ordRows) ensure(o.doctor_id, null).service_order_volume = Number(o.service_order_count || 0);

  let comparative = null;
  if (compareFrom || compareTo) {
    comparative = await getDoctorRevenueAttribution({ from: compareFrom, to: compareTo, facilityId, facilityIds, departmentId, departmentIds });
  }

  return {
    reporting_period: currentAttr.reporting_period,
    currency: 'RWF',
    quality_disclaimer: 'Attributed revenue is not salary, commission, or personal earnings, and revenue alone is never a measure of clinical quality.',
    doctors: [...map.values()].sort((a, b) => b.attributed_revenue - a.attributed_revenue),
    department_comparisons: currentAttr.by_department,
    facility_comparisons: currentAttr.by_facility,
    comparative_summary: comparative ? comparative.summary : null,
  };
}

// ============================================================================
// 2. CONSOLIDATED MANAGEMENT DASHBOARD & DRILLDOWNS
// ============================================================================

async function getConsolidatedManagementDashboard({
  from = null,
  to = null,
  compareFrom = null,
  compareTo = null,
  facilityId = null,
  facilityIds = null,
} = {}) {
  const overview = await managementFinanceService.getManagementOverview({ from, to, facilityId, facilityIds });
  const doctorAttr = await getDoctorRevenueAttribution({ from, to, facilityId, facilityIds });
  const incomeStmt = await accountingService.getIncomeStatement({ dateFrom: from, dateTo: to, facilityId, facilityIds });

  const cleanFrom = from ? formatDateOnly(from) : null;
  const cleanTo = to ? formatDateOnly(to) : null;
  const effFacs = Array.isArray(facilityIds)
    ? facilityIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : (facilityId ? [Number(facilityId)] : null);
  const expFacCond = Array.isArray(effFacs)
    ? (effFacs.length ? ` AND facility_id IN (${effFacs.map(() => '?').join(',')})` : ' AND 1=0')
    : '';
  const expParams = [
    ...(cleanFrom ? [cleanFrom] : []),
    ...(cleanTo ? [cleanTo] : []),
    ...(Array.isArray(effFacs) ? effFacs : []),
  ];
  const [[expRow]] = await pool.execute(
    `SELECT COALESCE(SUM(CASE WHEN status IN ('approved','paid') THEN amount ELSE 0 END), 0) AS expenses_incurred,
            COALESCE(SUM(CASE WHEN status = 'paid' THEN amount ELSE 0 END), 0) AS cash_paid_expenses
     FROM finance_expenses
     WHERE 1=1
       ${cleanFrom ? `AND expense_date >= ?` : ''}
       ${cleanTo ? `AND expense_date <= ?` : ''}${expFacCond}`,
    expParams
  );

  // Explicit disclosure for unassigned historical expenses (facility_id IS NULL) on consolidated view
  let unassignedExpenses = 0;
  if (!Array.isArray(effFacs)) {
    const [[unRow]] = await pool.execute(
      `SELECT COALESCE(SUM(CASE WHEN status IN ('approved','paid') THEN amount ELSE 0 END), 0) AS amt
       FROM finance_expenses
       WHERE facility_id IS NULL
         ${cleanFrom ? `AND expense_date >= ?` : ''}
         ${cleanTo ? `AND expense_date <= ?` : ''}`,
      [...(cleanFrom ? [cleanFrom] : []), ...(cleanTo ? [cleanTo] : [])]
    );
    unassignedExpenses = Number(unRow?.amt || 0);
  }

  let comparative = null;
  if (compareFrom || compareTo) {
    comparative = await managementFinanceService.getManagementOverview({ from: compareFrom, to: compareTo, facilityId, facilityIds });
  }

  return {
    reporting_period: overview.reporting_period,
    currency: 'RWF',
    summary: {
      revenue_recognized_gl: Number(incomeStmt.total_revenue || 0),
      total_invoiced_active: overview.kpis.total_invoiced,
      cash_collected_net: overview.kpis.total_collections,
      patient_receivables: overview.kpis.outstanding_patient_balances,
      insurance_receivables: overview.kpis.outstanding_insurer_receivables,
      expenses_incurred: Number(expRow?.expenses_incurred || 0),
      cash_paid_expenses: Number(expRow?.cash_paid_expenses || 0),
      unassigned_facility_expenses: unassignedExpenses,
    },
    departmental_performance: overview.collections_by_department,
    service_performance: overview.collections_by_service_category,
    doctor_attribution_summary: doctorAttr.by_doctor.slice(0, 20),
    cashier_performance_summary: overview.collections_by_cashier,
    reconciliation_status: overview.reconciliation_status,
    comparative_period: comparative ? comparative.kpis : null,
  };
}

async function getReportDrilldown({
  dimension,
  key = null,
  from = null,
  to = null,
  facilityId = null,
  facilityIds = null,
  departmentId = null,
  departmentIds = null,
  canViewPatientIdentity = false,
} = {}) {
  const validDims = ['department', 'service', 'doctor', 'facility', 'kpi'];
  if (!validDims.includes(dimension)) {
    throw new AppError(400, `dimension must be one of: ${validDims.join(', ')}`, 'VALIDATION_ERROR');
  }
  const scope = buildScopeSql('i', facilityId, facilityIds, departmentId, departmentIds);
  const conds = [`i.status NOT IN ('draft', 'cancelled', 'refunded')`];
  const params = [];
  if (from) {
    conds.push(`i.created_at >= CONCAT(?, ' 00:00:00')`);
    params.push(formatDateOnly(from));
  }
  if (to) {
    conds.push(`i.created_at < DATE_ADD(CONCAT(?, ' 00:00:00'), INTERVAL 1 DAY)`);
    params.push(formatDateOnly(to));
  }
  if (dimension === 'department' && key) {
    conds.push(`COALESCE(d.name, 'Unassigned / General') = ?`);
    params.push(String(key));
  } else if (dimension === 'service' && key) {
    conds.push(`COALESCE(s.name, ii.description) = ?`);
    params.push(String(key));
  } else if (dimension === 'doctor' && key) {
    conds.push(`COALESCE(ii.provider_user_id, c.doctor_id, so.ordered_by, rx.prescribed_by) = ?`);
    params.push(Number(key));
  } else if (dimension === 'facility' && key) {
    conds.push(`i.facility_id = ?`);
    params.push(Number(key));
  }
  params.push(...scope.params);

  const [rows] = await pool.execute(
    `SELECT ii.id AS invoice_item_id, i.id AS invoice_id, i.invoice_no, i.facility_id,
            COALESCE(f.name, 'Unspecified') AS facility_name,
            COALESCE(d.name, 'Unassigned / General') AS department_name,
            COALESCE(s.name, ii.description) AS service_name,
            ii.item_type, ii.line_total, ii.patient_share, ii.insurance_share,
            COALESCE(doc.full_name, 'Unattributed') AS doctor_name,
            p.patient_no, p.full_name AS patient_name, i.created_at
     FROM invoice_items ii
     JOIN invoices i ON i.id = ii.invoice_id
     JOIN patients p ON p.id = i.patient_id
     LEFT JOIN facilities f ON f.id = i.facility_id
     LEFT JOIN departments d ON d.id = ii.department_id
     LEFT JOIN services s ON s.id = ii.service_id
     LEFT JOIN consultations c ON c.id = ii.consultation_id
     LEFT JOIN service_orders so ON so.id = ii.service_order_id
     LEFT JOIN prescriptions rx ON rx.id = ii.prescription_id
     LEFT JOIN users doc ON doc.id = COALESCE(ii.provider_user_id, c.doctor_id, so.ordered_by, rx.prescribed_by)
     WHERE ${conds.join(' AND ')}${scope.sql}
     ORDER BY ii.id DESC
     LIMIT 100`,
    params
  );

  return {
    dimension,
    key,
    count: rows.length,
    rows: rows.map((r) => ({
      invoice_item_id: Number(r.invoice_item_id),
      invoice_id: Number(r.invoice_id),
      invoice_no: r.invoice_no,
      facility_id: r.facility_id ? Number(r.facility_id) : null,
      facility_name: r.facility_name,
      department_name: r.department_name,
      service_name: r.service_name,
      item_type: r.item_type,
      doctor_name: r.doctor_name,
      patient_no: canViewPatientIdentity ? r.patient_no : 'Restricted',
      patient_name: canViewPatientIdentity ? r.patient_name : 'Restricted',
      line_total: Number(r.line_total || 0),
      patient_share: Number(r.patient_share || 0),
      insurance_share: Number(r.insurance_share || 0),
      created_at: r.created_at,
    })),
  };
}

// ============================================================================
// 3. SAVED REPORTS (PERMISSION-REVALIDATED ON EVERY EXECUTION)
// ============================================================================

async function listSavedReports({ userId }) {
  const [rows] = await pool.execute(
    `SELECT sr.*, u.full_name AS created_by_name
     FROM saved_reports sr
     LEFT JOIN users u ON u.id = sr.created_by
     WHERE sr.created_by = ? OR sr.is_shared = 1
     ORDER BY sr.id DESC`,
    [userId]
  );
  return rows;
}

async function createSavedReport({
  name,
  description = null,
  reportType,
  filters = {},
  facilityId = null,
  departmentId = null,
  periodFrom = null,
  periodTo = null,
  isShared = false,
  allowedRoles = null,
  actorId,
  requestMeta = {},
}) {
  if (!name || !String(name).trim()) throw new AppError(400, 'Saved report name is required.', 'VALIDATION_ERROR');
  if (!REPORT_REQUIRED_PERMS[reportType]) throw new AppError(400, 'Invalid report_type.', 'VALIDATION_ERROR');

  const repNo = generateCode('RPT');
  const [ins] = await pool.execute(
    `INSERT INTO saved_reports
       (report_no, name, description, report_type, filters_json, facility_id, department_id, period_from, period_to, is_shared, allowed_roles_json, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      repNo,
      String(name).trim().slice(0, 150),
      description ? String(description).slice(0, 500) : null,
      reportType,
      JSON.stringify(filters || {}),
      facilityId || null,
      departmentId || null,
      periodFrom ? formatDateOnly(periodFrom) : null,
      periodTo ? formatDateOnly(periodTo) : null,
      isShared ? 1 : 0,
      Array.isArray(allowedRoles) ? JSON.stringify(allowedRoles) : null,
      actorId,
    ]
  );

  await logAuditEvent(
    {
      userId: actorId,
      action: 'create',
      tableName: 'saved_reports',
      recordId: ins.insertId,
      newValue: { report_no: repNo, report_type: reportType, is_shared: Boolean(isShared) },
      ...requestMeta,
    },
    null,
    { throwOnError: true }
  );

  const [rows] = await pool.execute(`SELECT * FROM saved_reports WHERE id = ?`, [ins.insertId]);
  return rows[0];
}

async function updateSavedReport({ reportId, name, description, filters, isShared, actorId, requestMeta = {} }) {
  const [rows] = await pool.execute(`SELECT * FROM saved_reports WHERE id = ? LIMIT 1`, [reportId]);
  if (rows.length === 0) throw new AppError(404, 'Saved report not found.', 'SAVED_REPORT_NOT_FOUND');
  if (Number(rows[0].created_by) !== Number(actorId)) {
    throw new AppError(403, 'Only the saved report owner may edit it.', 'FORBIDDEN');
  }
  await pool.execute(
    `UPDATE saved_reports SET name = ?, description = ?, filters_json = ?, is_shared = ?, updated_by = ? WHERE id = ?`,
    [
      name ? String(name).trim().slice(0, 150) : rows[0].name,
      description !== undefined ? (description ? String(description).slice(0, 500) : null) : rows[0].description,
      filters !== undefined ? JSON.stringify(filters || {}) : rows[0].filters_json,
      isShared !== undefined ? (isShared ? 1 : 0) : rows[0].is_shared,
      actorId,
      reportId,
    ]
  );
  await logAuditEvent(
    {
      userId: actorId,
      action: 'update',
      tableName: 'saved_reports',
      recordId: reportId,
      newValue: { name: name || rows[0].name },
      ...requestMeta,
    },
    null,
    { throwOnError: true }
  );
  const [updated] = await pool.execute(`SELECT * FROM saved_reports WHERE id = ?`, [reportId]);
  return updated[0];
}

async function deleteSavedReport({ reportId, actorId, requestMeta = {} }) {
  const [rows] = await pool.execute(`SELECT * FROM saved_reports WHERE id = ? LIMIT 1`, [reportId]);
  if (rows.length === 0) throw new AppError(404, 'Saved report not found.', 'SAVED_REPORT_NOT_FOUND');
  if (Number(rows[0].created_by) !== Number(actorId)) {
    throw new AppError(403, 'Only the saved report owner may delete it.', 'FORBIDDEN');
  }
  await pool.execute(`DELETE FROM saved_reports WHERE id = ?`, [reportId]);
  await logAuditEvent(
    {
      userId: actorId,
      action: 'delete',
      tableName: 'saved_reports',
      recordId: reportId,
      oldValue: { report_no: rows[0].report_no, name: rows[0].name },
      ...requestMeta,
    },
    null,
    { throwOnError: true }
  );
  return { deleted: true, id: Number(reportId) };
}

async function runReportByType({ reportType, params, user, scope, departmentId = null, departmentIds = null }) {
  const userPerms = Array.isArray(user?.permissions) ? user.permissions : [];
  const canViewPii = ['finance.patient_ar.view', 'finance.invoices.view', 'finance.approve', 'billing.manage'].some((p) =>
    userPerms.includes(p)
  );
  const base = {
    from: params.from || null,
    to: params.to || null,
    facilityId: scope.effectiveFacilityId,
    facilityIds: scope.effectiveFacilityIds,
    departmentId,
    departmentIds,
  };
  switch (reportType) {
    case 'management_overview':
      return managementFinanceService.getManagementOverview(base);
    case 'patient_ar':
      return managementFinanceService.getPatientOutstandingBalances(base);
    case 'insurance_receivables':
      return managementFinanceService.getInsuranceReceivables({ ...base, canViewPatientIdentity: canViewPii });
    case 'cashier_performance':
      return managementFinanceService.getCashierPerformance(base);
    case 'doctor_attribution':
      return getDoctorRevenueAttribution(base);
    case 'doctor_comparisons':
      return getDoctorPerformanceComparisons(base);
    case 'consolidated_dashboard':
      return getConsolidatedManagementDashboard(base);
    case 'cash_flow':
      return stage4cService.getCashFlowStatement({ dateFrom: base.from, dateTo: base.to, facilityId: base.facilityId, facilityIds: base.facilityIds });
    case 'trial_balance':
      return accountingService.getTrialBalance({ dateFrom: base.from, dateTo: base.to, facilityId: base.facilityId, facilityIds: base.facilityIds });
    case 'income_statement':
      return accountingService.getIncomeStatement({ dateFrom: base.from, dateTo: base.to, facilityId: base.facilityId, facilityIds: base.facilityIds });
    case 'balance_sheet':
      return accountingService.getBalanceSheet({ asOf: base.to, facilityId: base.facilityId, facilityIds: base.facilityIds });
    default:
      throw new AppError(400, 'Unsupported report_type.', 'VALIDATION_ERROR');
  }
}

async function executeSavedReport({ reportId, user, format = 'json' }) {
  const [rows] = await pool.execute(`SELECT * FROM saved_reports WHERE id = ? LIMIT 1`, [reportId]);
  if (rows.length === 0) throw new AppError(404, 'Saved report not found.', 'SAVED_REPORT_NOT_FOUND');
  const sr = rows[0];

  if (Number(sr.created_by) !== Number(user.id) && Number(sr.is_shared) !== 1) {
    throw new AppError(403, 'You do not have access to this private saved report.', 'FORBIDDEN');
  }

  const requiredPerms = REPORT_REQUIRED_PERMS[sr.report_type] || [];
  const userPerms = new Set(user?.permissions || []);
  if (!requiredPerms.some((p) => userPerms.has(p))) {
    await pool.execute(
      `INSERT INTO saved_report_executions (saved_report_id, executed_by, export_format, status) VALUES (?, ?, ?, 'denied')`,
      [reportId, user.id, format]
    );
    throw new AppError(403, 'You do not have permission to execute this report type.', 'FORBIDDEN');
  }

  // Enforce allowed_roles_json if configured on shared report
  if (sr.allowed_roles_json && Number(sr.created_by) !== Number(user.id)) {
    let allowedRoles = [];
    try { allowedRoles = JSON.parse(sr.allowed_roles_json) || []; } catch { allowedRoles = []; }
    if (Array.isArray(allowedRoles) && allowedRoles.length > 0) {
      const callerRoles = getUserRoleNames(user);
      const allowedSet = new Set(allowedRoles.map((r) => String(r).toLowerCase()));
      if (!callerRoles.some((r) => allowedSet.has(r))) {
        await pool.execute(
          `INSERT INTO saved_report_executions (saved_report_id, executed_by, export_format, status) VALUES (?, ?, ?, 'denied')`,
          [reportId, user.id, format]
        );
        throw new AppError(403, 'Your role is not authorized to execute this shared saved report.', 'FORBIDDEN');
      }
    }
  }

  // Enforce department scope if saved report or caller is department-scoped
  let effectiveDeptId = sr.department_id ? Number(sr.department_id) : null;
  let effectiveDeptIds = effectiveDeptId ? [effectiveDeptId] : null;
  const callerRoles = getUserRoleNames(user);
  if (callerRoles.includes('department_head')) {
    const assignedDepts = await getUserAssignedDepartments(user.id);
    if (assignedDepts.length === 0 || (effectiveDeptId && !assignedDepts.includes(effectiveDeptId))) {
      await pool.execute(
        `INSERT INTO saved_report_executions (saved_report_id, executed_by, department_scope_json, export_format, status) VALUES (?, ?, ?, ?, 'denied')`,
        [reportId, user.id, JSON.stringify(assignedDepts), format]
      );
      throw new AppError(403, 'You do not have access to the department configured on this saved report.', 'FORBIDDEN');
    }
    if (!effectiveDeptId) effectiveDeptIds = assignedDepts;
  }

  let scope;
  try {
    scope = resolveReportFacilityScope(user, requiredPerms, sr.facility_id);
  } catch (err) {
    await pool.execute(
      `INSERT INTO saved_report_executions (saved_report_id, executed_by, export_format, status) VALUES (?, ?, ?, 'denied')`,
      [reportId, user.id, format]
    );
    throw err;
  }

  const filters = sr.filters_json ? JSON.parse(sr.filters_json) : {};
  const data = await runReportByType({
    reportType: sr.report_type,
    params: {
      from: sr.period_from ? formatDateOnly(sr.period_from) : filters.from || null,
      to: sr.period_to ? formatDateOnly(sr.period_to) : filters.to || null,
    },
    user,
    scope,
    departmentId: effectiveDeptId,
    departmentIds: effectiveDeptIds,
  });

  await pool.execute(
    `INSERT INTO saved_report_executions (saved_report_id, executed_by, facility_scope_json, department_scope_json, export_format, status)
     VALUES (?, ?, ?, ?, ?, 'succeeded')`,
    [reportId, user.id, JSON.stringify(scope.effectiveFacilityIds || 'org_wide'), JSON.stringify(effectiveDeptIds || 'all'), format]
  );

  return { saved_report: sr, scope, data };
}

// ============================================================================
// 4. EXPORTS (CSV, EXCEL SPREADSHEETML, PDF) & PRINT-FRIENDLY OUTPUT
// ============================================================================

function flattenSummaryRows(reportType, data) {
  if (reportType === 'doctor_attribution' && Array.isArray(data.by_doctor)) {
    return data.by_doctor.map((d) => ({
      Doctor: d.doctor_name,
      Items: d.item_count,
      Attributed_Revenue_RWF: d.attributed_revenue,
      Patient_Share_RWF: d.patient_responsibility,
      Insurer_Share_RWF: d.insurer_responsibility,
      Collected_RWF: d.amount_collected,
      Outstanding_RWF: d.outstanding_receivable,
    }));
  }
  if (reportType === 'patient_ar' && Array.isArray(data.items)) {
    return data.items.map((x) => ({
      Invoice: x.invoice_no,
      Patient_No: x.patient_no,
      Patient_Name: x.patient_name,
      Remaining_Balance_RWF: x.remaining_patient_balance,
      Aging_Bucket: x.aging_bucket,
    }));
  }
  if (reportType === 'trial_balance' && Array.isArray(data.accounts)) {
    return data.accounts.map((a) => ({
      Code: a.account_code,
      Account: a.account_name,
      Type: a.account_type,
      Debit_RWF: a.total_debit,
      Credit_RWF: a.total_credit,
      Net_Balance_RWF: a.net_balance,
    }));
  }
  const summary = data.summary || data.kpis || data.operating_activities || data;
  return Object.entries(summary)
    .filter(([, v]) => typeof v !== 'object' || v === null)
    .map(([Metric, Value]) => ({ Metric, Value }));
}

function buildCsv(rows) {
  if (!rows.length) return 'Metric,Value\nNo Data,0\n';
  const headers = Object.keys(rows[0]);
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return [headers.map(esc).join(','), ...rows.map((r) => headers.map((h) => esc(r[h])).join(','))].join('\n');
}

function buildExcelXml(title, rows) {
  const headers = rows.length ? Object.keys(rows[0]) : ['Metric', 'Value'];
  const escXml = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const headerCells = headers.map((h) => `<Cell><Data ss:Type="String">${escXml(h)}</Data></Cell>`).join('');
  const bodyRows = rows
    .map((r) => `<Row>${headers.map((h) => `<Cell><Data ss:Type="${typeof r[h] === 'number' ? 'Number' : 'String'}">${escXml(r[h])}</Data></Cell>`).join('')}</Row>`)
    .join('');
  return `<?xml version="1.0"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Worksheet ss:Name="${escXml(title.slice(0, 30))}">
    <Table>
      <Row>${headerCells}</Row>
      ${bodyRows}
    </Table>
  </Worksheet>
</Workbook>`;
}

function buildMinimalPdf(title, lines) {
  const escPdf = (s) => String(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const textOps = [title, ...lines.slice(0, 35)]
    .map((ln, idx) => `BT /F1 ${idx === 0 ? 12 : 9} Tf 40 ${760 - idx * 18} Td (${escPdf(ln)}) Tj ET`)
    .join('\n');
  const stream = Buffer.from(textOps, 'utf8');
  const objs = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj\n',
    '4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n',
    `5 0 obj << /Length ${stream.length} >> stream\n${textOps}\nendstream endobj\n`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const o of objs) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += o;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

function buildPrintHtml({ reportType, scopeLabel, periodLabel, rows }) {
  const headers = rows.length ? Object.keys(rows[0]) : ['Metric', 'Value'];
  const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>MEDLINK Financial Report — ${esc(reportType)}</title>
<style>body{font-family:Arial,sans-serif;margin:24px;color:#0f172a}table{border-collapse:collapse;width:100%;margin-top:12px}th,td{border:1px solid #cbd5e1;padding:6px 8px;font-size:12px;text-align:left}th{background:#f1f5f9}.conf{font-size:11px;color:#991b1b;font-weight:bold}</style>
</head>
<body>
  <div class="conf">CONFIDENTIAL — AUTHORIZED MEDLINK HOSPITAL FINANCE USE ONLY</div>
  <h2>MEDLINK Financial Report: ${esc(reportType)}</h2>
  <p>Period: ${esc(periodLabel)} | Facility Scope: ${esc(scopeLabel)}</p>
  <table>
    <thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${headers.map((h) => `<td>${esc(r[h])}</td>`).join('')}</tr>`).join('')}</tbody>
  </table>
</body></html>`;
}

async function generateReportArtifact({ reportType, format = 'csv', params, user, scope }) {
  if (!['csv', 'excel', 'pdf', 'print'].includes(format)) {
    throw new AppError(400, 'format must be csv, excel, pdf, or print.', 'VALIDATION_ERROR');
  }
  const data = await runReportByType({ reportType, params, user, scope });
  const rows = flattenSummaryRows(reportType, data);
  const periodLabel = `${params.from || 'All time'} to ${params.to || new Date().toISOString().slice(0, 10)}`;
  const scopeLabel = Array.isArray(scope.effectiveFacilityIds) ? `Facilities [${scope.effectiveFacilityIds.join(', ')}]` : 'Consolidated (Authorized Org-Wide)';

  if (format === 'csv') {
    return { contentType: 'text/csv; charset=utf-8', filename: `medlink-${reportType}.csv`, body: buildCsv(rows) };
  }
  if (format === 'excel') {
    return { contentType: 'application/vnd.ms-excel; charset=utf-8', filename: `medlink-${reportType}.xls`, body: buildExcelXml(reportType, rows) };
  }
  if (format === 'pdf') {
    const lines = [
      `CONFIDENTIAL - MEDLINK FINANCE | Period: ${periodLabel} | Scope: ${scopeLabel}`,
      ...rows.map((r) => Object.entries(r).map(([k, v]) => `${k}: ${v}`).join(' | ')),
    ];
    return { contentType: 'application/pdf', filename: `medlink-${reportType}.pdf`, body: buildMinimalPdf(`MEDLINK Report: ${reportType}`, lines) };
  }
  return { contentType: 'text/html; charset=utf-8', filename: null, body: buildPrintHtml({ reportType, scopeLabel, periodLabel, rows }) };
}

module.exports = {
  REPORT_REQUIRED_PERMS,
  getDoctorRevenueAttribution,
  getDoctorPerformanceComparisons,
  getConsolidatedManagementDashboard,
  getReportDrilldown,
  listSavedReports,
  createSavedReport,
  updateSavedReport,
  deleteSavedReport,
  executeSavedReport,
  generateReportArtifact,
};
