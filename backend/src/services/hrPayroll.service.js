const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const { toCents, fromCents, generateCode } = require('../utils/money');

function formatDateOnly(val) {
  if (!val) return null;
  if (val instanceof Date) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(val).slice(0, 10);
}
const { postJournalEntryTx, resolveAccountIdsByCodeTx, resolvePaymentAccountCode } = require('./glPosting.service');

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
// MODULE A — HUMAN RESOURCES
// ============================================================================

async function listEmployees({ facilityId = null, facilityIds = null, departmentId = null, status = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const params = [];
  let where = 'WHERE 1=1';
  if (status) {
    where += ' AND e.status = ?';
    params.push(status);
  }
  if (departmentId) {
    where += ' AND e.department_id = ?';
    params.push(Number(departmentId));
  }
  where += facInSql('e.facility_id', effFacIds, params);

  const [rows] = await pool.execute(
    `SELECT e.*, f.name AS facility_name, d.name AS department_name, m.full_name AS reporting_manager_name
     FROM hr_employees e
     JOIN facilities f ON f.id = e.facility_id
     LEFT JOIN departments d ON d.id = e.department_id
     LEFT JOIN hr_employees m ON m.id = e.reporting_manager_id
     ${where}
     ORDER BY e.id DESC`,
    params
  );
  return rows;
}

async function registerEmployee({
  employeeNo = null,
  userId = null,
  fullName,
  email = null,
  phone = null,
  facilityId,
  departmentId = null,
  jobTitle,
  employmentType = 'full_time',
  hireDate,
  reportingManagerId = null,
  emergencyContactName = null,
  emergencyContactPhone = null,
  documentRef = null,
  actorId,
  requestMeta = {},
}) {
  if (!fullName || !facilityId || !jobTitle || !hireDate) {
    throw new AppError(400, 'full_name, facility_id, job_title, and hire_date are required.', 'VALIDATION_ERROR');
  }
  const empNo = String(employeeNo || generateCode('EMP')).trim().slice(0, 40);

  return withTransaction(async (conn) => {
    let ins;
    try {
      [ins] = await conn.execute(
        `INSERT INTO hr_employees
           (employee_no, user_id, full_name, email, phone, facility_id, department_id, job_title, employment_type,
            status, hire_date, reporting_manager_id, emergency_contact_name, emergency_contact_phone, document_ref, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)`,
        [
          empNo, userId ? Number(userId) : null, String(fullName).trim().slice(0, 150), email || null, phone || null,
          Number(facilityId), departmentId ? Number(departmentId) : null, String(jobTitle).trim().slice(0, 100),
          employmentType, formatDateOnly(hireDate), reportingManagerId ? Number(reportingManagerId) : null,
          emergencyContactName || null, emergencyContactPhone || null, documentRef || null, actorId,
        ]
      );
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY') {
        throw new AppError(409, 'Employee number or linked user already has an HR profile.', 'DUPLICATE_EMPLOYEE');
      }
      throw err;
    }

    const year = Number(formatDateOnly(hireDate).slice(0, 4));
    await conn.execute(
      `INSERT IGNORE INTO hr_leave_balances (employee_id, leave_type_id, leave_year, allocated_days, used_days)
       SELECT ?, id, ?, annual_days, 0.00 FROM hr_leave_types WHERE is_active = 1`,
      [ins.insertId, year]
    );

    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'hr_employees', recordId: ins.insertId, newValue: { employee_no: empNo, facility_id: Number(facilityId) }, ...requestMeta },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM hr_employees WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function createContract({ employeeId, contractNo = null, contractType = 'fixed_term', startDate, endDate = null, renewalDate = null, documentRef = null, actorId, requestMeta = {} }) {
  if (!employeeId || !startDate) throw new AppError(400, 'employee_id and start_date are required.', 'VALIDATION_ERROR');
  const cNo = String(contractNo || generateCode('CTR')).trim().slice(0, 40);
  return withTransaction(async (conn) => {
    const [emp] = await conn.execute(`SELECT id FROM hr_employees WHERE id = ?`, [employeeId]);
    if (emp.length === 0) throw new AppError(404, 'Employee not found.', 'EMPLOYEE_NOT_FOUND');
    const [ins] = await conn.execute(
      `INSERT INTO hr_contracts (employee_id, contract_no, contract_type, start_date, end_date, renewal_date, document_ref, status, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
      [employeeId, cNo, contractType, formatDateOnly(startDate), formatDateOnly(endDate), formatDateOnly(renewalDate), documentRef || null, actorId]
    );
    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'hr_contracts', recordId: ins.insertId, newValue: { employee_id: employeeId, contract_no: cNo }, ...requestMeta },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM hr_contracts WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function recordAttendance({ employeeId, attendanceDate, clockIn = null, clockOut = null, status = 'present', overtimeHours = 0, actorId, requestMeta = {} }) {
  if (!employeeId || !attendanceDate) throw new AppError(400, 'employee_id and attendance_date are required.', 'VALIDATION_ERROR');
  if (Number(overtimeHours || 0) < 0) throw new AppError(400, 'overtime_hours cannot be negative.', 'VALIDATION_ERROR');

  return withTransaction(async (conn) => {
    const [empRows] = await conn.execute(`SELECT id, facility_id, department_id FROM hr_employees WHERE id = ?`, [employeeId]);
    if (empRows.length === 0) throw new AppError(404, 'Employee not found.', 'EMPLOYEE_NOT_FOUND');
    const emp = empRows[0];
    const attDate = formatDateOnly(attendanceDate);

    await conn.execute(
      `INSERT INTO hr_attendance (employee_id, facility_id, department_id, attendance_date, clock_in, clock_out, status, overtime_hours, recorded_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         clock_in = COALESCE(VALUES(clock_in), clock_in),
         clock_out = COALESCE(VALUES(clock_out), clock_out),
         status = VALUES(status),
         overtime_hours = VALUES(overtime_hours)`,
      [employeeId, emp.facility_id, emp.department_id, attDate, clockIn || null, clockOut || null, status, Number(overtimeHours || 0), actorId]
    );

    const [rows] = await conn.execute(`SELECT * FROM hr_attendance WHERE employee_id = ? AND attendance_date = ?`, [employeeId, attDate]);
    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'hr_attendance', recordId: rows[0].id, newValue: { employee_id: employeeId, attendance_date: attDate, status }, ...requestMeta },
      conn
    );
    return rows[0];
  });
}

async function correctAttendance({ attendanceId, status, overtimeHours = 0, correctionReason, actorId, requestMeta = {} }) {
  if (!correctionReason || String(correctionReason).trim().length < 3) {
    throw new AppError(400, 'correction_reason is required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM hr_attendance WHERE id = ? FOR UPDATE`, [attendanceId]);
    if (rows.length === 0) throw new AppError(404, 'Attendance record not found.', 'ATTENDANCE_NOT_FOUND');
    await conn.execute(
      `UPDATE hr_attendance SET status = ?, overtime_hours = ?, correction_reason = ?, corrected_by = ?, approved_by = ? WHERE id = ?`,
      [status || rows[0].status, Number(overtimeHours || 0), String(correctionReason).trim().slice(0, 255), actorId, actorId, attendanceId]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'hr_attendance', recordId: attendanceId, newValue: { status, overtime_hours: overtimeHours, correction_reason: correctionReason }, ...requestMeta },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM hr_attendance WHERE id = ?`, [attendanceId]);
    return updated[0];
  });
}

async function listAttendance({ facilityId = null, facilityIds = null, departmentId = null, from = null, to = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const params = [];
  let where = 'WHERE 1=1';
  if (departmentId) {
    where += ' AND a.department_id = ?';
    params.push(Number(departmentId));
  }
  if (from) {
    where += ' AND a.attendance_date >= ?';
    params.push(formatDateOnly(from));
  }
  if (to) {
    where += ' AND a.attendance_date <= ?';
    params.push(formatDateOnly(to));
  }
  where += facInSql('a.facility_id', effFacIds, params);

  const [rows] = await pool.execute(
    `SELECT a.*, e.employee_no, e.full_name, d.name AS department_name
     FROM hr_attendance a
     JOIN hr_employees e ON e.id = a.employee_id
     LEFT JOIN departments d ON d.id = a.department_id
     ${where}
     ORDER BY a.attendance_date DESC, a.id DESC
     LIMIT 250`,
    params
  );
  return rows;
}

async function listLeaveTypes() {
  const [rows] = await pool.execute(`SELECT * FROM hr_leave_types WHERE is_active = 1 ORDER BY id ASC`);
  return rows;
}

async function listLeaveRequests({ facilityId = null, facilityIds = null, status = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const params = [];
  let where = 'WHERE 1=1';
  if (status) {
    where += ' AND lr.status = ?';
    params.push(status);
  }
  where += facInSql('lr.facility_id', effFacIds, params);
  const [rows] = await pool.execute(
    `SELECT lr.*, e.employee_no, e.full_name, lt.name AS leave_type_name, lt.is_paid
     FROM hr_leave_requests lr
     JOIN hr_employees e ON e.id = lr.employee_id
     JOIN hr_leave_types lt ON lt.id = lr.leave_type_id
     ${where}
     ORDER BY lr.id DESC`,
    params
  );
  return rows;
}

async function applyLeave({ employeeId, leaveTypeId, startDate, endDate, daysRequested, reason, actorId, requestMeta = {} }) {
  const sDate = formatDateOnly(startDate);
  const eDate = formatDateOnly(endDate);
  const days = Number(daysRequested);
  if (!employeeId || !leaveTypeId || !sDate || !eDate || sDate > eDate || days <= 0 || !reason) {
    throw new AppError(400, 'employee_id, leave_type_id, valid dates, days_requested > 0, and reason are required.', 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const [eRows] = await conn.execute(`SELECT id, facility_id, department_id FROM hr_employees WHERE id = ?`, [employeeId]);
    if (eRows.length === 0) throw new AppError(404, 'Employee not found.', 'EMPLOYEE_NOT_FOUND');
    const emp = eRows[0];

    const [ltRows] = await conn.execute(`SELECT * FROM hr_leave_types WHERE id = ? AND is_active = 1`, [leaveTypeId]);
    if (ltRows.length === 0) throw new AppError(404, 'Leave type not found.', 'LEAVE_TYPE_NOT_FOUND');

    const year = Number(sDate.slice(0, 4));
    const [balRows] = await conn.execute(
      `SELECT allocated_days, used_days FROM hr_leave_balances WHERE employee_id = ? AND leave_type_id = ? AND leave_year = ?`,
      [employeeId, leaveTypeId, year]
    );
    if (balRows.length > 0) {
      const remaining = Number(balRows[0].allocated_days) - Number(balRows[0].used_days);
      if (days > remaining) {
        throw new AppError(409, `Insufficient leave balance (${remaining} day(s) remaining).`, 'INSUFFICIENT_LEAVE_BALANCE');
      }
    }

    const [ins] = await conn.execute(
      `INSERT INTO hr_leave_requests (employee_id, leave_type_id, facility_id, department_id, start_date, end_date, days_requested, reason, status, requested_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      [employeeId, leaveTypeId, emp.facility_id, emp.department_id, sDate, eDate, days, String(reason).trim().slice(0, 255), actorId]
    );
    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'hr_leave_requests', recordId: ins.insertId, newValue: { employee_id: employeeId, days_requested: days }, ...requestMeta },
      conn
    );
    const [out] = await conn.execute(`SELECT * FROM hr_leave_requests WHERE id = ?`, [ins.insertId]);
    return out[0];
  });
}

async function reviewLeave({ leaveId, decision, decisionReason = null, actorId, requestMeta = {} }) {
  if (!['approved', 'rejected'].includes(decision)) {
    throw new AppError(400, 'decision must be approved or rejected.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM hr_leave_requests WHERE id = ? FOR UPDATE`, [leaveId]);
    if (rows.length === 0) throw new AppError(404, 'Leave request not found.', 'LEAVE_REQUEST_NOT_FOUND');
    const lr = rows[0];
    if (lr.status !== 'pending') throw new AppError(409, `Leave request is already '${lr.status}'.`, 'INVALID_STATUS');
    if (Number(lr.requested_by) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: requester cannot approve their own leave request.', 'SELF_APPROVAL_BLOCKED');
    }

    if (decision === 'approved') {
      const year = Number(formatDateOnly(lr.start_date).slice(0, 4));
      await conn.execute(
        `UPDATE hr_leave_balances SET used_days = used_days + ? WHERE employee_id = ? AND leave_type_id = ? AND leave_year = ?`,
        [lr.days_requested, lr.employee_id, lr.leave_type_id, year]
      );
      // Reflect approved leave in attendance for each date in range
      const start = new Date(`${formatDateOnly(lr.start_date)}T00:00:00Z`);
      const end = new Date(`${formatDateOnly(lr.end_date)}T00:00:00Z`);
      for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
        const dStr = d.toISOString().slice(0, 10);
        await conn.execute(
          `INSERT INTO hr_attendance (employee_id, facility_id, department_id, attendance_date, status, overtime_hours, recorded_by, approved_by)
           VALUES (?, ?, ?, ?, 'on_leave', 0.00, ?, ?)
           ON DUPLICATE KEY UPDATE status = 'on_leave', approved_by = VALUES(approved_by)`,
          [lr.employee_id, lr.facility_id, lr.department_id, dStr, lr.requested_by, actorId]
        );
      }
    }

    await conn.execute(
      `UPDATE hr_leave_requests SET status = ?, reviewed_by = ?, reviewed_at = NOW(), decision_reason = ? WHERE id = ?`,
      [decision, actorId, decisionReason || null, leaveId]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'hr_leave_requests', recordId: leaveId, newValue: { status: decision }, ...requestMeta },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM hr_leave_requests WHERE id = ?`, [leaveId]);
    return updated[0];
  });
}

async function getMyHrSummary({ userId }) {
  const [empRows] = await pool.execute(
    `SELECT e.*, f.name AS facility_name, d.name AS department_name
     FROM hr_employees e
     JOIN facilities f ON f.id = e.facility_id
     LEFT JOIN departments d ON d.id = e.department_id
     WHERE e.user_id = ? LIMIT 1`,
    [userId]
  );
  if (empRows.length === 0) return { employee: null, leave_balances: [], payslips: [] };
  const emp = empRows[0];
  const [balances] = await pool.execute(
    `SELECT lb.*, lt.code, lt.name AS leave_type_name, lt.is_paid
     FROM hr_leave_balances lb
     JOIN hr_leave_types lt ON lt.id = lb.leave_type_id
     WHERE lb.employee_id = ? ORDER BY lb.leave_year DESC`,
    [emp.id]
  );
  const [payslips] = await pool.execute(
    `SELECT pri.*, pr.run_no, pr.status AS run_status, pp.period_code, pp.period_name, pp.start_date, pp.end_date
     FROM payroll_run_items pri
     JOIN payroll_runs pr ON pr.id = pri.run_id
     JOIN payroll_periods pp ON pp.id = pr.period_id
     WHERE pri.employee_id = ? AND pr.status IN ('approved', 'paid')
     ORDER BY pp.start_date DESC`,
    [emp.id]
  );
  return { employee: emp, leave_balances: balances, payslips };
}

// ============================================================================
// MODULE B — PAYROLL MANAGEMENT & GL INTEGRATION
// ============================================================================

async function listStatutoryRules() {
  const [rows] = await pool.execute(`SELECT * FROM payroll_statutory_rules ORDER BY effective_from DESC, id DESC`);
  return rows;
}

async function upsertStatutoryRule({ ruleCode, ruleName, effectiveFrom, effectiveTo = null, employeeRate = 0, employerRate = 0, fixedAmount = 0, actorId, requestMeta = {} }) {
  if (!ruleCode || !ruleName || !effectiveFrom) {
    throw new AppError(400, 'rule_code, rule_name, and effective_from are required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [ins] = await conn.execute(
      `INSERT INTO payroll_statutory_rules (rule_code, rule_name, effective_from, effective_to, employee_rate, employer_rate, fixed_amount, is_active, configured_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      [String(ruleCode).trim().slice(0, 40), String(ruleName).trim().slice(0, 120), formatDateOnly(effectiveFrom), formatDateOnly(effectiveTo), Number(employeeRate || 0), Number(employerRate || 0), fromCents(toCents(fixedAmount || 0)), actorId]
    );
    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'payroll_statutory_rules', recordId: ins.insertId, newValue: { rule_code: ruleCode, employee_rate: employeeRate, employer_rate: employerRate }, ...requestMeta },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM payroll_statutory_rules WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function upsertEmployeePayrollConfig({
  employeeId,
  basicSalary,
  housingAllowance = 0,
  transportAllowance = 0,
  otherAllowance = 0,
  overtimeHourlyRate = 0,
  loanDeduction = 0,
  otherDeduction = 0,
  effectiveFrom,
  actorId,
  requestMeta = {},
}) {
  if (!employeeId || !effectiveFrom || toCents(basicSalary) <= 0) {
    throw new AppError(400, 'employee_id, effective_from, and basic_salary (> 0) are required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [emp] = await conn.execute(`SELECT id FROM hr_employees WHERE id = ?`, [employeeId]);
    if (emp.length === 0) throw new AppError(404, 'Employee not found.', 'EMPLOYEE_NOT_FOUND');

    await conn.execute(`UPDATE payroll_employee_configs SET is_active = 0 WHERE employee_id = ?`, [employeeId]);
    const [ins] = await conn.execute(
      `INSERT INTO payroll_employee_configs
         (employee_id, basic_salary, housing_allowance, transport_allowance, other_allowance, overtime_hourly_rate, loan_deduction, other_deduction, effective_from, is_active, configured_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      [
        employeeId, fromCents(toCents(basicSalary)), fromCents(toCents(housingAllowance || 0)),
        fromCents(toCents(transportAllowance || 0)), fromCents(toCents(otherAllowance || 0)),
        fromCents(toCents(overtimeHourlyRate || 0)), fromCents(toCents(loanDeduction || 0)),
        fromCents(toCents(otherDeduction || 0)), formatDateOnly(effectiveFrom), actorId,
      ]
    );
    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'payroll_employee_configs', recordId: ins.insertId, newValue: { employee_id: employeeId, basic_salary: fromCents(toCents(basicSalary)) }, ...requestMeta },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM payroll_employee_configs WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function listPayrollPeriods({ facilityId = null, facilityIds = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const params = [];
  const facSql = facInSql('facility_id', effFacIds, params);
  const [rows] = await pool.execute(`SELECT * FROM payroll_periods WHERE 1=1${facSql} ORDER BY start_date DESC`, params);
  return rows;
}

async function createPayrollPeriod({ periodCode, periodName, facilityId, startDate, endDate, actorId }) {
  const sDate = formatDateOnly(startDate);
  const eDate = formatDateOnly(endDate);
  if (!periodCode || !periodName || !facilityId || !sDate || !eDate || sDate > eDate) {
    throw new AppError(400, 'period_code, period_name, facility_id, and valid dates are required.', 'VALIDATION_ERROR');
  }
  const [ins] = await pool.execute(
    `INSERT INTO payroll_periods (period_code, period_name, facility_id, start_date, end_date, status, created_by)
     VALUES (?, ?, ?, ?, ?, 'open', ?)`,
    [String(periodCode).trim().slice(0, 32), String(periodName).trim().slice(0, 100), Number(facilityId), sDate, eDate, actorId]
  );
  const [rows] = await pool.execute(`SELECT * FROM payroll_periods WHERE id = ?`, [ins.insertId]);
  return rows[0];
}

async function listPayrollRuns({ facilityId = null, facilityIds = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const params = [];
  const facSql = facInSql('pr.facility_id', effFacIds, params);
  const [rows] = await pool.execute(
    `SELECT pr.*, pp.period_code, pp.period_name, f.name AS facility_name,
            u_p.full_name AS prepared_by_name, u_a.full_name AS approved_by_name, u_pd.full_name AS paid_by_name
     FROM payroll_runs pr
     JOIN payroll_periods pp ON pp.id = pr.period_id
     JOIN facilities f ON f.id = pr.facility_id
     LEFT JOIN users u_p ON u_p.id = pr.prepared_by
     LEFT JOIN users u_a ON u_a.id = pr.approved_by
     LEFT JOIN users u_pd ON u_pd.id = pr.paid_by
     WHERE 1=1${facSql}
     ORDER BY pr.id DESC`,
    params
  );
  return rows;
}

async function getPayrollRunDetail(runId) {
  const [runs] = await pool.execute(`SELECT * FROM payroll_runs WHERE id = ?`, [runId]);
  if (runs.length === 0) throw new AppError(404, 'Payroll run not found.', 'PAYROLL_RUN_NOT_FOUND');
  const [items] = await pool.execute(
    `SELECT pri.*, e.employee_no, e.full_name, e.job_title
     FROM payroll_run_items pri
     JOIN hr_employees e ON e.id = pri.employee_id
     WHERE pri.run_id = ?
     ORDER BY e.id ASC`,
    [runId]
  );
  return { ...runs[0], items };
}

async function preparePayrollRun({ periodId, facilityId, bonusesByEmployee = {}, adjustmentsByEmployee = {}, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [pRows] = await conn.execute(`SELECT * FROM payroll_periods WHERE id = ? FOR UPDATE`, [periodId]);
    if (pRows.length === 0) throw new AppError(404, 'Payroll period not found.', 'PAYROLL_PERIOD_NOT_FOUND');
    const period = pRows[0];
    if (period.status === 'closed') throw new AppError(409, 'Payroll period is closed.', 'PAYROLL_PERIOD_CLOSED');
    if (Number(period.facility_id) !== Number(facilityId)) {
      throw new AppError(403, 'Payroll period does not belong to this facility.', 'FACILITY_MISMATCH');
    }

    const [empConfigs] = await conn.execute(
      `SELECT e.id AS employee_id, e.full_name, pec.*
       FROM hr_employees e
       JOIN payroll_employee_configs pec ON pec.employee_id = e.id AND pec.is_active = 1
       WHERE e.facility_id = ? AND e.status = 'active' AND pec.effective_from <= ?`,
      [Number(facilityId), period.end_date]
    );
    if (empConfigs.length === 0) {
      throw new AppError(400, 'No active employees with configured salary found for this facility/period.', 'NO_ELIGIBLE_EMPLOYEES');
    }

    const [statRules] = await conn.execute(
      `SELECT * FROM payroll_statutory_rules
       WHERE is_active = 1 AND effective_from <= ? AND (effective_to IS NULL OR effective_to >= ?)`,
      [period.end_date, period.start_date]
    );

    const runNo = generateCode('PAYR');
    let runIns;
    try {
      [runIns] = await conn.execute(
        `INSERT INTO payroll_runs (run_no, period_id, facility_id, status, prepared_by) VALUES (?, ?, ?, 'draft', ?)`,
        [runNo, period.id, Number(facilityId), actorId]
      );
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY') {
        throw new AppError(409, 'A payroll run already exists for this period and facility.', 'DUPLICATE_PAYROLL_RUN');
      }
      throw err;
    }
    const runId = runIns.insertId;

    let totGross = 0;
    let totAllow = 0;
    let totOt = 0;
    let totBonus = 0;
    let totStat = 0;
    let totOtherDed = 0;
    let totEmpContr = 0;
    let totNet = 0;

    for (const cfg of empConfigs) {
      const empId = Number(cfg.employee_id);
      const [[attAgg]] = await conn.execute(
        `SELECT COALESCE(SUM(overtime_hours), 0) AS ot_hours
         FROM hr_attendance
         WHERE employee_id = ? AND attendance_date BETWEEN ? AND ?`,
        [empId, period.start_date, period.end_date]
      );
      const [otReqRows] = await conn.execute(
        `SELECT id, COALESCE(approved_hours, 0) AS approved_hours
         FROM hr_overtime_requests
         WHERE employee_id = ? AND status = 'approved' AND payroll_run_id IS NULL
           AND work_date BETWEEN ? AND ?
         FOR UPDATE`,
        [empId, period.start_date, period.end_date]
      );
      const reqOtHours = otReqRows.reduce((sum, r) => sum + Number(r.approved_hours || 0), 0);
      if (otReqRows.length > 0) {
        const otIds = otReqRows.map((r) => r.id);
        await conn.execute(
          `UPDATE hr_overtime_requests SET payroll_run_id = ? WHERE id IN (${otIds.map(() => '?').join(',')})`,
          [runId, ...otIds]
        );
      }
      const [[unpaidAgg]] = await conn.execute(
        `SELECT COALESCE(SUM(lr.days_requested), 0) AS unpaid_days
         FROM hr_leave_requests lr
         JOIN hr_leave_types lt ON lt.id = lr.leave_type_id
         WHERE lr.employee_id = ? AND lr.status = 'approved' AND lt.is_paid = 0
           AND lr.start_date >= ? AND lr.end_date <= ?`,
        [empId, period.start_date, period.end_date]
      );

      const basicCents = toCents(cfg.basic_salary);
      const allowCents = toCents(cfg.housing_allowance) + toCents(cfg.transport_allowance) + toCents(cfg.other_allowance);
      const totalOtHours = Number(attAgg?.ot_hours || 0) + reqOtHours;
      const otCents = Math.round(totalOtHours * toCents(cfg.overtime_hourly_rate || 0));
      const bonusCents = toCents(bonusesByEmployee[empId] || 0);
      const unpaidDays = Number(unpaidAgg?.unpaid_days || 0);
      const unpaidDedCents = unpaidDays > 0 ? Math.round((basicCents / 30) * unpaidDays) : 0;

      const adj = adjustmentsByEmployee[empId] || null;
      let adjCents = 0;
      let adjReason = null;
      if (adj && toCents(adj.amount || 0) !== 0) {
        if (!adj.reason || String(adj.reason).trim().length < 3) {
          throw new AppError(400, `Adjustment reason is required for employee #${empId}.`, 'VALIDATION_ERROR');
        }
        adjCents = toCents(adj.amount);
        adjReason = String(adj.reason).trim().slice(0, 255);
      }

      const grossCents = Math.max(0, basicCents + allowCents + otCents + bonusCents - unpaidDedCents + adjCents);

      let empStatCents = 0;
      let erStatCents = 0;
      for (const r of statRules) {
        empStatCents += Math.round(grossCents * Number(r.employee_rate || 0)) + toCents(r.fixed_amount || 0);
        erStatCents += Math.round(grossCents * Number(r.employer_rate || 0));
      }

      const loanDedCents = toCents(cfg.loan_deduction || 0);
      const otherDedCents = toCents(cfg.other_deduction || 0);
      const netCents = Math.max(0, grossCents - empStatCents - loanDedCents - otherDedCents);

      await conn.execute(
        `INSERT INTO payroll_run_items
           (run_id, employee_id, basic_salary, allowances, overtime_amount, bonuses, unpaid_leave_deduction,
            statutory_deductions, loan_deductions, other_deductions, gross_pay, net_pay, employer_contributions, adjustment_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          runId, empId, fromCents(basicCents), fromCents(allowCents), fromCents(otCents), fromCents(bonusCents),
          fromCents(unpaidDedCents), fromCents(empStatCents), fromCents(loanDedCents), fromCents(otherDedCents),
          fromCents(grossCents), fromCents(netCents), fromCents(erStatCents), adjReason,
        ]
      );

      totGross += grossCents;
      totAllow += allowCents;
      totOt += otCents;
      totBonus += bonusCents;
      totStat += empStatCents;
      totOtherDed += loanDedCents + otherDedCents;
      totEmpContr += erStatCents;
      totNet += netCents;
    }

    await conn.execute(
      `UPDATE payroll_runs
       SET total_gross = ?, total_allowances = ?, total_overtime = ?, total_bonuses = ?,
           total_statutory_deductions = ?, total_other_deductions = ?, total_employer_contributions = ?, total_net_pay = ?
       WHERE id = ?`,
      [
        fromCents(totGross), fromCents(totAllow), fromCents(totOt), fromCents(totBonus),
        fromCents(totStat), fromCents(totOtherDed), fromCents(totEmpContr), fromCents(totNet), runId,
      ]
    );

    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'payroll_runs', recordId: runId, newValue: { run_no: runNo, total_gross: fromCents(totGross), total_net_pay: fromCents(totNet) }, ...requestMeta },
      conn
    );
    return runId;
  }).then((id) => getPayrollRunDetail(id));
}

async function approvePayrollRun({ runId, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM payroll_runs WHERE id = ? FOR UPDATE`, [runId]);
    if (rows.length === 0) throw new AppError(404, 'Payroll run not found.', 'PAYROLL_RUN_NOT_FOUND');
    const run = rows[0];
    if (run.status !== 'draft' || run.accrual_je_id) {
      throw new AppError(409, `Payroll run ${run.run_no} is already in status '${run.status}'.`, 'INVALID_STATUS');
    }
    if (Number(run.prepared_by) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: payroll preparer cannot approve their own payroll run.', 'SELF_APPROVAL_BLOCKED');
    }

    const map = await resolveAccountIdsByCodeTx(conn, ['5030', '5035', '2150', '2160', '2170']);
    if (!map?.['5030'] || !map?.['2150'] || !map?.['2160'] || !map?.['2170']) {
      throw new AppError(500, 'Payroll GL accounts (5030, 2150, 2160, 2170) are missing.', 'GL_CONFIG_ERROR');
    }

    const grossCents = toCents(run.total_gross);
    const empContrCents = toCents(run.total_employer_contributions);
    const netCents = toCents(run.total_net_pay);
    const statLiabCents = toCents(run.total_statutory_deductions) + empContrCents;
    const otherLiabCents = toCents(run.total_other_deductions);

    const lines = [];
    if (grossCents > 0) lines.push({ accountId: map['5030'], debitAmount: fromCents(grossCents), creditAmount: 0, memo: run.run_no });
    if (empContrCents > 0) lines.push({ accountId: map['5035'], debitAmount: fromCents(empContrCents), creditAmount: 0, memo: `${run.run_no} employer contrib` });
    if (netCents > 0) lines.push({ accountId: map['2150'], debitAmount: 0, creditAmount: fromCents(netCents), memo: run.run_no });
    if (statLiabCents > 0) lines.push({ accountId: map['2160'], debitAmount: 0, creditAmount: fromCents(statLiabCents), memo: `${run.run_no} statutory` });
    if (otherLiabCents > 0) lines.push({ accountId: map['2170'], debitAmount: 0, creditAmount: fromCents(otherLiabCents), memo: `${run.run_no} deductions` });

    const je = await postJournalEntryTx(conn, {
      entryDate: new Date().toISOString().slice(0, 10),
      sourceType: 'payroll_accrual',
      sourceId: run.id,
      description: `Payroll approval ${run.run_no}`,
      lines,
      actorId,
      facilityId: run.facility_id,
      requestMeta,
    });

    await conn.execute(
      `UPDATE payroll_runs SET status = 'approved', accrual_je_id = ?, approved_by = ?, approved_at = NOW() WHERE id = ?`,
      [je.id, actorId, run.id]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'payroll_runs', recordId: run.id, newValue: { status: 'approved', accrual_je_id: je.id }, ...requestMeta },
      conn
    );
    return run.id;
  }).then((id) => getPayrollRunDetail(id));
}

