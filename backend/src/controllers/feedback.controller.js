const fbSvc = require('../services/customerFeedback.service');
const { resolveReportFacilityScope } = require('../services/reportScope.service');

function canAccessConfidential(user) {
  if (!user) return false;
  if (String(user.role || '').toLowerCase() === 'admin') return true;
  return Array.isArray(user.permissions) && user.permissions.includes('support.feedback.confidential');
}

function reqMeta(req) {
  return { ipAddress: req.ip || null, userAgent: req.get('user-agent') || null };
}

function getScope(req, requestedFacilityId = null) {
  const scope = resolveReportFacilityScope(req.user, ['support.feedback.manage', 'reports.view'], requestedFacilityId);
  return { facilityIds: scope.allowedFacilityIds };
}

async function listQueue(req, res, next) {
  try {
    const { facilityIds } = getScope(req, req.query.facility_id);
    const includeConfidential = canAccessConfidential(req.user);
    const data = await fbSvc.listFeedbackQueue({
      facilityIds,
      status: req.query.status || null,
      rating: req.query.rating || null,
      category: req.query.category || null,
      includeConfidential,
    });
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

async function updateWorkflow(req, res, next) {
  try {
    const { facilityIds } = getScope(req);
    const canViewConfidential = canAccessConfidential(req.user);
    const data = await fbSvc.updateFeedbackWorkflow({
      feedbackId: req.params.id,
      action: req.body?.action,
      assignedTo: req.body?.assigned_to || null,
      investigationNotes: req.body?.investigation_notes || null,
      correctiveAction: req.body?.corrective_action || null,
      resolutionReason: req.body?.resolution_reason || null,
      actorId: req.user.id,
      facilityIds,
      canViewConfidential,
      requestMeta: reqMeta(req),
    });
    res.json({ success: true, message: 'Feedback updated.', data });
  } catch (err) { next(err); }
}

async function getReport(req, res, next) {
  try {
    const { facilityIds } = getScope(req, req.query.facility_id);
    const includeConfidential = canAccessConfidential(req.user);
    const data = await fbSvc.getFeedbackReport({ facilityIds, includeConfidential });
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

module.exports = {
  listQueue,
  updateWorkflow,
  getReport,
};
