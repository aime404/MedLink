const crypto = require('node:crypto');
const env = require('../config/env');
const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');

const GOOGLE_CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const MAX_RETRY_COUNT = 5;

function resolveEffFacIds(facilityId = null, facilityIds = null) {
  if (Array.isArray(facilityIds)) {
    return facilityIds.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  }
  if (facilityId) {
    const n = Number(facilityId);
    return Number.isInteger(n) && n > 0 ? [n] : [];
  }
  return [];
}

function getOAuthConfig() {
  const clientId = process.env.GOOGLE_CLIENT_ID || '';
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET || '';
  const redirectUri = process.env.GOOGLE_REDIRECT_URI || '';
  const missing = [];
  if (!clientId) missing.push('GOOGLE_CLIENT_ID');
  if (!clientSecret) missing.push('GOOGLE_CLIENT_SECRET');
  if (!redirectUri) missing.push('GOOGLE_REDIRECT_URI');
  return {
    configured: missing.length === 0,
    clientId,
    clientSecret,
    redirectUri,
    missing_env_keys: missing,
    scope: GOOGLE_CALENDAR_SCOPE,
  };
}

function getEncryptionKey() {
  return env.mfaEncryptionKey || crypto.scryptSync(env.jwt.secret, 'medlink-google-oauth-v1', 32);
}

function encryptToken(plaintext) {
  if (!plaintext) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

function decryptToken(ciphertext) {
  if (!ciphertext || typeof ciphertext !== 'string') return null;
  const parts = ciphertext.split(':');
  if (parts.length !== 3) return null;
  const [ivHex, tagHex, encHex] = parts;
  const decipher = crypto.createDecipheriv('aes-256-gcm', getEncryptionKey(), Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([decipher.update(Buffer.from(encHex, 'hex')), decipher.final()]);
  return decrypted.toString('utf8');
}

function signOAuthState(payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', env.jwt.secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifyOAuthState(stateToken) {
  if (!stateToken || typeof stateToken !== 'string' || !stateToken.includes('.')) {
    throw new AppError(400, 'Invalid OAuth state parameter.', 'INVALID_OAUTH_STATE');
  }
  const [body, sig] = stateToken.split('.');
  const expectedSig = crypto.createHmac('sha256', env.jwt.secret).update(body).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    throw new AppError(400, 'OAuth state signature verification failed.', 'INVALID_OAUTH_STATE');
  }
  const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  if (!parsed.exp || Date.now() > parsed.exp) {
    throw new AppError(400, 'OAuth state has expired.', 'EXPIRED_OAUTH_STATE');
  }
  return parsed;
}

async function resolveDefaultFacilityId() {
  const [[row]] = await pool.execute(
    `SELECT id FROM facilities WHERE is_active = 1 ORDER BY id ASC LIMIT 1`
  );
  if (!row) {
    throw new AppError(404, 'No active facility found for Google Calendar connection.', 'FACILITY_NOT_FOUND');
  }
  return Number(row.id);
}

function getAuthorizationUrl({ userId, facilityId }) {
  const cfg = getOAuthConfig();
  if (!cfg.configured) {
    throw new AppError(
      503,
      `Google Calendar OAuth is not configured (${cfg.missing_env_keys.join(', ')} missing).`,
      'GOOGLE_OAUTH_NOT_CONFIGURED'
    );
  }
  const state = signOAuthState({
    userId: Number(userId),
    facilityId: Number(facilityId),
    nonce: crypto.randomBytes(12).toString('hex'),
    exp: Date.now() + 10 * 60 * 1000,
  });
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: 'code',
    scope: GOOGLE_CALENDAR_SCOPE,
    access_type: 'offline',
    prompt: 'consent',
    state,
  });
  return {
    authorization_url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
    state,
    scope: GOOGLE_CALENDAR_SCOPE,
  };
}

async function defaultHttpClient(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { ok: res.ok, status: res.status, json, text };
}

