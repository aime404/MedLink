const { pool } = require('../config/db');

const APPOINTMENT_STATUSES = [
  'scheduled',
  'confirmed',
  'checked_in',
  'completed',
  'cancelled',
  'no_show',
];

const PAYMENT_METHODS = ['cash', 'momo', 'airtel', 'card', 'bank', 'insurance'];

const PAYMENT_CLASSIFICATION_RULE =
  "payments.method = 'insurance' is classified as insurance settlement; all other payment methods ('cash', 'momo', 'airtel', 'card', 'bank') are classified as patient collections.";

const UNSUPPORTED_FINANCIAL_INDICATORS = [
  { key: 'refunds', status: 'unavailable', reason: 'No refunds table or refunded invoice status exists in current schema.' },
  { key: 'credit_notes', status: 'unavailable', reason: 'No credit_notes table exists in current schema.' },
  { key: 'operating_expenses', status: 'unavailable', reason: 'No expenses table exists in current schema.' },
  { key: 'overdue_ageing', status: 'unavailable', reason: 'invoices table has no due_date column.' },
  { key: 'profit_margin', status: 'unavailable', reason: 'Requires operating expenses and posted accounting data.' },
];

const UNSUPPORTED_OVERVIEW_INDICATORS = [
  ...UNSUPPORTED_FINANCIAL_INDICATORS,
  { key: 'bed_cleaning_required', status: 'unavailable', reason: "beds.status ENUM only supports 'available', 'occupied', 'maintenance', 'reserved'." },
  { key: 'appointment_requested_rescheduled', status: 'unavailable', reason: "appointments.status ENUM only supports 'scheduled', 'confirmed', 'checked_in', 'completed', 'cancelled', 'no_show'." },
  { key: 'staff_attendance', status: 'unavailable', reason: 'HR attendance module tables are not yet implemented.' },
  { key: 'equipment_downtime', status: 'unavailable', reason: 'Equipment and assets module tables are not yet implemented.' },
  { key: 'patient_feedback', status: 'unavailable', reason: 'Customer feedback module tables are not yet implemented.' },
  { key: 'iot_environmental_alerts', status: 'unavailable', reason: 'ICSR / IoT monitoring module tables are not yet implemented.' },
];

