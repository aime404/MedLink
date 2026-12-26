const svc = require('../services/repeatedDiagnosisAlerts.service');
const { AppError } = require('../middleware/error.middleware');
const { resolveReportFacilityScope } = require('../services/reportScope.service');

function parsePositiveInt(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function listAlerts(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['clinical_alerts.view'], req.query?.facility_id);
    const data = await svc.listAlerts({
      patientId: parsePositiveInt(req.query?.patient_id),
      consultationId: parsePositiveInt(req.query?.consultation_id),
      status: req.query?.status || null,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getConsultationAlerts(req, res, next) {
  try {
    const consultationId = parsePositiveInt(req.params.consultationId);
    if (!consultationId) throw new AppError(400, 'Invalid consultation ID.', 'VALIDATION_ERROR');
    const scope = resolveReportFacilityScope(req.user, ['clinical_alerts.view'], req.query?.facility_id);
    const data = await svc.getAlertsForConsultation({
      consultationId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function acknowledgeAlert(req, res, next) {
  try {
    const alertId = parsePositiveInt(req.params.id);
    if (!alertId) throw new AppError(400, 'Invalid alert ID.', 'VALIDATION_ERROR');
    const scope = resolveReportFacilityScope(req.user, ['clinical_alerts.acknowledge'], req.body?.facility_id);
    const data = await svc.acknowledgeAlert({
      alertId,
      facilityIds: scope.effectiveFacilityIds,
      actorId: req.user.id,
      acknowledgementNotes: req.body?.acknowledgement_notes,
      followUpPlan: req.body?.follow_up_plan,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  listAlerts,
  getConsultationAlerts,
  acknowledgeAlert,
};
