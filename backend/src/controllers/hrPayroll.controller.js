const hrPayroll = require('../services/hrPayroll.service');
const { AppError } = require('../middleware/error.middleware');
const { resolveReportFacilityScope } = require('../services/reportScope.service');

function extractRequestMeta(req) {
  return { ipAddress: req.ip, userAgent: req.headers['user-agent'] || null };
}

function parsePositiveInt(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function listEmployees(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['hr.staff.view', 'hr.staff.manage', 'payroll.view'], req.query.facility_id);
    const data = await hrPayroll.listEmployees({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      departmentId: parsePositiveInt(req.query.department_id),
      status: req.query.status || null,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function registerEmployee(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['hr.staff.manage'], req.body?.facility_id);
    const facilityId = scope.effectiveFacilityId || parsePositiveInt(req.body?.facility_id);
    if (!facilityId) throw new AppError(400, 'facility_id is required.', 'VALIDATION_ERROR');
    const data = await hrPayroll.registerEmployee({
      employeeNo: req.body?.employee_no,
      userId: parsePositiveInt(req.body?.user_id),
      fullName: req.body?.full_name,
      email: req.body?.email,
      phone: req.body?.phone,
      facilityId,
      departmentId: parsePositiveInt(req.body?.department_id),
      jobTitle: req.body?.job_title,
      employmentType: req.body?.employment_type || 'full_time',
      hireDate: req.body?.hire_date,
      reportingManagerId: parsePositiveInt(req.body?.reporting_manager_id),
      emergencyContactName: req.body?.emergency_contact_name,
      emergencyContactPhone: req.body?.emergency_contact_phone,
      documentRef: req.body?.document_ref,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, message: 'Employee registered.', data });
  } catch (err) { return next(err); }
}

async function createContract(req, res, next) {
  try {
    const employeeId = parsePositiveInt(req.params.id);
    if (!employeeId) throw new AppError(400, 'Invalid employee ID.', 'VALIDATION_ERROR');
    const data = await hrPayroll.createContract({
      employeeId,
      contractNo: req.body?.contract_no,
      contractType: req.body?.contract_type || 'fixed_term',
      startDate: req.body?.start_date,
      endDate: req.body?.end_date,
      renewalDate: req.body?.renewal_date,
      documentRef: req.body?.document_ref,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function listAttendance(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['hr.staff.view', 'hr.staff.manage'], req.query.facility_id);
    const data = await hrPayroll.listAttendance({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      departmentId: parsePositiveInt(req.query.department_id),
      from: req.query.from || null,
      to: req.query.to || null,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function recordAttendance(req, res, next) {
  try {
    const data = await hrPayroll.recordAttendance({
      employeeId: parsePositiveInt(req.body?.employee_id),
      attendanceDate: req.body?.attendance_date,
      clockIn: req.body?.clock_in,
      clockOut: req.body?.clock_out,
      status: req.body?.status || 'present',
      overtimeHours: req.body?.overtime_hours || 0,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function correctAttendance(req, res, next) {
  try {
    const attendanceId = parsePositiveInt(req.params.id);
    if (!attendanceId) throw new AppError(400, 'Invalid attendance ID.', 'VALIDATION_ERROR');
    const data = await hrPayroll.correctAttendance({
      attendanceId,
      status: req.body?.status,
      overtimeHours: req.body?.overtime_hours || 0,
      correctionReason: req.body?.correction_reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function listLeaveTypes(req, res, next) {
  try {
    return res.status(200).json({ success: true, data: await hrPayroll.listLeaveTypes() });
  } catch (err) { return next(err); }
}

async function listLeaveRequests(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['hr.staff.view', 'hr.staff.manage', 'hr.approve'], req.query.facility_id);
    const data = await hrPayroll.listLeaveRequests({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      status: req.query.status || null,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function applyLeave(req, res, next) {
  try {
    const data = await hrPayroll.applyLeave({
      employeeId: parsePositiveInt(req.body?.employee_id),
      leaveTypeId: parsePositiveInt(req.body?.leave_type_id),
      startDate: req.body?.start_date,
      endDate: req.body?.end_date,
      daysRequested: req.body?.days_requested,
      reason: req.body?.reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function reviewLeave(req, res, next) {
  try {
    const leaveId = parsePositiveInt(req.params.id);
    if (!leaveId) throw new AppError(400, 'Invalid leave ID.', 'VALIDATION_ERROR');
    const data = await hrPayroll.reviewLeave({
      leaveId,
      decision: req.body?.decision,
      decisionReason: req.body?.decision_reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function getMyHrSummary(req, res, next) {
  try {
    const data = await hrPayroll.getMyHrSummary({ userId: req.user.id });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function listStatutoryRules(req, res, next) {
  try {
    return res.status(200).json({ success: true, data: await hrPayroll.listStatutoryRules() });
  } catch (err) { return next(err); }
}

async function upsertStatutoryRule(req, res, next) {
  try {
    const data = await hrPayroll.upsertStatutoryRule({
      ruleCode: req.body?.rule_code,
      ruleName: req.body?.rule_name,
      effectiveFrom: req.body?.effective_from,
      effectiveTo: req.body?.effective_to,
      employeeRate: req.body?.employee_rate || 0,
      employerRate: req.body?.employer_rate || 0,
      fixedAmount: req.body?.fixed_amount || 0,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function upsertEmployeePayrollConfig(req, res, next) {
  try {
    const employeeId = parsePositiveInt(req.params.id);
    if (!employeeId) throw new AppError(400, 'Invalid employee ID.', 'VALIDATION_ERROR');
    const data = await hrPayroll.upsertEmployeePayrollConfig({
      employeeId,
      basicSalary: req.body?.basic_salary,
      housingAllowance: req.body?.housing_allowance || 0,
      transportAllowance: req.body?.transport_allowance || 0,
      otherAllowance: req.body?.other_allowance || 0,
      overtimeHourlyRate: req.body?.overtime_hourly_rate || 0,
      loanDeduction: req.body?.loan_deduction || 0,
      otherDeduction: req.body?.other_deduction || 0,
      effectiveFrom: req.body?.effective_from,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function listPayrollPeriods(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['payroll.view', 'payroll.prepare'], req.query.facility_id);
    const data = await hrPayroll.listPayrollPeriods({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function createPayrollPeriod(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['payroll.prepare'], req.body?.facility_id);
    const facilityId = scope.effectiveFacilityId || parsePositiveInt(req.body?.facility_id);
    if (!facilityId) throw new AppError(400, 'facility_id is required.', 'VALIDATION_ERROR');
    const data = await hrPayroll.createPayrollPeriod({
      periodCode: req.body?.period_code,
      periodName: req.body?.period_name,
      facilityId,
      startDate: req.body?.start_date,
      endDate: req.body?.end_date,
      actorId: req.user.id,
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function listPayrollRuns(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['payroll.view', 'payroll.prepare', 'payroll.approve', 'payroll.pay'], req.query.facility_id);
    const data = await hrPayroll.listPayrollRuns({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function getPayrollRunDetail(req, res, next) {
  try {
    const runId = parsePositiveInt(req.params.id);
    if (!runId) throw new AppError(400, 'Invalid payroll run ID.', 'VALIDATION_ERROR');
    const data = await hrPayroll.getPayrollRunDetail(runId);
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function preparePayrollRun(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['payroll.prepare'], req.body?.facility_id);
    const facilityId = scope.effectiveFacilityId || parsePositiveInt(req.body?.facility_id);
    if (!facilityId) throw new AppError(400, 'facility_id is required.', 'VALIDATION_ERROR');
    const data = await hrPayroll.preparePayrollRun({
      periodId: parsePositiveInt(req.body?.period_id),
      facilityId,
      bonusesByEmployee: req.body?.bonuses_by_employee || {},
      adjustmentsByEmployee: req.body?.adjustments_by_employee || {},
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function approvePayrollRun(req, res, next) {
  try {
    const runId = parsePositiveInt(req.params.id);
    if (!runId) throw new AppError(400, 'Invalid payroll run ID.', 'VALIDATION_ERROR');
    const data = await hrPayroll.approvePayrollRun({
      runId,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Payroll run approved and posted to GL.', data });
  } catch (err) { return next(err); }
}

async function payPayrollRun(req, res, next) {
  try {
    const runId = parsePositiveInt(req.params.id);
    if (!runId) throw new AppError(400, 'Invalid payroll run ID.', 'VALIDATION_ERROR');
    const data = await hrPayroll.payPayrollRun({
      runId,
      paymentMethod: req.body?.payment_method || 'bank',
      paymentDate: req.body?.payment_date,
      referenceNo: req.body?.reference_no,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Payroll disbursement posted to GL.', data });
  } catch (err) { return next(err); }
}

module.exports = {
  listEmployees,
  registerEmployee,
  createContract,
  listAttendance,
  recordAttendance,
  correctAttendance,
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
