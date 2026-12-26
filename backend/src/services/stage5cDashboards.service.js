const { pool } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { toCents, fromCents } = require('../utils/money');
const accountingService = require('./accounting.service');
const stage4fService = require('./stage4fSubledgers.service');

function formatDateOnlyLocal(val) {
  if (!val) return null;
  if (val instanceof Date) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(val).slice(0, 10);
}

function resolveEffFacIds(facilityId = null, facilityIds = null) {
  if (Array.isArray(facilityIds)) {
    return facilityIds.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  }
  if (facilityId) {
    const n = Number(facilityId);
    return Number.isInteger(n) && n > 0 ? [n] : [];
  }
  return null;
}

function facInSql(col, effFacIds, params) {
  if (!Array.isArray(effFacIds)) return '';
  if (effFacIds.length === 0) return ' AND 1=0';
  params.push(...effFacIds);
  return ` AND ${col} IN (${effFacIds.map(() => '?').join(',')})`;
}

// ============================================================================
// 1. HR MANAGEMENT DASHBOARD (No private salary/bank PII exposed)
// ============================================================================

async function getHrDashboard({ facilityId = null, facilityIds = null, departmentId = null, from = null, to = null, employeeStatus = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const fFrom = formatDateOnlyLocal(from) || '2000-01-01';
  const fTo = formatDateOnlyLocal(to) || '2099-12-31';

  const empParams = [];
  let empWhere = 'WHERE 1=1' + facInSql('e.facility_id', effFacIds, empParams);
  if (departmentId) {
    empWhere += ' AND e.department_id = ?';
    empParams.push(Number(departmentId));
  }
  if (employeeStatus) {
    empWhere += ' AND e.status = ?';
    empParams.push(String(employeeStatus));
  }

  const [[workforce]] = await pool.execute(
    `SELECT
       COUNT(*) AS total_employees,
       SUM(CASE WHEN e.status = 'active' THEN 1 ELSE 0 END) AS active_employees,
       SUM(CASE WHEN e.status <> 'active' THEN 1 ELSE 0 END) AS inactive_employees,
       SUM(CASE WHEN e.hire_date BETWEEN ? AND ? THEN 1 ELSE 0 END) AS new_hires_in_period
     FROM hr_employees e
     ${empWhere}`,
    [fFrom, fTo, ...empParams]
  );

  const [byDepartment] = await pool.execute(
    `SELECT COALESCE(d.id, 0) AS department_id, COALESCE(d.name, 'Unassigned') AS department_name, COUNT(*) AS employee_count
     FROM hr_employees e
     LEFT JOIN departments d ON d.id = e.department_id
     ${empWhere}
     GROUP BY d.id, d.name
     ORDER BY employee_count DESC`,
    empParams
  );

  const [byFacility] = await pool.execute(
    `SELECT f.id AS facility_id, f.name AS facility_name, COUNT(*) AS employee_count
     FROM hr_employees e
     JOIN facilities f ON f.id = e.facility_id
     ${empWhere}
     GROUP BY f.id, f.name
     ORDER BY employee_count DESC`,
    empParams
  );

  const [byEmploymentType] = await pool.execute(
    `SELECT e.employment_type, COUNT(*) AS employee_count
     FROM hr_employees e
     ${empWhere}
     GROUP BY e.employment_type`,
    empParams
  );

  const [byStatus] = await pool.execute(
    `SELECT e.status, COUNT(*) AS employee_count
     FROM hr_employees e
     ${empWhere}
     GROUP BY e.status`,
    empParams
  );

  const [expiringContracts] = await pool.execute(
    `SELECT c.id, c.contract_no, c.contract_type, c.end_date, e.id AS employee_id, e.employee_no, e.full_name,
            f.name AS facility_name, COALESCE(d.name, 'Unassigned') AS department_name
     FROM hr_contracts c
     JOIN hr_employees e ON e.id = c.employee_id
     JOIN facilities f ON f.id = e.facility_id
     LEFT JOIN departments d ON d.id = e.department_id
     ${empWhere} AND c.status = 'active' AND c.end_date IS NOT NULL AND c.end_date BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 45 DAY)
     ORDER BY c.end_date ASC
     LIMIT 50`,
    empParams
  );

  // Attendance analytics
  const attParams = [fFrom, fTo];
  let attWhere = 'WHERE a.attendance_date BETWEEN ? AND ?' + facInSql('a.facility_id', effFacIds, attParams);
  if (departmentId) {
    attWhere += ' AND a.department_id = ?';
    attParams.push(Number(departmentId));
  }

  const [[attendanceSummary]] = await pool.execute(
    `SELECT
       COUNT(*) AS total_records,
       SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) AS present_count,
       SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS absent_count,
       SUM(CASE WHEN a.status = 'late' THEN 1 ELSE 0 END) AS late_count,
       SUM(CASE WHEN a.status = 'on_leave' THEN 1 ELSE 0 END) AS on_leave_count,
       COALESCE(SUM(a.overtime_hours), 0) AS total_overtime_hours
     FROM hr_attendance a
     ${attWhere}`,
    attParams
  );

  const [attendanceTrends] = await pool.execute(
    `SELECT a.attendance_date,
            SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) AS present_count,
            SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS absent_count,
            SUM(CASE WHEN a.status = 'late' THEN 1 ELSE 0 END) AS late_count,
            COALESCE(SUM(a.overtime_hours), 0) AS overtime_hours
     FROM hr_attendance a
     ${attWhere}
     GROUP BY a.attendance_date
     ORDER BY a.attendance_date DESC
     LIMIT 31`,
    attParams
  );

  // Leave analytics
  const lvParams = [fFrom, fTo];
  let lvWhere = 'WHERE lr.start_date <= ? AND lr.end_date >= ?' + facInSql('lr.facility_id', effFacIds, lvParams);
  if (departmentId) {
    lvWhere += ' AND lr.department_id = ?';
    lvParams.push(Number(departmentId));
  }

  const [[leaveSummary]] = await pool.execute(
    `SELECT
       COUNT(*) AS total_requests,
       SUM(CASE WHEN lr.status = 'pending' THEN 1 ELSE 0 END) AS pending_count,
       SUM(CASE WHEN lr.status = 'approved' THEN 1 ELSE 0 END) AS approved_count,
       SUM(CASE WHEN lr.status = 'rejected' THEN 1 ELSE 0 END) AS rejected_count,
       COALESCE(SUM(CASE WHEN lr.status = 'approved' THEN lr.days_requested ELSE 0 END), 0) AS approved_days
     FROM hr_leave_requests lr
     ${lvWhere}`,
    [fTo, fFrom, ...lvParams.slice(2)]
  );

  const [leaveByType] = await pool.execute(
    `SELECT lt.code, lt.name AS leave_type_name, lt.is_paid,
            COUNT(*) AS request_count,
            COALESCE(SUM(CASE WHEN lr.status = 'approved' THEN lr.days_requested ELSE 0 END), 0) AS approved_days
     FROM hr_leave_requests lr
     JOIN hr_leave_types lt ON lt.id = lr.leave_type_id
     ${lvWhere}
     GROUP BY lt.id, lt.code, lt.name, lt.is_paid`,
    [fTo, fFrom, ...lvParams.slice(2)]
  );

  const curLvParams = [];
  let curLvWhere = "WHERE lr.status = 'approved' AND CURDATE() BETWEEN lr.start_date AND lr.end_date" + facInSql('lr.facility_id', effFacIds, curLvParams);
  if (departmentId) {
    curLvWhere += ' AND lr.department_id = ?';
    curLvParams.push(Number(departmentId));
  }
  const [[currentlyOnLeave]] = await pool.execute(
    `SELECT COUNT(DISTINCT lr.employee_id) AS employees_on_leave FROM hr_leave_requests lr ${curLvWhere}`,
    curLvParams
  );

  return {
    generated_at: new Date().toISOString(),
    period: { from: formatDateOnlyLocal(from), to: formatDateOnlyLocal(to) },
    workforce: {
      total_employees: Number(workforce?.total_employees || 0),
      active_employees: Number(workforce?.active_employees || 0),
      inactive_employees: Number(workforce?.inactive_employees || 0),
      new_hires_in_period: Number(workforce?.new_hires_in_period || 0),
      by_department: byDepartment.map((r) => ({ ...r, employee_count: Number(r.employee_count) })),
      by_facility: byFacility.map((r) => ({ ...r, employee_count: Number(r.employee_count) })),
      by_employment_type: byEmploymentType.map((r) => ({ ...r, employee_count: Number(r.employee_count) })),
      by_status: byStatus.map((r) => ({ ...r, employee_count: Number(r.employee_count) })),
      expiring_contracts: expiringContracts,
    },
    attendance: {
      total_records: Number(attendanceSummary?.total_records || 0),
      present_count: Number(attendanceSummary?.present_count || 0),
      absent_count: Number(attendanceSummary?.absent_count || 0),
      late_count: Number(attendanceSummary?.late_count || 0),
      on_leave_count: Number(attendanceSummary?.on_leave_count || 0),
      total_overtime_hours: Number(attendanceSummary?.total_overtime_hours || 0),
      trends: attendanceTrends.map((r) => ({
        date: formatDateOnlyLocal(r.attendance_date),
        present_count: Number(r.present_count),
        absent_count: Number(r.absent_count),
        late_count: Number(r.late_count),
        overtime_hours: Number(r.overtime_hours),
      })),
    },
    leave: {
      total_requests: Number(leaveSummary?.total_requests || 0),
      pending_count: Number(leaveSummary?.pending_count || 0),
      approved_count: Number(leaveSummary?.approved_count || 0),
      rejected_count: Number(leaveSummary?.rejected_count || 0),
      approved_days: Number(leaveSummary?.approved_days || 0),
      employees_currently_on_leave: Number(currentlyOnLeave?.employees_on_leave || 0),
      by_type: leaveByType.map((r) => ({
        code: r.code,
        leave_type_name: r.leave_type_name,
        is_paid: Boolean(r.is_paid),
        request_count: Number(r.request_count),
        approved_days: Number(r.approved_days),
      })),
    },
  };
}

// ============================================================================
// 2. PAYROLL MANAGEMENT DASHBOARD & REGISTER (Confidentiality enforced)
// ============================================================================

async function getPayrollDashboard({
  facilityId = null,
  facilityIds = null,
  departmentId = null,
  periodId = null,
  from = null,
  to = null,
  page = 1,
  limit = 25,
  search = null,
} = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const runParams = [];
  let runWhere = 'WHERE 1=1' + facInSql('pr.facility_id', effFacIds, runParams);
  if (periodId) {
    runWhere += ' AND pr.period_id = ?';
    runParams.push(Number(periodId));
  }
  if (from) {
    runWhere += ' AND pp.start_date >= ?';
    runParams.push(formatDateOnlyLocal(from));
  }
  if (to) {
    runWhere += ' AND pp.end_date <= ?';
    runParams.push(formatDateOnlyLocal(to));
  }

  const [[kpis]] = await pool.execute(
    `SELECT
       COUNT(*) AS run_count,
       COALESCE(SUM(pr.total_gross), 0) AS total_gross,
       COALESCE(SUM(pr.total_net_pay), 0) AS total_net_pay,
       COALESCE(SUM(pr.total_statutory_deductions + pr.total_other_deductions), 0) AS total_deductions,
       COALESCE(SUM(pr.total_employer_contributions), 0) AS total_employer_contributions,
       COALESCE(SUM(CASE WHEN pr.status = 'draft' THEN pr.total_net_pay ELSE 0 END), 0) AS awaiting_approval_net,
       COALESCE(SUM(CASE WHEN pr.status = 'approved' THEN pr.total_net_pay ELSE 0 END), 0) AS approved_unpaid_net,
       COALESCE(SUM(CASE WHEN pr.status = 'paid' THEN pr.total_net_pay ELSE 0 END), 0) AS paid_net,
       COALESCE(SUM(CASE WHEN pr.status IN ('approved', 'paid') THEN pr.total_statutory_deductions + pr.total_employer_contributions ELSE 0 END), 0) AS total_statutory_liabilities,
       COALESCE(SUM(CASE WHEN pr.status IN ('approved', 'paid') THEN pr.total_other_deductions ELSE 0 END), 0) AS total_other_liabilities
     FROM payroll_runs pr
     JOIN payroll_periods pp ON pp.id = pr.period_id
     ${runWhere}`,
    runParams
  );

  const [periodComparison] = await pool.execute(
    `SELECT pp.id AS period_id, pp.period_code, pp.period_name, pp.start_date, pp.end_date,
            pr.id AS run_id, pr.run_no, pr.status, f.name AS facility_name,
            pr.total_gross, pr.total_net_pay, pr.total_employer_contributions
     FROM payroll_runs pr
     JOIN payroll_periods pp ON pp.id = pr.period_id
     JOIN facilities f ON f.id = pr.facility_id
     ${runWhere}
     ORDER BY pp.start_date DESC, pr.id DESC
     LIMIT 24`,
    runParams
  );

  // Department payroll summary (from payroll_run_items joined to hr_employees)
  const deptParams = [...runParams];
  let deptExtra = '';
  if (departmentId) {
    deptExtra = ' AND e.department_id = ?';
    deptParams.push(Number(departmentId));
  }
  const [byDepartment] = await pool.execute(
    `SELECT COALESCE(d.id, 0) AS department_id, COALESCE(d.name, 'Unassigned') AS department_name,
            COUNT(DISTINCT pri.employee_id) AS employee_count,
            COALESCE(SUM(pri.gross_pay), 0) AS total_gross,
            COALESCE(SUM(pri.net_pay), 0) AS total_net_pay,
            COALESCE(SUM(pri.employer_contributions), 0) AS total_employer_contributions
     FROM payroll_run_items pri
     JOIN payroll_runs pr ON pr.id = pri.run_id
     JOIN payroll_periods pp ON pp.id = pr.period_id
     JOIN hr_employees e ON e.id = pri.employee_id
     LEFT JOIN departments d ON d.id = e.department_id
     ${runWhere}${deptExtra}
     GROUP BY d.id, d.name
     ORDER BY total_gross DESC`,
    deptParams
  );

  // Paginated payroll register
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 25));
  const offset = (safePage - 1) * safeLimit;
  const regParams = [...deptParams];
  let searchSql = '';
  if (search && String(search).trim()) {
    const q = `%${String(search).trim()}%`;
    searchSql = ' AND (e.full_name LIKE ? OR e.employee_no LIKE ? OR pr.run_no LIKE ?)';
    regParams.push(q, q, q);
  }

  const [[regCount]] = await pool.execute(
    `SELECT COUNT(*) AS cnt
     FROM payroll_run_items pri
     JOIN payroll_runs pr ON pr.id = pri.run_id
     JOIN payroll_periods pp ON pp.id = pr.period_id
     JOIN hr_employees e ON e.id = pri.employee_id
     ${runWhere}${deptExtra}${searchSql}`,
    regParams
  );

  const [registerRows] = await pool.execute(
    `SELECT pri.*, pr.run_no, pr.status AS run_status, pp.period_code, pp.period_name,
            e.employee_no, e.full_name, e.job_title, COALESCE(d.name, 'Unassigned') AS department_name
     FROM payroll_run_items pri
     JOIN payroll_runs pr ON pr.id = pri.run_id
     JOIN payroll_periods pp ON pp.id = pr.period_id
     JOIN hr_employees e ON e.id = pri.employee_id
     LEFT JOIN departments d ON d.id = e.department_id
     ${runWhere}${deptExtra}${searchSql}
     ORDER BY pp.start_date DESC, pr.id DESC, e.full_name ASC
     LIMIT ${safeLimit} OFFSET ${offset}`,
    regParams
  );

  // Reconcile against GL (5030, 5035, 2150, 2160, 2170)
  const tb = await accountingService.getTrialBalance({ dateFrom: from, dateTo: to, facilityId, facilityIds: effFacIds });
  const glByCode = Object.fromEntries((tb.accounts || []).map((a) => [a.account_code, a]));

  const gl5030 = Number(glByCode['5030']?.net_balance || 0);
  const gl5035 = Number(glByCode['5035']?.net_balance || 0);
  const gl2150 = Number(glByCode['2150']?.net_balance || 0);
  const gl2160 = Number(glByCode['2160']?.net_balance || 0);
  const gl2170 = Number(glByCode['2170']?.net_balance || 0);

  return {
    generated_at: new Date().toISOString(),
    period: { from: formatDateOnlyLocal(from), to: formatDateOnlyLocal(to), period_id: periodId ? Number(periodId) : null },
    kpis: {
      run_count: Number(kpis?.run_count || 0),
      total_gross: Number(kpis?.total_gross || 0),
      total_net_pay: Number(kpis?.total_net_pay || 0),
      total_deductions: Number(kpis?.total_deductions || 0),
      total_employer_contributions: Number(kpis?.total_employer_contributions || 0),
      awaiting_approval_net: Number(kpis?.awaiting_approval_net || 0),
      approved_unpaid_net: Number(kpis?.approved_unpaid_net || 0),
      paid_net: Number(kpis?.paid_net || 0),
      total_statutory_liabilities: Number(kpis?.total_statutory_liabilities || 0),
      total_other_liabilities: Number(kpis?.total_other_liabilities || 0),
    },
    gl_reconciliation: {
      gl_5030_salaries_expense: gl5030,
      gl_5035_employer_contributions: gl5035,
      gl_2150_net_salaries_payable: gl2150,
      gl_2160_statutory_payable: gl2160,
      gl_2170_other_deductions_payable: gl2170,
      unpaid_payroll_matches_2150: Number(kpis?.approved_unpaid_net || 0) === gl2150,
    },
    period_comparison: periodComparison.map((r) => ({
      ...r,
      start_date: formatDateOnlyLocal(r.start_date),
      end_date: formatDateOnlyLocal(r.end_date),
      total_gross: Number(r.total_gross),
      total_net_pay: Number(r.total_net_pay),
      total_employer_contributions: Number(r.total_employer_contributions),
    })),
    by_department: byDepartment.map((r) => ({
      department_id: Number(r.department_id),
      department_name: r.department_name,
      employee_count: Number(r.employee_count),
      total_gross: Number(r.total_gross),
      total_net_pay: Number(r.total_net_pay),
      total_employer_contributions: Number(r.total_employer_contributions),
    })),
    register: {
      items: registerRows,
      pagination: { page: safePage, limit: safeLimit, total: Number(regCount?.cnt || 0) },
    },
  };
}

