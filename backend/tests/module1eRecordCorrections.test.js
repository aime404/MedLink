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

test('MEDLINK Module 1E — Clinical Record Correction & Deletion Approval (medlink_test)', async () => {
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
  const createdQueueIds = [];
  const createdConsultationIds = [];
  const createdDocIds = [];
  const createdPortalAccountIds = [];

  try {
    // 1. Facilities & Departments
    const [f1] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`M1E1_${suffix}`, `M1E Facility 1 ${suffix}`]
    );
    const [f2] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`M1E2_${suffix}`, `M1E Facility 2 ${suffix}`]
    );
    const fac1Id = f1.insertId;
    const fac2Id = f2.insertId;
    createdFacilityIds.push(fac1Id, fac2Id);

    const [d1] = await pool.execute(
      `INSERT INTO departments (name, is_active, facility_id) VALUES (?, 1, ?)`,
      [`M1E Dept A ${suffix}`, fac1Id]
    );
    const [d2] = await pool.execute(
      `INSERT INTO departments (name, is_active, facility_id) VALUES (?, 1, ?)`,
      [`M1E Dept B ${suffix}`, fac1Id]
    );
    const dept1Id = d1.insertId;
    const dept2Id = d2.insertId;
    createdDeptIds.push(dept1Id, dept2Id);

    // 2. Roles & Users
    const [roleRows] = await pool.execute(
      `SELECT id, name FROM roles WHERE name IN ('doctor', 'clinical_director', 'records_officer', 'cashier', 'patient')`
    );
    const roleMap = Object.fromEntries(roleRows.map((r) => [r.name, r.id]));

    async function createUser(roleName, facId, tag, { deptId = null } = {}) {
      const email = `m1e_${tag}_${suffix}@medlink.test`;
      const [u] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, is_active, account_status, token_version)
         VALUES (?, ?, ?, 1, 'active', 1)`,
        [`M1E ${tag}`, email, hash]
      );
      const uid = u.insertId;
      createdUserIds.push(uid);
      if (roleName) {
        const scopeType = deptId ? 'department' : (facId ? 'facility' : 'org_wide');
        await pool.execute(
          `INSERT INTO user_roles (user_id, role_id, facility_id, department_id, scope_type, is_active) VALUES (?, ?, ?, ?, ?, 1)`,
          [uid, roleMap[roleName], facId, deptId, scopeType]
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
    const director = await createUser('clinical_director', fac1Id, 'dir1');
    const recordsOfficer = await createUser('records_officer', fac1Id, 'rec1');
    const dept2Director = await createUser('clinical_director', fac1Id, 'dir_d2', { deptId: dept2Id });
    const otherFacDirector = await createUser('clinical_director', fac2Id, 'dir_f2');
    const cashier = await createUser('cashier', fac1Id, 'cash1');
    const patientUser = await createUser('patient', null, 'pat1');

    // 3. Patients (pat1 active with visit/consult/doc/IPS, dupPat duplicate without financial tx)
    const [p1] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth, allergies, registered_facility_id)
       VALUES (?, ?, 'F', '1991-02-10', 'None known', ?)`,
      [`P-M1E1-${suffix}`, `M1E Primary ${suffix}`, fac1Id]
    );
    const [pDup] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth, registered_facility_id)
       VALUES (?, ?, 'F', '1991-02-10', ?)`,
      [`P-M1ED-${suffix}`, `M1E Duplicate ${suffix}`, fac1Id]
    );
    const pat1Id = p1.insertId;
    const dupPatId = pDup.insertId;
    createdPatientIds.push(pat1Id, dupPatId);

    const [pa1] = await pool.execute(
      `INSERT INTO patient_portal_accounts (patient_id, user_id, verification_method, is_active, verified_at)
       VALUES (?, ?, 'staff_kyc', 1, NOW())`,
      [pat1Id, patientUser.id]
    );
    createdPortalAccountIds.push(pa1.insertId);

    const [v1] = await pool.execute(
      `INSERT INTO visits (visit_no, patient_id, facility_id, visit_type, status, payment_gate_enforced, created_by)
       VALUES (?, ?, ?, 'OPD', 'in_progress', 0, ?)`,
      [`V1E-${String(suffix).slice(-6)}`, pat1Id, fac1Id, doctor.id]
    );
    const visit1Id = v1.insertId;
    createdVisitIds.push(visit1Id);

    const [vq1] = await pool.execute(
      `INSERT INTO visit_queues (visit_id, patient_id, department_id, queue_number, queue_status) VALUES (?, ?, ?, 'Q-1E', 'in_consultation')`,
      [visit1Id, pat1Id, dept1Id]
    );
    createdQueueIds.push(vq1.insertId);

    const [c1] = await pool.execute(
      `INSERT INTO consultations (visit_id, doctor_id, assessment, status, finalized_at)
       VALUES (?, ?, 'Initial viral syndrome', 'finalized', NOW())`,
      [visit1Id, doctor.id]
    );
    const consult1Id = c1.insertId;
    createdConsultationIds.push(consult1Id);

    const [docRes] = await pool.execute(
      `INSERT INTO patient_documents (patient_id, visit_id, doc_type, title, file_path, original_filename, mime_type, file_size_bytes, sha256_hash, uploaded_by, facility_id, confidentiality_level)
       VALUES (?, ?, 'clinical_attachment', 'Sealed Psych Note', 'dummy/sealed.pdf', 'sealed.pdf', 'application/pdf', 120, ?, ?, ?, 'sealed')`,
      [pat1Id, visit1Id, crypto.createHash('sha256').update('sealed').digest('hex'), doctor.id, fac1Id]
    );
    const sealedDocId = docRes.insertId;
    createdDocIds.push(sealedDocId);

    // 4. Create & approve an IPS v1 first so we can verify IPS re-review integration
    const ipsDraft = await request(baseUrl, 'POST', `/api/ips/patient/${pat1Id}/generate`, { token: doctor.token });
    assert.equal(ipsDraft.status, 201);
    const ipsApprove = await request(baseUrl, 'POST', `/api/ips/${ipsDraft.json.data.id}/approve`, { token: doctor.token });
    assert.equal(ipsApprove.status, 200);

    // 5. Unauthorized / Protected-record checks
    assert.equal((await request(baseUrl, 'POST', '/api/record-corrections', {
      token: cashier.token,
      body: { record_type: 'patient_profile', record_id: pat1Id, proposed_changes: { allergies: 'Latex' }, reason: 'Unauthorized' },
    })).status, 403);

    assert.equal((await request(baseUrl, 'POST', '/api/record-corrections', {
      token: doctor.token,
      body: { record_type: 'patient_profile', record_id: pat1Id, action_type: 'soft_delete', reason: 'Try deleting patient with active visit' },
    })).status, 409, 'Protected patient with active visit cannot be soft-deleted');

    assert.equal((await request(baseUrl, 'POST', '/api/record-corrections', {
      token: doctor.token,
      body: { record_type: 'consultation', record_id: consult1Id, action_type: 'soft_delete', reason: 'Try deleting consultation' },
    })).status, 409, 'Consultation records cannot be soft-deleted');

    // 6. Patient profile correction request -> self-approval blocked -> cross-facility blocked -> concurrent approval prevented -> IPS re-review triggered
    const req1 = await request(baseUrl, 'POST', '/api/record-corrections', {
      token: doctor.token,
      body: {
        record_type: 'patient_profile',
        record_id: pat1Id,
        action_type: 'amend',
        proposed_changes: { allergies: 'Penicillin' },
        reason: 'Confirmed drug allergy after chart review',
      },
    });
    assert.equal(req1.status, 201);
    const req1Id = req1.json.data.id;

    // Self-approval blocked (if requester happens to have approve perm, or test with recordsOfficer)
    const roReq = await request(baseUrl, 'POST', '/api/record-corrections', {
      token: recordsOfficer.token,
      body: {
        record_type: 'patient_profile',
        record_id: pat1Id,
        action_type: 'amend',
        proposed_changes: { phone: '0788000111' },
        reason: 'Updated contact number',
      },
    });
    assert.equal(roReq.status, 201);
    assert.equal((await request(baseUrl, 'POST', `/api/record-corrections/${roReq.json.data.id}/approve`, { token: recordsOfficer.token })).status, 403);

    // Cross-facility denial
    assert.equal((await request(baseUrl, 'POST', `/api/record-corrections/${req1Id}/approve`, { token: otherFacDirector.token })).status, 403);

    // Concurrent approval race on req1Id -> 1 succeeds (200), 1 rejected (409 ALREADY_DECIDED)
    const [appA, appB] = await Promise.all([
      request(baseUrl, 'POST', `/api/record-corrections/${req1Id}/approve`, { token: director.token, body: { review_notes: 'Approved A' } }),
      request(baseUrl, 'POST', `/api/record-corrections/${req1Id}/approve`, { token: recordsOfficer.token, body: { review_notes: 'Approved B' } }),
    ]);
    const statuses = [appA.status, appB.status].sort();
    assert.deepEqual(statuses, [200, 409]);

    // Verify patient allergies updated & IPS flagged needs_re_review
    const [[updatedPat]] = await pool.execute(`SELECT allergies FROM patients WHERE id = ?`, [pat1Id]);
    assert.equal(updatedPat.allergies, 'Penicillin');

    const portalIps = await request(baseUrl, 'GET', '/api/portal/ips', { token: patientUser.token });
    assert.equal(portalIps.status, 200);
    assert.equal(portalIps.json.data.ips.needs_re_review, true, 'Approved patient amendment must flag IPS for re-review');

    // Stale source-record revalidation check: roReq was created BEFORE req1 amended pat1!
    const staleApprove = await request(baseUrl, 'POST', `/api/record-corrections/${roReq.json.data.id}/approve`, {
      token: director.token,
      body: { review_notes: 'Approve stale' },
    });
    assert.equal(staleApprove.status, 409, 'Stale correction request must be rejected with SOURCE_RECORD_CHANGED');

    // Rejection requires mandatory reason
    assert.equal((await request(baseUrl, 'POST', `/api/record-corrections/${roReq.json.data.id}/reject`, {
      token: director.token,
      body: { review_notes: '' },
    })).status, 400);
    assert.equal((await request(baseUrl, 'POST', `/api/record-corrections/${roReq.json.data.id}/reject`, {
      token: director.token,
      body: { review_notes: 'Superseded by newer chart update' },
    })).status, 200);

    // 7. Consultation amendment + department scope check
    const cReq = await request(baseUrl, 'POST', '/api/record-corrections', {
      token: doctor.token,
      body: {
        record_type: 'consultation',
        record_id: consult1Id,
        action_type: 'amend',
        proposed_changes: { assessment: 'Bacterial bronchitis (amended)' },
        reason: 'Lab culture confirmed bacterial etiology',
      },
    });
    assert.equal(cReq.status, 201);
    const cReqId = cReq.json.data.id;

    // Department 2 director cannot approve Department 1 consultation correction
    assert.equal((await request(baseUrl, 'POST', `/api/record-corrections/${cReqId}/approve`, { token: dept2Director.token })).status, 403);

    // Facility-wide director approves consultation amendment -> consultation_amendments row created
    assert.equal((await request(baseUrl, 'POST', `/api/record-corrections/${cReqId}/approve`, { token: director.token })).status, 200);
    const [[cAmend]] = await pool.execute(`SELECT * FROM consultation_amendments WHERE consultation_id = ?`, [consult1Id]);
    assert.ok(cAmend, 'Original consultation snapshot preserved in consultation_amendments');

    // 8. Sealed document archival: records_officer lacks records.sealed.override (403), clinical_director has it (200)
    const docReq = await request(baseUrl, 'POST', '/api/record-corrections', {
      token: doctor.token,
      body: {
        record_type: 'patient_document',
        record_id: sealedDocId,
        action_type: 'soft_delete',
        reason: 'Uploaded to wrong visit',
      },
    });
    assert.equal(docReq.status, 201);
    assert.equal((await request(baseUrl, 'POST', `/api/record-corrections/${docReq.json.data.id}/approve`, { token: recordsOfficer.token })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/record-corrections/${docReq.json.data.id}/approve`, { token: director.token })).status, 200);
    const [[archDoc]] = await pool.execute(`SELECT is_archived FROM patient_documents WHERE id = ?`, [sealedDocId]);
    assert.equal(Number(archDoc.is_archived), 1);

    // 9. Duplicate patient merge
    const mergeReq = await request(baseUrl, 'POST', '/api/record-corrections', {
      token: recordsOfficer.token,
      body: {
        record_type: 'duplicate_patient',
        record_id: dupPatId,
        action_type: 'merge_duplicate',
        proposed_changes: { merged_into_patient_id: pat1Id },
        reason: 'Confirmed duplicate registration',
      },
    });
    assert.equal(mergeReq.status, 201);
    assert.equal((await request(baseUrl, 'POST', `/api/record-corrections/${mergeReq.json.data.id}/approve`, { token: director.token })).status, 200);
    const [[mergedDup]] = await pool.execute(`SELECT is_archived, merged_into_patient_id FROM patients WHERE id = ?`, [dupPatId]);
    assert.equal(Number(mergedDup.is_archived), 1);
    assert.equal(Number(mergedDup.merged_into_patient_id), pat1Id);

    // 10. Audit verification
    const [audits] = await pool.execute(
      `SELECT action FROM audit_logs WHERE table_name = 'clinical_record_correction_requests' AND user_id IN (?, ?, ?)`,
      [doctor.id, recordsOfficer.id, director.id]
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
      await pool.execute(`DELETE FROM clinical_record_correction_requests WHERE patient_id IN (${createdPatientIds.map(() => '?').join(',')})`, createdPatientIds);
      await pool.execute(`DELETE FROM patient_ips_versions WHERE patient_id IN (${createdPatientIds.map(() => '?').join(',')})`, createdPatientIds);
    }
    if (createdPortalAccountIds.length) {
      await pool.execute(`DELETE FROM patient_portal_accounts WHERE id IN (${createdPortalAccountIds.map(() => '?').join(',')})`, createdPortalAccountIds);
    }
    if (createdDocIds.length) {
      await pool.execute(`DELETE FROM patient_documents WHERE id IN (${createdDocIds.map(() => '?').join(',')})`, createdDocIds);
    }
    if (createdConsultationIds.length) {
      await pool.execute(`DELETE FROM consultation_amendments WHERE consultation_id IN (${createdConsultationIds.map(() => '?').join(',')})`, createdConsultationIds);
      await pool.execute(`DELETE FROM consultations WHERE id IN (${createdConsultationIds.map(() => '?').join(',')})`, createdConsultationIds);
    }
    if (createdQueueIds.length) {
      await pool.execute(`DELETE FROM visit_queues WHERE id IN (${createdQueueIds.map(() => '?').join(',')})`, createdQueueIds);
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
