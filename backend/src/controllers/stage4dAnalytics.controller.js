const { AppError } = require('../middleware/error.middleware');
const stage4d = require('../services/stage4dAnalytics.service');
const { resolveReportFacilityScope, getUserRoleNames } = require('../services/reportScope.service');
const { logSensitiveReportEvent, extractRequestMeta } = require('../services/audit.service');

function hasAnyPerm(user, perms) {
  const userPerms = Array.isArray(user?.permissions) ? user.permissions : [];
  return perms.some((p) => userPerms.includes(p));
}

async function getDoctorAttribution(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['finance.doctor_analytics.view', 'finance.reports.view', 'finance.approve'], req.query.facility_id);
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: getUserRoleNames(req.user),
      action: 'view',
      reportType: 'doctor_revenue_attribution',
      facilityScope: scope.effectiveFacilityIds || 'org_wide',
      filters: { from: req.query.from || null, to: req.query.to || null, department_id: req.query.department_id || null, doctor_id: req.query.doctor_id || null },
      requestMeta: extractRequestMeta(req),
    });
    const data = await stage4d.getDoctorRevenueAttribution({
      from: req.query.from || null,
      to: req.query.to || null,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      departmentId: req.query.department_id ? Number(req.query.department_id) : null,
      doctorId: req.query.doctor_id ? Number(req.query.doctor_id) : null,
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getDoctorComparisons(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['finance.doctor_analytics.view', 'finance.reports.view', 'finance.approve'], req.query.facility_id);
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: getUserRoleNames(req.user),
      action: 'view',
      reportType: 'doctor_performance_comparisons',
      facilityScope: scope.effectiveFacilityIds || 'org_wide',
      filters: { from: req.query.from || null, to: req.query.to || null, compare_from: req.query.compare_from || null, compare_to: req.query.compare_to || null },
      requestMeta: extractRequestMeta(req),
    });
    const data = await stage4d.getDoctorPerformanceComparisons({
      from: req.query.from || null,
      to: req.query.to || null,
      compareFrom: req.query.compare_from || null,
      compareTo: req.query.compare_to || null,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      departmentId: req.query.department_id ? Number(req.query.department_id) : null,
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getConsolidatedDashboard(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['finance.reports.view', 'finance.approve', 'billing.manage'], req.query.facility_id);
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: getUserRoleNames(req.user),
      action: 'view',
      reportType: 'consolidated_management_dashboard',
      facilityScope: scope.effectiveFacilityIds || 'org_wide',
      filters: { from: req.query.from || null, to: req.query.to || null, compare_from: req.query.compare_from || null, compare_to: req.query.compare_to || null },
      requestMeta: extractRequestMeta(req),
    });
    const data = await stage4d.getConsolidatedManagementDashboard({
      from: req.query.from || null,
      to: req.query.to || null,
      compareFrom: req.query.compare_from || null,
      compareTo: req.query.compare_to || null,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getDrilldown(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['finance.reports.view', 'finance.doctor_analytics.view', 'finance.approve', 'billing.manage'], req.query.facility_id);
    const canViewPatientIdentity = hasAnyPerm(req.user, ['finance.patient_ar.view', 'finance.invoices.view', 'finance.approve', 'billing.manage']);
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: getUserRoleNames(req.user),
      action: 'view',
      reportType: 'management_report_drilldown',
      facilityScope: scope.effectiveFacilityIds || 'org_wide',
      filters: { dimension: req.query.dimension, key: req.query.key || null, pii_visible: canViewPatientIdentity },
      requestMeta: extractRequestMeta(req),
    });
    const data = await stage4d.getReportDrilldown({
      dimension: req.query.dimension,
      key: req.query.key || null,
      from: req.query.from || null,
      to: req.query.to || null,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      departmentId: req.query.department_id ? Number(req.query.department_id) : null,
      canViewPatientIdentity,
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function listSavedReports(req, res, next) {
  try {
    const data = await stage4d.listSavedReports({ userId: req.user.id });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createSavedReport(req, res, next) {
  try {
    const b = req.body || {};
    const scope = resolveReportFacilityScope(req.user, ['finance.saved_reports.manage'], b.facility_id);
    const data = await stage4d.createSavedReport({
      name: b.name,
      description: b.description || null,
      reportType: b.report_type,
      filters: b.filters || {},
      facilityId: scope.effectiveFacilityId || (b.facility_id ? Number(b.facility_id) : null),
      departmentId: b.department_id ? Number(b.department_id) : null,
      periodFrom: b.period_from || null,
      periodTo: b.period_to || null,
      isShared: Boolean(b.is_shared),
      allowedRoles: b.allowed_roles || null,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function updateSavedReport(req, res, next) {
  try {
    const b = req.body || {};
    const data = await stage4d.updateSavedReport({
      reportId: Number(req.params.id),
      name: b.name,
      description: b.description,
      filters: b.filters,
      isShared: b.is_shared,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function deleteSavedReport(req, res, next) {
  try {
    const data = await stage4d.deleteSavedReport({
      reportId: Number(req.params.id),
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function executeSavedReport(req, res, next) {
  try {
    const result = await stage4d.executeSavedReport({
      reportId: Number(req.params.id),
      user: req.user,
      format: req.query.format || 'json',
    });
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: getUserRoleNames(req.user),
      action: 'view',
      reportType: `saved_report_${result.saved_report.report_type}`,
      facilityScope: result.scope.effectiveFacilityIds || 'org_wide',
      filters: { saved_report_id: result.saved_report.id, report_no: result.saved_report.report_no },
      requestMeta: extractRequestMeta(req),
    });
    return res.json({ success: true, data: result.data, saved_report: result.saved_report });
  } catch (err) {
    return next(err);
  }
}

async function exportOrPrintReport(req, res, next) {
  try {
    const reportType = String(req.query.report_type || 'management_overview').trim();
    const format = String(req.query.format || 'csv').trim().toLowerCase();
    const requiredPerms = stage4d.REPORT_REQUIRED_PERMS[reportType];
    if (!requiredPerms) throw new AppError(400, 'Unsupported report_type.', 'VALIDATION_ERROR');

    const userPerms = new Set(req.user?.permissions || []);
    if (!requiredPerms.some((p) => userPerms.has(p))) {
      throw new AppError(403, 'You do not have permission to export/print this report.', 'FORBIDDEN');
    }

    const scope = resolveReportFacilityScope(req.user, requiredPerms, req.query.facility_id);
    const auditAction = format === 'print' ? 'print' : 'export';

    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: getUserRoleNames(req.user),
      action: auditAction,
      reportType,
      facilityScope: scope.effectiveFacilityIds || 'org_wide',
      filters: { from: req.query.from || null, to: req.query.to || null, facility_id: req.query.facility_id || null },
      format,
      requestMeta: extractRequestMeta(req),
    });

    const artifact = await stage4d.generateReportArtifact({
      reportType,
      format,
      params: { from: req.query.from || null, to: req.query.to || null },
      user: req.user,
      scope,
    });

    res.setHeader('Content-Type', artifact.contentType);
    if (artifact.filename) {
      res.setHeader('Content-Disposition', `attachment; filename="${artifact.filename}"`);
    }
    return res.status(200).send(artifact.body);
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  getDoctorAttribution,
  getDoctorComparisons,
  getConsolidatedDashboard,
  getDrilldown,
  listSavedReports,
  createSavedReport,
  updateSavedReport,
  deleteSavedReport,
  executeSavedReport,
  exportOrPrintReport,
};