async function verifyInitiatingUserForOAuthTx(conn, { userId, facilityId }) {
  const [[user]] = await conn.execute(
    `SELECT id, is_active, account_status, primary_facility_id
     FROM users
     WHERE id = ?
     LIMIT 1`,
    [Number(userId)]
  );
  if (!user || Number(user.is_active) !== 1 || (user.account_status && user.account_status !== 'active')) {
    throw new AppError(403, 'Initiating user is inactive or unavailable.', 'FORBIDDEN');
  }

  const [permRows] = await conn.execute(
    `SELECT ur.scope_type, ur.facility_id, LOWER(rol.name) AS role_name
     FROM user_roles ur
     JOIN roles rol ON rol.id = ur.role_id
     JOIN role_permissions rp ON rp.role_id = ur.role_id
     JOIN permissions p ON p.id = rp.permission_id
     WHERE ur.user_id = ?
       AND ur.is_active = 1
       AND (ur.starts_at IS NULL OR ur.starts_at <= NOW())
       AND (ur.expires_at IS NULL OR ur.expires_at > NOW())
       AND p.permission_code = 'calendar.google.connect'`,
    [Number(userId)]
  );
  if (permRows.length === 0) {
    throw new AppError(403, 'Initiating user no longer holds calendar.google.connect permission.', 'FORBIDDEN');
  }

  const [denyRows] = await conn.execute(
    `SELECT upd.id
     FROM user_permission_denies upd
     JOIN permissions p ON p.id = upd.permission_id
     WHERE upd.user_id = ? AND p.permission_code = 'calendar.google.connect'
     LIMIT 1`,
    [Number(userId)]
  );
  if (denyRows.length > 0) {
    throw new AppError(403, 'Initiating user permission calendar.google.connect is denied.', 'FORBIDDEN');
  }

  const authorizedFacility = permRows.some((r) => {
    if (r.scope_type === 'org_wide') return true;
    if (r.facility_id && Number(r.facility_id) === Number(facilityId)) return true;
    if (r.scope_type === 'unassigned') {
      if (user.primary_facility_id) return Number(user.primary_facility_id) === Number(facilityId);
      return true;
    }
    return false;
  });
  if (!authorizedFacility) {
    throw new AppError(403, 'Initiating user is not authorized for target facility.', 'FORBIDDEN');
  }
}

async function consumeOAuthNonceTx(conn, { nonce, userId, facilityId, expMs }) {
  if (!nonce || typeof nonce !== 'string' || nonce.length < 12) {
    throw new AppError(400, 'Invalid OAuth state nonce.', 'INVALID_OAUTH_STATE');
  }
  const nonceHash = crypto.createHash('sha256').update(nonce).digest('hex');
  const expDate = new Date(Number(expMs) || Date.now() + 600000);
  try {
    await conn.execute(
      `INSERT INTO google_oauth_consumed_nonces (nonce_hash, user_id, facility_id, expires_at)
       VALUES (?, ?, ?, ?)`,
      [nonceHash, Number(userId), Number(facilityId), expDate]
    );
  } catch (err) {
    if (err && err.code === 'ER_DUP_ENTRY') {
      throw new AppError(400, 'OAuth state has already been used.', 'REPLAYED_OAUTH_STATE');
    }
    throw err;
  }
}

