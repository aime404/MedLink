const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const app = require('../src/app');
const env = require('../src/config/env');
const { pool, withTransaction } = require('../src/config/db');
const { evaluateRepeatedDiagnosisAlertTx } = require('../src/services/repeatedDiagnosisAlerts.service');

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

test('MEDLINK Module 1D — Repeated-Diagnosis Clinical Alerts & Security (medlink_test)', async () => {
  const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
  assert.equal(dbRow.db, 'medlink_test', 'Tests MUST run exclusively against medlink_test');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const suffix = Date.now();
  const hash = bcrypt.hashSync('Password123!', 4);

  const createdFacilityIds = [];
  const createdUserIds = [];
  const createdPatientIds = [];
  const createdVisitIds = [];
  const createdConsultationIds = [];
  const createdDiagIds = [];

  try {
    // 1. Facilities
    const [f1] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`M1D1_${suffix}`, `M1D Facility 1 ${suffix}`]
    );
    const [f2] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`M1D2_${suffix}`, `M1D Facility 2 ${suffix}`]
    );
    const fac1Id = f1.insertId;
    const fac2Id = f2.insertId;
    createdFacilityIds.push(fac1Id, fac2Id);

    // 2. Roles & Users
    const [roleRows] = await pool.execute(
      `SELECT id, name FROM roles WHERE name IN ('doctor', 'nurse', 'cashier', 'patient')`
    );
    const roleMap = Object.fromEntries(roleRows.map((r) => [r.name, r.id]));

    async function createUser(roleName, facId, tag) {
      const email = `m1d_${tag}_${suffix}@medlink.test`;
      const [u] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, is_active, account_status, token_version)
         VALUES (?, ?, ?, 1, 'active', 1)`,
        [`M1D ${tag}`, email, hash]
      );
      const uid = u.insertId;
      createdUserIds.push(uid);
      if (roleName) {
        await pool.execute(
          `INSERT INTO user_roles (user_id, role_id, facility_id, scope_type, is_active) VALUES (?, ?, ?, ?, 1)`,
          [uid, roleMap[roleName], facId, facId ? 'facility' : 'org_wide']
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

    const doctor = await createUser('doctor', fac1Id, 'doc1');
    const nurse = await createUser('nurse', fac1Id, 'nurse1');
    const cashier = await createUser('cashier', fac1Id, 'cash1');
    const otherFacDoc = await createUser('doctor', fac2Id, 'doc2');
    const patientUser = await createUser('patient', null, 'patuser');

    // 3. Two dedicated diagnoses with distinct ICD-11 codes & two patients
    const [dA] = await pool.execute(
      `INSERT INTO diagnoses (name, category, icd11_code, is_active) VALUES (?, 'Respiratory', ?, 1)`,
      [`M1D Acute Bronchitis ${suffix}`, `CA20-${String(suffix).slice(-4)}`]
    );
    const [dB] = await pool.execute(
      `INSERT INTO diagnoses (name, category, icd11_code, is_active) VALUES (?, 'Infectious', ?, 1)`,
      [`M1D Malaria ${suffix}`, `1F40-${String(suffix).slice(-4)}`]
    );
    const diagAId = dA.insertId;
    const diagBId = dB.insertId;
    createdDiagIds.push(diagAId, diagBId);

    const [p1] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth) VALUES (?, ?, 'F', '1990-01-01')`,
      [`P-M1D1-${suffix}`, `M1D Patient 1 ${suffix}`]
    );
    const [p2] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth) VALUES (?, ?, 'M', '1988-05-05')`,
      [`P-M1D2-${suffix}`, `M1D Patient 2 ${suffix}`]
    );
    const pat1Id = p1.insertId;
    const pat2Id = p2.insertId;
    createdPatientIds.push(pat1Id, pat2Id);

    async function addVisitWithConsultAndDiag(patientId, facId, diagId, { visitStatus = 'completed', consultStatus = 'finalized', tag = '' } = {}) {
      const [v] = await pool.execute(
        `INSERT INTO visits (visit_no, patient_id, facility_id, visit_type, status, payment_gate_enforced, created_by)
         VALUES (?, ?, ?, 'OPD', ?, 0, ?)`,
        [`V1D-${tag}-${String(suffix).slice(-6)}`, patientId, facId, visitStatus, doctor.id]
      );
      const vid = v.insertId;
      createdVisitIds.push(vid);

      const [c] = await pool.execute(
        `INSERT INTO consultations (visit_id, doctor_id, status) VALUES (?, ?, ?)`,
        [vid, doctor.id, consultStatus]
      );
      const cid = c.insertId;
      createdConsultationIds.push(cid);

      return withTransaction(async (conn) => {
        await conn.execute(
          `INSERT INTO consultation_diagnoses (consultation_id, diagnosis_id, is_primary, diagnosis_type, added_by)
           VALUES (?, ?, 1, 'final', ?)`,
          [cid, diagId, doctor.id]
        );
        const alertRes = await evaluateRepeatedDiagnosisAlertTx({
          conn,
          patientId,
          facilityId: facId,
          consultationId: cid,
          visitId: vid,
          diagnosisId: diagId,
          actorId: doctor.id,
        });
        return { visitId: vid, consultationId: cid, alertRes };
      });
    }

    // 4. Occurrences 1, 2, 3 + cancelled visit + different diagnosis B -> NO alert
    const r1 = await addVisitWithConsultAndDiag(pat1Id, fac1Id, diagAId, { tag: '1' });
    const r2 = await addVisitWithConsultAndDiag(pat1Id, fac1Id, diagAId, { tag: '2', consultStatus: 'amended' });
    const rCancelled = await addVisitWithConsultAndDiag(pat1Id, fac1Id, diagAId, { tag: 'canc', visitStatus: 'cancelled' });
    const rOtherDiag = await addVisitWithConsultAndDiag(pat1Id, fac1Id, diagBId, { tag: 'b1' });
    const r3 = await addVisitWithConsultAndDiag(pat1Id, fac1Id, diagAId, { tag: '3' });

    assert.equal(r1.alertRes, null);
    assert.equal(r2.alertRes, null);
    assert.equal(rCancelled.alertRes, null);
    assert.equal(rOtherDiag.alertRes, null);
    assert.equal(r3.alertRes, null);

    const [alertsBefore4] = await pool.execute(
      `SELECT id FROM clinical_repeated_diagnosis_alerts WHERE patient_id = ?`,
      [pat1Id]
    );
    assert.equal(alertsBefore4.length, 0, 'Occurrences 1-3 + cancelled + diagB must not trigger an alert');

    // 5. 4th qualifying occurrence -> alert generated
    const r4 = await addVisitWithConsultAndDiag(pat1Id, fac1Id, diagAId, { visitStatus: 'in_progress', consultStatus: 'draft', tag: '4' });
    assert.ok(r4.alertRes);
    assert.equal(r4.alertRes.newly_created, true);
    assert.equal(r4.alertRes.occurrence_count, 4);

    // 6. 5th qualifying occurrence -> updates count to 5, NO duplicate alert
    const r5 = await addVisitWithConsultAndDiag(pat1Id, fac1Id, diagAId, { visitStatus: 'in_progress', consultStatus: 'draft', tag: '5' });
    assert.ok(r5.alertRes);
    assert.equal(r5.alertRes.newly_created, false);
    assert.equal(r5.alertRes.occurrence_count, 5);

    const [alertsAfter5] = await pool.execute(
      `SELECT * FROM clinical_repeated_diagnosis_alerts WHERE patient_id = ?`,
      [pat1Id]
    );
    assert.equal(alertsAfter5.length, 1, 'Must have exactly 1 alert row (no duplicate on 5th occurrence)');
    assert.equal(alertsAfter5[0].occurrence_count, 5);

    // 7. Concurrent 4th-occurrence submissions for pat2 -> exactly 1 alert, zero duplicates
    await addVisitWithConsultAndDiag(pat2Id, fac1Id, diagAId, { tag: 'p2-1' });
    await addVisitWithConsultAndDiag(pat2Id, fac1Id, diagAId, { tag: 'p2-2' });
    await addVisitWithConsultAndDiag(pat2Id, fac1Id, diagAId, { tag: 'p2-3' });

    await Promise.all([
      addVisitWithConsultAndDiag(pat2Id, fac1Id, diagAId, { tag: 'p2-4a' }),
      addVisitWithConsultAndDiag(pat2Id, fac1Id, diagAId, { tag: 'p2-4b' }),
    ]);
    const [pat2Alerts] = await pool.execute(
      `SELECT * FROM clinical_repeated_diagnosis_alerts WHERE patient_id = ?`,
      [pat2Id]
    );
    assert.equal(pat2Alerts.length, 1, 'Concurrent submissions must never create duplicate alerts');
    assert.equal(pat2Alerts[0].occurrence_count, 5);

    // 8. Security & RBAC checks
    const alertId = alertsAfter5[0].id;
    assert.equal((await request(baseUrl, 'GET', `/api/clinical-alerts/consultation/${r5.consultationId}`, { token: cashier.token })).status, 403);
    assert.equal((await request(baseUrl, 'GET', `/api/clinical-alerts/consultation/${r5.consultationId}`, { token: patientUser.token })).status, 403);
    assert.equal((await request(baseUrl, 'GET', `/api/clinical-alerts/consultation/${r5.consultationId}`, { token: otherFacDoc.token })).status, 403);

    // Nurse can view but cannot acknowledge
    const nurseView = await request(baseUrl, 'GET', `/api/clinical-alerts/consultation/${r5.consultationId}`, { token: nurse.token });
    assert.equal(nurseView.status, 200);
    assert.equal(nurseView.json.data.length, 1);
    assert.equal(nurseView.json.data[0].previous_records.length, 5);

    const nurseAckDenied = await request(baseUrl, 'POST', `/api/clinical-alerts/${alertId}/acknowledge`, {
      token: nurse.token,
      body: { acknowledgement_notes: 'Nurse note' },
    });
    assert.equal(nurseAckDenied.status, 403);

    // 9. Doctor acknowledges alert with assessment & follow-up plan + audit log
    const ackRes = await request(baseUrl, 'POST', `/api/clinical-alerts/${alertId}/acknowledge`, {
      token: doctor.token,
      body: {
        acknowledgement_notes: 'Recurrent bronchitis reviewed across 5 visits.',
        follow_up_plan: 'Order spirometry and pulmonology consult.',
      },
    });
    assert.equal(ackRes.status, 200);
    assert.equal(ackRes.json.data.status, 'acknowledged');

    const [audits] = await pool.execute(
      `SELECT action FROM audit_logs WHERE table_name = 'clinical_repeated_diagnosis_alerts' AND record_id = ?`,
      [alertId]
    );
    const actions = new Set(audits.map((a) => a.action));
    assert.ok(actions.has('create'));
    assert.ok(actions.has('update'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (createdUserIds.length) {
      await pool.execute(`DELETE FROM notifications WHERE recipient_user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
      await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
    }
    if (createdPatientIds.length) {
      await pool.execute(`DELETE FROM clinical_repeated_diagnosis_alerts WHERE patient_id IN (${createdPatientIds.map(() => '?').join(',')})`, createdPatientIds);
    }
    if (createdConsultationIds.length) {
      await pool.execute(`DELETE FROM consultation_diagnoses WHERE consultation_id IN (${createdConsultationIds.map(() => '?').join(',')})`, createdConsultationIds);
      await pool.execute(`DELETE FROM consultations WHERE id IN (${createdConsultationIds.map(() => '?').join(',')})`, createdConsultationIds);
    }
    if (createdVisitIds.length) {
      await pool.execute(`DELETE FROM visits WHERE id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
    }
    if (createdPatientIds.length) {
      await pool.execute(`DELETE FROM patients WHERE id IN (${createdPatientIds.map(() => '?').join(',')})`, createdPatientIds);
    }
    if (createdDiagIds.length) {
      await pool.execute(`DELETE FROM diagnoses WHERE id IN (${createdDiagIds.map(() => '?').join(',')})`, createdDiagIds);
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
