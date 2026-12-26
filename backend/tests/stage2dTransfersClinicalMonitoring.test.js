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

test('MEDLINK Stage 2D — Inpatient Transfers, Billing Gate, Deterioration Alerts & Nurse Handover (medlink_test)', async () => {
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
  const createdVisitIds = [];
  const createdWardIds = [];
  const createdBedIds = [];
  const createdAdmissionIds = [];
  const createdTransferIds = [];
  const createdBillingEventIds = [];
  const createdAssessIds = [];

  try {
    const [fA] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`S2DA-${suffix}`, `Stage2D Facility A ${suffix}`]
    );
    const [fB] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`S2DB-${suffix}`, `Stage2D Facility B ${suffix}`]
    );
    const facA = fA.insertId;
    const facB = fB.insertId;
    createdFacilityIds.push(facA, facB);

    const [dA1] = await pool.execute(
      `INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`,
      [`Med A ${suffix}`, facA]
    );
    const [dA2] = await pool.execute(
      `INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`,
      [`ICU A ${suffix}`, facA]
    );
    const deptA1 = dA1.insertId;
    const deptA2 = dA2.insertId;
    createdDeptIds.push(deptA1, deptA2);

    const [[docRole]] = await pool.execute(`SELECT id FROM roles WHERE name = 'doctor' LIMIT 1`);
    const [[nurseRole]] = await pool.execute(`SELECT id FROM roles WHERE name = 'nurse' LIMIT 1`);

    async function createScopedUser(prefix, roleRow, facilityId) {
      const email = `${prefix}_${suffix}@medlink.test`;
      const [uRes] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, primary_facility_id, is_active, account_status, user_type)
         VALUES (?, ?, ?, ?, 1, 'active', 'staff')`,
        [`${prefix} ${suffix}`, email, hash, facilityId]
      );
      const userId = uRes.insertId;
      createdUserIds.push(userId);
      await pool.execute(
        `INSERT INTO user_roles (user_id, role_id, facility_id, scope_type, is_active) VALUES (?, ?, ?, 'facility', 1)`,
        [userId, roleRow.id, facilityId]
      );
      const jti = crypto.randomUUID();
      await pool.execute(
        `INSERT INTO user_sessions (jti, user_id, last_activity_at, idle_expires_at, absolute_expires_at, status)
         VALUES (?, ?, NOW(), DATE_ADD(NOW(), INTERVAL 2 HOUR), DATE_ADD(NOW(), INTERVAL 8 HOUR), 'active')`,
        [jti, userId]
      );
      return { id: userId, email, token: makeToken(userId, email, roleRow.id === docRole.id ? 'doctor' : 'nurse', jti) };
    }

    const docA = await createScopedUser('s2d_doc_a', docRole, facA);
    const docB = await createScopedUser('s2d_doc_b', docRole, facB);
    const nurseA1 = await createScopedUser('s2d_nurse_a1', nurseRole, facA);
    const nurseA2 = await createScopedUser('s2d_nurse_a2', nurseRole, facA);

    const [pA] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, date_of_birth, sex, phone) VALUES (?, ?, '1990-01-01', 'F', '0788000001')`,
      [`P-S2D-${suffix}`, `Stage2D Patient ${suffix}`]
    );
    const patA = pA.insertId;
    createdPatientIds.push(patA);

    const [vA] = await pool.execute(
      `INSERT INTO visits (visit_no, patient_id, facility_id, status, payer_type, payment_gate_enforced, is_emergency_exception)
       VALUES (?, ?, ?, 'in_progress', 'self_pay', 1, 0)`,
      [`V-S2D-${suffix}`, patA, facA]
    );
    const visitA = vA.insertId;
    createdVisitIds.push(visitA);

    const [wA] = await pool.execute(
      `INSERT INTO wards (ward_name, department_id, facility_id, is_active) VALUES (?, ?, ?, 1)`,
      [`Ward A ${suffix}`, deptA1, facA]
    );
    const wardA = wA.insertId;
    createdWardIds.push(wardA);

    const [bA] = await pool.execute(
      `INSERT INTO beds (ward_id, bed_number, status, facility_id) VALUES (?, ?, 'occupied', ?)`,
      [wardA, `B-${suffix}`, facA]
    );
    const bedA = bA.insertId;
    createdBedIds.push(bedA);

    const [admA] = await pool.execute(
      `INSERT INTO admissions (patient_id, visit_id, admitting_doctor_id, bed_id, daily_bed_rate, admission_reason, status, facility_id)
       VALUES (?, ?, ?, ?, 15000, 'Stage 2D Observation', 'admitted', ?)`,
      [patA, visitA, docA.id, bedA, facA]
    );
    const admissionA = admA.insertId;
    createdAdmissionIds.push(admissionA);

    // 1. Validated Transfer Lifecycle (Internal): requested -> approved -> in_transit -> received
    const intCreate = await request(baseUrl, 'POST', '/api/hospital-ops/referrals', {
      token: docA.token,
      body: {
        visit_id: visitA,
        admission_id: admissionA,
        referral_scope: 'internal',
        from_department_id: deptA1,
        to_department_id: deptA2,
        urgency: 'urgent',
        reason: 'Step-up to ICU monitoring',
        transport_arrangements: 'Bedside trolley with oxygen',
        accompanying_staff: 'Nurse A1',
        handover_notes: 'Stable on 2L O2',
      },
    });
    assert.equal(intCreate.status, 201);
    const intId = intCreate.json.data.id;
    createdTransferIds.push(intId);
    assert.equal(intCreate.json.data.transfer_status, 'requested');
    assert.equal(Number(intCreate.json.data.admission_id), admissionA);

    // Cannot jump directly requested -> received
    const badJump = await request(baseUrl, 'PATCH', `/api/hospital-ops/referrals/${intId}/status`, {
      token: docA.token,
      body: { status: 'received', receiving_confirmed: true },
    });
    assert.equal(badJump.status, 409);
    assert.equal(badJump.json.error.code, 'INVALID_STATUS_TRANSITION');

    // Approve -> In Transit
    assert.equal((await request(baseUrl, 'PATCH', `/api/hospital-ops/referrals/${intId}/status`, {
      token: docA.token,
      body: { status: 'approved' },
    })).status, 200);

    const transitRes = await request(baseUrl, 'PATCH', `/api/hospital-ops/referrals/${intId}/status`, {
      token: docA.token,
      body: { status: 'in_transit' },
    });
    assert.equal(transitRes.status, 200);
    assert.equal(transitRes.json.data.transfer_status, 'in_transit');
    assert.ok(transitRes.json.data.departure_at, 'departure_at must be stamped on in_transit');

    // Receiving confirmation required for internal completion
    const noHandoverRes = await request(baseUrl, 'PATCH', `/api/hospital-ops/referrals/${intId}/status`, {
      token: docA.token,
      body: { status: 'received' },
    });
    assert.equal(noHandoverRes.status, 400);
    assert.equal(noHandoverRes.json.error.code, 'HANDOVER_CONFIRMATION_REQUIRED');

    const recvRes = await request(baseUrl, 'PATCH', `/api/hospital-ops/referrals/${intId}/status`, {
      token: docA.token,
      body: {
        status: 'received',
        receiving_nurse_id: nurseA2.id,
        receiving_confirmed: true,
        handover_notes: 'Received in ICU bed 2',
      },
    });
    assert.equal(recvRes.status, 200);
    assert.equal(recvRes.json.data.transfer_status, 'received');
    assert.equal(Number(recvRes.json.data.receiving_nurse_id), nurseA2.id);
    assert.ok(recvRes.json.data.receiving_confirmed_at);

    // Terminal transfer cannot be cancelled
    const postRecvCancel = await request(baseUrl, 'PATCH', `/api/hospital-ops/referrals/${intId}/status`, {
      token: docA.token,
      body: { status: 'cancelled', cancellation_reason: 'Late cancel' },
    });
    assert.equal(postRecvCancel.status, 409);

    // 2. Billable External Transfer (configured service 3428 Ambulance per 1km, 5 km = 5000 RWF)
    const extCreate = await request(baseUrl, 'POST', '/api/hospital-ops/referrals', {
      token: docA.token,
      body: {
        visit_id: visitA,
        admission_id: admissionA,
        referral_scope: 'external',
        receiving_facility: 'CHUK Referral Hospital',
        urgency: 'routine',
        reason: 'Specialized CT angiography',
        transport_arrangements: 'Hospital Ambulance',
        transfer_service_id: 3428,
        transfer_quantity: 5,
      },
    });
    assert.equal(extCreate.status, 201);
    const extId = extCreate.json.data.id;
    createdTransferIds.push(extId);
    assert.ok(extCreate.json.data.billing_event_id, 'Billing event must be linked for transfer service');
    createdBillingEventIds.push(extCreate.json.data.billing_event_id);
    assert.ok(Number(extCreate.json.data.extra_cost) > 0, 'extra_cost must reflect configured service tariff');
    const [[beRow]] = await pool.execute(`SELECT gross_amount FROM billing_events WHERE id = ?`, [extCreate.json.data.billing_event_id]);
    assert.equal(Number(extCreate.json.data.extra_cost), Number(beRow.gross_amount));

    // Approve, then dispatch blocked by payment gate (402)
    assert.equal((await request(baseUrl, 'PATCH', `/api/hospital-ops/referrals/${extId}/status`, {
      token: docA.token,
      body: { status: 'approved' },
    })).status, 200);

    const unpaidDispatch = await request(baseUrl, 'PATCH', `/api/hospital-ops/referrals/${extId}/status`, {
      token: docA.token,
      body: { status: 'in_transit' },
    });
    assert.equal(unpaidDispatch.status, 402);
    assert.equal(unpaidDispatch.json.error.code, 'PAYMENT_CLEARANCE_REQUIRED');

    // Cancel requires reason and preserves billing_event_id
    const cancelRes = await request(baseUrl, 'PATCH', `/api/hospital-ops/referrals/${extId}/status`, {
      token: docA.token,
      body: { status: 'cancelled', cancellation_reason: 'Patient family declined external transfer' },
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.json.data.transfer_status, 'cancelled');
    assert.equal(Number(cancelRes.json.data.billing_event_id), Number(extCreate.json.data.billing_event_id));

    // 3. Inpatient Clinical Deterioration Alert & Notification
    const assessRes = await request(baseUrl, 'POST', `/api/hospital-ops/visits/${visitA}/nursing-assessments`, {
      token: nurseA1.token,
      body: {
        admission_id: admissionA,
        assessment_type: 'escalation',
        findings: 'SpO2 dropped to 87% on room air, tachycardia 128 bpm',
        escalation_required: true,
        escalated_to_doctor_id: docA.id,
      },
    });
    assert.equal(assessRes.status, 201);
    createdAssessIds.push(assessRes.json.data.id);

    const alertListRes = await request(baseUrl, 'GET', `/api/hospital-ops/deterioration-alerts?visit_id=${visitA}`, {
      token: docA.token,
    });
    assert.equal(alertListRes.status, 200);
    assert.equal(alertListRes.json.data.length, 1);
    const alertRow = alertListRes.json.data[0];
    assert.equal(alertRow.status, 'open');
    assert.equal(Number(alertRow.assigned_user_id), docA.id);

    // Cross-facility doctor cannot access or transition alert (403)
    assert.equal((await request(baseUrl, 'POST', `/api/hospital-ops/deterioration-alerts/${alertRow.id}/transition`, {
      token: docB.token,
      body: { action: 'acknowledged' },
    })).status, 403);

    // Authorized doctor acknowledges -> escalates -> resolves
    const ackRes = await request(baseUrl, 'POST', `/api/hospital-ops/deterioration-alerts/${alertRow.id}/transition`, {
      token: docA.token,
      body: { action: 'acknowledged', notes: 'Reviewing bedside' },
    });
    assert.equal(ackRes.status, 200);
    assert.equal(ackRes.json.data.status, 'acknowledged');

    const resolveRes = await request(baseUrl, 'POST', `/api/hospital-ops/deterioration-alerts/${alertRow.id}/transition`, {
      token: docA.token,
      body: { action: 'resolved', notes: 'Oxygen titrated, SpO2 96% stable' },
    });
    assert.equal(resolveRes.status, 200);
    assert.equal(resolveRes.json.data.status, 'resolved');

    // 4. Responsible Nurse Assignment & Shift Handover History
    const assign1 = await request(baseUrl, 'POST', `/api/hospital-ops/admissions/${admissionA}/assign-nurse`, {
      token: docA.token,
      body: { nurse_id: nurseA1.id, handover_notes: 'Day shift primary nurse' },
    });
    assert.equal(assign1.status, 200);
    assert.equal(assign1.json.data.history.length, 1);
    assert.equal(Number(assign1.json.data.history[0].is_active), 1);

    const assign2 = await request(baseUrl, 'POST', `/api/hospital-ops/admissions/${admissionA}/assign-nurse`, {
      token: nurseA1.token,
      body: { nurse_id: nurseA2.id, handover_notes: 'Night shift SBAR handover complete' },
    });
    assert.equal(assign2.status, 200);
    assert.equal(assign2.json.data.history.length, 2);
    assert.equal(Number(assign2.json.data.history[0].nurse_id), nurseA2.id);
    assert.equal(Number(assign2.json.data.history[0].is_active), 1);
    assert.equal(Number(assign2.json.data.history[1].is_active), 0);

    // Cross-facility doctor cannot assign nurse to Facility A admission
    assert.equal((await request(baseUrl, 'POST', `/api/hospital-ops/admissions/${admissionA}/assign-nurse`, {
      token: docB.token,
      body: { nurse_id: nurseA1.id },
    })).status, 403);
  } finally {
    await new Promise((resolve) => server.close(resolve));

    if (createdUserIds.length) {
      await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
      await pool.execute(`DELETE FROM notifications WHERE recipient_user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
    }
    if (createdAssessIds.length) {
      await pool.execute(
        `DELETE e FROM operational_alert_events e
         JOIN operational_alerts a ON a.id = e.alert_id
         WHERE a.source_table = 'nursing_assessments' AND a.source_id IN (${createdAssessIds.map(() => '?').join(',')})`,
        createdAssessIds
      );
      await pool.execute(
        `DELETE FROM operational_alerts WHERE source_table = 'nursing_assessments' AND source_id IN (${createdAssessIds.map(() => '?').join(',')})`,
        createdAssessIds
      );
      await pool.execute(`DELETE FROM nursing_assessments WHERE id IN (${createdAssessIds.map(() => '?').join(',')})`, createdAssessIds);
    }
    if (createdTransferIds.length) {
      await pool.execute(`DELETE FROM transfers WHERE id IN (${createdTransferIds.map(() => '?').join(',')})`, createdTransferIds);
    }
    if (createdBillingEventIds.length) {
      await pool.execute(`DELETE FROM billing_events WHERE id IN (${createdBillingEventIds.map(() => '?').join(',')})`, createdBillingEventIds);
    }
    if (createdAdmissionIds.length) {
      await pool.execute(`DELETE FROM admission_nurse_assignments WHERE admission_id IN (${createdAdmissionIds.map(() => '?').join(',')})`, createdAdmissionIds);
      await pool.execute(`DELETE FROM admissions WHERE id IN (${createdAdmissionIds.map(() => '?').join(',')})`, createdAdmissionIds);
    }
    if (createdBedIds.length) {
      await pool.execute(`DELETE FROM beds WHERE id IN (${createdBedIds.map(() => '?').join(',')})`, createdBedIds);
    }
    if (createdWardIds.length) {
      await pool.execute(`DELETE FROM wards WHERE id IN (${createdWardIds.map(() => '?').join(',')})`, createdWardIds);
    }
    if (createdVisitIds.length) {
      await pool.execute(`DELETE FROM visits WHERE id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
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
