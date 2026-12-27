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
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

test('MEDLINK Stage P3 — Nurse & Doctor Portal Integration, Dashboards & Handover Workflow (medlink_test)', async () => {
  const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
  assert.equal(dbRow.db, 'medlink_test', 'Tests MUST run exclusively against medlink_test');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const suffix = Date.now();
  const shortSuffix = String(suffix).slice(-8);
  const hash = bcrypt.hashSync('Password123!', 4);

  const createdFacilityIds = [];
  const createdDeptIds = [];
  const createdWardIds = [];
  const createdBedIds = [];
  const createdServiceIds = [];
  const createdUserIds = [];
  const createdPatientIds = [];
  const createdVisitIds = [];
  const createdAdmissionIds = [];
  const createdOrderIds = [];
  const createdConsultIds = [];

  try {
    // 1. Facilities A and B
    const [fA] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`P3-A-${suffix}`, `StageP3 Facility A ${suffix}`]
    );
    const [fB] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`P3-B-${suffix}`, `StageP3 Facility B ${suffix}`]
    );
    const facA = fA.insertId;
    const facB = fB.insertId;
    createdFacilityIds.push(facA, facB);

    // 2. Departments, Ward, Bed
    const [dA] = await pool.execute(
      `INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`,
      [`P3 Dept A ${suffix}`, facA]
    );
    const [dB] = await pool.execute(
      `INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`,
      [`P3 Dept B ${suffix}`, facB]
    );
    const deptA = dA.insertId;
    const deptB = dB.insertId;
    createdDeptIds.push(deptA, deptB);

    const [wA] = await pool.execute(
      `INSERT INTO wards (ward_name, ward_type, facility_id, is_active) VALUES (?, 'general', ?, 1)`,
      [`P3 Ward A ${suffix}`, facA]
    );
    const wardA = wA.insertId;
    createdWardIds.push(wardA);

    const [bA] = await pool.execute(
      `INSERT INTO beds (ward_id, bed_number, status, facility_id) VALUES (?, ?, 'occupied', ?)`,
      [wardA, `B-${shortSuffix}`, facA]
    );
    const bedA = bA.insertId;
    createdBedIds.push(bedA);

    // 3. Services (consultation, lab)
    const [sCon] = await pool.execute(
      `INSERT INTO services (rhic_code, name, service_type, is_active, facility_id) VALUES (?, ?, 'consultation', 1, ?)`,
      [`P3-CON-${suffix}`, `P3 Consult ${suffix}`, facA]
    );
    const [sLab] = await pool.execute(
      `INSERT INTO services (rhic_code, name, service_type, is_active, facility_id) VALUES (?, ?, 'lab', 1, ?)`,
      [`P3-LAB-${suffix}`, `P3 Lab ${suffix}`, facA]
    );
    const svcCon = sCon.insertId;
    const svcLab = sLab.insertId;
    createdServiceIds.push(svcCon, svcLab);

    // 4. Users
    const [roleRows] = await pool.execute(`SELECT id, name FROM roles WHERE name IN ('receptionist', 'nurse', 'doctor')`);
    const roleMap = Object.fromEntries(roleRows.map((r) => [r.name, r.id]));

    async function createUser(prefix, roleName, assignments) {
      const email = `${prefix}_${suffix}@medlink.test`;
      const primaryFac = assignments[0]?.facilityId || null;
      const [uRes] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, primary_facility_id, is_active, account_status, user_type)
         VALUES (?, ?, ?, ?, 1, 'active', 'staff')`,
        [`${prefix} ${suffix}`, email, hash, primaryFac]
      );
      const uid = uRes.insertId;
      createdUserIds.push(uid);
      for (const a of assignments) {
        await pool.execute(
          `INSERT INTO user_roles (user_id, role_id, facility_id, department_id, scope_type, is_active)
           VALUES (?, ?, ?, ?, ?, 1)`,
          [uid, roleMap[roleName], a.facilityId ?? null, a.departmentId ?? null, a.scopeType]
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

    const nurseA1 = await createUser('p3_nurse_a1', 'nurse', [{ facilityId: facA, scopeType: 'facility' }]);
    const nurseA2 = await createUser('p3_nurse_a2', 'nurse', [{ facilityId: facA, scopeType: 'facility' }]);
    const nurseB = await createUser('p3_nurse_b', 'nurse', [{ facilityId: facB, scopeType: 'facility' }]);
    const docA = await createUser('p3_doc_a', 'doctor', [{ facilityId: facA, scopeType: 'facility' }]);

    // 5. Patient, Visits, Admission, Lab Order
    const [pA] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, date_of_birth, sex, phone, registered_facility_id)
       VALUES (?, ?, '1991-03-15', 'F', '0788400001', ?)`,
      [`P3A-${shortSuffix}`, `StageP3 Patient A ${suffix}`, facA]
    );
    const patA = pA.insertId;
    createdPatientIds.push(patA);

    const [vA] = await pool.execute(
      `INSERT INTO visits (visit_no, patient_id, facility_id, service_id, payer_type, visit_type, is_new_case, status, created_by)
       VALUES (?, ?, ?, ?, 'self_pay', 'IPD', 1, 'in_progress', ?)`,
      [`VP3A-${shortSuffix}`, patA, facA, svcCon, docA.id]
    );
    const visitA = vA.insertId;
    createdVisitIds.push(visitA);

    await pool.execute(
      `INSERT INTO visit_queues (visit_id, patient_id, department_id, assigned_doctor_id, queue_number, queue_status, visit_source)
       VALUES (?, ?, ?, ?, ?, 'awaiting_doctor', 'walk_in')`,
      [visitA, patA, deptA, docA.id, `QP3A-${shortSuffix}`]
    );

    const [admRes] = await pool.execute(
      `INSERT INTO admissions (visit_id, patient_id, bed_id, admitting_doctor_id, daily_bed_rate, status, facility_id)
       VALUES (?, ?, ?, ?, 15000.00, 'admitted', ?)`,
      [visitA, patA, bedA, docA.id, facA]
    );
    const admA = admRes.insertId;
    createdAdmissionIds.push(admA);

    const [loA] = await pool.execute(
      `INSERT INTO service_orders (visit_id, service_id, ordered_by, quantity, unit_price, priority, status, workflow_stage)
       VALUES (?, ?, ?, 1, 5000.00, 'urgent', 'ordered', 'pending')`,
      [visitA, svcLab, docA.id]
    );
    const labOrderA = loA.insertId;
    createdOrderIds.push(labOrderA);

    // ==================== TESTS ====================

    // 1. Nurse Handover Assignment & Acknowledgement
    const assignRes = await request(baseUrl, 'POST', `/api/hospital-ops/admissions/${admA}/assign-nurse`, {
      token: docA.token,
      body: { nurse_id: nurseA1.id, handover_notes: 'Monitor SpO2 q4h' },
    });
    assert.equal(assignRes.status, 200, `Assign nurse failed: ${assignRes.text}`);
    const assignmentId = assignRes.json?.data?.assignment_id;
    assert.ok(assignmentId);

    // Nurse dashboard for nurseA1 shows assigned inpatient & pending handover
    const nDash1 = await request(baseUrl, 'GET', `/api/hospital-ops/nurse-dashboard`, { token: nurseA1.token });
    assert.equal(nDash1.status, 200);
    assert.ok(nDash1.json?.data?.summary?.assigned_inpatients_count >= 1);
    assert.ok(nDash1.json?.data?.summary?.pending_handovers_count >= 1);

    // Cross-facility nurseDashboard request blocked
    assert.equal((await request(baseUrl, 'GET', `/api/hospital-ops/nurse-dashboard?facility_id=${facB}`, { token: nurseA1.token })).status, 403);
    // Nurse in Facility B cannot acknowledge Facility A handover
    assert.equal((await request(baseUrl, 'POST', `/api/hospital-ops/nurse-assignments/${assignmentId}/acknowledge`, { token: nurseB.token, body: {} })).status, 403);
    // Wrong nurse in Facility A cannot acknowledge nurseA1's handover
    assert.equal((await request(baseUrl, 'POST', `/api/hospital-ops/nurse-assignments/${assignmentId}/acknowledge`, { token: nurseA2.token, body: {} })).status, 403);

    // Assigned nurse acknowledges handover cleanly
    const ackRes = await request(baseUrl, 'POST', `/api/hospital-ops/nurse-assignments/${assignmentId}/acknowledge`, {
      token: nurseA1.token,
      body: { acknowledgement_notes: 'Received patient and reviewed MAR' },
    });
    assert.equal(ackRes.status, 200);
    assert.ok(ackRes.json?.data?.acknowledged_at);

    // Duplicate acknowledgement rejected (409)
    const dupAck = await request(baseUrl, 'POST', `/api/hospital-ops/nurse-assignments/${assignmentId}/acknowledge`, {
      token: nurseA1.token,
      body: {},
    });
    assert.equal(dupAck.status, 409);

    // 2. Nurse blocked from prescribing
    const nurseRxAttempt = await request(baseUrl, 'POST', `/api/clinical/visits/${visitA}/prescriptions`, {
      token: nurseA1.token,
      body: { drug_id: 1, quantity: 5, dose: '500mg', frequency: 'OD' },
    });
    assert.equal(nurseRxAttempt.status, 403, 'Nurse must not create prescriptions');

    // 3. Doctor Operational Dashboard
    const docDash = await request(baseUrl, 'GET', `/api/clinical/doctor-dashboard`, { token: docA.token });
    assert.equal(docDash.status, 200, `Doctor dashboard failed: ${docDash.text}`);
    assert.ok(docDash.json?.data?.summary?.waiting_consultations_count >= 1);
    assert.ok(docDash.json?.data?.summary?.assigned_patients_count >= 1);
    assert.ok(docDash.json?.data?.summary?.outstanding_lab_orders_count >= 1);
    assert.ok((docDash.json?.data?.outstanding_orders || []).some((o) => o.id === labOrderA));

    // Cross-facility doctor dashboard blocked
    assert.equal((await request(baseUrl, 'GET', `/api/clinical/doctor-dashboard?facility_id=${facB}`, { token: docA.token })).status, 403);

    // 4. Doctor creates & finalizes consultation -> sealed against silent edit
    const createCon = await request(baseUrl, 'POST', `/api/clinical/visits/${visitA}/consultations`, {
      token: docA.token,
      body: { complaints: 'Shortness of breath', clinical_notes: 'Started O2 therapy', status: 'finalized' },
    });
    assert.equal(createCon.status, 201, `Create consultation failed: ${createCon.text}`);
    const consultId = createCon.json?.data?.consultation?.id;
    if (consultId) createdConsultIds.push(consultId);

    const silentEdit = await request(baseUrl, 'PATCH', `/api/clinical/consultations/${consultId}`, {
      token: docA.token,
      body: { clinical_notes: 'Silent overwrite attempt' },
    });
    assert.ok([403, 409].includes(silentEdit.status), `Finalized consultation must block silent edit, got ${silentEdit.status}`);
  } finally {
    if (createdConsultIds.length) {
      await pool.execute(`DELETE FROM consultation_lifecycle_events WHERE consultation_id IN (${createdConsultIds.map(() => '?').join(',')})`, createdConsultIds);
      await pool.execute(`DELETE FROM consultations WHERE id IN (${createdConsultIds.map(() => '?').join(',')})`, createdConsultIds);
    }
    if (createdOrderIds.length) {
      await pool.execute(`DELETE FROM service_orders WHERE id IN (${createdOrderIds.map(() => '?').join(',')})`, createdOrderIds);
    }
    if (createdAdmissionIds.length) {
      await pool.execute(`DELETE FROM admission_nurse_assignments WHERE admission_id IN (${createdAdmissionIds.map(() => '?').join(',')})`, createdAdmissionIds);
      await pool.execute(`DELETE FROM admissions WHERE id IN (${createdAdmissionIds.map(() => '?').join(',')})`, createdAdmissionIds);
    }
    if (createdVisitIds.length) {
      await pool.execute(`DELETE FROM billing_events WHERE visit_id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
      await pool.execute(`DELETE FROM visit_queues WHERE visit_id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
      await pool.execute(`DELETE FROM visits WHERE id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
    }
    if (createdPatientIds.length) {
      await pool.execute(`DELETE FROM patients WHERE id IN (${createdPatientIds.map(() => '?').join(',')})`, createdPatientIds);
    }
    if (createdUserIds.length) {
      await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
      await pool.execute(`DELETE FROM user_sessions WHERE user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
      await pool.execute(`DELETE FROM user_roles WHERE user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
      await pool.execute(`DELETE FROM users WHERE id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
    }
    if (createdBedIds.length) {
      await pool.execute(`DELETE FROM beds WHERE id IN (${createdBedIds.map(() => '?').join(',')})`, createdBedIds);
    }
    if (createdWardIds.length) {
      await pool.execute(`DELETE FROM wards WHERE id IN (${createdWardIds.map(() => '?').join(',')})`, createdWardIds);
    }
    if (createdServiceIds.length) {
      await pool.execute(`DELETE FROM services WHERE id IN (${createdServiceIds.map(() => '?').join(',')})`, createdServiceIds);
    }
    if (createdDeptIds.length) {
      await pool.execute(`DELETE FROM departments WHERE id IN (${createdDeptIds.map(() => '?').join(',')})`, createdDeptIds);
    }
    if (createdFacilityIds.length) {
      await pool.execute(`DELETE FROM facilities WHERE id IN (${createdFacilityIds.map(() => '?').join(',')})`, createdFacilityIds);
    }
    await new Promise((resolve) => server.close(resolve));
  }
});