async function handleOAuthCallback({
  code,
  state,
  actorUserId = null,
  facilityIds = null,
  httpClient = defaultHttpClient,
} = {}) {
  if (!code) {
    throw new AppError(400, 'Authorization code is required.', 'VALIDATION_ERROR');
  }
  const stateData = verifyOAuthState(state);
  const initiatingUserId = Number(stateData.userId);
  const targetFacilityId = Number(stateData.facilityId);
  if (!Number.isInteger(initiatingUserId) || initiatingUserId <= 0 || !Number.isInteger(targetFacilityId) || targetFacilityId <= 0) {
    throw new AppError(400, 'Invalid OAuth state payload.', 'INVALID_OAUTH_STATE');
  }

  if (actorUserId !== null && actorUserId !== undefined && initiatingUserId !== Number(actorUserId)) {
    throw new AppError(403, 'OAuth state user mismatch.', 'FORBIDDEN');
  }
  const effFacIds = resolveEffFacIds(null, facilityIds);
  if (effFacIds.length > 0 && !effFacIds.includes(targetFacilityId)) {
    throw new AppError(403, 'Access denied to target facility for Google Calendar connection.', 'FORBIDDEN');
  }

  const cfg = getOAuthConfig();
  if (!cfg.configured) {
    throw new AppError(503, 'Google Calendar OAuth is not configured.', 'GOOGLE_OAUTH_NOT_CONFIGURED');
  }

  await withTransaction(async (conn) => {
    await verifyInitiatingUserForOAuthTx(conn, { userId: initiatingUserId, facilityId: targetFacilityId });
    await consumeOAuthNonceTx(conn, {
      nonce: stateData.nonce,
      userId: initiatingUserId,
      facilityId: targetFacilityId,
      expMs: stateData.exp,
    });
  });

  const tokenRes = await httpClient('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      redirect_uri: cfg.redirectUri,
      grant_type: 'authorization_code',
    }).toString(),
  });

  if (!tokenRes.ok || !tokenRes.json?.access_token) {
    await logAuditEvent({
      userId: initiatingUserId,
      action: 'create',
      tableName: 'google_calendar_connections',
      recordId: targetFacilityId,
      newValue: { status: 'oauth_failed', http_status: tokenRes.status },
      reason: 'Google OAuth token exchange failed',
    });
    throw new AppError(502, 'Google OAuth token exchange failed.', 'GOOGLE_OAUTH_FAILED');
  }

  const expiresIn = Number(tokenRes.json.expires_in || 3600);
  const expiresAt = new Date(Date.now() + expiresIn * 1000);
  const encAccess = encryptToken(tokenRes.json.access_token);
  const encRefresh = tokenRes.json.refresh_token ? encryptToken(tokenRes.json.refresh_token) : null;
  const email = tokenRes.json.email || null;

  await pool.execute(
    `INSERT INTO google_calendar_connections
       (facility_id, user_id, google_account_email, calendar_id, oauth_scope, access_token_enc, refresh_token_enc, token_expires_at, status, last_error, disconnected_at)
     VALUES (?, ?, ?, 'primary', ?, ?, ?, ?, 'connected', NULL, NULL)
     ON DUPLICATE KEY UPDATE
       google_account_email = COALESCE(VALUES(google_account_email), google_account_email),
       oauth_scope = VALUES(oauth_scope),
       access_token_enc = VALUES(access_token_enc),
       refresh_token_enc = COALESCE(VALUES(refresh_token_enc), refresh_token_enc),
       token_expires_at = VALUES(token_expires_at),
       status = 'connected',
       last_error = NULL,
       disconnected_at = NULL`,
    [targetFacilityId, initiatingUserId, email, GOOGLE_CALENDAR_SCOPE, encAccess, encRefresh, expiresAt]
  );

  const [[connRow]] = await pool.execute(
    `SELECT id, facility_id, user_id, google_account_email, calendar_id, oauth_scope, token_expires_at, status, connected_at
     FROM google_calendar_connections
     WHERE user_id = ? AND facility_id = ?`,
    [initiatingUserId, targetFacilityId]
  );

  await logAuditEvent({
    userId: initiatingUserId,
    action: 'create',
    tableName: 'google_calendar_connections',
    recordId: connRow.id,
    newValue: { facility_id: targetFacilityId, status: 'connected', calendar_id: connRow.calendar_id },
    reason: 'Connected Google Calendar OAuth integration',
  });

  return connRow;
}

