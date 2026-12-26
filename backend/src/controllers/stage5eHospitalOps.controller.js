const svc = require('../services/stage5eHospitalOps.service');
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

async function getUnifiedOperationsDashboard(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['ops.overview.view', 'reports.view'], req.query.facility_id);
    const departmentId = parsePositiveInt(req.query.department_id);
    const data = await svc.getUnifiedOperationsDashboard({
      user: req.user,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      departmentId,
      from: req.query.from || null,
      to: req.query.to || null,
    });
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: req.user.roles || [req.user.role],
      action: 'view',
      reportType: 'unified_hospital_operations',
      tableName: 'hospital_operations',
      facilityScope: scope.effectiveFacilityIds,
      departmentScope: departmentId,
      format: 'json',
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function getDepartmentOversight(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['ops.department.manage', 'ops.overview.view'], req.query.facility_id);
    const departmentId = parsePositiveInt(req.query.department_id || req.params.id);
    const data = await svc.getDepartmentOversight({
      user: req.user,
      departmentId,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      from: req.query.from || null,
      to: req.query.to || null,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function listPendingApprovals(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(
      req.user,
      ['ops.overview.view', 'hr.approve', 'payroll.approve', 'procurement.approve', 'finance.approve', 'finance.payments.approve'],
      req.query.facility_id
    );
    const data = await svc.listPendingApprovals({
      user: req.user,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function decideApprovalItem(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(
      req.user,
      ['hr.approve', 'payroll.approve', 'procurement.approve', 'finance.approve', 'finance.payments.approve'],
      req.body?.facility_id
    );
    const data = await svc.decideApprovalItem({
      user: req.user,
      requestType: req.body?.request_type,
      recordId: parsePositiveInt(req.body?.record_id),
      decision: req.body?.decision,
      reason: req.body?.reason,
      facilityIds: scope.effectiveFacilityIds,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function syncOperationalAlerts(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['ops.alerts.manage'], req.body?.facility_id);
    const data = await svc.syncOperationalAlerts({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function listOperationalAlerts(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['ops.alerts.manage', 'ops.overview.view'], req.query.facility_id);
    const data = await svc.listOperationalAlerts({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      departmentId: parsePositiveInt(req.query.department_id),
      status: req.query.status || null,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function transitionAlert(req, res, next) {
  try {
    const alertId = parsePositiveInt(req.params.id);
    if (!alertId) throw new AppError(400, 'Invalid alert ID.', 'VALIDATION_ERROR');
    const scope = resolveReportFacilityScope(req.user, ['ops.alerts.manage'], req.body?.facility_id);
    const data = await svc.transitionAlert({
      alertId,
      action: req.body?.action,
      notes: req.body?.notes,
      actorId: req.user.id,
      facilityIds: scope.effectiveFacilityIds,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

module.exports = {
  getUnifiedOperationsDashboard,
  getDepartmentOversight,
  listPendingApprovals,
  decideApprovalItem,
  syncOperationalAlerts,
  listOperationalAlerts,
  transitionAlert,
};
