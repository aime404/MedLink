const svc = require('../services/googleCalendar.service');
const env = require('../config/env');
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
    const targetFacId =
      scope.effectiveFacilityId ||
      (scope.effectiveFacilityIds && scope.effectiveFacilityIds[0]) ||
      (await svc.resolveDefaultFacilityId());
    const data = svc.getAuthorizationUrl({ userId: req.user.id, facilityId: targetFacId });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

function mapOAuthErrorToReason(err) {
  const code = err?.code || '';
  if (code === 'INVALID_OAUTH_STATE') return 'invalid_state';
  if (code === 'EXPIRED_OAUTH_STATE') return 'expired_state';
  if (code === 'REPLAYED_OAUTH_STATE') return 'replayed_state';
  if (code === 'FORBIDDEN') return 'unauthorized';
  if (code === 'GOOGLE_OAUTH_NOT_CONFIGURED') return 'not_configured';
  if (code === 'VALIDATION_ERROR') return 'missing_code_or_state';
  return 'oauth_failed';
}

async function oauthBrowserCallback(req, res) {
  const frontendBase = String(env.frontendOrigin || 'http://localhost:5173').replace(/\/+$/, '');
  const redirectTarget = `${frontendBase}/appointments`;

  if (req.query?.error) {
    return res.redirect(302, `${redirectTarget}?gcal_status=error&gcal_reason=access_denied`);
  }

  const code = req.query?.code ? String(req.query.code) : '';
  const state = req.query?.state ? String(req.query.state) : '';
  if (!code || !state) {
    return res.redirect(302, `${redirectTarget}?gcal_status=error&gcal_reason=missing_code_or_state`);
  }

  try {
    await svc.handleOAuthCallback({
      code,
      state,
      httpClient: req.app?.locals?.googleOAuthHttpClient,
    });
    return res.redirect(302, `${redirectTarget}?gcal_status=connected`);
  } catch (err) {
    console.error('[GoogleOAuth] Browser callback failed:', err?.code || 'ERR', err?.message || err);
    const reason = mapOAuthErrorToReason(err);
    return res.redirect(302, `${redirectTarget}?gcal_status=error&gcal_reason=${reason}`);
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
      httpClient: req.app?.locals?.googleOAuthHttpClient,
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
  oauthBrowserCallback,
  oauthCallback,
  disconnect,
  syncAppointment,
};