async function listConnections({ facilityId = null, facilityIds = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const where = ['1 = 1'];
  const params = [];
  if (effFacIds.length > 0) {
    where.push(`c.facility_id IN (${effFacIds.map(() => '?').join(',')})`);
    params.push(...effFacIds);
  }
  const [rows] = await pool.execute(
    `SELECT c.id, c.facility_id, c.user_id, u.full_name AS user_name, c.google_account_email,
            c.calendar_id, c.oauth_scope, c.token_expires_at, c.status, c.last_error,
            c.connected_at, c.disconnected_at, c.updated_at
     FROM google_calendar_connections c
     JOIN users u ON u.id = c.user_id
     WHERE ${where.join(' AND ')}
     ORDER BY c.updated_at DESC`,
    params
  );
  return rows;
}

async function disconnectConnection({ connectionId, facilityIds = null, actorId } = {}) {
  const cid = Number(connectionId);
  if (!Number.isInteger(cid) || cid <= 0) {
    throw new AppError(400, 'Invalid connection ID.', 'VALIDATION_ERROR');
  }
  const [[row]] = await pool.execute(`SELECT * FROM google_calendar_connections WHERE id = ?`, [cid]);
  if (!row) throw new AppError(404, 'Google Calendar connection not found.', 'NOT_FOUND');

  const effFacIds = resolveEffFacIds(null, facilityIds);
  if (effFacIds.length > 0 && !effFacIds.includes(Number(row.facility_id))) {
    throw new AppError(403, 'Access denied to another facility calendar connection.', 'FORBIDDEN');
  }

  await pool.execute(
    `UPDATE google_calendar_connections
     SET status = 'disconnected',
         access_token_enc = '',
         refresh_token_enc = NULL,
         token_expires_at = NULL,
         disconnected_at = NOW(),
         last_error = NULL
     WHERE id = ?`,
    [cid]
  );

  await logAuditEvent({
    userId: actorId,
    action: 'update',
    tableName: 'google_calendar_connections',
    recordId: cid,
    oldValue: { status: row.status },
    newValue: { status: 'disconnected' },
    reason: 'Disconnected Google Calendar OAuth integration and invalidated stored tokens',
  });

  return { id: cid, status: 'disconnected' };
}

/**
 * Builds a privacy-safe Google Calendar event payload with zero PHI
 * (never includes patient name, phone, national ID, diagnoses, prescriptions, or clinical notes).
 */
function buildCalendarEventPayload(appt) {
  const dateStr = appt.appointment_date instanceof Date
    ? appt.appointment_date.toISOString().slice(0, 10)
    : String(appt.appointment_date).slice(0, 10);
  const timeStr = String(appt.appointment_time || '09:00:00').slice(0, 8);
  const startIso = `${dateStr}T${timeStr}+02:00`;

  const [hh, mm, ss] = timeStr.split(':').map(Number);
  const startMins = hh * 60 + mm + 30;
  const endHh = String(Math.floor(startMins / 60) % 24).padStart(2, '0');
  const endMm = String(startMins % 60).padStart(2, '0');
  const endIso = `${dateStr}T${endHh}:${endMm}:${String(ss || 0).padStart(2, '0')}+02:00`;

  return {
    summary: `MEDLINK Appointment (${appt.appointment_no || `#${appt.id}`})`,
    description: [
      `MEDLINK Reference: ${appt.appointment_no || appt.id}`,
      `Department: ${appt.department_name || 'Clinical Department'}`,
      `Clinician: ${appt.doctor_name || 'Assigned Clinician'}`,
      `Appointment Type: ${appt.service_name || 'Consultation'}`,
      `Status: ${appt.status}`,
    ].join('\n'),
    start: { dateTime: startIso, timeZone: 'Africa/Kigali' },
    end: { dateTime: endIso, timeZone: 'Africa/Kigali' },
    extendedProperties: {
      private: {
        medlink_appointment_id: String(appt.id),
        medlink_appointment_no: String(appt.appointment_no || ''),
      },
    },
  };
}

async function refreshAccessTokenIfNeeded(connRow, httpClient) {
  const expiresAt = connRow.token_expires_at ? new Date(connRow.token_expires_at).getTime() : 0;
  if (expiresAt > Date.now() + 60 * 1000 && connRow.access_token_enc) {
    return decryptToken(connRow.access_token_enc);
  }

  const refreshToken = decryptToken(connRow.refresh_token_enc);
  if (!refreshToken) {
    await pool.execute(
      `UPDATE google_calendar_connections SET status = 'expired', last_error = 'Access token expired and no refresh token available' WHERE id = ?`,
      [connRow.id]
    );
    return null;
  }

  const cfg = getOAuthConfig();
  const refreshRes = await httpClient('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: cfg.clientId || 'unconfigured',
      client_secret: cfg.clientSecret || 'unconfigured',
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }).toString(),
  });

  if (!refreshRes.ok || !refreshRes.json?.access_token) {
    const newStatus = refreshRes.status === 400 || refreshRes.status === 401 ? 'revoked' : 'expired';
    await pool.execute(
      `UPDATE google_calendar_connections SET status = ?, last_error = ? WHERE id = ?`,
      [newStatus, `Token refresh failed (${refreshRes.status})`, connRow.id]
    );
    return null;
  }

  const newExpiresAt = new Date(Date.now() + Number(refreshRes.json.expires_in || 3600) * 1000);
  const newEncAccess = encryptToken(refreshRes.json.access_token);
  await pool.execute(
    `UPDATE google_calendar_connections SET access_token_enc = ?, token_expires_at = ?, status = 'connected', last_error = NULL WHERE id = ?`,
    [newEncAccess, newExpiresAt, connRow.id]
  );
  return refreshRes.json.access_token;
}

