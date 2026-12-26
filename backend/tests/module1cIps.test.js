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
  const buf = Buffer.from(await res.arrayBuffer());
  const text = buf.toString('utf8');
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, json, text, buf };
}

test('MEDLINK Module 1C — International Patient Summary (IPS) Integration & Security (medlink_test)', async () => {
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
  const createdDiagRowIds = [];
  const createdRxIds = [];
  const createdTriageIds = [];
  const createdPortalAccountIds = [];

  try {
    // 1. Facilities
    const [f1] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`M1C1_${suffix}`, `M1C Facility 1 ${suffix}`]
    );
    const [f2] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`M1C2_${suffix}`, `M1C Facility 2 ${suffix}`]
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
      const email = `m1c_${tag}_${suffix}@medlink.test`;
      const [u] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, is_active, account_status, token_version)
         VALUES (?, ?, ?, 1, 'active', 1)`,
        [`M1C ${tag}`, email, hash]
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
      const token = makeToken(uid, email, roleName, jti);
      return { id: uid, email, token };
    }

    const doctor = await createUser('doctor', fac1Id, 'doc1');
    const nurse = await createUser('nurse', fac1Id, 'nurse1');
    const cashier = await createUser('cashier', fac1Id, 'cash1');
    const otherFacDoctor = await createUser('doctor', fac2Id, 'doc2');
    const patientUser = await createUser('patient', null, 'pat1');
    const otherPatientUser = await createUser('patient', null, 'pat2');

    // 3. Patients (patient1 intentionally has NULL allergies to verify missing-data disclosure)
    const [p1] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth, blood_group, allergies, chronic_diseases)
       VALUES (?, ?, 'F', '1992-04-15', 'O+', NULL, 'Asthma')`,
      [`P-M1C1-${suffix}`, `M1C Patient One ${suffix}`]
    );
    const [p2] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth, blood_group, allergies)
       VALUES (?, ?, 'M', '1988-09-20', 'A+', 'Penicillin')`,
      [`P-M1C2-${suffix}`, `M1C Patient Two ${suffix}`]
    );
    const pat1Id = p1.insertId;
    const pat2Id = p2.insertId;
    createdPatientIds.push(pat1Id, pat2Id);

    // Portal accounts
    const [pa1] = await pool.execute(
      `INSERT INTO patient_portal_accounts (patient_id, user_id, verification_method, is_active, verified_at)
       VALUES (?, ?, 'staff_kyc', 1, NOW())`,
      [pat1Id, patientUser.id]
    );
    const [pa2] = await pool.execute(
      `INSERT INTO patient_portal_accounts (patient_id, user_id, verification_method, is_active, verified_at)
       VALUES (?, ?, 'staff_kyc', 1, NOW())`,
      [pat2Id, otherPatientUser.id]
    );
    createdPortalAccountIds.push(pa1.insertId, pa2.insertId);

    // 4. Clinical records for patient1 in fac1
    const [v1] = await pool.execute(
      `INSERT INTO visits (visit_no, patient_id, facility_id, visit_type, status, created_by)
       VALUES (?, ?, ?, 'OPD', 'in_progress', ?)`,
      [`V-M1C-${suffix}`, pat1Id, fac1Id, doctor.id]
    );
    const visit1Id = v1.insertId;
    createdVisitIds.push(visit1Id);

    const [t1] = await pool.execute(
      `INSERT INTO triage (visit_id, nurse_id, bp_systolic, bp_diastolic, heart_rate, temperature, spo2, urgency_category)
       VALUES (?, ?, 118, 76, 72, 36.8, 99, 'routine')`,
      [visit1Id, nurse.id]
    );
    createdTriageIds.push(t1.insertId);

    const [c1] = await pool.execute(
      `INSERT INTO consultations (visit_id, doctor_id, medical_history, surgical_history, status, finalized_at)
       VALUES (?, ?, 'Childhood asthma', 'Appendectomy 2015', 'finalized', NOW())`,
      [visit1Id, doctor.id]
    );
    const consult1Id = c1.insertId;
    createdConsultationIds.push(consult1Id);

    const [[diagRow]] = await pool.execute(`SELECT id FROM diagnoses WHERE is_active = 1 LIMIT 1`);
    assert.ok(diagRow, 'Expected at least one active diagnosis in medlink_test');
    await pool.execute(
      `INSERT INTO consultation_diagnoses (consultation_id, diagnosis_id, is_primary, diagnosis_type, added_by)
       VALUES (?, ?, 1, 'final', ?)`,
      [consult1Id, diagRow.id, doctor.id]
    );

    const [[drugRow]] = await pool.execute(`SELECT id FROM drugs WHERE is_active = 1 LIMIT 1`);
    assert.ok(drugRow, 'Expected at least one active drug in medlink_test');
    const [rx1] = await pool.execute(
      `INSERT INTO prescriptions (visit_id, consultation_id, drug_id, prescribed_by, dose, frequency, duration_days, quantity, unit_price, status)
       VALUES (?, ?, ?, ?, '500mg', 'BID', 5, 10, 100, 'dispensed')`,
      [visit1Id, consult1Id, drugRow.id, doctor.id]
    );
    createdRxIds.push(rx1.insertId);

    // 5. RBAC & Facility scoping checks
    const cashierDenied = await request(baseUrl, 'GET', `/api/ips/patient/${pat1Id}`, { token: cashier.token });
    assert.equal(cashierDenied.status, 403, 'Cashier must not view IPS');

    const crossFacDenied = await request(baseUrl, 'GET', `/api/ips/patient/${pat1Id}`, { token: otherFacDoctor.token });
    assert.equal(crossFacDenied.status, 403, 'Doctor from another facility must be denied');

    // 6. Live IPS aggregation & missing-data disclosure
    const liveRes = await request(baseUrl, 'GET', `/api/ips/patient/${pat1Id}`, { token: doctor.token });
    assert.equal(liveRes.status, 200);
    const live = liveRes.json.data.live_summary;
    assert.equal(live.sections.allergies.availability, 'unavailable');
    assert.equal(live.sections.allergies.verification_status, 'not_recorded');
    assert.equal(live.sections.immunizations.availability, 'unavailable');
    assert.equal(live.sections.immunizations.verification_status, 'not_recorded');
    assert.ok(live.missing_sections.includes('allergies'));
    assert.ok(live.missing_sections.includes('immunizations'));
    assert.equal(live.sections.diagnoses.items[0].verification_status, 'verified');
    assert.equal(live.sections.medications.items[0].verification_status, 'verified');

    // 7. Generate Draft v1 -> Portal must NOT expose draft
    const draft1Res = await request(baseUrl, 'POST', `/api/ips/patient/${pat1Id}/generate`, {
      token: doctor.token,
      body: { amendment_reason: 'Initial IPS preparation' },
    });
    assert.equal(draft1Res.status, 201);
    const v1Id = draft1Res.json.data.id;
    assert.equal(draft1Res.json.data.version_no, 1);
    assert.equal(draft1Res.json.data.status, 'draft');

    const portalBeforeApproval = await request(baseUrl, 'GET', '/api/portal/ips', { token: patientUser.token });
    assert.equal(portalBeforeApproval.status, 200, `Unexpected status: ${JSON.stringify(portalBeforeApproval.json)}`);
    assert.equal(portalBeforeApproval.json.data.available, false, 'Portal must not expose unapproved draft IPS');

    // Nurse (ips.view only) cannot approve
    const nurseApproveDenied = await request(baseUrl, 'POST', `/api/ips/${v1Id}/approve`, { token: nurse.token });
    assert.equal(nurseApproveDenied.status, 403);

    // 8. Doctor approves Draft v1 -> Portal now exposes v1
    const approve1Res = await request(baseUrl, 'POST', `/api/ips/${v1Id}/approve`, {
      token: doctor.token,
      body: { approval_notes: 'Clinically reviewed v1' },
    });
    assert.equal(approve1Res.status, 200);
    assert.equal(approve1Res.json.data.status, 'approved');

    const portalAfterApproval = await request(baseUrl, 'GET', '/api/portal/ips', { token: patientUser.token });
    assert.equal(portalAfterApproval.status, 200);
    assert.equal(portalAfterApproval.json.data.available, true);
    assert.equal(portalAfterApproval.json.data.ips.version_no, 1);
    assert.equal(portalAfterApproval.json.data.ips.needs_re_review, false);

    // Cross-patient portal denial
    const crossPortalDenied = await request(baseUrl, 'GET', `/api/portal/ips?patient_id=${pat1Id}`, { token: otherPatientUser.token });
    assert.equal(crossPortalDenied.status, 403);

    // 9. Source clinical record changes -> approved v1 flagged needs_re_review without overwriting v1
    await pool.execute(`UPDATE patients SET allergies = 'Sulfa drugs' WHERE id = ?`, [pat1Id]);

    const afterChangeRes = await request(baseUrl, 'GET', `/api/ips/patient/${pat1Id}`, { token: doctor.token });
    assert.equal(afterChangeRes.status, 200);
    assert.equal(afterChangeRes.json.data.latest_approved.version_no, 1);
    assert.equal(afterChangeRes.json.data.latest_approved.needs_re_review, true);
    assert.equal(afterChangeRes.json.data.latest_approved.effective_status, 'needs_re_review');
    assert.equal(
      afterChangeRes.json.data.latest_approved.summary.sections.allergies.availability,
      'unavailable',
      'Previously approved v1 snapshot must remain preserved'
    );

    // 10. Generate v2 & approve -> supersedes v1, version history preserved
    const draft2Res = await request(baseUrl, 'POST', `/api/ips/patient/${pat1Id}/generate`, {
      token: doctor.token,
      body: { amendment_reason: 'Allergy updated' },
    });
    assert.equal(draft2Res.status, 201);
    assert.equal(draft2Res.json.data.version_no, 2);

    const approve2Res = await request(baseUrl, 'POST', `/api/ips/${draft2Res.json.data.id}/approve`, {
      token: doctor.token,
      body: { approval_notes: 'Reviewed updated allergies' },
    });
    assert.equal(approve2Res.status, 200);

    const historyRes = await request(baseUrl, 'GET', `/api/ips/patient/${pat1Id}`, { token: doctor.token });
    assert.equal(historyRes.status, 200);
    assert.equal(historyRes.json.data.versions.length, 2);
    const v1Hist = historyRes.json.data.versions.find((v) => v.version_no === 1);
    const v2Hist = historyRes.json.data.versions.find((v) => v.version_no === 2);
    assert.equal(v1Hist.status, 'superseded');
    assert.equal(v2Hist.status, 'approved');
    assert.equal(v2Hist.needs_re_review, false);

    // 11. PDF export (staff + portal)
    const pdfRes = await request(baseUrl, 'GET', `/api/ips/${v2Hist.id}/pdf`, { token: doctor.token });
    assert.equal(pdfRes.status, 200);
    assert.ok(pdfRes.buf.subarray(0, 5).toString('ascii') === '%PDF-');

    const portalPdfRes = await request(baseUrl, 'GET', '/api/portal/ips/pdf', { token: patientUser.token });
    assert.equal(portalPdfRes.status, 200);
    assert.ok(portalPdfRes.buf.subarray(0, 5).toString('ascii') === '%PDF-');

    // 12. Audit logs recorded for view, create, update, export
    const [audits] = await pool.execute(
      `SELECT action FROM audit_logs WHERE table_name = 'patient_ips_versions' AND user_id IN (?, ?)`,
      [doctor.id, patientUser.id]
    );
    const actions = new Set(audits.map((a) => a.action));
    assert.ok(actions.has('view'));
    assert.ok(actions.has('create'));
    assert.ok(actions.has('update'));
    assert.ok(actions.has('export'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (createdUserIds.length) {
      await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
    }
    if (createdPatientIds.length) {
      await pool.execute(`DELETE FROM patient_ips_versions WHERE patient_id IN (${createdPatientIds.map(() => '?').join(',')})`, createdPatientIds);
    }
    if (createdPortalAccountIds.length) {
      await pool.execute(`DELETE FROM patient_portal_accounts WHERE id IN (${createdPortalAccountIds.map(() => '?').join(',')})`, createdPortalAccountIds);
    }
    if (createdRxIds.length) {
      await pool.execute(`DELETE FROM prescriptions WHERE id IN (${createdRxIds.map(() => '?').join(',')})`, createdRxIds);
    }
    if (createdConsultationIds.length) {
      await pool.execute(`DELETE FROM consultation_diagnoses WHERE consultation_id IN (${createdConsultationIds.map(() => '?').join(',')})`, createdConsultationIds);
      await pool.execute(`DELETE FROM consultations WHERE id IN (${createdConsultationIds.map(() => '?').join(',')})`, createdConsultationIds);
    }
    if (createdTriageIds.length) {
      await pool.execute(`DELETE FROM triage WHERE id IN (${createdTriageIds.map(() => '?').join(',')})`, createdTriageIds);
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
    if (createdFacilityIds.length) {
      await pool.execute(`DELETE FROM facilities WHERE id IN (${createdFacilityIds.map(() => '?').join(',')})`, createdFacilityIds);
    }
  }
});
