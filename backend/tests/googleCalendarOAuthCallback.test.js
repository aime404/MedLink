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

function makeSignedState(payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', env.jwt.secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

test('MEDLINK Google Calendar OAuth Browser GET Callback Security & Compatibility (medlink_test)', async () => {
  const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
  assert.equal(dbRow.db, 'medlink_test', 'Tests MUST run exclusively against medlink_test');

  const origClientId = process.env.GOOGLE_CLIENT_ID;
  const origClientSecret = process.env.GOOGLE_CLIENT_SECRET;
  const origRedirect = process.env.GOOGLE_REDIRECT_URI;
  const origOAuthClient = app.locals.googleOAuthHttpClient;

  const suffix = Date.now();
  const hash = bcrypt.hashSync('Password123!', 4);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const createdFacilityIds = [];
  const createdUserIds = [];

  try {
    const [f1] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`GCB1_${suffix}`, `GCB Facility 1 ${suffix}`]
    );
    const [f2] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`GCB2_${suffix}`, `GCB Facility 2 ${suffix}`]
    );
    const fac1 = f1.insertId;
    const fac2 = f2.insertId;
    createdFacilityIds.push(fac1, fac2);

    const [roleRows] = await pool.execute(`SELECT id, name FROM roles WHERE name IN ('doctor', 'cashier')`);
    const roleMap = Object.fromEntries(roleRows.map((r) => [r.name, r.id]));

    async function createUser(roleName, facId, tag) {
      const email = `gcb_${tag}_${suffix}@medlink.test`;
      const [u] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, primary_facility_id, is_active, account_status, token_version)
         VALUES (?, ?, ?, ?, 1, 'active', 1)`,
        [`GCB ${tag}`, email, hash, facId]
      );
      const uid = u.insertId;
      createdUserIds.push(uid);
      await pool.execute(
        `INSERT INTO user_roles (user_id, role_id, facility_id, scope_type, is_active) VALUES (?, ?, ?, 'facility', 1)`,
        [uid, roleMap[roleName], facId]
      );
      const jti = crypto.randomUUID();
      await pool.execute(
        `INSERT INTO user_sessions (jti, user_id, last_activity_at, idle_expires_at, absolute_expires_at, status)
         VALUES (?, ?, NOW(), DATE_ADD(NOW(), INTERVAL 2 HOUR), DATE_ADD(NOW(), INTERVAL 8 HOUR), 'active')`,
        [jti, uid]
      );
      return { id: uid, email, token: makeToken(uid, email, roleName, jti) };
    }

    const doc1 = await createUser('doctor', fac1, 'doc1');
    const doc2 = await createUser('doctor', fac2, 'doc2');
    const cashier1 = await createUser('cashier', fac1, 'cash1');

    process.env.GOOGLE_CLIENT_ID = 'mock-gcb-client-id';
    process.env.GOOGLE_CLIENT_SECRET = 'mock-gcb-client-secret';
    process.env.GOOGLE_REDIRECT_URI = `${baseUrl}/api/calendar/google/oauth/callback`;

    let tokenMode = 'success';
    let lastTokenRequestBody = '';
    app.locals.googleOAuthHttpClient = async (url, opts) => {
      if (url.includes('oauth2.googleapis.com/token')) {
        lastTokenRequestBody = String(opts?.body || '');
        if (tokenMode === 'fail') {
          return { ok: false, status: 400, json: { error: 'invalid_grant' } };
        }
        return {
          ok: true,
          status: 200,
          json: {
            access_token: 'gcb-live-access-token-secret',
            refresh_token: 'gcb-live-refresh-token-secret',
            expires_in: 3600,
            email: 'doc1.gcal@example.org',
          },
        };
      }
      return { ok: true, status: 200, json: {} };
    };

    // 1. Get OAuth URL via authenticated API, then simulate browser GET callback (no JWT header)
    const urlRes = await fetch(`${baseUrl}/api/calendar/google/oauth/url?facility_id=${fac1}`, {
      headers: { Authorization: `Bearer ${doc1.token}` },
    });
    assert.equal(urlRes.status, 200);
    const urlJson = await urlRes.json();
    const validState = urlJson.data.state;
    assert.ok(urlJson.data.authorization_url.includes(encodeURIComponent(process.env.GOOGLE_REDIRECT_URI)));

    const okCallback = await fetch(
      `${baseUrl}/api/calendar/google/oauth/callback?code=google-auth-code-123&state=${encodeURIComponent(validState)}`,
      { redirect: 'manual' }
    );
    assert.equal(okCallback.status, 302);
    const okLocation = okCallback.headers.get('location') || '';
    assert.ok(okLocation.includes('/appointments?gcal_status=connected'), `Unexpected redirect: ${okLocation}`);
    assert.ok(!okLocation.includes('google-auth-code-123'), 'Redirect must never expose auth code');
    assert.ok(!okLocation.includes('gcb-live-access-token-secret'), 'Redirect must never expose tokens');
    assert.ok(lastTokenRequestBody.includes(encodeURIComponent(process.env.GOOGLE_REDIRECT_URI)), 'Must use exact GOOGLE_REDIRECT_URI');

    // Verify encrypted token persistence in DB
    const [[dbConn]] = await pool.execute(
      `SELECT access_token_enc, refresh_token_enc, status FROM google_calendar_connections WHERE user_id = ? AND facility_id = ?`,
      [doc1.id, fac1]
    );
    assert.equal(dbConn.status, 'connected');
    assert.ok(!dbConn.access_token_enc.includes('gcb-live-access-token-secret'));
    assert.equal(gcal.decryptToken(dbConn.access_token_enc), 'gcb-live-access-token-secret');
    assert.equal(gcal.decryptToken(dbConn.refresh_token_enc), 'gcb-live-refresh-token-secret');

    // 2. Replayed state rejected
    const replayRes = await fetch(
      `${baseUrl}/api/calendar/google/oauth/callback?code=google-auth-code-123&state=${encodeURIComponent(validState)}`,
      { redirect: 'manual' }
    );
    assert.equal(replayRes.status, 302);
    assert.ok((replayRes.headers.get('location') || '').includes('gcal_reason=replayed_state'));

    // 3. Invalid / tampered state rejected
    const badStateRes = await fetch(
      `${baseUrl}/api/calendar/google/oauth/callback?code=abc&state=tampered.signature`,
      { redirect: 'manual' }
    );
    assert.equal(badStateRes.status, 302);
    assert.ok((badStateRes.headers.get('location') || '').includes('gcal_reason=invalid_state'));

    // 4. Expired state rejected
    const expState = makeSignedState({
      userId: doc1.id,
      facilityId: fac1,
      nonce: crypto.randomBytes(12).toString('hex'),
      exp: Date.now() - 60000,
    });
    const expRes = await fetch(
      `${baseUrl}/api/calendar/google/oauth/callback?code=abc&state=${encodeURIComponent(expState)}`,
      { redirect: 'manual' }
    );
    assert.equal(expRes.status, 302);
    assert.ok((expRes.headers.get('location') || '').includes('gcal_reason=expired_state'));

    // 5. Missing authorization code rejected
    const missingCodeRes = await fetch(
      `${baseUrl}/api/calendar/google/oauth/callback?state=${encodeURIComponent(validState)}`,
      { redirect: 'manual' }
    );
    assert.equal(missingCodeRes.status, 302);
    assert.ok((missingCodeRes.headers.get('location') || '').includes('gcal_reason=missing_code_or_state'));

    // 6. Google authorization denial (?error=access_denied) handled cleanly
    const deniedRes = await fetch(
      `${baseUrl}/api/calendar/google/oauth/callback?error=access_denied&state=${encodeURIComponent(validState)}`,
      { redirect: 'manual' }
    );
    assert.equal(deniedRes.status, 302);
    assert.ok((deniedRes.headers.get('location') || '').includes('gcal_reason=access_denied'));

    // 7. Unauthorized user (cashier lacks calendar.google.connect) & inactive user & cross-facility state
    const unauthState = makeSignedState({
      userId: cashier1.id,
      facilityId: fac1,
      nonce: crypto.randomBytes(12).toString('hex'),
      exp: Date.now() + 300000,
    });
    const unauthRes = await fetch(
      `${baseUrl}/api/calendar/google/oauth/callback?code=abc&state=${encodeURIComponent(unauthState)}`,
      { redirect: 'manual' }
    );
    assert.equal(unauthRes.status, 302);
    assert.ok((unauthRes.headers.get('location') || '').includes('gcal_reason=unauthorized'));

    // Cross-facility state (doc1 trying to bind to fac2)
    const crossFacState = makeSignedState({
      userId: doc1.id,
      facilityId: fac2,
      nonce: crypto.randomBytes(12).toString('hex'),
      exp: Date.now() + 300000,
    });
    const crossFacRes = await fetch(
      `${baseUrl}/api/calendar/google/oauth/callback?code=abc&state=${encodeURIComponent(crossFacState)}`,
      { redirect: 'manual' }
    );
    assert.equal(crossFacRes.status, 302);
    assert.ok((crossFacRes.headers.get('location') || '').includes('gcal_reason=unauthorized'));

    // Inactive user
    await pool.execute(`UPDATE users SET is_active = 0 WHERE id = ?`, [doc2.id]);
    const inactiveState = makeSignedState({
      userId: doc2.id,
      facilityId: fac2,
      nonce: crypto.randomBytes(12).toString('hex'),
      exp: Date.now() + 300000,
    });
    const inactiveRes = await fetch(
      `${baseUrl}/api/calendar/google/oauth/callback?code=abc&state=${encodeURIComponent(inactiveState)}`,
      { redirect: 'manual' }
    );
    assert.equal(inactiveRes.status, 302);
    assert.ok((inactiveRes.headers.get('location') || '').includes('gcal_reason=unauthorized'));

    // 8. Token exchange failure
    tokenMode = 'fail';
    const failUrlRes = await fetch(`${baseUrl}/api/calendar/google/oauth/url?facility_id=${fac1}`, {
      headers: { Authorization: `Bearer ${doc1.token}` },
    });
    const failState = (await failUrlRes.json()).data.state;
    const tokenFailRes = await fetch(
      `${baseUrl}/api/calendar/google/oauth/callback?code=bad-code&state=${encodeURIComponent(failState)}`,
      { redirect: 'manual' }
    );
    assert.equal(tokenFailRes.status, 302);
    assert.ok((tokenFailRes.headers.get('location') || '').includes('gcal_reason=oauth_failed'));

    // 9. Authenticated POST /oauth/callback still blocks account substitution (403)
    await pool.execute(`UPDATE users SET is_active = 1 WHERE id = ?`, [doc2.id]);
    const doc1State = makeSignedState({
      userId: doc1.id,
      facilityId: fac1,
      nonce: crypto.randomBytes(12).toString('hex'),
      exp: Date.now() + 300000,
    });
    const postMismatch = await fetch(`${baseUrl}/api/calendar/google/oauth/callback`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${doc2.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'abc', state: doc1State }),
    });
    assert.equal(postMismatch.status, 403);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    app.locals.googleOAuthHttpClient = origOAuthClient;
    if (origClientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = origClientId;
    if (origClientSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
    else process.env.GOOGLE_CLIENT_SECRET = origClientSecret;
    if (origRedirect === undefined) delete process.env.GOOGLE_REDIRECT_URI;
    else process.env.GOOGLE_REDIRECT_URI = origRedirect;

    if (createdUserIds.length) {
      const uph = createdUserIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM google_oauth_consumed_nonces WHERE user_id IN (${uph})`, createdUserIds);
      await pool.execute(`DELETE FROM google_calendar_connections WHERE user_id IN (${uph})`, createdUserIds);
      await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${uph})`, createdUserIds);
      await pool.execute(`DELETE FROM user_sessions WHERE user_id IN (${uph})`, createdUserIds);
      await pool.execute(`DELETE FROM user_roles WHERE user_id IN (${uph})`, createdUserIds);
      await pool.execute(`DELETE FROM users WHERE id IN (${uph})`, createdUserIds);
    }
    if (createdFacilityIds.length) {
      await pool.execute(`DELETE FROM facilities WHERE id IN (${createdFacilityIds.map(() => '?').join(',')})`, createdFacilityIds);
    }
  }
});