async function syncAppointmentToGoogle({
  appointmentId,
  facilityIds = null,
  actorId = null,
  httpClient = defaultHttpClient,
} = {}) {
  const aid = Number(appointmentId);
  if (!Number.isInteger(aid) || aid <= 0) {
    throw new AppError(400, 'Invalid appointment ID.', 'VALIDATION_ERROR');
  }

  const [[appt]] = await pool.execute(
    `SELECT a.id, a.appointment_no, a.facility_id, a.department_id, a.doctor_id, a.service_id,
            a.appointment_date, a.appointment_time, a.status,
            d.name AS department_name, u.full_name AS doctor_name, sc.name AS service_name
     FROM appointments a
     LEFT JOIN departments d ON d.id = a.department_id
     LEFT JOIN users u ON u.id = a.doctor_id
     LEFT JOIN services sc ON sc.id = a.service_id
     WHERE a.id = ?`,
    [aid]
  );
  if (!appt) throw new AppError(404, 'Appointment not found.', 'NOT_FOUND');

  const effFacIds = resolveEffFacIds(null, facilityIds);
  if (effFacIds.length > 0 && !effFacIds.includes(Number(appt.facility_id))) {
    throw new AppError(403, 'Access denied: appointment belongs to an unauthorized facility.', 'FORBIDDEN');
  }

  const eventPayload = buildCalendarEventPayload(appt);
  const payloadHash = crypto.createHash('sha256').update(JSON.stringify({ eventPayload, status: appt.status })).digest('hex');

  const [[existingSync]] = await pool.execute(
    `SELECT * FROM appointment_calendar_syncs WHERE appointment_id = ?`,
    [aid]
  );

  if (existingSync && existingSync.payload_hash === payloadHash && existingSync.sync_status === 'synced') {
    return { skipped_unchanged: true, sync_status: 'synced', google_event_id: existingSync.google_event_id };
  }

  const [connRows] = await pool.execute(
    `SELECT * FROM google_calendar_connections
     WHERE facility_id = ? AND status = 'connected'
     ORDER BY (user_id = ?) DESC, id ASC
     LIMIT 1`,
    [appt.facility_id, appt.doctor_id || actorId || 0]
  );

  if (connRows.length === 0) {
    await pool.execute(
      `INSERT INTO appointment_calendar_syncs (appointment_id, facility_id, sync_status, last_attempt_at, last_error)
       VALUES (?, ?, 'skipped_unconfigured', NOW(), 'No active Google Calendar connection for facility')
       ON DUPLICATE KEY UPDATE
         sync_status = 'skipped_unconfigured',
         last_attempt_at = NOW(),
         last_error = VALUES(last_error)`,
      [aid, appt.facility_id]
    );
    return { skipped_unconfigured: true, sync_status: 'skipped_unconfigured' };
  }

  const connRow = connRows[0];
  const accessToken = await refreshAccessTokenIfNeeded(connRow, httpClient);
  if (!accessToken) {
    await pool.execute(
      `INSERT INTO appointment_calendar_syncs (appointment_id, connection_id, facility_id, sync_status, retry_count, last_attempt_at, last_error)
       VALUES (?, ?, ?, 'failed', 1, NOW(), 'Google authorization expired or revoked')
       ON DUPLICATE KEY UPDATE
         sync_status = 'failed',
         retry_count = LEAST(retry_count + 1, ?),
         last_attempt_at = NOW(),
         last_error = VALUES(last_error)`,
      [aid, connRow.id, appt.facility_id, MAX_RETRY_COUNT]
    );
    if (actorId) {
      await logAuditEvent({
        userId: actorId,
        action: 'update',
        tableName: 'appointment_calendar_syncs',
        recordId: aid,
        newValue: { sync_status: 'failed', reason: 'authorization_expired_or_revoked' },
        reason: 'Google Calendar sync failed due to expired or revoked authorization',
      });
    }
    return { sync_status: 'failed', error: 'Google authorization expired or revoked' };
  }

  const calId = encodeURIComponent(connRow.calendar_id || 'primary');
  let apiRes;
  let nextStatus = 'synced';
  let nextEventId = existingSync?.google_event_id || null;

  if (appt.status === 'cancelled') {
    if (nextEventId) {
      apiRes = await httpClient(
        `https://www.googleapis.com/calendar/v3/calendars/${calId}/events/${encodeURIComponent(nextEventId)}`,
        { method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (apiRes.ok || apiRes.status === 404 || apiRes.status === 410) {
        nextStatus = 'cancelled';
      } else {
        nextStatus = 'failed';
      }
    } else {
      apiRes = { ok: true, status: 200 };
      nextStatus = 'cancelled';
    }
  } else if (nextEventId) {
    apiRes = await httpClient(
      `https://www.googleapis.com/calendar/v3/calendars/${calId}/events/${encodeURIComponent(nextEventId)}`,
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(eventPayload),
      }
    );
    if (!apiRes.ok) nextStatus = 'failed';
  } else {
    apiRes = await httpClient(
      `https://www.googleapis.com/calendar/v3/calendars/${calId}/events`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(eventPayload),
      }
    );
    if (apiRes.ok && apiRes.json?.id) {
      nextEventId = apiRes.json.id;
    } else {
      nextStatus = 'failed';
    }
  }

  if (nextStatus === 'failed') {
    if (apiRes?.status === 401) {
      await pool.execute(
        `UPDATE google_calendar_connections SET status = 'revoked', last_error = 'Google API returned 401' WHERE id = ?`,
        [connRow.id]
      );
    }
    const prevRetries = Number(existingSync?.retry_count || 0);
    const nextRetryCount = Math.min(prevRetries + 1, MAX_RETRY_COUNT);
    const backoffSecs = Math.min(Math.pow(2, nextRetryCount) * 60, 3600);
    const nextRetryAt = new Date(Date.now() + backoffSecs * 1000);
    const errMsg = `Google Calendar API error (${apiRes?.status || 'network'})`;

    await pool.execute(
      `INSERT INTO appointment_calendar_syncs
         (appointment_id, connection_id, facility_id, google_event_id, sync_status, retry_count, last_attempt_at, next_retry_at, last_error)
       VALUES (?, ?, ?, ?, 'failed', ?, NOW(), ?, ?)
       ON DUPLICATE KEY UPDATE
         connection_id = VALUES(connection_id),
         sync_status = 'failed',
         retry_count = VALUES(retry_count),
         last_attempt_at = NOW(),
         next_retry_at = VALUES(next_retry_at),
         last_error = VALUES(last_error)`,
      [aid, connRow.id, appt.facility_id, nextEventId, nextRetryCount, nextRetryAt, errMsg]
    );

    if (actorId) {
      await logAuditEvent({
        userId: actorId,
        action: 'update',
        tableName: 'appointment_calendar_syncs',
        recordId: aid,
        newValue: { sync_status: 'failed', retry_count: nextRetryCount, error: errMsg },
        reason: errMsg,
      });
    }
    return { sync_status: 'failed', retry_count: nextRetryCount, next_retry_at: nextRetryAt, error: errMsg };
  }

  await pool.execute(
    `INSERT INTO appointment_calendar_syncs
       (appointment_id, connection_id, facility_id, google_event_id, sync_status, retry_count, last_attempt_at, last_synced_at, next_retry_at, last_error, payload_hash)
     VALUES (?, ?, ?, ?, ?, 0, NOW(), NOW(), NULL, NULL, ?)
     ON DUPLICATE KEY UPDATE
       connection_id = VALUES(connection_id),
       google_event_id = VALUES(google_event_id),
       sync_status = VALUES(sync_status),
       retry_count = 0,
       last_attempt_at = NOW(),
       last_synced_at = NOW(),
       next_retry_at = NULL,
       last_error = NULL,
       payload_hash = VALUES(payload_hash)`,
    [aid, connRow.id, appt.facility_id, nextEventId, nextStatus, payloadHash]
  );

  if (actorId) {
    await logAuditEvent({
      userId: actorId,
      action: 'update',
      tableName: 'appointment_calendar_syncs',
      recordId: aid,
      newValue: { sync_status: nextStatus, google_event_id: nextEventId },
      reason: `Google Calendar sync ${nextStatus}`,
    });
  }

  return {
    sync_status: nextStatus,
    google_event_id: nextEventId,
    payload_hash: payloadHash,
  };
}

