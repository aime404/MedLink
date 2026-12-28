const hmisSvc = require('../services/hmis.service');
const { resolveReportFacilityScope } = require('../services/reportScope.service');
const { AppError } = require('../middleware/error.middleware');

function reqMeta(req) {
  return { ipAddress: req.ip || null, userAgent: req.get('user-agent') || null };
}

function getScope(req, requestedFacilityId = null) {
  const scope = resolveReportFacilityScope(req.user, ['hmis.view', 'hmis.export', 'reports.view'], requestedFacilityId);
  const effId = scope.requestedFacilityId || scope.effectiveFacilityId || (scope.allowedFacilityIds?.[0] ?? null);
  return { facilityId: effId, facilityIds: scope.allowedFacilityIds };
}

async function listReports(req, res, next) {
  try {
    const { facilityIds } = getScope(req, req.query.facility_id);
    const data = await hmisSvc.listHmisReports({ facilityIds, status: req.query.status || null });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function generateReport(req, res, next) {
  try {
    const { facilityId } = getScope(req, req.body?.facility_id);
    if (!facilityId) throw new AppError(400, 'facility_id is required.', 'VALIDATION_ERROR');
    const data = await hmisSvc.generateHmisReport({
      facilityId,
      periodType: req.body?.period_type || 'monthly',
      periodStart: req.body?.period_start,
      periodEnd: req.body?.period_end,
      notes: req.body?.notes || null,
      actorId: req.user.id,
      requestMeta: reqMeta(req),
    });
    res.status(201).json({ success: true, message: 'HMIS report generated.', data });
  } catch (err) {
    next(err);
  }
}

async function getReport(req, res, next) {
  try {
    const { facilityIds } = getScope(req);
    const data = await hmisSvc.getHmisReportById({ reportId: req.params.id, facilityIds });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function reviewReport(req, res, next) {
  try {
    const { facilityIds } = getScope(req);
    const data = await hmisSvc.reviewHmisReport({ reportId: req.params.id, actorId: req.user.id, facilityIds, requestMeta: reqMeta(req) });
    res.json({ success: true, message: 'HMIS report reviewed.', data });
  } catch (err) {
    next(err);
  }
}

async function approveReport(req, res, next) {
  try {
    const { facilityIds } = getScope(req);
    const data = await hmisSvc.approveHmisReport({ reportId: req.params.id, actorId: req.user.id, facilityIds, requestMeta: reqMeta(req) });
    res.json({ success: true, message: 'HMIS report approved.', data });
  } catch (err) {
    next(err);
  }
}

async function reopenReport(req, res, next) {
  try {
    const { facilityIds } = getScope(req);
    const data = await hmisSvc.reopenHmisReport({
      reportId: req.params.id,
      reason: req.body?.reason,
      actorId: req.user.id,
      facilityIds,
      requestMeta: reqMeta(req),
    });
    res.json({ success: true, message: 'HMIS report reopened for correction.', data });
  } catch (err) {
    next(err);
  }
}

async function exportReport(req, res, next) {
  try {
    const { facilityIds } = getScope(req);
    const result = await hmisSvc.exportHmisReport({
      reportId: req.params.id,
      actorId: req.user.id,
      facilityIds,
      requestMeta: reqMeta(req),
    });
    if (req.query.format === 'json') {
      return res.json({ success: true, data: result });
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${result.filename}"`);
    return res.send(result.csv);
  } catch (err) {
    next(err);
  }
}

module.exports = {
  listReports,
  generateReport,
  getReport,
  reviewReport,
  approveReport,
  reopenReport,
  exportReport,
};