function roundMoney(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function getTodayIsoDate() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Revenue & Receivables Analytics.
 * Strictly separates:
 *  1. Period invoicing (filtered by invoices.created_at)
 *  2. Period collections (filtered by payments.paid_at)
 *  3. Outstanding balances on period invoices as of as_of_date (per-invoice pre-aggregated payments)
 *  4. Total outstanding receivables across all invoices as of as_of_date (per-invoice pre-aggregated payments)
 */
async function getRevenueAnalytics({ from = null, to = null, method = null, facilityIds = null } = {}) {
  const asOfDate = to || getTodayIsoDate();
  const hasFacFilter = Array.isArray(facilityIds);
  const facIds = hasFacFilter ? facilityIds.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
  const invFacClause = hasFacFilter
    ? (facIds.length ? `i.facility_id IN (${facIds.map(() => '?').join(',')})` : '1=0')
    : null;
  const payFacClause = hasFacFilter
    ? (facIds.length
      ? `COALESCE(p.facility_id, (SELECT i2.facility_id FROM invoices i2 WHERE i2.id = p.invoice_id LIMIT 1)) IN (${facIds.map(() => '?').join(',')})`
      : '1=0')
    : null;

  // 1. Period Invoicing (invoices.created_at — NEVER joined to payments)
  const invConditions = ["i.status NOT IN ('draft', 'cancelled')"];
  const invParams = [];
  if (from) {
    invConditions.push('DATE(i.created_at) >= ?');
    invParams.push(from);
  }
  if (to) {
    invConditions.push('DATE(i.created_at) <= ?');
    invParams.push(to);
  }
  if (invFacClause) {
    invConditions.push(invFacClause);
    invParams.push(...facIds);
  }
  const invWhere = invConditions.length > 0 ? `WHERE ${invConditions.join(' AND ')}` : '';

  const [[invSummaryRow]] = await pool.execute(
    `SELECT
       COUNT(*) AS invoice_count,
       COALESCE(SUM(i.total_amount), 0) AS total_invoiced,
       COALESCE(SUM(i.patient_amount), 0) AS patient_billed,
       COALESCE(SUM(i.insurance_amount), 0) AS insurance_billed
     FROM invoices i
     ${invWhere}`,
    invParams
  );

  const [invStatusRows] = await pool.execute(
    `SELECT
       i.status,
       COUNT(*) AS count,
       COALESCE(SUM(i.total_amount), 0) AS total_amount
     FROM invoices i
     ${invWhere}
     GROUP BY i.status`,
    invParams
  );

  const byStatus = {
    pending: { count: 0, total_amount: 0 },
    partial: { count: 0, total_amount: 0 },
    paid: { count: 0, total_amount: 0 },
  };
  for (const row of invStatusRows) {
    const key = row.status === 'issued' ? 'pending' : row.status;
    if (byStatus[key]) {
      byStatus[key] = {
        count: byStatus[key].count + Number(row.count),
        total_amount: roundMoney(byStatus[key].total_amount + Number(row.total_amount)),
      };
    }
  }

  // 2. Period Collections (payments.paid_at — separate query)
  const payConditions = ["p.status = 'recorded'", "COALESCE(p.approval_status, 'approved') = 'approved'"];
  const payParams = [];
  if (from) {
    payConditions.push('DATE(p.paid_at) >= ?');
    payParams.push(from);
  }
  if (to) {
    payConditions.push('DATE(p.paid_at) <= ?');
    payParams.push(to);
  }
  if (method) {
    payConditions.push('p.method = ?');
    payParams.push(method);
  }
  if (payFacClause) {
    payConditions.push(payFacClause);
    payParams.push(...facIds);
  }
  const payWhere = payConditions.length > 0 ? `WHERE ${payConditions.join(' AND ')}` : '';

  const [[paySummaryRow]] = await pool.execute(
    `SELECT
       COUNT(*) AS payment_count,
       COALESCE(SUM(p.amount), 0) AS total_collected,
       COALESCE(SUM(CASE WHEN p.method <> 'insurance' THEN p.amount ELSE 0 END), 0) AS patient_collected,
       COALESCE(SUM(CASE WHEN p.method = 'insurance' THEN p.amount ELSE 0 END), 0) AS insurance_collected
     FROM payments p
     ${payWhere}`,
    payParams
  );

  const [payMethodRows] = await pool.execute(
    `SELECT
       p.method,
       COUNT(*) AS payment_count,
       COALESCE(SUM(p.amount), 0) AS total_amount
     FROM payments p
     ${payWhere}
     GROUP BY p.method
     ORDER BY p.method ASC`,
    payParams
  );

  const methodMap = new Map(
    payMethodRows.map((r) => [
      r.method,
      { method: r.method, payment_count: Number(r.payment_count), total_amount: roundMoney(r.total_amount) },
    ])
  );
  const byMethod = PAYMENT_METHODS.map(
    (m) => methodMap.get(m) || { method: m, payment_count: 0, total_amount: 0 }
  );

  // 3. Outstanding Balances on Period Invoices (per-invoice pre-aggregated payments <= asOfDate)
  const periodOutConditions = ["i.status NOT IN ('draft', 'cancelled')", 'DATE(i.created_at) <= ?'];
  const periodOutParams = [asOfDate, asOfDate];
  if (from) {
    periodOutConditions.push('DATE(i.created_at) >= ?');
    periodOutParams.push(from);
  }
  if (invFacClause) {
    periodOutConditions.push(invFacClause);
    periodOutParams.push(...facIds);
  }

  const [[periodOutRow]] = await pool.execute(
    `SELECT
       COALESCE(SUM(GREATEST(i.patient_amount - COALESCE(p.paid_patient, 0), 0)), 0) AS patient_outstanding,
       COALESCE(SUM(GREATEST(i.insurance_amount - COALESCE(p.paid_insurance, 0), 0)), 0) AS insurance_outstanding,
       COALESCE(SUM(
         CASE
           WHEN (i.patient_amount + i.insurance_amount) > 0
             THEN GREATEST(i.patient_amount - COALESCE(p.paid_patient, 0), 0)
                + GREATEST(i.insurance_amount - COALESCE(p.paid_insurance, 0), 0)
           ELSE GREATEST(i.total_amount - COALESCE(p.paid_total, 0), 0)
         END
       ), 0) AS total_outstanding
     FROM invoices i
     LEFT JOIN (
       SELECT
         invoice_id,
         SUM(amount) AS paid_total,
         SUM(CASE WHEN method <> 'insurance' THEN amount ELSE 0 END) AS paid_patient,
         SUM(CASE WHEN method = 'insurance' THEN amount ELSE 0 END) AS paid_insurance
       FROM payments
       WHERE DATE(paid_at) <= ? AND status = 'recorded' AND COALESCE(approval_status, 'approved') = 'approved'
       GROUP BY invoice_id
     ) p ON p.invoice_id = i.id
     WHERE ${periodOutConditions.join(' AND ')}`,
    periodOutParams
  );

  // 4. Total Outstanding Receivables As Of Reporting Date (all invoices <= asOfDate, payments <= asOfDate)
  const [[asOfOutRow]] = await pool.execute(
    `SELECT
       SUM(
         CASE
           WHEN (
             CASE
               WHEN (i.patient_amount + i.insurance_amount) > 0
                 THEN GREATEST(i.patient_amount - COALESCE(p.paid_patient, 0), 0)
                    + GREATEST(i.insurance_amount - COALESCE(p.paid_insurance, 0), 0)
               ELSE GREATEST(i.total_amount - COALESCE(p.paid_total, 0), 0)
             END
           ) > 0 THEN 1 ELSE 0
         END
       ) AS unpaid_invoice_count,
       COALESCE(SUM(GREATEST(i.patient_amount - COALESCE(p.paid_patient, 0), 0)), 0) AS patient_outstanding,
       COALESCE(SUM(GREATEST(i.insurance_amount - COALESCE(p.paid_insurance, 0), 0)), 0) AS insurance_outstanding,
       COALESCE(SUM(
         CASE
           WHEN (i.patient_amount + i.insurance_amount) > 0
             THEN GREATEST(i.patient_amount - COALESCE(p.paid_patient, 0), 0)
                + GREATEST(i.insurance_amount - COALESCE(p.paid_insurance, 0), 0)
           ELSE GREATEST(i.total_amount - COALESCE(p.paid_total, 0), 0)
         END
       ), 0) AS total_outstanding
     FROM invoices i
     LEFT JOIN (
       SELECT
         invoice_id,
         SUM(amount) AS paid_total,
         SUM(CASE WHEN method <> 'insurance' THEN amount ELSE 0 END) AS paid_patient,
         SUM(CASE WHEN method = 'insurance' THEN amount ELSE 0 END) AS paid_insurance
       FROM payments
       WHERE DATE(paid_at) <= ? AND status = 'recorded' AND COALESCE(approval_status, 'approved') = 'approved'
       GROUP BY invoice_id
     ) p ON p.invoice_id = i.id
     WHERE DATE(i.created_at) <= ? AND i.status NOT IN ('draft', 'cancelled')${invFacClause ? ` AND ${invFacClause}` : ''}`,
    invFacClause ? [asOfDate, asOfDate, ...facIds] : [asOfDate, asOfDate]
  );

  // 5. Daily trends (invoicing & collections separately — zero join multiplication)
  const [dailyInvoicingRows] = await pool.execute(
    `SELECT
       DATE_FORMAT(DATE(i.created_at), '%Y-%m-%d') AS date,
       COUNT(*) AS invoice_count,
       COALESCE(SUM(i.total_amount), 0) AS total_invoiced
     FROM invoices i
     ${invWhere}
     GROUP BY DATE(i.created_at)
     ORDER BY DATE(i.created_at) ASC`,
    invParams
  );

  const [dailyCollectionsRows] = await pool.execute(
    `SELECT
       DATE_FORMAT(DATE(p.paid_at), '%Y-%m-%d') AS date,
       COUNT(*) AS payment_count,
       COALESCE(SUM(p.amount), 0) AS total_collected,
       COALESCE(SUM(CASE WHEN p.method <> 'insurance' THEN p.amount ELSE 0 END), 0) AS patient_collected,
       COALESCE(SUM(CASE WHEN p.method = 'insurance' THEN p.amount ELSE 0 END), 0) AS insurance_collected
     FROM payments p
     ${payWhere}
     GROUP BY DATE(p.paid_at)
     ORDER BY DATE(p.paid_at) ASC`,
    payParams
  );

  const periodPatOut = roundMoney(periodOutRow.patient_outstanding);
  const periodInsOut = roundMoney(periodOutRow.insurance_outstanding);
  const periodTotOut = roundMoney(periodOutRow.total_outstanding);

  const asOfPatOut = roundMoney(asOfOutRow.patient_outstanding);
  const asOfInsOut = roundMoney(asOfOutRow.insurance_outstanding);
  const asOfTotOut = roundMoney(asOfOutRow.total_outstanding);

  return {
    reporting_period: {
      from: from || null,
      to: to || null,
      as_of_date: asOfDate,
      method_filter: method || null,
    },
    payment_classification_rule: PAYMENT_CLASSIFICATION_RULE,
    period_invoicing: {
      invoice_count: Number(invSummaryRow.invoice_count),
      total_invoiced: roundMoney(invSummaryRow.total_invoiced),
      patient_billed: roundMoney(invSummaryRow.patient_billed),
      insurance_billed: roundMoney(invSummaryRow.insurance_billed),
      by_status: byStatus,
    },
    period_collections: {
      payment_count: Number(paySummaryRow.payment_count),
      total_collected: roundMoney(paySummaryRow.total_collected),
      patient_collected: roundMoney(paySummaryRow.patient_collected),
      insurance_collected: roundMoney(paySummaryRow.insurance_collected),
      by_method: byMethod,
    },
    period_invoices_outstanding: {
      as_of_date: asOfDate,
      patient_outstanding: periodPatOut,
      insurance_outstanding: periodInsOut,
      total_outstanding: periodTotOut,
      reconciles: Math.abs(periodPatOut + periodInsOut - periodTotOut) < 0.01,
    },
    as_of_outstanding_receivables: {
      as_of_date: asOfDate,
      unpaid_invoice_count: Number(asOfOutRow.unpaid_invoice_count || 0),
      patient_outstanding: asOfPatOut,
      insurance_outstanding: asOfInsOut,
      total_outstanding: asOfTotOut,
      reconciles: Math.abs(asOfPatOut + asOfInsOut - asOfTotOut) < 0.01,
    },
    daily_trend: {
      invoicing: dailyInvoicingRows.map((r) => ({
        date: r.date,
        invoice_count: Number(r.invoice_count),
        total_invoiced: roundMoney(r.total_invoiced),
      })),
      collections: dailyCollectionsRows.map((r) => ({
        date: r.date,
        payment_count: Number(r.payment_count),
        total_collected: roundMoney(r.total_collected),
        patient_collected: roundMoney(r.patient_collected),
        insurance_collected: roundMoney(r.insurance_collected),
      })),
    },
    unsupported_indicators: UNSUPPORTED_FINANCIAL_INDICATORS,
  };
}

/**
 * Appointments Analytics using actual appointments.status ENUM:
 * 'scheduled', 'confirmed', 'checked_in', 'completed', 'cancelled', 'no_show'
 */
async function getAppointmentsAnalytics({
  from = null,
  to = null,
  departmentId = null,
  doctorId = null,
  status = null,
  facilityIds = null,
  allowedDepartmentIds = null,
} = {}) {
  const today = getTodayIsoDate();
  const conditions = [];
  const params = [];

  if (Array.isArray(facilityIds) && facilityIds.length > 0) {
    const cleanFac = facilityIds.map(Number).filter((n) => Number.isInteger(n) && n > 0);
    if (cleanFac.length > 0) {
      conditions.push(`COALESCE(a.facility_id, d.facility_id) IN (${cleanFac.map(() => '?').join(',')})`);
      params.push(...cleanFac);
    }
  }
  if (Array.isArray(allowedDepartmentIds) && allowedDepartmentIds.length > 0) {
    const cleanDepts = allowedDepartmentIds.map(Number).filter((n) => Number.isInteger(n) && n > 0);
    if (cleanDepts.length > 0) {
      conditions.push(`a.department_id IN (${cleanDepts.map(() => '?').join(',')})`);
      params.push(...cleanDepts);
    }
  }

  if (from) {
    conditions.push('a.appointment_date >= ?');
    params.push(from);
  }
  if (to) {
    conditions.push('a.appointment_date <= ?');
    params.push(to);
  }
  if (departmentId !== null) {
    conditions.push('a.department_id = ?');
    params.push(departmentId);
  }
  if (doctorId !== null) {
    conditions.push('a.doctor_id = ?');
    params.push(doctorId);
  }
  if (status) {
    conditions.push('a.status = ?');
    params.push(status);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const [[summaryRow]] = await pool.execute(
    `SELECT
       COUNT(*) AS total,
       SUM(CASE WHEN a.appointment_date = ? THEN 1 ELSE 0 END) AS today_count,
       SUM(CASE WHEN a.status = 'scheduled' THEN 1 ELSE 0 END) AS scheduled,
       SUM(CASE WHEN a.status = 'confirmed' THEN 1 ELSE 0 END) AS confirmed,
       SUM(CASE WHEN a.status = 'checked_in' THEN 1 ELSE 0 END) AS checked_in,
       SUM(CASE WHEN a.status = 'completed' THEN 1 ELSE 0 END) AS completed,
       SUM(CASE WHEN a.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
       SUM(CASE WHEN a.status = 'no_show' THEN 1 ELSE 0 END) AS no_show
     FROM appointments a
     LEFT JOIN departments d ON d.id = a.department_id
     ${whereClause}`,
    [today, ...params]
  );

  const [byDeptRows] = await pool.execute(
    `SELECT
       a.department_id,
       COALESCE(d.name, 'Unassigned') AS department_name,
       COUNT(*) AS total,
       SUM(CASE WHEN a.status IN ('scheduled', 'confirmed', 'checked_in') THEN 1 ELSE 0 END) AS pending,
       SUM(CASE WHEN a.status = 'completed' THEN 1 ELSE 0 END) AS completed,
       SUM(CASE WHEN a.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
       SUM(CASE WHEN a.status = 'no_show' THEN 1 ELSE 0 END) AS no_show
     FROM appointments a
     LEFT JOIN departments d ON d.id = a.department_id
     ${whereClause}
     GROUP BY a.department_id, d.name
     ORDER BY total DESC, department_name ASC`,
    params
  );

  const [byDoctorRows] = await pool.execute(
    `SELECT
       a.doctor_id,
       COALESCE(u.full_name, 'Unassigned') AS doctor_name,
       COUNT(*) AS total,
       SUM(CASE WHEN a.status = 'completed' THEN 1 ELSE 0 END) AS completed,
       SUM(CASE WHEN a.status IN ('scheduled', 'confirmed', 'checked_in') THEN 1 ELSE 0 END) AS pending,
       SUM(CASE WHEN a.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
       SUM(CASE WHEN a.status = 'no_show' THEN 1 ELSE 0 END) AS no_show
     FROM appointments a
     LEFT JOIN departments d ON d.id = a.department_id
     LEFT JOIN users u ON u.id = a.doctor_id
     ${whereClause}
     GROUP BY a.doctor_id, u.full_name
     ORDER BY total DESC, doctor_name ASC`,
    params
  );

  const [dailyRows] = await pool.execute(
    `SELECT
       DATE_FORMAT(a.appointment_date, '%Y-%m-%d') AS date,
       COUNT(*) AS total,
       SUM(CASE WHEN a.status = 'completed' THEN 1 ELSE 0 END) AS completed,
       SUM(CASE WHEN a.status IN ('scheduled', 'confirmed', 'checked_in') THEN 1 ELSE 0 END) AS pending,
       SUM(CASE WHEN a.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
       SUM(CASE WHEN a.status = 'no_show' THEN 1 ELSE 0 END) AS no_show
     FROM appointments a
     LEFT JOIN departments d ON d.id = a.department_id
     ${whereClause}
     GROUP BY a.appointment_date
     ORDER BY a.appointment_date ASC`,
    params
  );

  const scheduled = Number(summaryRow.scheduled || 0);
  const confirmed = Number(summaryRow.confirmed || 0);
  const checkedIn = Number(summaryRow.checked_in || 0);

  return {
    reporting_period: {
      from: from || null,
      to: to || null,
      department_id: departmentId,
      doctor_id: doctorId,
      status_filter: status || null,
    },
    summary: {
      total: Number(summaryRow.total || 0),
      today: Number(summaryRow.today_count || 0),
      pending: scheduled + confirmed + checkedIn,
      by_status: {
        scheduled,
        confirmed,
        checked_in: checkedIn,
        completed: Number(summaryRow.completed || 0),
        cancelled: Number(summaryRow.cancelled || 0),
        no_show: Number(summaryRow.no_show || 0),
      },
    },
    by_department: byDeptRows.map((r) => ({
      department_id: r.department_id,
      department_name: r.department_name,
      total: Number(r.total),
      pending: Number(r.pending || 0),
      completed: Number(r.completed || 0),
      cancelled: Number(r.cancelled || 0),
      no_show: Number(r.no_show || 0),
    })),
    by_doctor: byDoctorRows.map((r) => ({
      doctor_id: r.doctor_id,
      doctor_name: r.doctor_name,
      total: Number(r.total),
      pending: Number(r.pending || 0),
      completed: Number(r.completed || 0),
      cancelled: Number(r.cancelled || 0),
      no_show: Number(r.no_show || 0),
    })),
    daily_trend: dailyRows.map((r) => ({
      date: r.date,
      total: Number(r.total),
      pending: Number(r.pending || 0),
      completed: Number(r.completed || 0),
      cancelled: Number(r.cancelled || 0),
      no_show: Number(r.no_show || 0),
    })),
    unsupported_statuses: ['requested', 'rescheduled'],
  };
}

/**
 * Bed Occupancy Analytics using actual wards, beds (status ENUM: available, occupied, maintenance, reserved),
 * and admissions (status = 'admitted'). Uses pre-aggregated subqueries to prevent bed double-counting.
 */
async function getBedOccupancyAnalytics({ departmentId = null, wardId = null } = {}) {
  const conditions = ['w.is_active = 1'];
  const params = [];

  if (departmentId !== null) {
    conditions.push('w.department_id = ?');
    params.push(departmentId);
  }
  if (wardId !== null) {
    conditions.push('w.id = ?');
    params.push(wardId);
  }

  const whereClause = `WHERE ${conditions.join(' AND ')}`;

  const [wardRows] = await pool.execute(
    `SELECT
       w.id AS ward_id,
       w.ward_name,
       w.ward_type,
       w.department_id,
       d.name AS department_name,
       COALESCE(b_stats.total_beds, 0) AS total_beds,
       COALESCE(b_stats.available_beds, 0) AS available_beds,
       COALESCE(b_stats.occupied_beds, 0) AS occupied_beds,
       COALESCE(b_stats.reserved_beds, 0) AS reserved_beds,
       COALESCE(b_stats.maintenance_beds, 0) AS maintenance_beds,
       COALESCE(adm_stats.active_admissions, 0) AS active_admissions
     FROM wards w
     LEFT JOIN departments d ON d.id = w.department_id
     LEFT JOIN (
       SELECT
         ward_id,
         COUNT(*) AS total_beds,
         SUM(CASE WHEN status = 'available' THEN 1 ELSE 0 END) AS available_beds,
         SUM(CASE WHEN status = 'occupied' THEN 1 ELSE 0 END) AS occupied_beds,
         SUM(CASE WHEN status = 'reserved' THEN 1 ELSE 0 END) AS reserved_beds,
         SUM(CASE WHEN status = 'maintenance' THEN 1 ELSE 0 END) AS maintenance_beds
       FROM beds
       GROUP BY ward_id
     ) b_stats ON b_stats.ward_id = w.id
     LEFT JOIN (
       SELECT
         b.ward_id,
         COUNT(*) AS active_admissions
       FROM admissions a
       INNER JOIN beds b ON b.id = a.bed_id
       WHERE a.status = 'admitted'
       GROUP BY b.ward_id
     ) adm_stats ON adm_stats.ward_id = w.id
     ${whereClause}
     ORDER BY w.ward_name ASC`,
    params
  );

  let totalBeds = 0;
  let availableBeds = 0;
  let occupiedBeds = 0;
  let reservedBeds = 0;
  let maintenanceBeds = 0;
  let activeAdmissions = 0;

  const byWard = wardRows.map((r) => {
    const wTotal = Number(r.total_beds);
    const wAvail = Number(r.available_beds);
    const wOcc = Number(r.occupied_beds);
    const wRes = Number(r.reserved_beds);
    const wMaint = Number(r.maintenance_beds);
    const wAdm = Number(r.active_admissions);

    totalBeds += wTotal;
    availableBeds += wAvail;
    occupiedBeds += wOcc;
    reservedBeds += wRes;
    maintenanceBeds += wMaint;
    activeAdmissions += wAdm;

    return {
      ward_id: r.ward_id,
      ward_name: r.ward_name,
      ward_type: r.ward_type || null,
      department_id: r.department_id,
      department_name: r.department_name || null,
      total_beds: wTotal,
      available_beds: wAvail,
      occupied_beds: wOcc,
      reserved_beds: wRes,
      maintenance_beds: wMaint,
      occupancy_rate_percent: wTotal > 0 ? Math.round((wOcc / wTotal) * 10000) / 100 : 0,
      active_admissions: wAdm,
    };
  });

  return {
    filters: {
      department_id: departmentId,
      ward_id: wardId,
    },
    summary: {
      total_beds: totalBeds,
      available_beds: availableBeds,
      occupied_beds: occupiedBeds,
      reserved_beds: reservedBeds,
      maintenance_beds: maintenanceBeds,
      occupancy_rate_percent: totalBeds > 0 ? Math.round((occupiedBeds / totalBeds) * 10000) / 100 : 0,
      active_admissions: activeAdmissions,
    },
    by_ward: byWard,
    unsupported_indicators: [
      { key: 'cleaning_required_status', status: 'unavailable', reason: "beds.status ENUM does not include 'cleaning_required'." },
      { key: 'room_level_tracking', status: 'unavailable', reason: 'beds table does not include a room column.' },
    ],
  };
}

/**
 * Consolidated Administrator Dashboard Overview (requireAdmin).
 * Combines real DB counts, appointments, revenue/receivables, bed occupancy,
 * department overview, and recent administrative audit activity without exposing patient PII.
 */
async function getDashboardOverview({ from = null, to = null, departmentId = null } = {}) {
  const today = getTodayIsoDate();

  const [
    [[patientCounts]],
    [[staffCounts]],
    [[deptCounts]],
    [[visitCounts]],
    [[admissionCounts]],
    appointmentsData,
    revenueData,
    bedData,
    [deptOverviewRows],
    [recentAuditRows],
  ] = await Promise.all([
    pool.execute(`SELECT COUNT(*) AS total_patients FROM patients`),
    pool.execute(
      `SELECT
         COUNT(*) AS total_staff,
         SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) AS active_staff
       FROM users`
    ),
    pool.execute(
      `SELECT
         COUNT(*) AS total_departments,
         SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) AS active_departments
       FROM departments`
    ),
    pool.execute(
      `SELECT
         COUNT(*) AS total_visits,
         SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending_visits,
         SUM(CASE WHEN status = 'in_progress' THEN 1 ELSE 0 END) AS in_progress_visits,
         SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_visits
       FROM visits`
    ),
    pool.execute(
      `SELECT
         COUNT(*) AS total_admissions,
         SUM(CASE WHEN status = 'admitted' THEN 1 ELSE 0 END) AS active_admissions
       FROM admissions`
    ),
    getAppointmentsAnalytics({ from, to, departmentId }),
    getRevenueAnalytics({ from, to }),
    getBedOccupancyAnalytics({ departmentId }),
    pool.execute(
      `SELECT
         d.id,
         d.name,
         d.type,
         d.is_active,
         COALESCE(u_stats.staff_count, 0) AS staff_count,
         COALESCE(u_stats.active_staff_count, 0) AS active_staff_count,
         COALESCE(a_stats.appointment_count, 0) AS appointment_count,
         COALESCE(w_stats.ward_count, 0) AS ward_count
       FROM departments d
       LEFT JOIN (
         SELECT department_id, COUNT(*) AS staff_count, SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) AS active_staff_count
         FROM users
         WHERE department_id IS NOT NULL
         GROUP BY department_id
       ) u_stats ON u_stats.department_id = d.id
       LEFT JOIN (
         SELECT department_id, COUNT(*) AS appointment_count
         FROM appointments
         WHERE department_id IS NOT NULL
           AND (? IS NULL OR appointment_date >= ?)
           AND (? IS NULL OR appointment_date <= ?)
         GROUP BY department_id
       ) a_stats ON a_stats.department_id = d.id
       LEFT JOIN (
         SELECT department_id, COUNT(*) AS ward_count
         FROM wards
         WHERE department_id IS NOT NULL AND is_active = 1
         GROUP BY department_id
       ) w_stats ON w_stats.department_id = d.id
       ${departmentId !== null ? 'WHERE d.id = ?' : ''}
       ORDER BY d.name ASC`,
      departmentId !== null
        ? [from, from, to, to, departmentId]
        : [from, from, to, to]
    ),
    pool.execute(
      `SELECT
         a.id,
         a.user_id,
         u.full_name AS actor_full_name,
         u.email AS actor_email,
         a.action,
         a.table_name,
         a.record_id,
         a.reason,
         a.created_at
       FROM audit_logs a
       LEFT JOIN users u ON u.id = a.user_id
       ORDER BY a.created_at DESC, a.id DESC
       LIMIT 10`
    ),
  ]);

  const totalPatients = Number(patientCounts.total_patients || 0);
  const totalAdmissions = Number(admissionCounts.total_admissions || 0);

  return {
    generated_at: new Date().toISOString(),
    reporting_period: {
      from: from || null,
      to: to || null,
      as_of_date: to || today,
      department_id: departmentId,
    },
    stats: {
      total_patients: totalPatients,
      total_staff: Number(staffCounts.total_staff || 0),
      active_staff: Number(staffCounts.active_staff || 0),
      total_departments: Number(deptCounts.total_departments || 0),
      active_departments: Number(deptCounts.active_departments || 0),
      todays_appointments: appointmentsData.summary.today,
      pending_appointments: appointmentsData.summary.pending,
      total_visits: Number(visitCounts.total_visits || 0),
      total_admissions: totalAdmissions,
      active_admissions: Number(admissionCounts.active_admissions || 0),
      total_beds: bedData.summary.total_beds,
      available_beds: bedData.summary.available_beds,
      occupied_beds: bedData.summary.occupied_beds,
      bed_occupancy_rate_percent: bedData.summary.occupancy_rate_percent,
      total_invoices: revenueData.period_invoicing.invoice_count,
      total_invoiced_amount: revenueData.period_invoicing.total_invoiced,
      total_collected_amount: revenueData.period_collections.total_collected,
      outstanding_payments: revenueData.as_of_outstanding_receivables.total_outstanding,
      patient_outstanding: revenueData.as_of_outstanding_receivables.patient_outstanding,
      insurance_outstanding: revenueData.as_of_outstanding_receivables.insurance_outstanding,
    },
    appointments_overview: appointmentsData.summary,
    financial_overview: {
      payment_classification_rule: revenueData.payment_classification_rule,
      period_invoicing: revenueData.period_invoicing,
      period_collections: revenueData.period_collections,
      period_invoices_outstanding: revenueData.period_invoices_outstanding,
      as_of_outstanding_receivables: revenueData.as_of_outstanding_receivables,
    },
    bed_occupancy_overview: bedData.summary,
    department_overview: deptOverviewRows.map((d) => ({
      id: d.id,
      name: d.name,
      type: d.type,
      is_active: Boolean(d.is_active),
      staff_count: Number(d.staff_count),
      active_staff_count: Number(d.active_staff_count),
      ward_count: Number(d.ward_count),
      appointment_count: Number(d.appointment_count),
    })),
    recent_activities: recentAuditRows.map((a) => ({
      id: Number(a.id),
      actor: a.user_id
        ? { id: Number(a.user_id), full_name: a.actor_full_name || null, email: a.actor_email || null }
        : null,
      action: a.action,
      table_name: a.table_name || null,
      record_id: a.record_id !== null ? Number(a.record_id) : null,
      reason: a.reason || null,
      created_at: a.created_at,
    })),
    data_availability: {
      has_patients: totalPatients > 0,
      has_appointments: appointmentsData.summary.total > 0,
      has_admissions: totalAdmissions > 0,
      has_beds: bedData.summary.total_beds > 0,
      has_invoices: revenueData.period_invoicing.invoice_count > 0,
      has_payments: revenueData.period_collections.payment_count > 0,
    },
    unsupported_indicators: UNSUPPORTED_OVERVIEW_INDICATORS,
  };
}

module.exports = {
  APPOINTMENT_STATUSES,
  PAYMENT_METHODS,
  PAYMENT_CLASSIFICATION_RULE,
  getDashboardOverview,
  getAppointmentsAnalytics,
  getRevenueAnalytics,
  getBedOccupancyAnalytics,
};