// ============================================================================
// 3. PROCUREMENT MANAGEMENT DASHBOARD
// ============================================================================

async function getProcurementDashboard({
  facilityId = null,
  facilityIds = null,
  departmentId = null,
  supplierId = null,
  procurementStatus = null,
  from = null,
  to = null,
} = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const fFrom = formatDateOnlyLocal(from) || '2000-01-01';
  const fTo = formatDateOnlyLocal(to) || '2099-12-31';

  // PR Overview
  const prParams = [fFrom, fTo];
  let prWhere = 'WHERE DATE(pr.created_at) BETWEEN ? AND ?' + facInSql('pr.facility_id', effFacIds, prParams);
  if (departmentId) {
    prWhere += ' AND pr.department_id = ?';
    prParams.push(Number(departmentId));
  }
  if (procurementStatus) {
    prWhere += ' AND pr.status = ?';
    prParams.push(String(procurementStatus));
  }

  const [[prOverview]] = await pool.execute(
    `SELECT
       COUNT(*) AS total_prs,
       SUM(CASE WHEN pr.status IN ('draft','submitted') THEN 1 ELSE 0 END) AS pending_prs,
       SUM(CASE WHEN pr.status IN ('approved','converted') THEN 1 ELSE 0 END) AS approved_prs,
       SUM(CASE WHEN pr.status = 'rejected' THEN 1 ELSE 0 END) AS rejected_prs,
       ROUND(AVG(CASE WHEN pr.approved_at IS NOT NULL THEN TIMESTAMPDIFF(HOUR, pr.created_at, pr.approved_at) ELSE NULL END), 2) AS avg_approval_hours
     FROM procurement_purchase_requests pr
     ${prWhere}`,
    prParams
  );

  // PO Overview (Note: approved POs are commitments, NOT GL expenses)
  const poParams = [fFrom, fTo];
  let poWhere = 'WHERE po.order_date BETWEEN ? AND ?' + facInSql('po.facility_id', effFacIds, poParams);
  if (supplierId) {
    poWhere += ' AND po.vendor_id = ?';
    poParams.push(Number(supplierId));
  }
  if (procurementStatus) {
    poWhere += ' AND po.status = ?';
    poParams.push(String(procurementStatus));
  }

  const [[poOverview]] = await pool.execute(
    `SELECT
       COUNT(*) AS total_pos,
       SUM(CASE WHEN po.status IN ('draft','approved') THEN 1 ELSE 0 END) AS outstanding_pos,
       SUM(CASE WHEN po.status = 'partially_received' THEN 1 ELSE 0 END) AS partially_received_pos,
       SUM(CASE WHEN po.status = 'received' THEN 1 ELSE 0 END) AS completed_pos,
       SUM(CASE WHEN po.status IN ('approved','partially_received') AND po.expected_delivery_date IS NOT NULL AND po.expected_delivery_date < CURDATE() THEN 1 ELSE 0 END) AS overdue_pos,
       COALESCE(SUM(CASE WHEN po.status <> 'cancelled' THEN po.total_amount ELSE 0 END), 0) AS committed_po_value
     FROM procurement_purchase_orders po
     ${poWhere}`,
    poParams
  );

  const [bySupplier] = await pool.execute(
    `SELECT v.id AS vendor_id, v.vendor_code, v.name AS vendor_name, COUNT(*) AS po_count,
            COALESCE(SUM(po.total_amount), 0) AS total_ordered_value
     FROM procurement_purchase_orders po
     JOIN ap_vendors v ON v.id = po.vendor_id
     ${poWhere} AND po.status <> 'cancelled'
     GROUP BY v.id, v.vendor_code, v.name
     ORDER BY total_ordered_value DESC
     LIMIT 20`,
    poParams
  );

  const [byFacility] = await pool.execute(
    `SELECT f.id AS facility_id, f.name AS facility_name, COUNT(*) AS po_count,
            COALESCE(SUM(po.total_amount), 0) AS total_ordered_value
     FROM procurement_purchase_orders po
     JOIN facilities f ON f.id = po.facility_id
     ${poWhere} AND po.status <> 'cancelled'
     GROUP BY f.id, f.name
     ORDER BY total_ordered_value DESC`,
    poParams
  );

  const [topItems] = await pool.execute(
    `SELECT poi.item_category, poi.item_description,
            SUM(poi.ordered_qty) AS total_ordered_qty,
            SUM(poi.received_qty) AS total_received_qty,
            COALESCE(SUM(poi.line_total), 0) AS total_ordered_value
     FROM procurement_purchase_order_items poi
     JOIN procurement_purchase_orders po ON po.id = poi.po_id
     ${poWhere} AND po.status <> 'cancelled'
     GROUP BY poi.item_category, poi.item_description
     ORDER BY total_ordered_value DESC
     LIMIT 15`,
    poParams
  );

  // Goods Receiving (GRN)
  const grnParams = [fFrom, fTo];
  let grnWhere = 'WHERE g.received_date BETWEEN ? AND ?' + facInSql('g.facility_id', effFacIds, grnParams);
  if (supplierId) {
    grnWhere += ' AND po.vendor_id = ?';
    grnParams.push(Number(supplierId));
  }

  const [[receiving]] = await pool.execute(
    `SELECT
       COUNT(DISTINCT g.id) AS total_grns,
       COALESCE(SUM(gi.received_qty), 0) AS total_received_qty,
       COALESCE(SUM(gi.rejected_qty), 0) AS total_rejected_qty,
       COALESCE(SUM(gi.damaged_qty), 0) AS total_damaged_qty,
       COALESCE(SUM(gi.received_qty * gi.unit_cost), 0) AS total_received_value
     FROM procurement_grns g
     JOIN procurement_purchase_orders po ON po.id = g.po_id
     JOIN procurement_grn_items gi ON gi.grn_id = g.id
     ${grnWhere}`,
    grnParams
  );

  const [[outstandingQty]] = await pool.execute(
    `SELECT COALESCE(SUM(GREATEST(0, poi.ordered_qty - poi.received_qty)), 0) AS outstanding_qty
     FROM procurement_purchase_order_items poi
     JOIN procurement_purchase_orders po ON po.id = poi.po_id
     ${poWhere} AND po.status IN ('approved', 'partially_received')`,
    poParams
  );

  return {
    generated_at: new Date().toISOString(),
    period: { from: formatDateOnlyLocal(from), to: formatDateOnlyLocal(to) },
    purchase_requests: {
      total_prs: Number(prOverview?.total_prs || 0),
      pending_prs: Number(prOverview?.pending_prs || 0),
      approved_prs: Number(prOverview?.approved_prs || 0),
      rejected_prs: Number(prOverview?.rejected_prs || 0),
      avg_approval_hours: prOverview?.avg_approval_hours !== null ? Number(prOverview.avg_approval_hours) : null,
    },
    purchase_orders: {
      total_pos: Number(poOverview?.total_pos || 0),
      outstanding_pos: Number(poOverview?.outstanding_pos || 0),
      partially_received_pos: Number(poOverview?.partially_received_pos || 0),
      completed_pos: Number(poOverview?.completed_pos || 0),
      overdue_pos: Number(poOverview?.overdue_pos || 0),
      committed_po_value: Number(poOverview?.committed_po_value || 0),
    },
    receiving: {
      total_grns: Number(receiving?.total_grns || 0),
      total_received_qty: Number(receiving?.total_received_qty || 0),
      outstanding_qty: Number(outstandingQty?.outstanding_qty || 0),
      total_rejected_qty: Number(receiving?.total_rejected_qty || 0),
      total_damaged_qty: Number(receiving?.total_damaged_qty || 0),
      total_received_value: Number(receiving?.total_received_value || 0),
    },
    by_supplier: bySupplier.map((r) => ({ ...r, po_count: Number(r.po_count), total_ordered_value: Number(r.total_ordered_value) })),
    by_facility: byFacility.map((r) => ({ ...r, po_count: Number(r.po_count), total_ordered_value: Number(r.total_ordered_value) })),
    top_items: topItems.map((r) => ({
      ...r,
      total_ordered_qty: Number(r.total_ordered_qty),
      total_received_qty: Number(r.total_received_qty),
      total_ordered_value: Number(r.total_ordered_value),
    })),
  };
}

