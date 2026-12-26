const svc = require('../services/recordCorrections.service');
const { AppError } = require('../middleware/error.middleware');
const { resolveReportFacilityScope } = require('../services/reportScope.service');

function parsePositiveInt(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function listRequests(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['records.correction.view'], req.query?.facility_id);
    const data = await svc.listCorrectionRequests({
      patientId: parsePositiveInt(req.query?.patient_id),
      status: req.query?.status || null,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      actorUser: req.user,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createRequest(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['records.correction.request'], req.body?.facility_id);
    const data = await svc.createCorrectionRequest({
      recordType: req.body?.record_type,
      recordId: parsePositiveInt(req.body?.record_id),
      actionType: req.body?.action_type || 'amend',
      proposedChanges: req.body?.proposed_changes || {},
      reason: req.body?.reason,
      facilityId: scope.effectiveFacilityId,
      departmentId: parsePositiveInt(req.body?.department_id),
      facilityIds: scope.effectiveFacilityIds,
      actorUser: req.user,
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function approveRequest(req, res, next) {
  try {
    const requestId = parsePositiveInt(req.params.id);
    if (!requestId) throw new AppError(400, 'Invalid correction request ID.', 'VALIDATION_ERROR');
    const scope = resolveReportFacilityScope(req.user, ['records.correction.approve'], req.body?.facility_id);
    const data = await svc.reviewCorrectionRequest({
      requestId,
      decision: 'approved',
      reviewNotes: req.body?.review_notes,
      facilityIds: scope.effectiveFacilityIds,
      actorUser: req.user,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function rejectRequest(req, res, next) {
  try {
    const requestId = parsePositiveInt(req.params.id);
    if (!requestId) throw new AppError(400, 'Invalid correction request ID.', 'VALIDATION_ERROR');
    const scope = resolveReportFacilityScope(req.user, ['records.correction.approve'], req.body?.facility_id);
    const data = await svc.reviewCorrectionRequest({
      requestId,
      decision: 'rejected',
      reviewNotes: req.body?.review_notes,
      facilityIds: scope.effectiveFacilityIds,
      actorUser: req.user,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  listRequests,
  createRequest,
  approveRequest,
  rejectRequest,
};
