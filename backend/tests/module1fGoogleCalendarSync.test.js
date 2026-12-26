const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const app = require('../src/app');
const env = require('../src/config/env');
const { pool } = require('../src/config/db');
const gcal = require('../src/services/googleCalendar.service');

function makeToken(userId, email, roleName, jti) {
  return jwt.sign(
    { sub: userId, email, role: roleName, jti, tv: 1 },
    env.jwt.secret,
    { expiresIn: '2h', issuer: 'medlink-api', audience: 'medlink-clients' }
  );
}

async function request(baseUrl, method, pathUrl, { token = null, body = null } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== null) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${pathUrl}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, json, text };
}

test('MEDLINK Module 1F — Google Calendar Appointment Synchronization (medlink_test)', async () => {
  const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
  assert.equal(dbRow.db, 'medlink_test', 'Tests MUST run exclusively against medlink_test');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const suffix = Date.now();
  const hash = bcrypt.hashSync('Password123!', 4);

  const origClientId = process.env.GOOGLE_CLIENT_ID;
  const origClientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const origRedirect = process.env.GOOGLE_REDIRECT_URI;

  const createdFacilityIds = [];
  const createdDeptIds = [];
  const createdUserIds = [];
  const createdPatientIds = [];
  const createdApptIds = [];

  try {
    // 1. Facilities & Department
    const [f1] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`M1F1_${suffix}`, `M1F Facility 1 ${suffix}`]
    );
    const [f2] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`M1F2_${suffix}`, `M1F Facility 2 ${suffix}`]
    );
    const fac1Id = f1.insertId;
    const fac2Id = f2.insertId;
    createdFacilityIds.push(fac1Id, fac2Id);

    const [d1] = await pool.execute(
      `INSERT INTO departments (name, is_active, facility_id) VALUES (?, 1, ?)`,
      [`M1F Cardiology ${suffix}`, fac1Id]
    );
    const dept1Id = d1.insertId;
    createdDeptIds.push(dept1Id);

    // 2. Roles & Users
    const [roleRows] = await pool.execute(
      `SELECT id, name FROM roles WHERE name IN ('doctor', 'cashier', 'patient')`
    );
    const roleMap = Object.fromEntries(roleRows.map((r) => [r.name, r.id]));

    async function createUser(roleName, facId, tag) {
      const email = `m1f_${tag}_${suffix}@medlink.test`;
      const [u] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, is_active, account_status, token_version)
         VALUES (?, ?, ?, 1, 'active', 1)`,
        [`M1F ${tag}`, email, hash]
      );
      const uid = u.insertId;
      createdUserIds.push(uid);
      if (roleName) {
        await pool.execute(
          `INSERT INTO user_roles (user_id, role_id, facility_id, scope_type, is_active) VALUES (?, ?, ?, ?, 1)`,
          [uid, roleMap[roleName], facId, facId ? 'facility' : 'org_wide']
        );
      }
      const jti = crypto.randomUUID();
      await pool.execute(
        `INSERT INTO user_sessions (jti, user_id, last_activity_at, idle_expires_at, absolute_expires_at, status)
         VALUES (?, ?, NOW(), DATE_ADD(NOW(), INTERVAL 2 HOUR), DATE_ADD(NOW(), INTERVAL 8 HOUR), 'active')`,
        [jti, uid]
      );
      return { id: uid, email, token: makeToken(uid, email, roleName, jti) };
    }

    const doctor = await createUser('doctor', fac1Id, 'doc1');
    const otherFacDoc = await createUser('doctor', fac2Id, 'doc2');
    const cashier = await createUser('cashier', fac1Id, 'cash1');

    // 3. Patient & Appointment
    const [p1] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth, phone, national_id, registered_facility_id)
       VALUES (?, ?, 'M', '1987-06-12', '0788999000', '1198780012345678', ?)`,
      [`P-M1F-${suffix}`, `Sensitive Patient Name ${suffix}`, fac1Id]
    );
    const pat1Id = p1.insertId;
    createdPatientIds.push(pat1Id);

    const [a1] = await pool.execute(
      `INSERT INTO appointments (appointment_no, patient_id, facility_id, department_id, doctor_id, appointment_date, appointment_time, status, reason, notes, created_by)
       VALUES (?, ?, ?, ?, ?, '2026-12-28', '10:30:00', 'scheduled', 'Chest pain & hypertension', 'Private clinical note', ?)`,
      [`APT-1F-${String(suffix).slice(-6)}`, pat1Id, fac1Id, dept1Id, doctor.id, doctor.id]
    );
    const appt1Id = a1.insertId;
    createdApptIds.push(appt1Id);

    // 4. Unconfigured OAuth check (no credentials invented)
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.GOOGLE_REDIRECT_URI;
    assert.equal((await request(baseUrl, 'GET', '/api/calendar/google/oauth/url', { token: doctor.token })).status, 503);

    // 5. RBAC checks
    assert.equal((await request(baseUrl, 'GET', '/api/calendar/google/status', { token: cashier.token })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/calendar/google/appointments/${appt1Id}/sync`, { token: otherFacDoc.token })).status, 403);

    // 6. Configure mock OAuth env & test OAuth flow + encrypted token storage
    process.env.GOOGLE_CLIENT_ID = 'mock-client-id';
    process.env.GOOGLE_CLIENT_SECRET = 'mock-client-secret';
    process.env.GOOGLE_REDIRECT_URI = 'http://localhost:5173/oauth/google/callback';

    const authUrlRes = await request(baseUrl, 'GET', `/api/calendar/google/oauth/url?facility_id=${fac1Id}`, { token: doctor.token });
    assert.equal(authUrlRes.status, 200);
    assert.ok(authUrlRes.json.data.authorization_url.includes(encodeURIComponent(gcal.GOOGLE_CALENDAR_SCOPE)));

    const apiCalls = [];
    let apiMode = 'success';
    const mockHttp = async (url, opts) => {
      apiCalls.push({ url, method: opts.method || 'GET', body: opts.body });
      if (url.includes('oauth2.googleapis.com/token')) {
        if (apiMode === 'revoke_refresh') {
          return { ok: false, status: 400, json: { error: 'invalid_grant' } };
        }
        return {
          ok: true,
          status: 200,
          json: {
            access_token: 'mock-access-token-xyz',
            refresh_token: 'mock-refresh-token-abc',
            expires_in: 3600,
            email: 'doctor.kigali@example.org',
          },
        };
      }
      if (apiMode === 'fail_503') {
        return { ok: false, status: 503, json: { error: 'backendError' } };
      }
      if (apiMode === 'fail_401') {
        return { ok: false, status: 401, json: { error: 'unauthorized' } };
      }
      if (opts.method === 'POST') {
        return { ok: true, status: 200, json: { id: `gcal-evt-${appt1Id}` } };
      }
      if (opts.method === 'PATCH' || opts.method === 'DELETE') {
        return { ok: true, status: 200, json: { id: `gcal-evt-${appt1Id}` } };
      }
      return { ok: true, status: 200, json: {} };
    };

    const connRow = await gcal.handleOAuthCallback({
      code: 'mock-auth-code',
      state: authUrlRes.json.data.state,
      actorUserId: doctor.id,
      facilityIds: [fac1Id],
      httpClient: mockHttp,
    });
    assert.equal(connRow.status, 'connected');
    assert.equal(connRow.access_token_enc, undefined, 'Never expose encrypted or raw tokens');

    // Verify token stored encrypted in DB (not plaintext)
    const [[rawDbConn]] = await pool.execute(`SELECT access_token_enc, refresh_token_enc FROM google_calendar_connections WHERE id = ?`, [connRow.id]);
    assert.ok(!rawDbConn.access_token_enc.includes('mock-access-token-xyz'));
    assert.equal(gcal.decryptToken(rawDbConn.access_token_enc), 'mock-access-token-xyz');

    // Verify status endpoint never exposes tokens or secrets
    const statusRes = await request(baseUrl, 'GET', '/api/calendar/google/status', { token: doctor.token });
    assert.equal(statusRes.status, 200);
    assert.ok(!statusRes.text.includes('mock-access-token-xyz'));
    assert.ok(!statusRes.text.includes('mock-client-secret'));

    // 7. Create sync + privacy check + duplicate prevention
    const sync1 = await gcal.syncAppointmentToGoogle({ appointmentId: appt1Id, facilityIds: [fac1Id], actorId: doctor.id, httpClient: mockHttp });
    assert.equal(sync1.sync_status, 'synced');
    assert.equal(sync1.google_event_id, `gcal-evt-${appt1Id}`);

    const createCall = apiCalls.find((c) => c.url.includes('/events') && c.method === 'POST');
    assert.ok(createCall);
    assert.ok(!createCall.body.includes('Sensitive Patient Name'), 'Must not expose patient name');
    assert.ok(!createCall.body.includes('Chest pain'), 'Must not expose clinical reason');
    assert.ok(!createCall.body.includes('Private clinical note'), 'Must not expose clinical notes');
    assert.ok(!createCall.body.includes('0788999000'), 'Must not expose patient phone');

    // Duplicate sync with unchanged appointment -> skipped without extra HTTP call
    const callCountBeforeDup = apiCalls.length;
    const syncDup = await gcal.syncAppointmentToGoogle({ appointmentId: appt1Id, facilityIds: [fac1Id], actorId: doctor.id, httpClient: mockHttp });
    assert.equal(syncDup.skipped_unchanged, true);
    assert.equal(apiCalls.length, callCountBeforeDup);

    // 8. Reschedule sync (PATCH)
    await pool.execute(`UPDATE appointments SET appointment_time = '11:30:00' WHERE id = ?`, [appt1Id]);
    const syncPatch = await gcal.syncAppointmentToGoogle({ appointmentId: appt1Id, facilityIds: [fac1Id], actorId: doctor.id, httpClient: mockHttp });
    assert.equal(syncPatch.sync_status, 'synced');
    assert.ok(apiCalls.some((c) => c.method === 'PATCH' && c.url.includes(`gcal-evt-${appt1Id}`)));

    // 9. Transient 503 failure -> bounded backoff retry_count = 1
    await pool.execute(`UPDATE appointments SET appointment_time = '12:00:00' WHERE id = ?`, [appt1Id]);
    apiMode = 'fail_503';
    const syncFail = await gcal.syncAppointmentToGoogle({ appointmentId: appt1Id, facilityIds: [fac1Id], actorId: doctor.id, httpClient: mockHttp });
    assert.equal(syncFail.sync_status, 'failed');
    assert.equal(syncFail.retry_count, 1);
    assert.ok(syncFail.next_retry_at);

    // 10. Cancel sync (DELETE)
    apiMode = 'success';
    await pool.execute(`UPDATE appointments SET status = 'cancelled', cancellation_reason = 'Patient requested' WHERE id = ?`, [appt1Id]);
    const syncCancel = await gcal.syncAppointmentToGoogle({ appointmentId: appt1Id, facilityIds: [fac1Id], actorId: doctor.id, httpClient: mockHttp });
    assert.equal(syncCancel.sync_status, 'cancelled');
    assert.ok(apiCalls.some((c) => c.method === 'DELETE' && c.url.includes(`gcal-evt-${appt1Id}`)));

    // 11. Expired token refresh failure -> marks connection revoked
    await pool.execute(`UPDATE google_calendar_connections SET token_expires_at = DATE_SUB(NOW(), INTERVAL 1 HOUR) WHERE id = ?`, [connRow.id]);
    await pool.execute(`UPDATE appointments SET status = 'scheduled', appointment_time = '14:00:00' WHERE id = ?`, [appt1Id]);
    apiMode = 'revoke_refresh';
    const syncRevoked = await gcal.syncAppointmentToGoogle({ appointmentId: appt1Id, facilityIds: [fac1Id], actorId: doctor.id, httpClient: mockHttp });
    assert.equal(syncRevoked.sync_status, 'failed');
    const [[revConn]] = await pool.execute(`SELECT status FROM google_calendar_connections WHERE id = ?`, [connRow.id]);
    assert.equal(revConn.status, 'revoked');

    // 12. Disconnect clears tokens
    const discRes = await request(baseUrl, 'POST', `/api/calendar/google/connections/${connRow.id}/disconnect`, { token: doctor.token });
    assert.equal(discRes.status, 200);
    const [[discConn]] = await pool.execute(`SELECT status, access_token_enc, refresh_token_enc FROM google_calendar_connections WHERE id = ?`, [connRow.id]);
    assert.equal(discConn.status, 'disconnected');
    assert.equal(discConn.access_token_enc, '');
    assert.equal(discConn.refresh_token_enc, null);

    // 13. Audit logs recorded
    const [audits] = await pool.execute(
      `SELECT table_name, action FROM audit_logs WHERE user_id = ? AND table_name IN ('google_calendar_connections', 'appointment_calendar_syncs')`,
      [doctor.id]
    );
    const tables = new Set(audits.map((a) => a.table_name));
    assert.ok(tables.has('google_calendar_connections'));
    assert.ok(tables.has('appointment_calendar_syncs'));
  } finally {
    if (origClientId === undefined) delete process.env.GOOGLE_CLIENT_ID; else process.env.GOOGLE_CLIENT_ID = origClientId;
    if (origClientSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET; else process.env.GOOGLE_CLIENT_SECRET = origClientSecret;
    if (origRedirect === undefined) delete process.env.GOOGLE_REDIRECT_URI; else process.env.GOOGLE_REDIRECT_URI = origRedirect;

    await new Promise((resolve) => server.close(resolve));
    if (createdUserIds.length) {
      await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
    }
    if (createdApptIds.length) {
      await pool.execute(`DELETE FROM appointment_calendar_syncs WHERE appointment_id IN (${createdApptIds.map(() => '?').join(',')})`, createdApptIds);
      await pool.execute(`DELETE FROM appointments WHERE id IN (${createdApptIds.map(() => '?').join(',')})`, createdApptIds);
    }
    if (createdFacilityIds.length) {
      await pool.execute(`DELETE FROM google_calendar_connections WHERE facility_id IN (${createdFacilityIds.map(() => '?').join(',')})`, createdFacilityIds);
    }
    if (createdPatientIds.length) {
      await pool.execute(`DELETE FROM patients WHERE id IN (${createdPatientIds.map(() => '?').join(',')})`, createdPatientIds);
    }
    if (createdUserIds.length) {
      await pool.execute(`DELETE FROM user_sessions WHERE user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
      await pool.execute(`DELETE FROM user_roles WHERE user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
      await pool.execute(`DELETE FROM users WHERE id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
    }
    if (createdDeptIds.length) {
      await pool.execute(`DELETE FROM departments WHERE id IN (${createdDeptIds.map(() => '?').join(',')})`, createdDeptIds);
    }
    if (createdFacilityIds.length) {
      await pool.execute(`DELETE FROM facilities WHERE id IN (${createdFacilityIds.map(() => '?').join(',')})`, createdFacilityIds);
    }
  }
});