// ============================================================================
// 4. SUPPLIER & ACCOUNTS PAYABLE DASHBOARD
// ============================================================================

async function getSupplierApDashboard({ facilityId = null, facilityIds = null, supplierId = null, from = null, to = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const [[supAgg]] = await pool.execute(
    `SELECT COUNT(*) AS total_suppliers,
            SUM(CASE WHEN is_active = 1 AND (status IS NULL OR status = 'active') THEN 1 ELSE 0 END) AS active_suppliers
     FROM ap_vendors`
  );

  const billParams = [];
  let billWhere = 'WHERE 1=1' + facInSql('b.facility_id', effFacIds, billParams);
  if (supplierId) {
    billWhere += ' AND b.vendor_id = ?';
    billParams.push(Number(supplierId));
  }
  if (from) {
    billWhere += ' AND b.bill_date >= ?';
    billParams.push(formatDateOnlyLocal(from));
  }
  if (to) {
    billWhere += ' AND b.bill_date <= ?';
    billParams.push(formatDateOnlyLocal(to));
  }

  const [[apSummary]] = await pool.execute(
    `SELECT
       COUNT(*) AS total_bills,
       SUM(CASE WHEN b.status = 'pending_approval' THEN 1 ELSE 0 END) AS pending_approval_count,
       SUM(CASE WHEN b.status IN ('approved','partial') THEN 1 ELSE 0 END) AS open_unpaid_count,
       SUM(CASE WHEN b.status = 'paid' THEN 1 ELSE 0 END) AS paid_count,
       COALESCE(SUM(CASE WHEN b.status IN ('approved','partial') THEN b.total_amount - b.paid_amount ELSE 0 END), 0) AS open_payable_balance,
       COALESCE(SUM(CASE WHEN b.status IN ('approved','partial','paid') THEN b.paid_amount ELSE 0 END), 0) AS total_paid_amount
     FROM ap_bills b
     ${billWhere}`,
    billParams
  );

  const [[aging]] = await pool.execute(
    `SELECT
       COALESCE(SUM(CASE WHEN b.due_date >= CURDATE() THEN b.total_amount - b.paid_amount ELSE 0 END), 0) AS current_not_due,
       COALESCE(SUM(CASE WHEN DATEDIFF(CURDATE(), b.due_date) BETWEEN 1 AND 30 THEN b.total_amount - b.paid_amount ELSE 0 END), 0) AS days_1_30,
       COALESCE(SUM(CASE WHEN DATEDIFF(CURDATE(), b.due_date) BETWEEN 31 AND 60 THEN b.total_amount - b.paid_amount ELSE 0 END), 0) AS days_31_60,
       COALESCE(SUM(CASE WHEN DATEDIFF(CURDATE(), b.due_date) BETWEEN 61 AND 90 THEN b.total_amount - b.paid_amount ELSE 0 END), 0) AS days_61_90,
       COALESCE(SUM(CASE WHEN DATEDIFF(CURDATE(), b.due_date) > 90 THEN b.total_amount - b.paid_amount ELSE 0 END), 0) AS days_90_plus
     FROM ap_bills b
     ${billWhere} AND b.status IN ('approved', 'partial')`,
    billParams
  );

  const [supplierBalances] = await pool.execute(
    `SELECT v.id AS vendor_id, v.vendor_code, v.name AS vendor_name, v.supplier_category,
            COUNT(b.id) AS bill_count,
            COALESCE(SUM(CASE WHEN b.status IN ('approved','partial','paid') THEN b.total_amount ELSE 0 END), 0) AS total_invoiced,
            COALESCE(SUM(CASE WHEN b.status IN ('approved','partial','paid') THEN b.paid_amount ELSE 0 END), 0) AS total_paid,
            COALESCE(SUM(CASE WHEN b.status IN ('approved','partial') THEN b.total_amount - b.paid_amount ELSE 0 END), 0) AS outstanding_balance
     FROM ap_vendors v
     LEFT JOIN ap_bills b ON b.vendor_id = v.id${effFacIds ? facInSql('b.facility_id', effFacIds, []) : ''}
     WHERE 1=1${supplierId ? ' AND v.id = ?' : ''}
     GROUP BY v.id, v.vendor_code, v.name, v.supplier_category
     ORDER BY outstanding_balance DESC, total_invoiced DESC
     LIMIT 30`,
    [...(effFacIds || []), ...(supplierId ? [Number(supplierId)] : [])]
  );

  const tb = await accountingService.getTrialBalance({ dateFrom: from, dateTo: to, facilityId, facilityIds: effFacIds });
  const glByCode = Object.fromEntries((tb.accounts || []).map((a) => [a.account_code, a]));
  const gl2010 = Number(glByCode['2010']?.net_balance || 0);

  return {
    generated_at: new Date().toISOString(),
    period: { from: formatDateOnlyLocal(from), to: formatDateOnlyLocal(to) },
    suppliers: {
      total_suppliers: Number(supAgg?.total_suppliers || 0),
      active_suppliers: Number(supAgg?.active_suppliers || 0),
    },
    ap_summary: {
      total_bills: Number(apSummary?.total_bills || 0),
      pending_approval_count: Number(apSummary?.pending_approval_count || 0),
      open_unpaid_count: Number(apSummary?.open_unpaid_count || 0),
      paid_count: Number(apSummary?.paid_count || 0),
      open_payable_balance: Number(apSummary?.open_payable_balance || 0),
      total_paid_amount: Number(apSummary?.total_paid_amount || 0),
      gl_2010_accounts_payable: gl2010,
      reconciled_to_gl_2010: Number(apSummary?.open_payable_balance || 0) === gl2010,
    },
    aging: {
      current_not_due: Number(aging?.current_not_due || 0),
      days_1_30: Number(aging?.days_1_30 || 0),
      days_31_60: Number(aging?.days_31_60 || 0),
      days_61_90: Number(aging?.days_61_90 || 0),
      days_90_plus: Number(aging?.days_90_plus || 0),
    },
    supplier_balances: supplierBalances.map((r) => ({
      ...r,
      bill_count: Number(r.bill_count),
      total_invoiced: Number(r.total_invoiced),
      total_paid: Number(r.total_paid),
      outstanding_balance: Number(r.outstanding_balance),
    })),
  };
}

// ============================================================================
// 5. INVENTORY PURCHASING ANALYTICS (Reuses Stage 4F Inventory Valuation)
// ============================================================================

async function getInventoryPurchasingDashboard({ facilityId = null, facilityIds = null, from = null, to = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const valuation = await stage4fService.getInventoryValuationSummary({ facilityId, facilityIds: effFacIds });

  const [lowStockDrugs] = await pool.execute(
    `SELECT id, code, name, unit, stock_qty, reorder_level, unit_cost
     FROM drugs
     WHERE is_active = 1 AND stock_qty <= reorder_level
     ORDER BY stock_qty ASC
     LIMIT 30`
  );

  const cParams = [];
  const cFacSql = facInSql('st.facility_id', effFacIds, cParams);
  const [lowStockConsumables] = await pool.execute(
    `SELECT ci.id, ci.item_code, ci.name, ci.unit_of_measure, ci.stock_qty, ci.reorder_level, ci.unit_cost,
            st.name AS store_name
     FROM consumable_items ci
     LEFT JOIN stores st ON st.id = ci.store_id
     WHERE ci.is_active = 1 AND ci.stock_qty <= ci.reorder_level${cFacSql}
     ORDER BY ci.stock_qty ASC
     LIMIT 30`,
    cParams
  );

  const grnParams = [];
  let grnWhere = 'WHERE 1=1' + facInSql('g.facility_id', effFacIds, grnParams);
  if (from) {
    grnWhere += ' AND g.received_date >= ?';
    grnParams.push(formatDateOnlyLocal(from));
  }
  if (to) {
    grnWhere += ' AND g.received_date <= ?';
    grnParams.push(formatDateOnlyLocal(to));
  }

  const [receivedByFacility] = await pool.execute(
    `SELECT f.id AS facility_id, f.name AS facility_name,
            COALESCE(SUM(gi.received_qty), 0) AS received_qty,
            COALESCE(SUM(gi.rejected_qty), 0) AS rejected_qty,
            COALESCE(SUM(gi.damaged_qty), 0) AS damaged_qty,
            COALESCE(SUM(gi.received_qty * gi.unit_cost), 0) AS received_value
     FROM procurement_grns g
     JOIN facilities f ON f.id = g.facility_id
     JOIN procurement_grn_items gi ON gi.grn_id = g.id
     ${grnWhere}
     GROUP BY f.id, f.name`,
    grnParams
  );

  return {
    generated_at: new Date().toISOString(),
    period: { from: formatDateOnlyLocal(from), to: formatDateOnlyLocal(to) },
    valuation,
    low_stock: {
      drugs: lowStockDrugs,
      consumables: lowStockConsumables,
    },
    received_by_facility: receivedByFacility.map((r) => ({
      ...r,
      received_qty: Number(r.received_qty),
      rejected_qty: Number(r.rejected_qty),
      damaged_qty: Number(r.damaged_qty),
      received_value: Number(r.received_value),
    })),
  };
}

// ============================================================================
// 6. EXPORT HELPERS (CSV, Excel XML, Minimal PDF)
// ============================================================================

function buildCsv(rows) {
  if (!rows.length) return 'Metric,Value\nNo rows,0\n';
  const headers = Object.keys(rows[0]);
  const esc = (v) => {
    const s = String(v ?? '');
    return /[,"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers.join(','), ...rows.map((r) => headers.map((h) => esc(r[h])).join(','))].join('\n') + '\n';
}

function buildExcelXml(title, rows) {
  const headers = rows.length ? Object.keys(rows[0]) : ['Metric', 'Value'];
  const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const headerXml = `<Row>${headers.map((h) => `<Cell><Data ss:Type="String">${esc(h)}</Data></Cell>`).join('')}</Row>`;
  const bodyXml = rows.map((r) => `<Row>${headers.map((h) => {
    const val = r[h];
    const isNum = typeof val === 'number' && Number.isFinite(val);
    return `<Cell><Data ss:Type="${isNum ? 'Number' : 'String'}">${esc(val)}</Data></Cell>`;
  }).join('')}</Row>`).join('');
  return `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Worksheet ss:Name="${esc(title).slice(0, 31)}"><Table>${headerXml}${bodyXml}</Table></Worksheet>
</Workbook>`;
}

function buildMinimalPdf(title, lines) {
  const safeLines = [title, ...lines].slice(0, 45).map((l) => String(l).replace(/[()\\]/g, ' ').slice(0, 95));
  const stream = ['BT', '/F1 10 Tf', '40 760 Td', '14 TL', ...safeLines.map((l, i) => `${i === 0 ? '' : 'T* '}(${l}) Tj`), 'ET'].join('\n');
  const objs = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n',
    `4 0 obj << /Length ${Buffer.byteLength(stream, 'utf8')} >> stream\n${stream}\nendstream endobj\n`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  for (const o of objs) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += o;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) {
    pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

function flattenDashboardRows(reportType, data) {
  if (reportType === 'hr_dashboard') {
    return (data.workforce?.by_department || []).map((d) => ({
      department: d.department_name,
      employees: d.employee_count,
      active_total: data.workforce.active_employees,
      present_records: data.attendance.present_count,
      overtime_hours: data.attendance.total_overtime_hours,
      approved_leave_days: data.leave.approved_days,
    }));
  }
  if (reportType === 'payroll_dashboard') {
    return (data.by_department || []).map((d) => ({
      department: d.department_name,
      employees: d.employee_count,
      total_gross: d.total_gross,
      total_net_pay: d.total_net_pay,
      employer_contributions: d.total_employer_contributions,
    }));
  }
  if (reportType === 'procurement_dashboard') {
    return (data.by_supplier || []).map((s) => ({
      vendor_code: s.vendor_code,
      vendor_name: s.vendor_name,
      po_count: s.po_count,
      total_ordered_value: s.total_ordered_value,
      received_qty: data.receiving.total_received_qty,
      rejected_qty: data.receiving.total_rejected_qty,
      damaged_qty: data.receiving.total_damaged_qty,
    }));
  }
  if (reportType === 'supplier_ap_dashboard') {
    return (data.supplier_balances || []).map((s) => ({
      vendor_code: s.vendor_code,
      vendor_name: s.vendor_name,
      bill_count: s.bill_count,
      total_invoiced: s.total_invoiced,
      total_paid: s.total_paid,
      outstanding_balance: s.outstanding_balance,
    }));
  }
  return (data.received_by_facility || []).map((f) => ({
    facility_name: f.facility_name,
    received_qty: f.received_qty,
    rejected_qty: f.rejected_qty,
    damaged_qty: f.damaged_qty,
    received_value: f.received_value,
    unvalued_sku_count: data.valuation?.unvalued_sku_count || 0,
  }));
}

async function generateStage5cExport({ reportType, format = 'csv', filters = {}, facilityId = null, facilityIds = null }) {
  if (!['csv', 'excel', 'pdf'].includes(format)) {
    throw new AppError(400, 'format must be csv, excel, or pdf.', 'VALIDATION_ERROR');
  }
  let data;
  if (reportType === 'hr_dashboard') data = await getHrDashboard({ facilityId, facilityIds, ...filters });
  else if (reportType === 'payroll_dashboard') data = await getPayrollDashboard({ facilityId, facilityIds, ...filters });
  else if (reportType === 'procurement_dashboard') data = await getProcurementDashboard({ facilityId, facilityIds, ...filters });
  else if (reportType === 'supplier_ap_dashboard') data = await getSupplierApDashboard({ facilityId, facilityIds, ...filters });
  else if (reportType === 'inventory_purchasing_dashboard') data = await getInventoryPurchasingDashboard({ facilityId, facilityIds, ...filters });
  else throw new AppError(400, 'Invalid Stage 5C report_type.', 'VALIDATION_ERROR');

  const rows = flattenDashboardRows(reportType, data);
  if (format === 'csv') {
    return { contentType: 'text/csv; charset=utf-8', filename: `medlink-${reportType}.csv`, body: buildCsv(rows) };
  }
  if (format === 'excel') {
    return { contentType: 'application/vnd.ms-excel; charset=utf-8', filename: `medlink-${reportType}.xls`, body: buildExcelXml(reportType, rows) };
  }
  const lines = rows.map((r) => Object.entries(r).map(([k, v]) => `${k}: ${v}`).join(' | '));
  return { contentType: 'application/pdf', filename: `medlink-${reportType}.pdf`, body: buildMinimalPdf(`MEDLINK ${reportType} (${data.generated_at})`, lines) };
}

module.exports = {
  getHrDashboard,
  getPayrollDashboard,
  getProcurementDashboard,
  getSupplierApDashboard,
  getInventoryPurchasingDashboard,
  generateStage5cExport,
};
