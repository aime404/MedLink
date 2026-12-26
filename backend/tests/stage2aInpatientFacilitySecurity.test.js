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

test('MEDLINK Stage 2A — Inpatient Multi-Facility Security & Isolation (medlink_test)', async () => {
  const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
  assert.equal(dbRow.db, 'medlink_test', 'Tests MUST run exclusively against medlink_test');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const suffix = Date.now();
  const hash = bcrypt.hashSync('Password123!', 4);

  const createdFacilityIds = [];
  const createdWardIds = [];
  const createdBedIds = [];
  const createdUserIds = [];
  const createdPatientIds = [];
  const createdVisitIds = [];
  const createdAdmissionIds = [];
  const createdReqIds = [];

  try {
    // 1. Facilities, Wards & Beds
    const [f1] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`S2A1_${suffix}`, `Stage 2A Facility A ${suffix}`]
    );
    const [f2] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`S2A2_${suffix}`, `Stage 2A Facility B ${suffix}`]
    );
    const facA = f1.insertId;
    const facB = f2.insertId;
    createdFacilityIds.push(facA, facB);

    const [wA] = await pool.execute(
      `INSERT INTO wards (ward_name, ward_type, is_active, facility_id) VALUES (?, 'Medical', 1, ?)`,
      [`S2A Ward A ${suffix}`, facA]
    );
    const [wB] = await pool.execute(
      `INSERT INTO wards (ward_name, ward_type, is_active, facility_id) VALUES (?, 'Surgical', 1, ?)`,
      [`S2A Ward B ${suffix}`, facB]
    );
    const wardA = wA.insertId;
    const wardB = wB.insertId;
    createdWardIds.push(wardA, wardB);

    const [bA1] = await pool.execute(
      `INSERT INTO beds (ward_id, bed_number, status, daily_rate, facility_id) VALUES (?, ?, 'available', 15000, ?)`,
      [wardA, `A1-${String(suffix).slice(-4)}`, facA]
    );
    const [bA2] = await pool.execute(
      `INSERT INTO beds (ward_id, bed_number, status, daily_rate, facility_id) VALUES (?, ?, 'available', 15000, ?)`,
      [wardA, `A2-${String(suffix).slice(-4)}`, facA]
    );
    const [bB1] = await pool.execute(
      `INSERT INTO beds (ward_id, bed_number, status, daily_rate, facility_id) VALUES (?, ?, 'available', 15000, ?)`,
      [wardB, `B1-${String(suffix).slice(-4)}`, facB]
    );
    const [bB2] = await pool.execute(
      `INSERT INTO beds (ward_id, bed_number, status, daily_rate, facility_id) VALUES (?, ?, 'available', 15000, ?)`,
      [wardB, `B2-${String(suffix).slice(-4)}`, facB]
    );
    const bedA1 = bA1.insertId;
    const bedA2 = bA2.insertId;
    const bedB1 = bB1.insertId;
    const bedB2 = bB2.insertId;
    createdBedIds.push(bedA1, bedA2, bedB1, bedB2);

    // 2. Users (Facility A doctor, Facility B doctor, Multi-facility doctor, Unassigned doctor)
    const [[docRole]] = await pool.execute(`SELECT id FROM roles WHERE name = 'doctor' LIMIT 1`);
    async function createDoctor(facList, tag, scopeOverride = null) {
      const email = `s2a_${tag}_${suffix}@medlink.test`;
      const [u] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, is_active, account_status, token_version)
         VALUES (?, ?, ?, 1, 'active', 1)`,
        [`S2A ${tag}`, email, hash]
      );
      const uid = u.insertId;
      createdUserIds.push(uid);
      if (facList.length === 0) {
        await pool.execute(
          `INSERT INTO user_roles (user_id, role_id, facility_id, scope_type, is_active) VALUES (?, ?, NULL, ?, 1)`,
          [uid, docRole.id, scopeOverride || 'unassigned']
        );
      } else {
        for (const fid of facList) {
          await pool.execute(
            `INSERT INTO user_roles (user_id, role_id, facility_id, scope_type, is_active) VALUES (?, ?, ?, 'facility', 1)`,
            [uid, docRole.id, fid]
          );
        }
      }
      const jti = crypto.randomUUID();
      await pool.execute(
        `INSERT INTO user_sessions (jti, user_id, last_activity_at, idle_expires_at, absolute_expires_at, status)
         VALUES (?, ?, NOW(), DATE_ADD(NOW(), INTERVAL 2 HOUR), DATE_ADD(NOW(), INTERVAL 8 HOUR), 'active')`,
        [jti, uid]
      );
      return { id: uid, email, token: makeToken(uid, email, 'doctor', jti) };
    }

    const docA = await createDoctor([facA], 'docA');
    const docB = await createDoctor([facB], 'docB');
    const docMulti = await createDoctor([facA, facB], 'docMulti');
    const docUnassigned = await createDoctor([], 'docUnassigned', 'unassigned');

    // 3. Patients & Visits in Facility A & Facility B (emergency exception so payment gate doesn't block test)
    const [pA] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth, registered_facility_id) VALUES (?, 'S2A Pat A', 'F', '1990-01-01', ?)`,
      [`P2AA-${String(suffix).slice(-5)}`, facA]
    );
    const [pB] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth, registered_facility_id) VALUES (?, 'S2A Pat B', 'M', '1991-01-01', ?)`,
      [`P2AB-${String(suffix).slice(-5)}`, facB]
    );
    const patA = pA.insertId;
    const patB = pB.insertId;
    createdPatientIds.push(patA, patB);

    const [vA] = await pool.execute(
      `INSERT INTO visits (visit_no, patient_id, facility_id, visit_type, status, is_emergency_exception, emergency_authorized_by, emergency_authorized_at, emergency_reason, created_by)
       VALUES (?, ?, ?, 'EMERGENCY', 'in_progress', 1, ?, NOW(), 'Stage 2A test', ?)`,
      [`V2AA-${String(suffix).slice(-6)}`, patA, facA, docA.id, docA.id]
    );
    const [vB] = await pool.execute(
      `INSERT INTO visits (visit_no, patient_id, facility_id, visit_type, status, is_emergency_exception, emergency_authorized_by, emergency_authorized_at, emergency_reason, created_by)
       VALUES (?, ?, ?, 'EMERGENCY', 'in_progress', 1, ?, NOW(), 'Stage 2A test', ?)`,
      [`V2AB-${String(suffix).slice(-6)}`, patB, facB, docB.id, docB.id]
    );
    const visitA = vA.insertId;
    const visitB = vB.insertId;
    createdVisitIds.push(visitA, visitB);

    // 4. Unassigned doctor requesting a specific facility fails closed (403)
    assert.equal((await request(baseUrl, 'GET', `/api/hospital-ops/wards-beds?facility_id=${facB}`, { token: docUnassigned.token })).status, 403);
    assert.equal((await request(baseUrl, 'GET', `/api/hospital-ops/admissions?facility_id=${facB}`, { token: docUnassigned.token })).status, 403);

    // 5. Authorized Facility A admission & Facility B admission
    const admARes = await request(baseUrl, 'POST', '/api/hospital-ops/admissions', {
      token: docA.token,
      body: { visit_id: visitA, bed_id: bedA1, admission_reason: 'Acute observation' },
    });
    assert.equal(admARes.status, 201);
    const admAId = admARes.json.data.admission.id;
    createdAdmissionIds.push(admAId);

    const admBRes = await request(baseUrl, 'POST', '/api/hospital-ops/admissions', {
      token: docB.token,
      body: { visit_id: visitB, bed_id: bedB1, admission_reason: 'Post-op care' },
    });
    assert.equal(admBRes.status, 201);
    const admBId = admBRes.json.data.admission.id;
    createdAdmissionIds.push(admBId);

    // 6. Facility A isolation checks against Facility B resources
    const wardsARes = await request(baseUrl, 'GET', '/api/hospital-ops/wards-beds', { token: docA.token });
    assert.equal(wardsARes.status, 200);
    assert.ok(wardsARes.json.data.wards.some((w) => w.id === wardA));
    assert.ok(!wardsARes.json.data.wards.some((w) => w.id === wardB), 'Facility A must not see Facility B wards');
    assert.ok(!wardsARes.json.data.beds.some((b) => b.id === bedB1), 'Facility A must not see Facility B beds');

    const listARes = await request(baseUrl, 'GET', '/api/hospital-ops/admissions', { token: docA.token });
    assert.equal(listARes.status, 200);
    assert.ok(listARes.json.data.some((a) => a.id === admAId));
    assert.ok(!listARes.json.data.some((a) => a.id === admBId), 'Facility A must not list Facility B admissions');

    assert.equal((await request(baseUrl, 'GET', `/api/hospital-ops/admissions/${admBId}`, { token: docA.token })).status, 403);
    assert.equal((await request(baseUrl, 'GET', `/api/hospital-ops/admissions/${admBId}/financial-summary`, { token: docA.token })).status, 403);

    // Cross-facility admission creation & request blocked
    assert.equal((await request(baseUrl, 'POST', '/api/hospital-ops/admissions', {
      token: docA.token,
      body: { visit_id: visitB, bed_id: bedB2, admission_reason: 'Cross-fac' },
    })).status, 403);

    assert.equal((await request(baseUrl, 'POST', '/api/hospital-ops/admission-requests', {
      token: docA.token,
      body: { visit_id: visitB, admission_reason: 'Cross-fac req' },
    })).status, 403);

    // Cross-facility bed transfer blocked
    assert.equal((await request(baseUrl, 'POST', `/api/hospital-ops/admissions/${admAId}/transfer-bed`, {
      token: docA.token,
      body: { to_bed_id: bedB2, transfer_reason: 'Cross-fac transfer' },
    })).status, 403);

    // Cross-facility discharge request & execution blocked
    assert.equal((await request(baseUrl, 'POST', `/api/hospital-ops/admissions/${admBId}/request-discharge`, {
      token: docA.token,
      body: { notes: 'Cross-fac' },
    })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/hospital-ops/admissions/${admBId}/discharge`, {
      token: docA.token,
      body: { discharge_diagnosis: 'Test', discharge_summary: 'Test' },
    })).status, 403);

    // 7. Legacy billing.routes.js inpatient endpoints enforce facility scoping
    const legWardsA = await request(baseUrl, 'GET', '/api/billing/wards-beds', { token: docA.token });
    assert.equal(legWardsA.status, 200);
    assert.ok(!legWardsA.json.data.wards.some((w) => w.id === wardB), 'Legacy wards-beds must filter by facility');

    const legListA = await request(baseUrl, 'GET', '/api/billing/admissions', { token: docA.token });
    assert.equal(legListA.status, 200);
    assert.ok(!legListA.json.data.admissions.some((a) => a.id === admBId), 'Legacy admissions list must filter by facility');

    assert.equal((await request(baseUrl, 'POST', `/api/billing/admissions/${admBId}/daily-bed-charge`, { token: docA.token })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/billing/admissions/${admBId}/discharge`, { token: docA.token })).status, 403);

    // 8. Multi-facility user retains access to both Facility A & Facility B
    const multiList = await request(baseUrl, 'GET', '/api/hospital-ops/admissions', { token: docMulti.token });
    assert.equal(multiList.status, 200);
    assert.ok(multiList.json.data.some((a) => a.id === admAId));
    assert.ok(multiList.json.data.some((a) => a.id === admBId));

    // 9. Authorized Facility A transfer + discharge + bed release
    const trfRes = await request(baseUrl, 'POST', `/api/hospital-ops/admissions/${admAId}/transfer-bed`, {
      token: docA.token,
      body: { to_bed_id: bedA2, transfer_reason: 'Same-facility transfer', zero_charge_reason: 'Clinical need' },
    });
    assert.equal(trfRes.status, 200);

    const disRes = await request(baseUrl, 'POST', `/api/hospital-ops/admissions/${admAId}/discharge`, {
      token: docA.token,
      body: { discharge_diagnosis: 'Resolved', discharge_summary: 'Stable for home' },
    });
    assert.equal(disRes.status, 200);
    const [[releasedBed]] = await pool.execute(`SELECT status FROM beds WHERE id = ?`, [bedA2]);
    assert.equal(releasedBed.status, 'cleaning');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (createdUserIds.length) {
      await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
    }
    if (createdAdmissionIds.length) {
      await pool.execute(`DELETE FROM bed_status_history WHERE bed_id IN (${createdBedIds.map(() => '?').join(',')})`, createdBedIds);
      await pool.execute(`DELETE FROM bed_cleaning_tasks WHERE bed_id IN (${createdBedIds.map(() => '?').join(',')})`, createdBedIds);
      await pool.execute(`DELETE FROM bed_transfers WHERE admission_id IN (${createdAdmissionIds.map(() => '?').join(',')})`, createdAdmissionIds);
      await pool.execute(`DELETE FROM admissions WHERE id IN (${createdAdmissionIds.map(() => '?').join(',')})`, createdAdmissionIds);
    }
    if (createdReqIds.length) {
      await pool.execute(`DELETE FROM admission_requests WHERE id IN (${createdReqIds.map(() => '?').join(',')})`, createdReqIds);
    }
    if (createdVisitIds.length) {
      await pool.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
      await pool.execute(`DELETE FROM visits WHERE id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
    }
    if (createdPatientIds.length) {
      await pool.execute(`DELETE FROM patients WHERE id IN (${createdPatientIds.map(() => '?').join(',')})`, createdPatientIds);
    }
    if (createdBedIds.length) {
      await pool.execute(`DELETE FROM beds WHERE id IN (${createdBedIds.map(() => '?').join(',')})`, createdBedIds);
    }
    if (createdWardIds.length) {
      await pool.execute(`DELETE FROM wards WHERE id IN (${createdWardIds.map(() => '?').join(',')})`, createdWardIds);
    }
    if (createdUserIds.length) {
      await pool.execute(`DELETE FROM user_sessions WHERE user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
      await pool.execute(`DELETE FROM user_roles WHERE user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
      await pool.execute(`DELETE FROM users WHERE id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
    }
    if (createdFacilityIds.length) {
      await pool.execute(`DELETE FROM facilities WHERE id IN (${createdFacilityIds.map(() => '?').join(',')})`, createdFacilityIds);
    }
  }
});
