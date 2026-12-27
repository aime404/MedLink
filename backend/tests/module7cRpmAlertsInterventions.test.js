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

async function request(baseUrl, method, pathUrl, { token = null, deviceToken = null, body = null } = {}) {
  const headers = {};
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

test('MEDLINK Module 7C — RPM Thresholds, Alert Lifecycle, Notifications, Scheduler & Reminders (medlink_test)', async () => {
  const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
  assert.equal(dbRow.db, 'medlink_test', 'Tests MUST run exclusively against medlink_test');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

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
      [`M7CA-${suffix}`, `M7C Facility A ${suffix}`]
    );
    const [fB] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`M7CB-${suffix}`, `M7C Facility B ${suffix}`]
    );
    const facA = fA.insertId;
    const facB = fB.insertId;
    createdFacilityIds.push(facA, facB);

    const [dA] = await pool.execute(
      `INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`,
      [`M7C Cardio A ${suffix}`, facA]
    );
    const deptA = dA.insertId;
    createdDeptIds.push(deptA);

    const [roleRows] = await pool.execute(
      `SELECT id, name FROM roles WHERE name IN ('doctor', 'clinical_director', 'nurse', 'patient')`
    );
    const roleMap = Object.fromEntries(roleRows.map((r) => [r.name, r.id]));

    const createUser = async (tag, roleName, facId, userType = 'staff') => {
      const email = `m7c_${tag}_${suffix}@medlink.test`;
      const [uRes] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, primary_facility_id, is_active, account_status, user_type)
         VALUES (?, ?, ?, ?, 1, 'active', ?)`,
        [`M7C ${tag} ${suffix}`, email, hash, facId, userType]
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
    const dirA = await createUser('dirA', 'clinical_director', facA);
    const docB1 = await createUser('docB1', 'doctor', facB);
    const nurseAssigned = await createUser('nurse1', 'nurse', facA);
    const nurseUnassigned = await createUser('nurse2', 'nurse', facA);
    const patUser1 = await createUser('pat1', 'patient', null, 'patient');
    const patUser2 = await createUser('pat2', 'patient', null, 'patient');

    const [p1] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, date_of_birth, sex, phone, registered_facility_id)
       VALUES (?, ?, '1982-08-14', 'M', '+250788222111', ?)`,
      [`M7C1-${String(suffix).slice(-6)}`, `M7C Patient 1 ${suffix}`, facA]
    );
    const pat1Id = p1.insertId;
    createdPatientIds.push(pat1Id);

    await pool.execute(
      `INSERT INTO patient_portal_accounts (user_id, patient_id, verification_method, verified_by, verified_at, is_active)
       VALUES (?, ?, 'staff_kyc', ?, NOW(), 1)`,
      [patUser1.id, pat1Id, docA1.id]
    );

    // 1. Setup enrollment, plan with unit-normalized glucose threshold + inactive threshold, nurse assignment, consent, activation, validated BP/glucose device
    const enrollRes = await request(baseUrl, 'POST', '/api/rpm/enrollments', {
      token: docA1.token,
      body: { patient_id: pat1Id, facility_id: facA, department_id: deptA, condition_name: 'Diabetes & Hypertension' },
    });
    assert.equal(enrollRes.status, 201);
    const enrollmentId = enrollRes.json.data.id;
    createdEnrollmentIds.push(enrollmentId);

    await request(baseUrl, 'POST', `/api/rpm/enrollments/${enrollmentId}/assign-staff`, {
      token: docA1.token,
      body: { user_id: nurseAssigned.id, assignment_role: 'nurse' },
    });

    const planRes = await request(baseUrl, 'POST', `/api/rpm/enrollments/${enrollmentId}/plan`, {
      token: docA1.token,
      body: {
        plan_name: 'DM + HTN Plan',
        measurement_frequency: 'hourly',
        duration_days: 30,
        expected_interval_minutes: 60,
        monitored_parameters: ['heart_rate', 'blood_glucose', 'blood_pressure', 'temperature'],
        thresholds: [
          { parameter_type: 'blood_glucose', unit: 'mg/dL', low_warning: 70, high_warning: 180, high_critical: 250, severity: 'high' },
          { parameter_type: 'heart_rate', unit: 'bpm', low_warning: 50, high_warning: 110, is_active: false },
          { parameter_type: 'temperature', unit: 'C', high_warning: 38.0, effective_from: '2030-01-01T00:00:00Z' },
        ],
      },
    });
    assert.equal(planRes.status, 201);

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
      body: { device_name: 'Validated CGM', device_category: 'cgm', provider_code: 'cgm_glucose', clinically_validated: true },
    });
    assert.equal(devRes.status, 201);
    const devToken = devRes.json.data.device_token;

    // 2. Inactive HR threshold & future-effective Temp threshold must NOT trigger alerts
    const nowIso = new Date().toISOString();
    const hrRes = await request(baseUrl, 'POST', `/api/rpm/device-ingestion/enrollments/${enrollmentId}/readings`, {
      deviceToken: devToken,
      body: { parameter_type: 'heart_rate', numeric_value: 140, unit: 'bpm', measured_at: nowIso, idempotency_key: `hr-${suffix}` },
    });
    assert.equal(hrRes.status, 201);
    assert.equal(hrRes.json.data.triggered_alert, null);

    const tempRes = await request(baseUrl, 'POST', `/api/rpm/device-ingestion/enrollments/${enrollmentId}/readings`, {
      deviceToken: devToken,
      body: { parameter_type: 'temperature', numeric_value: 39.5, unit: 'C', measured_at: nowIso, idempotency_key: `tmp-${suffix}` },
    });
    assert.equal(tempRes.status, 201);
    assert.equal(tempRes.json.data.triggered_alert, null);

    // 3. Unit-normalized glucose breach: 15.0 mmol/L (~270.3 mg/dL >= 250 high_critical) triggers critical alert + notification
    const glucRes = await request(baseUrl, 'POST', `/api/rpm/device-ingestion/enrollments/${enrollmentId}/readings`, {
      deviceToken: devToken,
      body: { parameter_type: 'blood_glucose', numeric_value: 15.0, unit: 'mmol/L', measured_at: nowIso, idempotency_key: `gl-1-${suffix}` },
    });
    assert.equal(glucRes.status, 201);
    const alert1 = glucRes.json.data.triggered_alert;
    assert.ok(alert1);
    assert.equal(alert1.alert_kind, 'threshold_breach');
    assert.equal(alert1.severity, 'critical');
    assert.equal(alert1.is_diagnostic, 0);

    // Duplicate breach while open does NOT create a second open alert
    const glucRes2 = await request(baseUrl, 'POST', `/api/rpm/device-ingestion/enrollments/${enrollmentId}/readings`, {
      deviceToken: devToken,
      body: { parameter_type: 'blood_glucose', numeric_value: 16.0, unit: 'mmol/L', measured_at: nowIso, idempotency_key: `gl-2-${suffix}` },
    });
    assert.equal(glucRes2.status, 201);
    assert.equal(glucRes2.json.data.triggered_alert.id, alert1.id);

    // 4. Cross-facility & unassigned nurse alert access denied (403)
    assert.equal((await request(baseUrl, 'GET', `/api/rpm/alerts/${alert1.id}`, { token: docB1.token })).status, 403);
    assert.equal((await request(baseUrl, 'GET', `/api/rpm/alerts/${alert1.id}`, { token: nurseUnassigned.token })).status, 403);

    // 5. Nurse acknowledges & starts review, but CANNOT resolve or dismiss (403)
    assert.equal((await request(baseUrl, 'POST', `/api/rpm/alerts/${alert1.id}/transition`, { token: nurseAssigned.token, body: { action: 'acknowledge' } })).status, 200);
    assert.equal((await request(baseUrl, 'POST', `/api/rpm/alerts/${alert1.id}/transition`, { token: nurseAssigned.token, body: { action: 'review' } })).status, 200);
    assert.equal((await request(baseUrl, 'POST', `/api/rpm/alerts/${alert1.id}/transition`, { token: nurseAssigned.token, body: { action: 'resolve', reason: 'Nurse cannot resolve' } })).status, 403);

    // Nurse documents patient contact; clinician documents treatment_adjustment and escalates to dirA
    assert.equal((await request(baseUrl, 'POST', `/api/rpm/alerts/${alert1.id}/interventions`, {
      token: nurseAssigned.token,
      body: { intervention_type: 'patient_contact', contact_outcome: 'Reached patient', clinical_assessment: 'Patient reports post-meal hyperglycemia.' },
    })).status, 201);

    assert.equal((await request(baseUrl, 'POST', `/api/rpm/alerts/${alert1.id}/transition`, {
      token: docA1.token,
      body: { action: 'escalate', escalate_to_user_id: dirA.id, reason: 'Escalating critical glucose' },
    })).status, 200);

    // Dismiss without mandatory reason fails (400), resolve succeeds (200)
    assert.equal((await request(baseUrl, 'POST', `/api/rpm/alerts/${alert1.id}/transition`, {
      token: dirA.token,
      body: { action: 'dismiss' },
    })).status, 400);
    const resolveRes = await request(baseUrl, 'POST', `/api/rpm/alerts/${alert1.id}/transition`, {
      token: docA1.token,
      body: { action: 'resolve', reason: 'Reviewed and adjusted plan' },
    });
    assert.equal(resolveRes.status, 200);
    assert.equal(resolveRes.json.data.status, 'resolved');

    // Verify transition history & notifications exist
    const detRes = await request(baseUrl, 'GET', `/api/rpm/alerts/${alert1.id}`, { token: docA1.token });
    assert.equal(detRes.status, 200);
    assert.ok(detRes.json.data.events.length >= 5);
    assert.ok(detRes.json.data.notifications.length >= 1);

    // After resolution, a new qualifying breach creates a NEW alert
    const glucRes3 = await request(baseUrl, 'POST', `/api/rpm/device-ingestion/enrollments/${enrollmentId}/readings`, {
      deviceToken: devToken,
      body: { parameter_type: 'blood_glucose', numeric_value: 260, unit: 'mg/dL', measured_at: nowIso, idempotency_key: `gl-3-${suffix}` },
    });
    assert.equal(glucRes3.status, 201);
    assert.notEqual(glucRes3.json.data.triggered_alert.id, alert1.id);

    // 6. Missing-reading scheduler job execution + auto-recovery on valid reading
    await pool.execute(
      `UPDATE rpm_readings SET received_at = DATE_SUB(NOW(), INTERVAL 4 HOUR) WHERE enrollment_id = ?`,
      [enrollmentId]
    );
    const jobRes = await request(baseUrl, 'POST', '/api/rpm/jobs/missing-readings', { token: docA1.token, body: {} });
    assert.equal(jobRes.status, 200);
    assert.equal(jobRes.json.data.status, 'completed');

    const alertsAfterJob = await request(baseUrl, 'GET', `/api/rpm/alerts?enrollment_id=${enrollmentId}`, { token: docA1.token });
    const missingAlert = alertsAfterJob.json.data.find((a) => a.alert_kind === 'missing_reading' && a.status === 'open');
    assert.ok(missingAlert, 'Expected missing_reading alert from scheduler job');

    // Valid new reading resolves open missing_reading alert automatically
    await request(baseUrl, 'POST', `/api/rpm/device-ingestion/enrollments/${enrollmentId}/readings`, {
      deviceToken: devToken,
      body: { parameter_type: 'blood_glucose', numeric_value: 110, unit: 'mg/dL', measured_at: new Date().toISOString(), idempotency_key: `gl-rec-${suffix}` },
    });
    const [[resolvedMissing]] = await pool.execute(`SELECT status FROM rpm_alerts WHERE id = ?`, [missingAlert.id]);
    assert.equal(resolvedMissing.status, 'resolved');

    // 7. Medication reminder -> scheduler dispatches -> patient reports taken -> cross-patient ack denied
    const remRes = await request(baseUrl, 'POST', `/api/rpm/enrollments/${enrollmentId}/reminders`, {
      token: docA1.token,
      body: { reminder_type: 'medication', title: 'Metformin 500mg Evening Dose', scheduled_for: new Date(Date.now() - 60000).toISOString() },
    });
    assert.equal(remRes.status, 201);
    const remId = remRes.json.data.id;

    await request(baseUrl, 'POST', '/api/rpm/jobs/missing-readings', { token: docA1.token, body: {} });
    const [[sentRem]] = await pool.execute(`SELECT status FROM rpm_reminders WHERE id = ?`, [remId]);
    assert.equal(sentRem.status, 'sent');

    assert.equal((await request(baseUrl, 'POST', `/api/rpm/portal/reminders/${remId}/acknowledge`, { token: patUser2.token, body: { action: 'acknowledged' } })).status, 403);
    const ackRes = await request(baseUrl, 'POST', `/api/rpm/portal/reminders/${remId}/acknowledge`, {
      token: patUser1.token,
      body: { action: 'patient_reported_taken', note: 'Taken with dinner' },
    });
    assert.equal(ackRes.status, 200);
    assert.equal(ackRes.json.data.status, 'patient_reported_taken');
  } finally {
    await new Promise((resolve) => server.close(resolve));

    if (createdEnrollmentIds.length) {
      const eph = createdEnrollmentIds.map(() => '?').join(',');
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
  }
});
