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

test('MEDLINK Stage 2C — Clinical (MAR/Nursing) & Referral Multi-Facility Security (medlink_test)', async () => {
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
  const createdRxIds = [];
  const createdTransferIds = [];
  const createdMarIds = [];
  const createdAssessIds = [];

  try {
    // 1. Facilities & Departments
    const [f1] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`S2C1_${suffix}`, `Stage 2C Fac A ${suffix}`]
    );
    const [f2] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`S2C2_${suffix}`, `Stage 2C Fac B ${suffix}`]
    );
    const facA = f1.insertId;
    const facB = f2.insertId;
    createdFacilityIds.push(facA, facB);

    const [dA] = await pool.execute(
      `INSERT INTO departments (name, is_active, facility_id) VALUES (?, 1, ?)`,
      [`S2C Dept A ${suffix}`, facA]
    );
    const [dB] = await pool.execute(
      `INSERT INTO departments (name, is_active, facility_id) VALUES (?, 1, ?)`,
      [`S2C Dept B ${suffix}`, facB]
    );
    const deptA = dA.insertId;
    const deptB = dB.insertId;
    createdDeptIds.push(deptA, deptB);

    // 2. Users (Doctor A, Nurse A, Doctor B, Nurse B, Multi-facility Nurse, Unassigned Doctor)
    const [roleRows] = await pool.execute(`SELECT id, name FROM roles WHERE name IN ('doctor', 'nurse')`);
    const roleMap = Object.fromEntries(roleRows.map((r) => [r.name, r.id]));

    async function createUser(roleName, facList, tag) {
      const email = `s2c_${tag}_${suffix}@medlink.test`;
      const [u] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, is_active, account_status, token_version)
         VALUES (?, ?, ?, 1, 'active', 1)`,
        [`S2C ${tag}`, email, hash]
      );
      const uid = u.insertId;
      createdUserIds.push(uid);
      if (facList.length === 0) {
        await pool.execute(
          `INSERT INTO user_roles (user_id, role_id, facility_id, scope_type, is_active) VALUES (?, ?, NULL, 'unassigned', 1)`,
          [uid, roleMap[roleName]]
        );
      } else {
        for (const fid of facList) {
          await pool.execute(
            `INSERT INTO user_roles (user_id, role_id, facility_id, scope_type, is_active) VALUES (?, ?, ?, 'facility', 1)`,
            [uid, roleMap[roleName], fid]
          );
        }
      }
      const jti = crypto.randomUUID();
      await pool.execute(
        `INSERT INTO user_sessions (jti, user_id, last_activity_at, idle_expires_at, absolute_expires_at, status)
         VALUES (?, ?, NOW(), DATE_ADD(NOW(), INTERVAL 2 HOUR), DATE_ADD(NOW(), INTERVAL 8 HOUR), 'active')`,
        [jti, uid]
      );
      return { id: uid, email, token: makeToken(uid, email, roleName, jti) };
    }

    const docA = await createUser('doctor', [facA], 'docA');
    const nurseA = await createUser('nurse', [facA], 'nurseA');
    const docB = await createUser('doctor', [facB], 'docB');
    const nurseMulti = await createUser('nurse', [facA, facB], 'nurseMulti');
    const docUnassigned = await createUser('doctor', [], 'docUnassigned');

    // 3. Patients, Visits, Drug & Prescription
    const [pA] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth, registered_facility_id) VALUES (?, 'S2C Pat A', 'F', '1990-01-01', ?)`,
      [`P2CA-${String(suffix).slice(-5)}`, facA]
    );
    const [pB] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth, registered_facility_id) VALUES (?, 'S2C Pat B', 'M', '1991-01-01', ?)`,
      [`P2CB-${String(suffix).slice(-5)}`, facB]
    );
    const patA = pA.insertId;
    const patB = pB.insertId;
    createdPatientIds.push(patA, patB);

    const [vA] = await pool.execute(
      `INSERT INTO visits (visit_no, patient_id, facility_id, visit_type, status, is_emergency_exception, emergency_authorized_by, emergency_authorized_at, emergency_reason, created_by)
       VALUES (?, ?, ?, 'EMERGENCY', 'in_progress', 1, ?, NOW(), 'Stage 2C test', ?)`,
      [`V2CA-${String(suffix).slice(-6)}`, patA, facA, docA.id, docA.id]
    );
    const [vB] = await pool.execute(
      `INSERT INTO visits (visit_no, patient_id, facility_id, visit_type, status, is_emergency_exception, emergency_authorized_by, emergency_authorized_at, emergency_reason, created_by)
       VALUES (?, ?, ?, 'EMERGENCY', 'in_progress', 1, ?, NOW(), 'Stage 2C test', ?)`,
      [`V2CB-${String(suffix).slice(-6)}`, patB, facB, docB.id, docB.id]
    );
    const visitA = vA.insertId;
    const visitB = vB.insertId;
    createdVisitIds.push(visitA, visitB);

    const [[drugRow]] = await pool.execute(`SELECT id FROM drugs WHERE is_active = 1 LIMIT 1`);
    assert.ok(drugRow, 'Expected at least one active drug in medlink_test');

    const [rxA] = await pool.execute(
      `INSERT INTO prescriptions (visit_id, drug_id, prescribed_by, dose, frequency, duration_days, quantity, unit_price, status)
       VALUES (?, ?, ?, '500mg', 'BID', 3, 6, 100, 'dispensed')`,
      [visitA, drugRow.id, docA.id]
    );
    const [rxB] = await pool.execute(
      `INSERT INTO prescriptions (visit_id, drug_id, prescribed_by, dose, frequency, duration_days, quantity, unit_price, status)
       VALUES (?, ?, ?, '500mg', 'BID', 3, 6, 100, 'prescribed')`,
      [visitB, drugRow.id, docB.id]
    );
    createdRxIds.push(rxA.insertId, rxB.insertId);

    // 4. Unassigned user fails closed on explicit facility request
    assert.equal((await request(baseUrl, 'GET', `/api/hospital-ops/referrals?facility_id=${facB}`, { token: docUnassigned.token })).status, 403);

    // 5. Referrals: Create in Facility A & B, verify facility_id persisted, block cross-facility list/create/update
    const refARes = await request(baseUrl, 'POST', '/api/hospital-ops/referrals', {
      token: docA.token,
      body: {
        visit_id: visitA,
        referral_scope: 'internal',
        from_department_id: deptA,
        to_department_id: deptA,
        urgency: 'urgent',
        reason: 'Internal specialist consult',
      },
    });
    assert.equal(refARes.status, 201);
    const refAId = refARes.json.data.id;
    createdTransferIds.push(refAId);
    assert.equal(Number(refARes.json.data.facility_id), facA, 'Referral must persist trusted facility_id');

    const refBRes = await request(baseUrl, 'POST', '/api/hospital-ops/referrals', {
      token: docB.token,
      body: {
        visit_id: visitB,
        referral_scope: 'external',
        receiving_facility: 'National Referral Hospital',
        urgency: 'emergency',
        reason: 'Neurosurgery transfer',
      },
    });
    assert.equal(refBRes.status, 201);
    const refBId = refBRes.json.data.id;
    createdTransferIds.push(refBId);
    assert.equal(Number(refBRes.json.data.facility_id), facB);

    // Facility A listing excludes Facility B and explicit facB query returns 403
    const listRefA = await request(baseUrl, 'GET', '/api/hospital-ops/referrals', { token: docA.token });
    assert.equal(listRefA.status, 200);
    assert.ok(listRefA.json.data.some((r) => r.id === refAId));
    assert.ok(!listRefA.json.data.some((r) => r.id === refBId), 'Facility A must not see Facility B referrals');
    assert.equal((await request(baseUrl, 'GET', `/api/hospital-ops/referrals?facility_id=${facB}`, { token: docA.token })).status, 403);

    // Cross-facility referral create & status update denied (403)
    assert.equal((await request(baseUrl, 'POST', '/api/hospital-ops/referrals', {
      token: docA.token,
      body: { visit_id: visitB, referral_scope: 'external', receiving_facility: 'Other', reason: 'Cross-fac' },
    })).status, 403);
    assert.equal((await request(baseUrl, 'PATCH', `/api/hospital-ops/referrals/${refBId}/status`, {
      token: docA.token,
      body: { status: 'approved' },
    })).status, 403);

    // Authorized status update works
    assert.equal((await request(baseUrl, 'PATCH', `/api/hospital-ops/referrals/${refAId}/status`, {
      token: docA.token,
      body: { status: 'approved', followup_notes: 'Reviewed' },
    })).status, 200);

    // 6. MAR: Same-facility succeeds, cross-facility list/record/prescription denied (403)
    const marARes = await request(baseUrl, 'POST', `/api/hospital-ops/visits/${visitA}/mar`, {
      token: nurseA.token,
      body: { drug_id: drugRow.id, prescription_id: rxA.insertId, dose_given: '500mg', route: 'oral', administration_status: 'administered' },
    });
    assert.equal(marARes.status, 201);
    createdMarIds.push(marARes.json.data.id);

    const listMarA = await request(baseUrl, 'GET', `/api/hospital-ops/visits/${visitA}/mar`, { token: nurseA.token });
    assert.equal(listMarA.status, 200);
    assert.equal(listMarA.json.data.length, 1);

    assert.equal((await request(baseUrl, 'GET', `/api/hospital-ops/visits/${visitB}/mar`, { token: nurseA.token })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/hospital-ops/visits/${visitB}/mar`, {
      token: nurseA.token,
      body: { drug_id: drugRow.id, dose_given: '500mg' },
    })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/hospital-ops/visits/${visitA}/mar`, {
      token: nurseA.token,
      body: { drug_id: drugRow.id, prescription_id: rxB.insertId, dose_given: '500mg' },
    })).status, 403, 'Cannot record MAR against another facility prescription');

    // 7. Nursing Assessments: Same-facility succeeds (including escalation_required), cross-facility denied (403)
    const naARes = await request(baseUrl, 'POST', `/api/hospital-ops/visits/${visitA}/nursing-assessments`, {
      token: nurseA.token,
      body: {
        assessment_type: 'escalation',
        findings: 'SpO2 dropped to 90%',
        escalation_required: true,
        escalated_to_doctor_id: docA.id,
      },
    });
    assert.equal(naARes.status, 201);
    createdAssessIds.push(naARes.json.data.id);
    assert.equal(Number(naARes.json.data.escalation_required), 1);

    const listNaA = await request(baseUrl, 'GET', `/api/hospital-ops/visits/${visitA}/nursing-assessments`, { token: nurseA.token });
    assert.equal(listNaA.status, 200);
    assert.equal(listNaA.json.data.length, 1);

    assert.equal((await request(baseUrl, 'GET', `/api/hospital-ops/visits/${visitB}/nursing-assessments`, { token: nurseA.token })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/hospital-ops/visits/${visitB}/nursing-assessments`, {
      token: nurseA.token,
      body: { findings: 'Cross-fac assessment' },
    })).status, 403);

    // 8. Multi-facility nurse retains legitimate access to both Facility A & Facility B
    const multiMarB = await request(baseUrl, 'GET', `/api/hospital-ops/visits/${visitB}/mar`, { token: nurseMulti.token });
    assert.equal(multiMarB.status, 200);
    const multiNaB = await request(baseUrl, 'GET', `/api/hospital-ops/visits/${visitB}/nursing-assessments`, { token: nurseMulti.token });
    assert.equal(multiNaB.status, 200);
    const multiRefList = await request(baseUrl, 'GET', '/api/hospital-ops/referrals', { token: nurseMulti.token });
    assert.equal(multiRefList.status, 200);
    assert.ok(multiRefList.json.data.some((r) => r.id === refAId));
    assert.ok(multiRefList.json.data.some((r) => r.id === refBId));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (createdUserIds.length) {
      await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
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
    if (createdUserIds.length) {
      await pool.execute(`DELETE FROM notifications WHERE recipient_user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
    }
    if (createdMarIds.length) {
      await pool.execute(`DELETE FROM medication_administrations WHERE id IN (${createdMarIds.map(() => '?').join(',')})`, createdMarIds);
    }
    if (createdTransferIds.length) {
      await pool.execute(`DELETE FROM transfers WHERE id IN (${createdTransferIds.map(() => '?').join(',')})`, createdTransferIds);
    }
    if (createdRxIds.length) {
      await pool.execute(`DELETE FROM prescriptions WHERE id IN (${createdRxIds.map(() => '?').join(',')})`, createdRxIds);
    }
    if (createdVisitIds.length) {
      await pool.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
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