async function payPayrollRun({ runId, paymentMethod = 'bank', paymentDate = null, referenceNo, actorId, requestMeta = {} }) {
  if (!referenceNo || String(referenceNo).trim().length < 2) {
    throw new AppError(400, 'payment reference_no is required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM payroll_runs WHERE id = ? FOR UPDATE`, [runId]);
    if (rows.length === 0) throw new AppError(404, 'Payroll run not found.', 'PAYROLL_RUN_NOT_FOUND');
    const run = rows[0];
    if (run.status !== 'approved' || run.payment_je_id) {
      throw new AppError(409, `Only approved unpaid payroll runs can be paid (current: ${run.status}).`, 'INVALID_STATUS');
    }
    if (Number(run.approved_by) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: approver cannot execute payroll disbursement.', 'SELF_PAYMENT_BLOCKED');
    }

    const payCode = resolvePaymentAccountCode(paymentMethod);
    const map = await resolveAccountIdsByCodeTx(conn, ['2150', payCode]);
    if (!map?.['2150'] || !map?.[payCode]) {
      throw new AppError(500, 'Payroll disbursement GL accounts missing.', 'GL_CONFIG_ERROR');
    }

    const pDate = formatDateOnly(paymentDate) || new Date().toISOString().slice(0, 10);
    const je = await postJournalEntryTx(conn, {
      entryDate: pDate,
      sourceType: 'payroll_payment',
      sourceId: run.id,
      description: `Payroll disbursement ${run.run_no} (${referenceNo})`,
      lines: [
        { accountId: map['2150'], debitAmount: run.total_net_pay, creditAmount: 0, memo: run.run_no },
        { accountId: map[payCode], debitAmount: 0, creditAmount: run.total_net_pay, memo: referenceNo },
      ],
      actorId,
      facilityId: run.facility_id,
      requestMeta,
    });

    await conn.execute(
      `UPDATE payroll_runs SET status = 'paid', payment_je_id = ?, paid_by = ?, paid_at = NOW(), payment_reference = ? WHERE id = ?`,
      [je.id, actorId, String(referenceNo).trim().slice(0, 80), run.id]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'payroll_runs', recordId: run.id, newValue: { status: 'paid', payment_je_id: je.id }, ...requestMeta },
      conn
    );
    return run.id;
  }).then((id) => getPayrollRunDetail(id));
}

module.exports = {
  listEmployees,
  registerEmployee,
  createContract,
  recordAttendance,
  correctAttendance,
  listAttendance,
  listLeaveTypes,
  listLeaveRequests,
  applyLeave,
  reviewLeave,
  getMyHrSummary,
  listStatutoryRules,
  upsertStatutoryRule,
  upsertEmployeePayrollConfig,
  listPayrollPeriods,
  createPayrollPeriod,
  listPayrollRuns,
  getPayrollRunDetail,
  preparePayrollRun,
  approvePayrollRun,
  payPayrollRun,
};
