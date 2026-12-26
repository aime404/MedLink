const svc = require('../services/stage5dWorkforce.service');
const { AppError } = require('../middleware/error.middleware');
const { resolveReportFacilityScope } = require('../services/reportScope.service');
const { logSensitiveReportEvent } = require('../services/audit.service');

function extractRequestMeta(req) {
  return { ipAddress: req.ip, userAgent: req.headers['user-agent'] || null };
}

function parsePositiveInt(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function hasAnyPerm(user, perms) {
  const set = new Set(Array.isArray(user?.permissions) ? user.permissions : []);
  return perms.some((p) => set.has(p));
}

async function listShiftTemplates(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['hr.shifts.view', 'hr.shifts.manage', 'hr.staff.view'], req.query.facility_id);
    const data = await svc.listShiftTemplates({ facilityId: scope.effectiveFacilityId, facilityIds: scope.effectiveFacilityIds });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function createShiftTemplate(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['hr.shifts.manage'], req.body?.facility_id);
    const facilityId = scope.effectiveFacilityId || parsePositiveInt(req.body?.facility_id);
    const data = await svc.createShiftTemplate({
      facilityId,
      departmentId: parsePositiveInt(req.body?.department_id),
      templateCode: req.body?.template_code,
      name: req.body?.name,
      shiftType: req.body?.shift_type,
      startTime: req.body?.start_time,
      endTime: req.body?.end_time,
      durationMinutes: req.body?.duration_minutes,
      minRestHours: req.body?.min_rest_hours || 0,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function listShiftAssignments(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['hr.shifts.view', 'hr.shifts.manage', 'hr.staff.view'], req.query.facility_id);
    const data = await svc.listShiftAssignments({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      departmentId: parsePositiveInt(req.query.department_id),
      employeeId: parsePositiveInt(req.query.employee_id),
      from: req.query.from || null,
      to: req.query.to || null,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function assignShift(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['hr.shifts.manage'], req.body?.facility_id);
    const facilityId = scope.effectiveFacilityId || parsePositiveInt(req.body?.facility_id);
    const data = await svc.assignShift({
      facilityId,
      departmentId: parsePositiveInt(req.body?.department_id),
      employeeId: parsePositiveInt(req.body?.employee_id),
      templateId: parsePositiveInt(req.body?.template_id),
      shiftDate: req.body?.shift_date,
      repeatDays: req.body?.repeat_days || 1,
      notes: req.body?.notes,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function updateShiftStatus(req, res, next) {
  try {
    const assignmentId = parsePositiveInt(req.params.id);
    if (!assignmentId) throw new AppError(400, 'Invalid assignment ID.', 'VALIDATION_ERROR');
    const data = await svc.updateShiftStatus({
      assignmentId,
      status: req.body?.status,
      reason: req.body?.reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function swapShifts(req, res, next) {
  try {
    const data = await svc.swapShifts({
      assignmentAId: parsePositiveInt(req.body?.assignment_a_id),
      assignmentBId: parsePositiveInt(req.body?.assignment_b_id),
      reason: req.body?.reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function listStaffingTargets(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['hr.shifts.view', 'hr.shifts.manage'], req.query.facility_id);
    const data = await svc.listStaffingTargets({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      departmentId: parsePositiveInt(req.query.department_id),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function upsertStaffingTarget(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['hr.shifts.manage'], req.body?.facility_id);
    const facilityId = scope.effectiveFacilityId || parsePositiveInt(req.body?.facility_id);
    const data = await svc.upsertStaffingTarget({
      facilityId,
      departmentId: parsePositiveInt(req.body?.department_id),
      shiftType: req.body?.shift_type,
      requiredRole: req.body?.required_role,
      requiredCount: req.body?.required_count,
      effectiveFrom: req.body?.effective_from,
      effectiveTo: req.body?.effective_to,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function getCoverageReport(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['hr.shifts.view', 'hr.shifts.manage'], req.query.facility_id);
    const data = await svc.getCoverageReport({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      departmentId: parsePositiveInt(req.query.department_id),
      targetDate: req.query.date || null,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function listOvertimeRequests(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['hr.staff.view', 'hr.approve', 'payroll.view'], req.query.facility_id);
    const data = await svc.listOvertimeRequests({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      status: req.query.status || null,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function requestOvertime(req, res, next) {
  try {
    const data = await svc.requestOvertime({
      employeeId: parsePositiveInt(req.body?.employee_id),
      shiftAssignmentId: parsePositiveInt(req.body?.shift_assignment_id),
      workDate: req.body?.work_date,
      startTime: req.body?.start_time,
      endTime: req.body?.end_time,
      requestedHours: req.body?.requested_hours,
      reason: req.body?.reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function reviewOvertime(req, res, next) {
  try {
    const overtimeId = parsePositiveInt(req.params.id);
    if (!overtimeId) throw new AppError(400, 'Invalid overtime ID.', 'VALIDATION_ERROR');
    const data = await svc.reviewOvertime({
      overtimeId,
      decision: req.body?.decision,
      approvedHours: req.body?.approved_hours,
      decisionReason: req.body?.decision_reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function upsertCredentialPolicy(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['hr.credentials.verify', 'hr.staff.manage'], req.body?.facility_id);
    const facilityId = scope.effectiveFacilityId || parsePositiveInt(req.body?.facility_id);
    const data = await svc.upsertCredentialPolicy({
      facilityId,
      jobTitlePattern: req.body?.job_title_pattern,
      requiresVerifiedLicence: req.body?.requires_verified_licence !== false,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function listCredentials(req, res, next) {
  try {
    const isHr = hasAnyPerm(req.user, ['hr.staff.view', 'hr.staff.manage', 'hr.credentials.verify']);
    if (!isHr) {
      const data = await svc.listCredentials({ isSelfOnlyUserId: req.user.id });
      return res.status(200).json({ success: true, data });
    }
    const scope = resolveReportFacilityScope(req.user, ['hr.staff.view', 'hr.staff.manage', 'hr.credentials.verify'], req.query.facility_id);
    const data = await svc.listCredentials({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      employeeId: parsePositiveInt(req.query.employee_id),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function createCredential(req, res, next) {
  try {
    const data = await svc.createCredential({
      employeeId: parsePositiveInt(req.body?.employee_id),
      credentialType: req.body?.credential_type,
      institution: req.body?.institution,
      awardName: req.body?.award_name,
      licenceNumber: req.body?.licence_number,
      issueDate: req.body?.issue_date,
      expiryDate: req.body?.expiry_date,
      documentRef: req.body?.document_ref,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function verifyCredential(req, res, next) {
  try {
    const credentialId = parsePositiveInt(req.params.id);
    if (!credentialId) throw new AppError(400, 'Invalid credential ID.', 'VALIDATION_ERROR');
    const data = await svc.verifyCredential({
      credentialId,
      decision: req.body?.decision,
      verificationNotes: req.body?.verification_notes,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function listTrainingProgrammes(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['hr.training.manage', 'hr.staff.view'], req.query.facility_id);
    const data = await svc.listTrainingProgrammes({ facilityId: scope.effectiveFacilityId, facilityIds: scope.effectiveFacilityIds });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function createTrainingProgramme(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['hr.training.manage'], req.body?.facility_id);
    const facilityId = scope.effectiveFacilityId || parsePositiveInt(req.body?.facility_id);
    const data = await svc.createTrainingProgramme({
      facilityId,
      code: req.body?.code,
      title: req.body?.title,
      requiredJobTitle: req.body?.required_job_title,
      refresherMonths: req.body?.refresher_months,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function createTrainingSession(req, res, next) {
  try {
    const data = await svc.createTrainingSession({
      programmeId: parsePositiveInt(req.body?.programme_id),
      sessionDate: req.body?.session_date,
      trainerName: req.body?.trainer_name,
      location: req.body?.location,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function enrolAndUpdateTraining(req, res, next) {
  try {
    const data = await svc.enrolAndUpdateTraining({
      sessionId: parsePositiveInt(req.body?.session_id),
      employeeId: parsePositiveInt(req.body?.employee_id),
      attendanceStatus: req.body?.attendance_status || 'enrolled',
      completionStatus: req.body?.completion_status || 'in_progress',
      certificateRef: req.body?.certificate_ref,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function recordCompetencyAssessment(req, res, next) {
  try {
    const data = await svc.recordCompetencyAssessment({
      programmeId: parsePositiveInt(req.body?.programme_id),
      employeeId: parsePositiveInt(req.body?.employee_id),
      assessmentDate: req.body?.assessment_date,
      result: req.body?.result,
      notes: req.body?.notes,
      nextReviewDate: req.body?.next_review_date,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function listPerformanceReviews(req, res, next) {
  try {
    const isMgr = hasAnyPerm(req.user, ['hr.performance.manage']);
    if (!isMgr) {
      const data = await svc.listPerformanceReviews({ isSelfOnlyUserId: req.user.id });
      return res.status(200).json({ success: true, data });
    }
    const scope = resolveReportFacilityScope(req.user, ['hr.performance.manage'], req.query.facility_id);
    const data = await svc.listPerformanceReviews({ facilityId: scope.effectiveFacilityId, facilityIds: scope.effectiveFacilityIds });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function createPerformanceReview(req, res, next) {
  try {
    const data = await svc.createPerformanceReview({
      employeeId: parsePositiveInt(req.body?.employee_id),
      reviewPeriodLabel: req.body?.review_period_label,
      reviewDate: req.body?.review_date,
      objectives: req.body?.objectives || [],
      rating: req.body?.rating !== undefined ? req.body.rating : null,
      feedback: req.body?.feedback,
      improvementPlan: req.body?.improvement_plan,
      status: req.body?.status || 'submitted',
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function acknowledgePerformanceReview(req, res, next) {
  try {
    const reviewId = parsePositiveInt(req.params.id);
    if (!reviewId) throw new AppError(400, 'Invalid review ID.', 'VALIDATION_ERROR');
    const data = await svc.acknowledgePerformanceReview({
      reviewId,
      employeeComments: req.body?.employee_comments,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function getWorkforceAlerts(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['hr.shifts.view', 'hr.staff.view', 'hr.staff.manage'], req.query.facility_id);
    const data = await svc.getWorkforceAlerts({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      departmentId: parsePositiveInt(req.query.department_id),
    });
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: req.user.roles || [req.user.role],
      action: 'view',
      reportType: 'workforce_alerts',
      tableName: 'hr_employees',
      facilityScope: scope.effectiveFacilityIds,
      departmentScope: parsePositiveInt(req.query.department_id),
      format: 'json',
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

module.exports = {
  listShiftTemplates,
  createShiftTemplate,
  listShiftAssignments,
  assignShift,
  updateShiftStatus,
  swapShifts,
  listStaffingTargets,
  upsertStaffingTarget,
  getCoverageReport,
  listOvertimeRequests,
  requestOvertime,
  reviewOvertime,
  upsertCredentialPolicy,
  listCredentials,
  createCredential,
  verifyCredential,
  listTrainingProgrammes,
  createTrainingProgramme,
  createTrainingSession,
  enrolAndUpdateTraining,
  recordCompetencyAssessment,
  listPerformanceReviews,
  createPerformanceReview,
  acknowledgePerformanceReview,
  getWorkforceAlerts,
};