async function listSyncStatuses({ facilityId = null, facilityIds = null, appointmentId = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const where = ['1 = 1'];
  const params = [];
  if (effFacIds.length > 0) {
    where.push(`s.facility_id IN (${effFacIds.map(() => '?').join(',')})`);
    params.push(...effFacIds);
  }
  if (appointmentId) {
    where.push('s.appointment_id = ?');
    params.push(Number(appointmentId));
  }
  const [rows] = await pool.execute(
    `SELECT s.*, a.appointment_no, a.appointment_date, a.appointment_time, a.status AS appointment_status
     FROM appointment_calendar_syncs s
     JOIN appointments a ON a.id = s.appointment_id
     WHERE ${where.join(' AND ')}
     ORDER BY s.updated_at DESC
     LIMIT 100`,
    params
  );
  return rows;
}

module.exports = {
  GOOGLE_CALENDAR_SCOPE,
  MAX_RETRY_COUNT,
  getOAuthConfig,
  resolveDefaultFacilityId,
  encryptToken,
  decryptToken,
  signOAuthState,
  verifyOAuthState,
  getAuthorizationUrl,
  handleOAuthCallback,
  listConnections,
  disconnectConnection,
  buildCalendarEventPayload,
  syncAppointmentToGoogle,
  listSyncStatuses,
};
