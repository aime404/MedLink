const svc = require('../services/googleCalendar.service');
const { AppError } = require('../middleware/error.middleware');
const { resolveReportFacilityScope } = require('../services/reportScope.service');

function parsePositiveInt(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function getStatus(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['calendar.google.sync'], req.query?.facility_id);
    const config = svc.getOAuthConfig();
    const connections = await svc.listConnections({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    const syncs = await svc.listSyncStatuses({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      appointmentId: parsePositiveInt(req.query?.appointment_id),
    });
    return res.status(200).json({
      success: true,
      data: {
        oauth_configured: config.configured,
        missing_env_keys: config.missing_env_keys,
        scope: config.scope,
        connections,
        syncs,
      },
    });
  } catch (err) {
    return next(err);
  }
}

async function getAuthUrl(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['calendar.google.connect'], req.query?.facility_id);
    const targetFacId = scope.effectiveFacilityId || (scope.effectiveFacilityIds && scope.effectiveFacilityIds[0]) || 1;
    const data = svc.getAuthorizationUrl({ userId: req.user.id, facilityId: targetFacId });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function oauthCallback(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['calendar.google.connect'], req.body?.facility_id);
    const data = await svc.handleOAuthCallback({
      code: req.body?.code || req.query?.code,
      state: req.body?.state || req.query?.state,
      actorUserId: req.user.id,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function disconnect(req, res, next) {
  try {
    const connectionId = parsePositiveInt(req.params.id);
    if (!connectionId) throw new AppError(400, 'Invalid connection ID.', 'VALIDATION_ERROR');
    const scope = resolveReportFacilityScope(req.user, ['calendar.google.connect']);
    const data = await svc.disconnectConnection({
      connectionId,
      facilityIds: scope.effectiveFacilityIds,
      actorId: req.user.id,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function syncAppointment(req, res, next) {
  try {
    const appointmentId = parsePositiveInt(req.params.appointmentId);
    if (!appointmentId) throw new AppError(400, 'Invalid appointment ID.', 'VALIDATION_ERROR');
    const scope = resolveReportFacilityScope(req.user, ['calendar.google.sync']);
    const data = await svc.syncAppointmentToGoogle({
      appointmentId,
      facilityIds: scope.effectiveFacilityIds,
      actorId: req.user.id,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  getStatus,
  getAuthUrl,
  oauthCallback,
  disconnect,
  syncAppointment,
};
