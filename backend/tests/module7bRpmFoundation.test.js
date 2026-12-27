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

test('MEDLINK Module 7B — Remote Patient Monitoring Foundation (medlink_test)', async () => {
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
      [`M7BA-${suffix}`, `M7B Facility A ${suffix}`]
    );
    const [fB] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`M7BB-${suffix}`, `M7B Facility B ${suffix}`]
    );
    const facA = fA.insertId;
    const facB = fB.insertId;
    createdFacilityIds.push(facA, facB);

    const [dA] = await pool.execute(
      `INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`,
      [`M7B Cardio A ${suffix}`, facA]
    );
    const deptA = dA.insertId;
    createdDeptIds.push(deptA);

    const [roleRows] = await pool.execute(
      `SELECT id, name FROM roles WHERE name IN ('doctor', 'nurse', 'admin', 'patient')`
    );
    const roleMap = Object.fromEntries(roleRows.map((r) => [r.name, r.id]));

    const createUser = async (tag, roleName, facId, userType = 'staff') => {
      const email = `m7b_${tag}_${suffix}@medlink.test`;
      const [uRes] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, primary_facility_id, is_active, account_status, user_type)
         VALUES (?, ?, ?, ?, 1, 'active', ?)`,
        [`M7B ${tag} ${suffix}`, email, hash, facId, userType]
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
    const docA2 = await createUser('docA2', 'doctor', facA);
    const docB1 = await createUser('docB1', 'doctor', facB);
    const nurseAssigned = await createUser('nurse1', 'nurse', facA);
    const nurseUnassigned = await createUser('nurse2', 'nurse', facA);
    const sysAdmin = await createUser('admin', 'admin', facA);
    const patUser1 = await createUser('pat1', 'patient', null, 'patient');
    const patUser2 = await createUser('pat2', 'patient', null, 'patient');
    const guardianUser = await createUser('guard1', 'patient', null, 'patient');

    const [p1] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, date_of_birth, sex, phone, registered_facility_id)
       VALUES (?, ?, '1985-06-10', 'M', '+250788111222', ?)`,
      [`M7B1-${String(suffix).slice(-6)}`, `M7B Patient 1 ${suffix}`, facA]
    );
    const [p2] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, date_of_birth, sex, phone, registered_facility_id)
       VALUES (?, ?, '1990-02-20', 'F', '+250788111333', ?)`,
      [`M7B2-${String(suffix).slice(-6)}`, `M7B Patient 2 ${suffix}`, facA]
    );
    const pat1Id = p1.insertId;
    const pat2Id = p2.insertId;
    createdPatientIds.push(pat1Id, pat2Id);

    await pool.execute(
      `INSERT INTO patient_portal_accounts (user_id, patient_id, verification_method, verified_by, verified_at, is_active)
       VALUES (?, ?, 'staff_kyc', ?, NOW(), 1)`,
      [patUser1.id, pat1Id, docA1.id]
    );
    await pool.execute(
      `INSERT INTO patient_portal_accounts (user_id, patient_id, verification_method, verified_by, verified_at, is_active)
       VALUES (?, ?, 'staff_kyc', ?, NOW(), 1)`,
      [patUser2.id, pat2Id, docA1.id]
    );
    // Guardian authorized for pat1Id
    await pool.execute(
      `INSERT INTO patient_guardians (patient_id, guardian_user_id, relationship, legal_basis, scope_mask, consent_status, valid_from, granted_by)
       VALUES (?, ?, 'parent', 'parent_minor', ?, 'active', NOW(), ?)`,
      [pat1Id, guardianUser.id, JSON.stringify({ rpm: true }), docA1.id]
    );

    // 1. Cross-facility enrollment creation denied (403)
    const crossFacEnroll = await request(baseUrl, 'POST', '/api/rpm/enrollments', {
      token: docB1.token,
      body: { patient_id: pat1Id, facility_id: facA, condition_name: 'Hypertension' },
    });
    assert.equal(crossFacEnroll.status, 403);

    // 2. Authorized clinician creates enrollment (draft)
    const enrollRes = await request(baseUrl, 'POST', '/api/rpm/enrollments', {
      token: docA1.token,
      body: { patient_id: pat1Id, facility_id: facA, department_id: deptA, condition_name: 'Hypertension', condition_code: 'I10' },
    });
    assert.equal(enrollRes.status, 201, enrollRes.text);
    const enrollmentId = enrollRes.json.data.id;
    createdEnrollmentIds.push(enrollmentId);
    assert.equal(enrollRes.json.data.status, 'draft');

    // System admin cannot view clinical RPM enrollments/readings (403) but CAN view technical providers (200)
    const adminClinical = await request(baseUrl, 'GET', `/api/rpm/enrollments/${enrollmentId}`, { token: sysAdmin.token });
    assert.equal(adminClinical.status, 403);
    const adminProv = await request(baseUrl, 'GET', '/api/rpm/providers', { token: sysAdmin.token });
    assert.equal(adminProv.status, 200);
    const syncRes = await request(baseUrl, 'POST', '/api/rpm/providers/fitbit/sync', { token: sysAdmin.token, body: {} });
    assert.equal(syncRes.status, 501);

    // 3. Nurse cannot configure monitoring plan (403); unassigned doc cannot configure plan (403)
    const nursePlan = await request(baseUrl, 'POST', `/api/rpm/enrollments/${enrollmentId}/plan`, {
      token: nurseAssigned.token,
      body: { plan_name: 'Unauthorized', monitored_parameters: ['heart_rate'] },
    });
    assert.equal(nursePlan.status, 403);
    const docA2Plan = await request(baseUrl, 'POST', `/api/rpm/enrollments/${enrollmentId}/plan`, {
      token: docA2.token,
      body: { plan_name: 'Unauthorized', monitored_parameters: ['heart_rate'] },
    });
    assert.equal(docA2Plan.status, 403);

    // Invalid threshold ordering rejected (400)
    const badThresh = await request(baseUrl, 'POST', `/api/rpm/enrollments/${enrollmentId}/plan`, {
      token: docA1.token,
      body: {
        plan_name: 'Bad Thresholds',
        monitored_parameters: ['heart_rate'],
        thresholds: [{ parameter_type: 'heart_rate', unit: 'bpm', low_warning: 120, high_warning: 80 }],
      },
    });
    assert.equal(badThresh.status, 400);

    // Valid plan & thresholds
    const planRes = await request(baseUrl, 'POST', `/api/rpm/enrollments/${enrollmentId}/plan`, {
      token: docA1.token,
      body: {
        plan_name: 'Hypertension Monitoring Plan',
        measurement_frequency: 'daily',
        duration_days: 30,
        expected_interval_minutes: 1440,
        monitored_parameters: ['heart_rate', 'blood_pressure', 'spo2', 'temperature', 'blood_glucose', 'stress_estimate'],
        thresholds: [
          { parameter_type: 'heart_rate', unit: 'bpm', low_critical: 40, low_warning: 50, high_warning: 110, high_critical: 130 },
          { parameter_type: 'blood_pressure_systolic', unit: 'mmHg', low_warning: 90, high_warning: 140, high_critical: 180 },
        ],
      },
    });
    assert.equal(planRes.status, 201, planRes.text);

    // Assign nurse1; verify nurse2 (unassigned) is denied
    const assignRes = await request(baseUrl, 'POST', `/api/rpm/enrollments/${enrollmentId}/assign-staff`, {
      token: docA1.token,
      body: { user_id: nurseAssigned.id, assignment_role: 'nurse' },
    });
    assert.equal(assignRes.status, 200);
    assert.equal((await request(baseUrl, 'GET', `/api/rpm/enrollments/${enrollmentId}`, { token: nurseUnassigned.token })).status, 403);
    assert.equal((await request(baseUrl, 'GET', `/api/rpm/enrollments/${enrollmentId}`, { token: nurseAssigned.token })).status, 200);

    // 4. Cannot activate without consent (403 CONSENT_REQUIRED)
    const noConsentActivate = await request(baseUrl, 'PATCH', `/api/rpm/enrollments/${enrollmentId}/status`, {
      token: docA1.token,
      body: { status: 'active' },
    });
    assert.equal(noConsentActivate.status, 403);
    assert.equal(noConsentActivate.json.error.code, 'CONSENT_REQUIRED');

    // Cross-patient portal access & consent denied (403)
    assert.equal((await request(baseUrl, 'POST', `/api/rpm/portal/enrollments/${enrollmentId}/consent`, { token: patUser2.token, body: { consent_status: 'consented' } })).status, 403);

    // Patient records RPM consent (without GPS consent initially)
    const patConsent = await request(baseUrl, 'POST', `/api/rpm/portal/enrollments/${enrollmentId}/consent`, {
      token: patUser1.token,
      body: { consent_status: 'consented', gps_emergency_consented: false },
    });
    assert.equal(patConsent.status, 201);

    // Guardian can also view pat1's RPM enrollment
    assert.equal((await request(baseUrl, 'GET', `/api/rpm/portal/enrollments/${enrollmentId}`, { token: guardianUser.token })).status, 200);

    // Activate enrollment
    const activateRes = await request(baseUrl, 'PATCH', `/api/rpm/enrollments/${enrollmentId}/status`, {
      token: docA1.token,
      body: { status: 'active' },
    });
    assert.equal(activateRes.status, 200);
    assert.equal(activateRes.json.data.status, 'active');

    // 5. Device registration: Smartwatch (unvalidated BP by default) + GPS-capable medical device
    const watchRes = await request(baseUrl, 'POST', `/api/rpm/enrollments/${enrollmentId}/devices`, {
      token: docA1.token,
      body: { device_name: 'SmartWatch X', device_category: 'smartwatch', provider_code: 'apple_health', supports_gps: true },
    });
    assert.equal(watchRes.status, 201);
    assert.equal(watchRes.json.data.clinically_validated, 0);
    const watchToken = watchRes.json.data.device_token;
    assert.ok(watchToken);

    // 6. Unauthorized device token rejected (401/403)
    assert.equal((await request(baseUrl, 'POST', `/api/rpm/device-ingestion/enrollments/${enrollmentId}/readings`, {
      body: { parameter_type: 'heart_rate', numeric_value: 75, unit: 'bpm', measured_at: new Date().toISOString(), idempotency_key: 'bad-1' },
    })).status, 401);
    assert.equal((await request(baseUrl, 'POST', `/api/rpm/device-ingestion/enrollments/${enrollmentId}/readings`, {
      deviceToken: 'invalid_token_value',
      body: { parameter_type: 'heart_rate', numeric_value: 75, unit: 'bpm', measured_at: new Date().toISOString(), idempotency_key: 'bad-2' },
    })).status, 403);

    // 7. Invalid unit (400) and implausible value (422)
    assert.equal((await request(baseUrl, 'POST', `/api/rpm/device-ingestion/enrollments/${enrollmentId}/readings`, {
      deviceToken: watchToken,
      body: { parameter_type: 'heart_rate', numeric_value: 75, unit: 'mmHg', measured_at: new Date().toISOString(), idempotency_key: 'bad-unit' },
    })).status, 400);
    assert.equal((await request(baseUrl, 'POST', `/api/rpm/device-ingestion/enrollments/${enrollmentId}/readings`, {
      deviceToken: watchToken,
      body: { parameter_type: 'heart_rate', numeric_value: 999, unit: 'bpm', measured_at: new Date().toISOString(), idempotency_key: 'bad-val' },
    })).status, 422);

    // 8. Valid device readings + smartwatch BP marked unreliable/unvalidated + stress_estimate non-diagnostic
    const nowIso = new Date().toISOString();
    const hrRes = await request(baseUrl, 'POST', `/api/rpm/device-ingestion/enrollments/${enrollmentId}/readings`, {
      deviceToken: watchToken,
      body: { parameter_type: 'heart_rate', numeric_value: 78, unit: 'bpm', measured_at: nowIso, idempotency_key: `hr-${suffix}` },
    });
    assert.equal(hrRes.status, 201);
    assert.equal(hrRes.json.data.source_type, 'device');

    // Duplicate/replay rejected (409)
    const dupRes = await request(baseUrl, 'POST', `/api/rpm/device-ingestion/enrollments/${enrollmentId}/readings`, {
      deviceToken: watchToken,
      body: { parameter_type: 'heart_rate', numeric_value: 78, unit: 'bpm', measured_at: nowIso, idempotency_key: `hr-${suffix}` },
    });
    assert.equal(dupRes.status, 409);
    assert.equal(dupRes.json.error.code, 'DUPLICATE_READING');

    // Smartwatch BP -> clinically_validated = 0, quality_status = 'unreliable'
    const watchBp = await request(baseUrl, 'POST', `/api/rpm/device-ingestion/enrollments/${enrollmentId}/readings`, {
      deviceToken: watchToken,
      body: { parameter_type: 'blood_pressure', numeric_value: 132, secondary_value: 84, unit: 'mmHg', measured_at: nowIso, idempotency_key: `bp-${suffix}` },
    });
    assert.equal(watchBp.status, 201);
    assert.equal(watchBp.json.data.clinically_validated, 0);
    assert.equal(watchBp.json.data.quality_status, 'unreliable');

    // Stress estimate -> is_diagnostic = 0
    const stressRes = await request(baseUrl, 'POST', `/api/rpm/device-ingestion/enrollments/${enrollmentId}/readings`, {
      deviceToken: watchToken,
      body: { parameter_type: 'stress_estimate', numeric_value: 64, unit: 'score', measured_at: nowIso, idempotency_key: `str-${suffix}` },
    });
    assert.equal(stressRes.status, 201);
    assert.equal(stressRes.json.data.is_diagnostic, 0);

    // Delayed & out-of-order reading (12 hours ago)
    const oldIso = new Date(Date.now() - 12 * 3600 * 1000).toISOString();
    const delayedRes = await request(baseUrl, 'POST', `/api/rpm/device-ingestion/enrollments/${enrollmentId}/readings`, {
      deviceToken: watchToken,
      body: { parameter_type: 'heart_rate', numeric_value: 72, unit: 'bpm', measured_at: oldIso, idempotency_key: `hr-old-${suffix}` },
    });
    assert.equal(delayedRes.status, 201);
    assert.equal(delayedRes.json.data.is_delayed, 1);
    assert.equal(delayedRes.json.data.is_out_of_order, 1);

    // 9. Manual reading by assigned nurse
    const manualNurse = await request(baseUrl, 'POST', `/api/rpm/enrollments/${enrollmentId}/readings/manual`, {
      token: nurseAssigned.token,
      body: { parameter_type: 'blood_glucose', numeric_value: 112, unit: 'mg/dL', measured_at: nowIso, idempotency_key: `man-bg-${suffix}` },
    });
    assert.equal(manualNurse.status, 201);
    assert.equal(manualNurse.json.data.source_type, 'manual');

    // 10. GPS consent enforcement
    const gpsNoConsent = await request(baseUrl, 'POST', `/api/rpm/device-ingestion/enrollments/${enrollmentId}/readings`, {
      deviceToken: watchToken,
      body: { parameter_type: 'gps_location', structured_data: { latitude: -1.9441, longitude: 30.0619 }, unit: 'coords', measured_at: nowIso, emergency_context: true, idempotency_key: `gps-1-${suffix}` },
    });
    assert.equal(gpsNoConsent.status, 403);

    // Grant GPS emergency consent -> non-emergency rejected (403), emergency accepted (201)
    await request(baseUrl, 'POST', `/api/rpm/portal/enrollments/${enrollmentId}/consent`, {
      token: patUser1.token,
      body: { consent_status: 'consented', gps_emergency_consented: true, gps_emergency_purpose: 'Fall/emergency dispatch only' },
    });
    assert.equal((await request(baseUrl, 'POST', `/api/rpm/device-ingestion/enrollments/${enrollmentId}/readings`, {
      deviceToken: watchToken,
      body: { parameter_type: 'gps_location', structured_data: { latitude: -1.9441, longitude: 30.0619 }, unit: 'coords', measured_at: nowIso, emergency_context: false, idempotency_key: `gps-2-${suffix}` },
    })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/rpm/device-ingestion/enrollments/${enrollmentId}/readings`, {
      deviceToken: watchToken,
      body: { parameter_type: 'gps_location', structured_data: { latitude: -1.9441, longitude: 30.0619 }, unit: 'coords', measured_at: nowIso, emergency_context: true, idempotency_key: `gps-3-${suffix}` },
    })).status, 201);

    // 11. Consent withdrawal transitions enrollment to 'withdrawn' and blocks new readings (409/403)
    const withdrawRes = await request(baseUrl, 'POST', `/api/rpm/portal/enrollments/${enrollmentId}/consent`, {
      token: patUser1.token,
      body: { consent_status: 'withdrawn', withdrawal_reason: 'Patient opted out' },
    });
    assert.equal(withdrawRes.status, 201);
    const afterWithdrawReading = await request(baseUrl, 'POST', `/api/rpm/device-ingestion/enrollments/${enrollmentId}/readings`, {
      deviceToken: watchToken,
      body: { parameter_type: 'heart_rate', numeric_value: 80, unit: 'bpm', measured_at: new Date().toISOString(), idempotency_key: `hr-after-${suffix}` },
    });
    assert.ok([403, 409].includes(afterWithdrawReading.status));

    // 12. Audit logs recorded
    const [audRows] = await pool.execute(
      `SELECT COUNT(*) AS cnt FROM audit_logs WHERE table_name IN ('rpm_enrollments','rpm_monitoring_plans','rpm_consents','rpm_devices','rpm_readings') AND user_id IN (?, ?, ?)`,
      [docA1.id, nurseAssigned.id, patUser1.id]
    );
    assert.ok(Number(audRows[0].cnt) >= 6);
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
      await pool.execute(`DELETE FROM rpm_readings WHERE patient_id IN (${pph})`, createdPatientIds);
      await pool.execute(`DELETE FROM rpm_consents WHERE patient_id IN (${pph})`, createdPatientIds);
      await pool.execute(`DELETE FROM rpm_devices WHERE patient_id IN (${pph})`, createdPatientIds);
      await pool.execute(`DELETE FROM rpm_thresholds WHERE enrollment_id IN (SELECT id FROM rpm_enrollments WHERE patient_id IN (${pph}))`, createdPatientIds);
      await pool.execute(`DELETE FROM rpm_monitoring_plans WHERE enrollment_id IN (SELECT id FROM rpm_enrollments WHERE patient_id IN (${pph}))`, createdPatientIds);
      await pool.execute(`DELETE FROM rpm_staff_assignments WHERE enrollment_id IN (SELECT id FROM rpm_enrollments WHERE patient_id IN (${pph}))`, createdPatientIds);
      await pool.execute(`DELETE FROM rpm_enrollments WHERE patient_id IN (${pph})`, createdPatientIds);
      await pool.execute(`DELETE FROM patient_guardians WHERE patient_id IN (${pph})`, createdPatientIds);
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
      await pool.execute(`DELETE FROM facilities WHERE id IN (${createdFacilityIds.map(() => '?').join(',')})`, createdFacilityIds);
    }
  }
});
