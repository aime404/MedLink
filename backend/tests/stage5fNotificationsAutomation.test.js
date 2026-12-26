const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const app = require('../src/app');
const env = require('../src/config/env');
const { pool } = require('../src/config/db');
const notifSvc = require('../src/services/stage5fNotifications.service');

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

test('MEDLINK Stage 5F — Hospital Operations Automation & Notifications (medlink_test)', async () => {
  const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
  assert.equal(dbRow.db, 'medlink_test', 'Tests MUST run exclusively against medlink_test');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const suffix = Date.now();
  const hash = bcrypt.hashSync('Password123!', 4);

  const createdFacilityIds = [];
  const createdUserIds = [];
  const createdEmployeeIds = [];
  const createdCredIds = [];

  try {
    const [fA] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`[TEMP 5F] Fac A ${suffix}`, `F5FA${String(suffix).slice(-5)}`]
    );
    const facA = fA.insertId;
    createdFacilityIds.push(facA);

    const [roleRows] = await pool.execute(`SELECT id, name FROM roles WHERE name IN ('admin', 'doctor')`);
    const rolesByName = Object.fromEntries(roleRows.map((r) => [r.name, r.id]));

    async function makeUser(prefix, roleName, facId) {
      const email = `${prefix}_${suffix}@medlink.test`;
      const [u] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, is_active, account_status, token_version) VALUES (?, ?, ?, 1, 'active', 1)`,
        [`[TEMP 5F] ${prefix}`, email, hash]
      );
      const userId = u.insertId;
      createdUserIds.push(userId);
      await pool.execute(
        `INSERT INTO user_roles (user_id, role_id, facility_id, scope_type, is_active) VALUES (?, ?, ?, 'facility', 1)`,
        [userId, rolesByName[roleName], facId]
      );
      const jti = crypto.randomUUID();
      await pool.execute(
        `INSERT INTO user_sessions (jti, user_id, last_activity_at, idle_expires_at, absolute_expires_at, status)
         VALUES (?, ?, NOW(), DATE_ADD(NOW(), INTERVAL 2 HOUR), DATE_ADD(NOW(), INTERVAL 8 HOUR), 'active')`,
        [jti, userId]
      );
      return { id: userId, email, token: makeToken(userId, email, roleName, jti) };
    }

    const adminUser = await makeUser('5f_adm', 'admin', facA);
    const doc1 = await makeUser('5f_doc1', 'doctor', facA);
    const doc2 = await makeUser('5f_doc2', 'doctor', facA);

    // 1. Create notification, idempotent deduplication, and recipient isolation
    const n1 = await notifSvc.createNotification({
      recipientUserId: doc1.id,
      facilityId: facA,
      category: 'approvals',
      severity: 'medium',
      title: 'Approval Needed',
      message: 'Test approval message',
      eventKey: `5f-evt-${suffix}`,
      deliverChannels: ['email'],
    });
    assert.ok(n1.id);

    const nDup = await notifSvc.createNotification({
      recipientUserId: doc1.id,
      facilityId: facA,
      category: 'approvals',
      severity: 'medium',
      title: 'Approval Needed',
      message: 'Duplicate',
      eventKey: `5f-evt-${suffix}`,
    });
    assert.equal(nDup.deduplicated, true);

    // doc2 cannot read or mark doc1's notification
    const d2Inbox = await request(baseUrl, 'GET', '/api/stage5f/notifications', { token: doc2.token });
    assert.equal(d2Inbox.json.data.items.some((i) => i.id === n1.id), false);
    assert.equal((await request(baseUrl, 'PATCH', `/api/stage5f/notifications/${n1.id}/read`, { token: doc2.token })).status, 404);

    // doc1 reads, filters, marks read, marks all read
    const d1Inbox = await request(baseUrl, 'GET', '/api/stage5f/notifications?category=approvals&is_read=false&page=1&limit=10', { token: doc1.token });
    assert.equal(d1Inbox.status, 200);
    assert.equal(d1Inbox.json.data.unread_count, 1);
    assert.equal((await request(baseUrl, 'PATCH', `/api/stage5f/notifications/${n1.id}/read`, { token: doc1.token })).json.data.is_read, 1);
    assert.equal((await request(baseUrl, 'POST', '/api/stage5f/notifications/read-all', { token: doc1.token })).status, 200);

    // 2. Preferences: disable non-mandatory appointments, but mandatory notification STILL delivers!
    const prefRes = await request(baseUrl, 'PUT', '/api/stage5f/preferences', {
      token: doc1.token,
      body: { category: 'appointments', in_app_enabled: false, email_enabled: false, sms_enabled: false },
    });
    assert.equal(prefRes.status, 200);

    const skippedAppt = await notifSvc.createNotification({
      recipientUserId: doc1.id,
      facilityId: facA,
      category: 'appointments',
      title: 'Optional Appointment Note',
      message: 'Should be skipped',
      eventKey: `5f-opt-${suffix}`,
      isMandatory: false,
    });
    assert.equal(skippedAppt.skipped, true);

    const mandatoryNotif = await notifSvc.createNotification({
      recipientUserId: doc1.id,
      facilityId: facA,
      category: 'appointments',
      title: 'Mandatory Alert',
      message: 'Must deliver even if preference disabled',
      eventKey: `5f-mand-${suffix}`,
      isMandatory: true,
    });
    assert.ok(mandatoryNotif.id);

    // 3. Mock Email Delivery, Failure/Retry Backoff, Duplicate Sent Prevention & RBAC
    const [[delRow]] = await pool.execute(`SELECT * FROM notification_deliveries WHERE notification_id = ? AND channel = 'email'`, [n1.id]);
    assert.ok(delRow);

    // Simulate failure -> status = retrying, attempt_count = 1
    const failRes = await notifSvc.dispatchSingleDelivery(delRow.id, { simulateFailure: true });
    assert.equal(failRes.delivery.status, 'retrying');
    assert.equal(failRes.delivery.attempt_count, 1);

    // Non-admin blocked from manual retry (403); admin retries and succeeds via mock
    assert.equal((await request(baseUrl, 'POST', `/api/stage5f/deliveries/${delRow.id}/retry`, { token: doc1.token })).status, 403);
    const retryOk = await request(baseUrl, 'POST', `/api/stage5f/deliveries/${delRow.id}/retry`, { token: adminUser.token });
    assert.equal(retryOk.status, 200);
    assert.equal(retryOk.json.data.delivery.status, 'sent');
    assert.ok(retryOk.json.data.delivery.provider_message_id.startsWith('MOCK-EMAIL-'));

    // Duplicate retry after sent blocked (409)
    assert.equal((await request(baseUrl, 'POST', `/api/stage5f/deliveries/${delRow.id}/retry`, { token: adminUser.token })).status, 409);

    // Provider status shows mock / incomplete real configuration
    const provRes = await request(baseUrl, 'GET', '/api/stage5f/providers', { token: adminUser.token });
    assert.equal(provRes.status, 200);
    assert.equal(provRes.json.data.every((p) => p.is_configured === 0), true);

    // 4. Automation Jobs, DB Locking & Stale-Lock Recovery
    const [empIns] = await pool.execute(
      `INSERT INTO hr_employees (employee_no, user_id, full_name, facility_id, job_title, hire_date, status, created_by)
       VALUES (?, ?, '[TEMP 5F] Doc Emp', ?, 'Doctor', '2026-01-01', 'active', ?)`,
      [`E5F-${String(suffix).slice(-5)}`, doc1.id, facA, adminUser.id]
    );
    createdEmployeeIds.push(empIns.insertId);
    const [credIns] = await pool.execute(
      `INSERT INTO hr_staff_credentials (employee_id, facility_id, credential_type, institution, award_name, issue_date, expiry_date, verification_status, created_by)
       VALUES (?, ?, 'licence', 'RMDC', 'Practice Licence', '2025-01-01', DATE_ADD(CURDATE(), INTERVAL 10 DAY), 'verified', ?)`,
      [empIns.insertId, facA, adminUser.id]
    );
    createdCredIds.push(credIns.insertId);

    // Non-admin blocked from triggering jobs (403)
    assert.equal((await request(baseUrl, 'POST', '/api/stage5f/jobs/credential_expiry_reminders/run', { token: doc1.token })).status, 403);

    // Admin triggers credential_expiry_reminders -> creates mandatory reminder
    const jobRun1 = await request(baseUrl, 'POST', '/api/stage5f/jobs/credential_expiry_reminders/run', { token: adminUser.token });
    assert.equal(jobRun1.status, 200);
    assert.equal(jobRun1.json.data.status, 'completed');

    // Lock contention test: manually mark job running -> concurrent trigger skips cleanly
    await pool.execute(`UPDATE automation_jobs SET status = 'running', locked_at = NOW() WHERE job_code = 'credential_expiry_reminders'`);
    const lockedRes = await notifSvc.runJobWithLock('credential_expiry_reminders');
    assert.equal(lockedRes.skipped, true);

    // Stale lock (> 15 min) recovery test: set locked_at 20 mins ago -> recovers & runs!
    await pool.execute(`UPDATE automation_jobs SET status = 'running', locked_at = DATE_SUB(NOW(), INTERVAL 20 MINUTE) WHERE job_code = 'credential_expiry_reminders'`);
    const recoveredRes = await notifSvc.runJobWithLock('credential_expiry_reminders');
    assert.equal(recoveredRes.status, 'completed');

    // Scheduler start/stop test
    const sched = notifSvc.startAutomationScheduler({ intervalMs: 60000 });
    sched.stop();
  } finally {
    try {
      if (createdCredIds.length) {
        await pool.execute(`DELETE FROM hr_staff_credentials WHERE id IN (${createdCredIds.map(() => '?').join(',')})`, createdCredIds);
      }
      if (createdEmployeeIds.length) {
        await pool.execute(`DELETE FROM hr_employees WHERE id IN (${createdEmployeeIds.map(() => '?').join(',')})`, createdEmployeeIds);
      }
      if (createdUserIds.length) {
        const uph = createdUserIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM notification_deliveries WHERE notification_id IN (SELECT id FROM notifications WHERE recipient_user_id IN (${uph}))`, createdUserIds);
        await pool.execute(`DELETE FROM notifications WHERE recipient_user_id IN (${uph})`, createdUserIds);
        await pool.execute(`DELETE FROM notification_preferences WHERE user_id IN (${uph})`, createdUserIds);
        await pool.execute(`DELETE FROM user_sessions WHERE user_id IN (${uph})`, createdUserIds);
        await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${uph})`, createdUserIds);
        await pool.execute(`DELETE FROM user_roles WHERE user_id IN (${uph})`, createdUserIds);
        await pool.execute(`DELETE FROM users WHERE id IN (${uph})`, createdUserIds);
      }
      await pool.execute(`DELETE FROM automation_job_runs WHERE started_at >= DATE_SUB(NOW(), INTERVAL 1 HOUR)`);
      await pool.execute(`UPDATE automation_jobs SET status = 'idle', locked_by = NULL, locked_at = NULL`);
      if (createdFacilityIds.length) {
        await pool.execute(`DELETE FROM facilities WHERE id IN (${createdFacilityIds.map(() => '?').join(',')})`, createdFacilityIds);
      }
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await pool.end();
    }
  }
});
