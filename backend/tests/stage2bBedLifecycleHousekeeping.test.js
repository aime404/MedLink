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

test('MEDLINK Stage 2B — Bed Lifecycle, Housekeeping & Route Consolidation (medlink_test)', async () => {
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

  try {
    // 1. Facilities, Wards & Beds
    const [f1] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`S2B1_${suffix}`, `Stage 2B Fac A ${suffix}`]
    );
    const [f2] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`S2B2_${suffix}`, `Stage 2B Fac B ${suffix}`]
    );
    const facA = f1.insertId;
    const facB = f2.insertId;
    createdFacilityIds.push(facA, facB);

    const [wA] = await pool.execute(
      `INSERT INTO wards (ward_name, ward_type, is_active, facility_id) VALUES (?, 'Medical', 1, ?)`,
      [`S2B Ward A ${suffix}`, facA]
    );
    const [wB] = await pool.execute(
      `INSERT INTO wards (ward_name, ward_type, is_active, facility_id) VALUES (?, 'Surgical', 1, ?)`,
      [`S2B Ward B ${suffix}`, facB]
    );
    const wardA = wA.insertId;
    const wardB = wB.insertId;
    createdWardIds.push(wardA, wardB);

    const [bA1] = await pool.execute(
      `INSERT INTO beds (ward_id, bed_number, status, daily_rate, facility_id) VALUES (?, ?, 'available', 15000, ?)`,
      [wardA, `B2B1-${String(suffix).slice(-4)}`, facA]
    );
    const [bA2] = await pool.execute(
      `INSERT INTO beds (ward_id, bed_number, status, daily_rate, facility_id) VALUES (?, ?, 'available', 15000, ?)`,
      [wardA, `B2B2-${String(suffix).slice(-4)}`, facA]
    );
    const [bB1] = await pool.execute(
      `INSERT INTO beds (ward_id, bed_number, status, daily_rate, facility_id) VALUES (?, ?, 'available', 15000, ?)`,
      [wardB, `B2BB-${String(suffix).slice(-4)}`, facB]
    );
    const bedA1 = bA1.insertId;
    const bedA2 = bA2.insertId;
    const bedB1 = bB1.insertId;
    createdBedIds.push(bedA1, bedA2, bedB1);

    // 2. Users
    const [roleRows] = await pool.execute(
      `SELECT id, name FROM roles WHERE name IN ('doctor', 'ward_staff', 'cashier', 'admin')`
    );
    const roleMap = Object.fromEntries(roleRows.map((r) => [r.name, r.id]));

    async function createUser(roleName, facId, tag) {
      const email = `s2b_${tag}_${suffix}@medlink.test`;
      const [u] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, is_active, account_status, token_version)
         VALUES (?, ?, ?, 1, 'active', 1)`,
        [`S2B ${tag}`, email, hash]
      );
      const uid = u.insertId;
      createdUserIds.push(uid);
      await pool.execute(
        `INSERT INTO user_roles (user_id, role_id, facility_id, scope_type, is_active) VALUES (?, ?, ?, ?, 1)`,
        [uid, roleMap[roleName], facId, facId ? 'facility' : 'unassigned']
      );
      const jti = crypto.randomUUID();
      await pool.execute(
        `INSERT INTO user_sessions (jti, user_id, last_activity_at, idle_expires_at, absolute_expires_at, status)
         VALUES (?, ?, NOW(), DATE_ADD(NOW(), INTERVAL 2 HOUR), DATE_ADD(NOW(), INTERVAL 8 HOUR), 'active')`,
        [jti, uid]
      );
      return { id: uid, email, token: makeToken(uid, email, roleName, jti) };
    }

    const docA = await createUser('doctor', facA, 'docA');
    const wardAUser = await createUser('ward_staff', facA, 'wardA');
    const wardBUser = await createUser('ward_staff', facB, 'wardB');
    const cashierA = await createUser('cashier', facA, 'cashA');
    const adminA = await createUser('admin', facA, 'admA');

    // 3. Patients & Visits in Facility A
    async function createPatientVisit(tag) {
      const [p] = await pool.execute(
        `INSERT INTO patients (patient_no, full_name, sex, date_of_birth, registered_facility_id) VALUES (?, ?, 'F', '1992-01-01', ?)`,
        [`P2B${tag}-${String(suffix).slice(-5)}`, `S2B Pat ${tag}`, facA]
      );
      createdPatientIds.push(p.insertId);
      const [v] = await pool.execute(
        `INSERT INTO visits (visit_no, patient_id, facility_id, visit_type, status, is_emergency_exception, emergency_authorized_by, emergency_authorized_at, emergency_reason, created_by)
         VALUES (?, ?, ?, 'EMERGENCY', 'in_progress', 1, ?, NOW(), 'Stage 2B test', ?)`,
        [`V2B${tag}-${String(suffix).slice(-6)}`, p.insertId, facA, docA.id, docA.id]
      );
      createdVisitIds.push(v.insertId);
      return { patientId: p.insertId, visitId: v.insertId };
    }

    const pv1 = await createPatientVisit('1');
    const pv2 = await createPatientVisit('2');
    const pv3 = await createPatientVisit('3');

    // 4. Admit pv1 to bedA1 -> occupied bed cannot be cleaned, reserved, or placed in maintenance
    const adm1 = await request(baseUrl, 'POST', '/api/hospital-ops/admissions', {
      token: docA.token,
      body: { visit_id: pv1.visitId, bed_id: bedA1, admission_reason: 'Observation' },
    });
    assert.equal(adm1.status, 201);
    const adm1Id = adm1.json.data.admission.id;
    createdAdmissionIds.push(adm1Id);

    assert.equal((await request(baseUrl, 'POST', `/api/hospital-ops/beds/${bedA1}/cleaning`, { token: wardAUser.token })).status, 409);
    assert.equal((await request(baseUrl, 'POST', `/api/hospital-ops/beds/${bedA1}/maintenance`, { token: wardAUser.token, body: { issue_description: 'Broken rail' } })).status, 409);
    assert.equal((await request(baseUrl, 'POST', `/api/hospital-ops/beds/${bedA1}/reservations`, { token: wardAUser.token, body: { reason: 'Reserve' } })).status, 409);

    // 5. Discharge pv1 -> bedA1 enters cleaning, cannot be assigned during cleaning
    const dis1 = await request(baseUrl, 'POST', `/api/hospital-ops/admissions/${adm1Id}/discharge`, {
      token: docA.token,
      body: { discharge_diagnosis: 'Stable', discharge_summary: 'Discharged home' },
    });
    assert.equal(dis1.status, 200);
    const [[bedAfterDis]] = await pool.execute(`SELECT status FROM beds WHERE id = ?`, [bedA1]);
    assert.equal(bedAfterDis.status, 'cleaning');

    const blockedAssign = await request(baseUrl, 'POST', '/api/hospital-ops/admissions', {
      token: docA.token,
      body: { visit_id: pv2.visitId, bed_id: bedA1, admission_reason: 'Should fail during cleaning' },
    });
    assert.equal(blockedAssign.status, 409);

    // 6. Cleaning workflow: start -> complete -> verify returns bed to available
    const board1 = await request(baseUrl, 'GET', '/api/hospital-ops/beds/lifecycle', { token: wardAUser.token });
    assert.equal(board1.status, 200);
    const cleanTask = board1.json.data.cleaning_tasks.find((t) => t.bed_id === bedA1 && t.status === 'pending');
    assert.ok(cleanTask);

    assert.equal((await request(baseUrl, 'POST', `/api/hospital-ops/beds/cleaning/${cleanTask.id}/start`, { token: wardAUser.token })).status, 200);
    assert.equal((await request(baseUrl, 'POST', `/api/hospital-ops/beds/cleaning/${cleanTask.id}/complete`, { token: wardAUser.token })).status, 200);
    // Still cleaning until verified
    assert.equal((await request(baseUrl, 'POST', '/api/hospital-ops/admissions', { token: docA.token, body: { visit_id: pv2.visitId, bed_id: bedA1, admission_reason: 'Still unverified' } })).status, 409);

    const verRes = await request(baseUrl, 'POST', `/api/hospital-ops/beds/cleaning/${cleanTask.id}/verify`, {
      token: wardAUser.token,
      body: { verification_notes: 'Sanitized & inspected' },
    });
    assert.equal(verRes.status, 200);
    assert.equal(verRes.json.data.bed_status, 'available');

    // 7. Maintenance workflow: report blocks assignment -> complete returns bed to available
    const maintRes = await request(baseUrl, 'POST', `/api/hospital-ops/beds/${bedA1}/maintenance`, {
      token: wardAUser.token,
      body: { priority: 'high', issue_description: 'Side rail latch loose' },
    });
    assert.equal(maintRes.status, 201);
    const ticketId = maintRes.json.data.id;

    assert.equal((await request(baseUrl, 'POST', '/api/hospital-ops/admissions', { token: docA.token, body: { visit_id: pv2.visitId, bed_id: bedA1, admission_reason: 'Under maintenance' } })).status, 409);
    assert.equal((await request(baseUrl, 'POST', `/api/hospital-ops/beds/maintenance/${ticketId}/start`, { token: wardAUser.token })).status, 200);
    assert.equal((await request(baseUrl, 'POST', `/api/hospital-ops/beds/maintenance/${ticketId}/complete`, { token: wardAUser.token, body: { resolution_notes: 'Replaced latch' } })).status, 200);

    // 8. Reservations: reserve for pv2 -> pv3 blocked (409) -> expired reservation auto-releases -> re-reserve & release
    const res1 = await request(baseUrl, 'POST', `/api/hospital-ops/beds/${bedA1}/reservations`, {
      token: wardAUser.token,
      body: { patient_id: pv2.patientId, reason: 'Post-op ICU hold' },
    });
    assert.equal(res1.status, 201);
    const res1Id = res1.json.data.id;

    // pv3 cannot take bedA1
    assert.equal((await request(baseUrl, 'POST', '/api/hospital-ops/admissions', { token: docA.token, body: { visit_id: pv3.visitId, bed_id: bedA1, admission_reason: 'Wrong patient' } })).status, 409);

    // Release reservation -> available
    assert.equal((await request(baseUrl, 'POST', `/api/hospital-ops/beds/reservations/${res1Id}/release`, { token: wardAUser.token, body: { release_reason: 'Cancelled hold' } })).status, 200);

    // Expired reservation auto-releases and allows admission
    const pastRes = await request(baseUrl, 'POST', `/api/hospital-ops/beds/${bedA1}/reservations`, {
      token: wardAUser.token,
      body: { patient_id: pv3.patientId, reason: 'Expired hold', expires_at: '2020-01-01 00:00:00' },
    });
    assert.equal(pastRes.status, 201);

    // 9. Concurrent assignment race on bedA1 (pv2 vs pv3) -> 1 succeeds (201), 1 fails (409)
    const [raceA, raceB] = await Promise.all([
      request(baseUrl, 'POST', '/api/hospital-ops/admissions', { token: docA.token, body: { visit_id: pv2.visitId, bed_id: bedA1, admission_reason: 'Race A' } }),
      request(baseUrl, 'POST', '/api/hospital-ops/admissions', { token: docA.token, body: { visit_id: pv3.visitId, bed_id: bedA1, admission_reason: 'Race B' } }),
    ]);
    const raceStatuses = [raceA.status, raceB.status].sort();
    assert.deepEqual(raceStatuses, [201, 409], 'Concurrent bed assignment must allow exactly 1 winner');
    const winnerAdmId = raceA.status === 201 ? raceA.json.data.admission.id : raceB.json.data.admission.id;
    createdAdmissionIds.push(winnerAdmId);

    // 10. Legacy /api/billing/admissions/:id/discharge also transitions bed to cleaning
    const legDis = await request(baseUrl, 'POST', `/api/billing/admissions/${winnerAdmId}/discharge`, { token: docA.token });
    assert.equal(legDis.status, 200);
    const [[bedAfterLegDis]] = await pool.execute(`SELECT status FROM beds WHERE id = ?`, [bedA1]);
    assert.equal(bedAfterLegDis.status, 'cleaning');

    // 11. RBAC & Cross-facility checks
    assert.equal((await request(baseUrl, 'POST', `/api/hospital-ops/beds/${bedA2}/cleaning`, { token: cashierA.token })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/hospital-ops/beds/${bedA2}/cleaning`, { token: adminA.token })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/hospital-ops/beds/${bedB1}/cleaning`, { token: wardAUser.token })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/hospital-ops/beds/${bedA1}/maintenance`, { token: wardBUser.token, body: { issue_description: 'Cross-fac' } })).status, 403);
    assert.equal((await request(baseUrl, 'GET', `/api/hospital-ops/beds/lifecycle?facility_id=${facB}`, { token: wardAUser.token })).status, 403);

    // 12. Housekeeping actions did NOT generate billing_events
    const [[billCnt]] = await pool.execute(
      `SELECT COUNT(*) AS cnt FROM billing_events WHERE visit_id IN (?, ?, ?)`,
      [pv1.visitId, pv2.visitId, pv3.visitId]
    );
    assert.equal(Number(billCnt.cnt), 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (createdUserIds.length) {
      await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
    }
    if (createdBedIds.length) {
      await pool.execute(`DELETE FROM bed_status_history WHERE bed_id IN (${createdBedIds.map(() => '?').join(',')})`, createdBedIds);
      await pool.execute(`DELETE FROM bed_cleaning_tasks WHERE bed_id IN (${createdBedIds.map(() => '?').join(',')})`, createdBedIds);
      await pool.execute(`DELETE FROM bed_maintenance_tickets WHERE bed_id IN (${createdBedIds.map(() => '?').join(',')})`, createdBedIds);
      await pool.execute(`DELETE FROM bed_reservations WHERE bed_id IN (${createdBedIds.map(() => '?').join(',')})`, createdBedIds);
    }
    if (createdAdmissionIds.length) {
      await pool.execute(`DELETE FROM bed_transfers WHERE admission_id IN (${createdAdmissionIds.map(() => '?').join(',')})`, createdAdmissionIds);
      await pool.execute(`DELETE FROM admissions WHERE id IN (${createdAdmissionIds.map(() => '?').join(',')})`, createdAdmissionIds);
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
