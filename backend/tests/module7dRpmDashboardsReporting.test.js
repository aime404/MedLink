const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const app = require('../src/app');
const env = require('../src/config/env');
const { pool } = require('../src/config/db');

function makeToken(userId, email, roleName, jti) {
  return jwt.sign(
    { sub: userId, email, role: roleName, jti, tv: 1 },
    env.jwt.secret,
    { expiresIn: '2h', issuer: 'medlink-api', audience: 'medlink-clients' }
  );
}

async function request(baseUrl, method, pathUrl, { token = null, deviceToken = null, extraHeaders = {}, body = null } = {}) {
  const headers = { ...extraHeaders };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (deviceToken) headers['X-RPM-Device-Token'] = deviceToken;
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

test('MEDLINK Module 7D — RPM Dashboards, Trends, Reports, Exports & Provider Integrations (medlink_test)', async () => {
  const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
  assert.equal(dbRow.db, 'medlink_test', 'Tests MUST run exclusively against medlink_test');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const origAppleSecret = process.env.RPM_APPLE_HEALTH_SHARED_SECRET;
  const suffix = Date.now();
  const hash = bcrypt.hashSync('Password123!', 4);

  const createdFacilityIds = [];
  const createdDeptIds = [];
  const createdUserIds = [];
  const createdPatientIds = [];
  const createdEnrollmentIds = [];

  try {
    const [fA] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`M7DA-${suffix}`, `M7D Facility A ${suffix}`]
    );
    const [fB] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`M7DB-${suffix}`, `M7D Facility B ${suffix}`]
    );
    const facA = fA.insertId;
    const facB = fB.insertId;
    createdFacilityIds.push(facA, facB);

    const [dA] = await pool.execute(
      `INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`,
      [`M7D Cardio A ${suffix}`, facA]
    );
    const deptA = dA.insertId;
    createdDeptIds.push(deptA);

    const [roleRows] = await pool.execute(
      `SELECT id, name FROM roles WHERE name IN ('doctor', 'nurse', 'managing_director', 'admin', 'patient')`
    );
    const roleMap = Object.fromEntries(roleRows.map((r) => [r.name, r.id]));

    const createUser = async (tag, roleName, facId, userType = 'staff') => {
      const email = `m7d_${tag}_${suffix}@medlink.test`;
      const [uRes] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, primary_facility_id, is_active, account_status, user_type)
         VALUES (?, ?, ?, ?, 1, 'active', ?)`,
        [`M7D ${tag} ${suffix}`, email, hash, facId, userType]
      );
      const uid = uRes.insertId;
      createdUserIds.push(uid);
      await pool.execute(
        `INSERT INTO user_roles (user_id, role_id, facility_id, scope_type, is_active)
         VALUES (?, ?, ?, ?, 1)`,
        [uid, roleMap[roleName], facId, facId ? 'facility' : 'unassigned']
      );
      const jti = crypto.randomUUID();
      await pool.execute(
        `INSERT INTO user_sessions (jti, user_id, last_activity_at, idle_expires_at, absolute_expires_at, status)
         VALUES (?, ?, NOW(), DATE_ADD(NOW(), INTERVAL 2 HOUR), DATE_ADD(NOW(), INTERVAL 8 HOUR), 'active')`,
        [jti, uid]
      );
      return { id: uid, email, token: makeToken(uid, email, roleName, jti) };
    };

    const docA1 = await createUser('docA1', 'doctor', facA);
    const nurseUnassigned = await createUser('nurse2', 'nurse', facA);
    const mdA = await createUser('mdA', 'managing_director', facA);
    const mdB = await createUser('mdB', 'managing_director', facB);
    const sysAdmin = await createUser('admin', 'admin', facA);
    const patUser1 = await createUser('pat1', 'patient', null, 'patient');
    const patUser2 = await createUser('pat2', 'patient', null, 'patient');

    const [p1] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, date_of_birth, sex, phone, registered_facility_id)
       VALUES (?, ?, '1980-05-05', 'F', '+250788333111', ?)`,
      [`M7D1-${String(suffix).slice(-6)}`, `M7D Patient One ${suffix}`, facA]
    );
    const pat1Id = p1.insertId;
    createdPatientIds.push(pat1Id);

    await pool.execute(
      `INSERT INTO patient_portal_accounts (user_id, patient_id, verification_method, verified_by, verified_at, is_active)
       VALUES (?, ?, 'staff_kyc', ?, NOW(), 1)`,
      [patUser1.id, pat1Id, docA1.id]
    );

    // Setup enrollment, plan, consent, activation, apple_health watch device
    const enrollRes = await request(baseUrl, 'POST', '/api/rpm/enrollments', {
      token: docA1.token,
      body: { patient_id: pat1Id, facility_id: facA, department_id: deptA, condition_name: 'Diabetes & Stress' },
    });
    assert.equal(enrollRes.status, 201);
    const enrollmentId = enrollRes.json.data.id;
    createdEnrollmentIds.push(enrollmentId);

    await request(baseUrl, 'POST', `/api/rpm/enrollments/${enrollmentId}/plan`, {
      token: docA1.token,
      body: {
        plan_name: 'Trend & Sync Plan',
        measurement_frequency: 'daily',
        duration_days: 30,
        expected_interval_minutes: 60,
        monitored_parameters: ['heart_rate', 'blood_glucose', 'stress_estimate'],
        thresholds: [
          { parameter_type: 'blood_glucose', unit: 'mg/dL', low_warning: 70, high_warning: 180 },
        ],
      },
    });
    await request(baseUrl, 'POST', `/api/rpm/portal/enrollments/${enrollmentId}/consent`, {
      token: patUser1.token,
      body: { consent_status: 'consented' },
    });
    await request(baseUrl, 'PATCH', `/api/rpm/enrollments/${enrollmentId}/status`, {
      token: docA1.token,
      body: { status: 'active' },
    });

    const devRes = await request(baseUrl, 'POST', `/api/rpm/enrollments/${enrollmentId}/devices`, {
      token: docA1.token,
      body: { device_name: 'Apple Watch S9', device_category: 'smartwatch', provider_code: 'apple_health', clinically_validated: true },
    });
    const devToken = devRes.json.data.device_token;

    // Seed two glucose readings (4h apart -> triggers missing gap > 90m) + 1 stress estimate
    const t1 = new Date(Date.now() - 4 * 3600 * 1000).toISOString();
    const t2 = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    await request(baseUrl, 'POST', `/api/rpm/device-ingestion/enrollments/${enrollmentId}/readings`, {
      deviceToken: devToken,
      body: { parameter_type: 'blood_glucose', numeric_value: 10.0, unit: 'mmol/L', measured_at: t1, idempotency_key: `d-g1-${suffix}` },
    });
    await request(baseUrl, 'POST', `/api/rpm/device-ingestion/enrollments/${enrollmentId}/readings`, {
      deviceToken: devToken,
      body: { parameter_type: 'blood_glucose', numeric_value: 120, unit: 'mg/dL', measured_at: t2, idempotency_key: `d-g2-${suffix}` },
    });
    await request(baseUrl, 'POST', `/api/rpm/device-ingestion/enrollments/${enrollmentId}/readings`, {
      deviceToken: devToken,
      body: { parameter_type: 'stress_estimate', numeric_value: 55, unit: 'score', measured_at: t2, idempotency_key: `d-st-${suffix}` },
    });

    // 1. Clinician Dashboard KPIs, filtering, pagination & isolation
    const dashRes = await request(baseUrl, 'GET', '/api/rpm/dashboard?page=1&limit=5&status=active', { token: docA1.token });
    assert.equal(dashRes.status, 200);
    assert.ok(dashRes.json.data.kpis.total_enrolled >= 1);
    assert.ok(dashRes.json.data.kpis.active_plans >= 1);
    assert.equal(dashRes.json.data.enrollments.length >= 1, true);

    const nurseDash = await request(baseUrl, 'GET', '/api/rpm/dashboard', { token: nurseUnassigned.token });
    assert.equal(nurseDash.status, 200);
    assert.equal(nurseDash.json.data.kpis.total_enrolled, 0);

    // 2. Patient Trends: unit normalization (mmol/L -> mg/dL), daily grouping, missing gaps, threshold reference lines, stress disclaimer
    const trendRes = await request(baseUrl, 'GET', `/api/rpm/enrollments/${enrollmentId}/trends?parameter_type=blood_glucose&granularity=daily&target_unit=mg/dL`, {
      token: docA1.token,
    });
    assert.equal(trendRes.status, 200);
    assert.equal(trendRes.json.data.points.length, 2);
    assert.ok(trendRes.json.data.points[0].value > 179); // 10 mmol/L ~ 180.18 mg/dL
    assert.equal(trendRes.json.data.series.length, 1);
    assert.equal(trendRes.json.data.missing_gaps.length, 1);
    assert.equal(trendRes.json.data.thresholds.length, 1);

    const stressTrend = await request(baseUrl, 'GET', `/api/rpm/portal/enrollments/${enrollmentId}/trends?parameter_type=stress_estimate`, {
      token: patUser1.token,
    });
    assert.equal(stressTrend.status, 200);
    assert.match(stressTrend.json.data.disclaimer, /not a medical diagnosis/i);

    // Cross-patient trends denied (403)
    assert.equal((await request(baseUrl, 'GET', `/api/rpm/portal/enrollments/${enrollmentId}/trends`, { token: patUser2.token })).status, 403);

    // 3. Patient Report (JSON, CSV, PDF) + Export Audit Log
    const patRpt = await request(baseUrl, 'GET', `/api/rpm/portal/enrollments/${enrollmentId}/report`, { token: patUser1.token });
    assert.equal(patRpt.status, 200);
    assert.equal(patRpt.json.data.enrollment.id, enrollmentId);

    const patCsv = await request(baseUrl, 'GET', `/api/rpm/enrollments/${enrollmentId}/report/export?format=csv`, { token: docA1.token });
    assert.equal(patCsv.status, 200);
    assert.match(patCsv.text, /ReadingID,Parameter,Value/);

    const patPdf = await request(baseUrl, 'GET', `/api/rpm/enrollments/${enrollmentId}/report/export?format=pdf`, { token: docA1.token });
    assert.equal(patPdf.status, 200);
    assert.match(patPdf.text, /^%PDF-1\.4/);

    // 4. Management Aggregate Report: ZERO PII, facility isolation, unauthorized role denied (403), CSV/PDF export + audit
    assert.equal((await request(baseUrl, 'GET', '/api/rpm/reports/management', { token: nurseUnassigned.token })).status, 403);
    assert.equal((await request(baseUrl, 'GET', '/api/rpm/reports/management', { token: patUser1.token })).status, 403);
    assert.equal((await request(baseUrl, 'GET', `/api/rpm/reports/management?facility_id=${facA}`, { token: mdB.token })).status, 403);

    const mgmtRes = await request(baseUrl, 'GET', `/api/rpm/reports/management?facility_id=${facA}`, { token: mdA.token });
    assert.equal(mgmtRes.status, 200);
    assert.equal(mgmtRes.json.data.aggregates.total_enrolled, 1);
    assert.equal(mgmtRes.text.includes(`M7D Patient One ${suffix}`), false, 'Management aggregate report must NOT leak patient PII');

    const mgmtPdf = await request(baseUrl, 'GET', `/api/rpm/reports/management/export?facility_id=${facA}&format=pdf`, { token: mdA.token });
    assert.equal(mgmtPdf.status, 200);
    assert.match(mgmtPdf.text, /^%PDF-1\.4/);

    const [exportAudits] = await pool.execute(
      `SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = 'export' AND table_name = 'rpm_enrollments' AND user_id IN (?, ?)`,
      [docA1.id, mdA.id]
    );
    assert.ok(Number(exportAudits[0].cnt) >= 3);

    // 5. Provider Integrations: fail-closed when unconfigured (501), authenticated sync + dedup when configured, no secret leakage
    delete process.env.RPM_APPLE_HEALTH_SHARED_SECRET;
    const provUnconf = await request(baseUrl, 'GET', '/api/rpm/providers', { token: sysAdmin.token });
    assert.equal(provUnconf.status, 200);
    const appleEntry = provUnconf.json.data.find((p) => p.provider_code === 'apple_health');
    assert.equal(appleEntry.connection_status, 'pending_configuration');

    const syncFail = await request(baseUrl, 'POST', '/api/rpm/providers/apple_health/sync', {
      token: sysAdmin.token,
      body: { enrollment_id: enrollmentId, readings: [] },
    });
    assert.equal(syncFail.status, 501);

    // Configure test-only shared secret inside try/finally
    process.env.RPM_APPLE_HEALTH_SHARED_SECRET = 'test-apple-secret-xyz';
    const badAuthSync = await request(baseUrl, 'POST', '/api/rpm/providers/apple_health/sync', {
      token: sysAdmin.token,
      extraHeaders: { 'x-rpm-provider-secret': 'wrong-secret' },
      body: { enrollment_id: enrollmentId, readings: [{ parameter_type: 'heart_rate', numeric_value: 74, unit: 'bpm', measured_at: t2, idempotency_key: `ap-1-${suffix}` }] },
    });
    assert.equal(badAuthSync.status, 401);

    const goodSync = await request(baseUrl, 'POST', '/api/rpm/providers/apple_health/sync', {
      token: sysAdmin.token,
      extraHeaders: { 'x-rpm-provider-secret': 'test-apple-secret-xyz' },
      body: {
        enrollment_id: enrollmentId,
        readings: [
          { parameter_type: 'heart_rate', numeric_value: 74, unit: 'bpm', measured_at: t2, idempotency_key: `ap-1-${suffix}` },
          { parameter_type: 'heart_rate', numeric_value: 74, unit: 'bpm', measured_at: t2, idempotency_key: `ap-1-${suffix}` },
        ],
      },
    });
    assert.equal(goodSync.status, 200, goodSync.text);
    assert.equal(goodSync.json.data.records_ingested, 1);
    assert.equal(goodSync.json.data.records_deduplicated, 1);
    assert.equal(goodSync.text.includes('test-apple-secret-xyz'), false);

    // Unsupported parameter for apple_health rejected (400)
    const unsuppSync = await request(baseUrl, 'POST', '/api/rpm/providers/apple_health/sync', {
      token: sysAdmin.token,
      extraHeaders: { 'x-rpm-provider-secret': 'test-apple-secret-xyz' },
      body: {
        enrollment_id: enrollmentId,
        readings: [{ parameter_type: 'blood_glucose', numeric_value: 100, unit: 'mg/dL', measured_at: t2, idempotency_key: `ap-bad-${suffix}` }],
      },
    });
    assert.equal(unsuppSync.status, 400);
  } finally {
    if (origAppleSecret === undefined) delete process.env.RPM_APPLE_HEALTH_SHARED_SECRET;
    else process.env.RPM_APPLE_HEALTH_SHARED_SECRET = origAppleSecret;

    await new Promise((resolve) => server.close(resolve));

    if (createdEnrollmentIds.length) {
      const eph = createdEnrollmentIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM rpm_provider_sync_logs WHERE enrollment_id IN (${eph})`, createdEnrollmentIds);
      await pool.execute(`DELETE FROM rpm_reminders WHERE enrollment_id IN (${eph})`, createdEnrollmentIds);
      await pool.execute(`DELETE FROM rpm_interventions WHERE enrollment_id IN (${eph})`, createdEnrollmentIds);
      await pool.execute(`DELETE FROM rpm_alert_events WHERE alert_id IN (SELECT id FROM rpm_alerts WHERE enrollment_id IN (${eph}))`, createdEnrollmentIds);
      await pool.execute(`DELETE FROM rpm_alerts WHERE enrollment_id IN (${eph})`, createdEnrollmentIds);
      await pool.execute(`DELETE FROM operational_alerts WHERE source_table = 'rpm_enrollments' AND source_id IN (${eph})`, createdEnrollmentIds);
      await pool.execute(`DELETE FROM rpm_readings WHERE enrollment_id IN (${eph})`, createdEnrollmentIds);
      await pool.execute(`DELETE FROM rpm_consents WHERE enrollment_id IN (${eph})`, createdEnrollmentIds);
      await pool.execute(`DELETE FROM rpm_devices WHERE enrollment_id IN (${eph})`, createdEnrollmentIds);
      await pool.execute(`DELETE FROM rpm_thresholds WHERE enrollment_id IN (${eph})`, createdEnrollmentIds);
      await pool.execute(`DELETE FROM rpm_monitoring_plans WHERE enrollment_id IN (${eph})`, createdEnrollmentIds);
      await pool.execute(`DELETE FROM rpm_staff_assignments WHERE enrollment_id IN (${eph})`, createdEnrollmentIds);
      await pool.execute(`DELETE FROM rpm_enrollments WHERE id IN (${eph})`, createdEnrollmentIds);
    }
    if (createdPatientIds.length) {
      const pph = createdPatientIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM patient_portal_accounts WHERE patient_id IN (${pph})`, createdPatientIds);
      await pool.execute(`DELETE FROM patients WHERE id IN (${pph})`, createdPatientIds);
    }
    if (createdUserIds.length) {
      const uph = createdUserIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM rpm_provider_sync_logs WHERE actor_user_id IN (${uph})`, createdUserIds);
      await pool.execute(`DELETE FROM notifications WHERE recipient_user_id IN (${uph})`, createdUserIds);
      await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${uph})`, createdUserIds);
      await pool.execute(`DELETE FROM user_sessions WHERE user_id IN (${uph})`, createdUserIds);
      await pool.execute(`DELETE FROM user_roles WHERE user_id IN (${uph})`, createdUserIds);
      await pool.execute(`DELETE FROM users WHERE id IN (${uph})`, createdUserIds);
    }
    if (createdDeptIds.length) {
      await pool.execute(`DELETE FROM departments WHERE id IN (${createdDeptIds.map(() => '?').join(',')})`, createdDeptIds);
    }
    if (createdFacilityIds.length) {
      const fph = createdFacilityIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM notifications WHERE facility_id IN (${fph})`, createdFacilityIds);
      await pool.execute(`DELETE FROM facilities WHERE id IN (${fph})`, createdFacilityIds);
    }
    await pool.execute(`UPDATE rpm_provider_configs SET last_sync_attempt_at = NULL, last_sync_success_at = NULL, last_sync_error = NULL WHERE provider_code = 'apple_health'`);
  }
});
