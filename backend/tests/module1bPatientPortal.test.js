const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const app = require('../src/app');
const env = require('../src/config/env');
const { pool } = require('../src/config/db');
const { STORAGE_ROOT } = require('../src/services/patientDocuments.service');

const VALID_PDF = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n', 'utf8');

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

test('MEDLINK Module 1B — Patient-Facing Portal Integration & Security (medlink_test)', async () => {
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
  const createdServiceIds = [];
  let schedId = null;
  let deptA = null;
  const createdOrderIds = [];
  const createdReportIds = [];
  const createdApptIds = [];
  const createdPortalAccountIds = [];

  try {
    const [fA] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`[TEMP M1B] Fac A ${suffix}`, `F1BA${String(suffix).slice(-5)}`]
    );
    const facA = fA.insertId;
    createdFacilityIds.push(facA);

    const [roleRows] = await pool.execute(`SELECT id, name FROM roles WHERE name IN ('receptionist', 'doctor', 'patient')`);
    const rolesByName = Object.fromEntries(roleRows.map((r) => [r.name, r.id]));

    async function makeUser(prefix, roleName, facId = null) {
      const email = `${prefix}_${suffix}@medlink.test`;
      const [u] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, is_active, account_status, token_version) VALUES (?, ?, ?, 1, 'active', 1)`,
        [`[TEMP M1B] ${prefix}`, email, hash]
      );
      const userId = u.insertId;
      createdUserIds.push(userId);
      if (roleName) {
        await pool.execute(
          `INSERT INTO user_roles (user_id, role_id, facility_id, scope_type, is_active) VALUES (?, ?, ?, ?, 1)`,
          [userId, rolesByName[roleName], facId, facId ? 'facility' : 'own']
        );
      }
      const jti = crypto.randomUUID();
      await pool.execute(
        `INSERT INTO user_sessions (jti, user_id, last_activity_at, idle_expires_at, absolute_expires_at, status)
         VALUES (?, ?, NOW(), DATE_ADD(NOW(), INTERVAL 2 HOUR), DATE_ADD(NOW(), INTERVAL 8 HOUR), 'active')`,
        [jti, userId]
      );
      return { id: userId, email, token: makeToken(userId, email, roleName || 'patient', jti) };
    }

    const recep = await makeUser('m1b_rec', 'receptionist', facA);
    const doc = await makeUser('m1b_doc', 'doctor', facA);
    const pat1User = await makeUser('m1b_pat1', null, null);
    const pat2User = await makeUser('m1b_pat2', null, null);

    const [dA] = await pool.execute(`INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`, [`[TEMP M1B] Dept ${suffix}`, facA]);
    deptA = dA.insertId;
    const [ssRes] = await pool.execute(
      `INSERT INTO staff_schedules (user_id, department_id, day_of_week, shift_name, start_time, end_time, is_active, created_by)
       VALUES (?, ?, 'WED', 'OPD', '08:00:00', '17:00:00', 1, ?)`,
      [doc.id, deptA, recep.id]
    );
    schedId = ssRes.insertId;

    // Seed 3 patients: Pat1 (adult), Child1 (dependent of Pat1), Pat2 (unrelated)
    const [p1] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth) VALUES (?, 'Parent Patient', 'F', '1990-01-01')`,
      [`P1B1-${String(suffix).slice(-5)}`]
    );
    const [pc] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth) VALUES (?, 'Child Dependent', 'M', '2020-05-01')`,
      [`P1BC-${String(suffix).slice(-5)}`]
    );
    const [p2] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth) VALUES (?, 'Other Patient', 'M', '1985-03-03')`,
      [`P1B2-${String(suffix).slice(-5)}`]
    );
    const pat1Id = p1.insertId;
    const childId = pc.insertId;
    const pat2Id = p2.insertId;
    createdPatientIds.push(pat1Id, childId, pat2Id);

    // Active guardian link Pat1 -> Child
    await pool.execute(
      `INSERT INTO patient_guardians (guardian_user_id, patient_id, relationship, legal_basis, scope_mask, consent_status, valid_from, granted_by)
       VALUES (?, ?, 'parent', 'parent_minor', '{"portal":true,"appointments":true}', 'active', DATE_SUB(NOW(), INTERVAL 1 DAY), ?)`,
      [pat1User.id, childId, recep.id]
    );

    // 1. Account Activation (doctor blocked 403, receptionist succeeds 201)
    assert.equal((await request(baseUrl, 'POST', '/api/portal/accounts/activate', {
      token: doc.token,
      body: { patient_id: pat1Id, user_id: pat1User.id },
    })).status, 403);

    const act1 = await request(baseUrl, 'POST', '/api/portal/accounts/activate', {
      token: recep.token,
      body: { patient_id: pat1Id, user_id: pat1User.id, verification_method: 'staff_kyc' },
    });
    assert.equal(act1.status, 201, act1.text);
    const acc1Id = act1.json.data.id;
    createdPortalAccountIds.push(acc1Id);

    const act2 = await request(baseUrl, 'POST', '/api/portal/accounts/activate', {
      token: recep.token,
      body: { patient_id: pat2Id, user_id: pat2User.id, verification_method: 'staff_kyc' },
    });
    createdPortalAccountIds.push(act2.json.data.id);

    // 2. Seed Visit, Diagnostic Reports (1 draft, 1 released), Documents (1 standard, 1 restricted)
    const [v1] = await pool.execute(
      `INSERT INTO visits (visit_no, patient_id, facility_id, visit_type, payer_type, status) VALUES (?, ?, ?, 'opd', 'self_pay', 'in_progress')`,
      [`V1B-${String(suffix).slice(-6)}`, pat1Id, facA]
    );
    const visit1Id = v1.insertId;
    createdVisitIds.push(visit1Id);

    const [svcIns] = await pool.execute(
      `INSERT INTO services (rhic_code, name, service_type, billing_trigger, facility_id, is_active) VALUES (?, '[TEMP M1B] CBC', 'lab', 'on_completion', ?, 1)`,
      [`LAB1B-${String(suffix).slice(-5)}`, facA]
    );
    createdServiceIds.push(svcIns.insertId);

    const [ord1] = await pool.execute(
      `INSERT INTO service_orders (visit_id, service_id, ordered_by, quantity, unit_price, status, payment_gate_status, workflow_stage, facility_id)
       VALUES (?, ?, ?, 1, 5000.00, 'paid', 'released_for_service', 'released', ?)`,
      [visit1Id, svcIns.insertId, doc.id, facA]
    );
    const [ord2] = await pool.execute(
      `INSERT INTO service_orders (visit_id, service_id, ordered_by, quantity, unit_price, status, payment_gate_status, workflow_stage, facility_id)
       VALUES (?, ?, ?, 1, 5000.00, 'paid', 'released_for_service', 'draft_result', ?)`,
      [visit1Id, svcIns.insertId, doc.id, facA]
    );
    createdOrderIds.push(ord1.insertId, ord2.insertId);

    const [repRel] = await pool.execute(
      `INSERT INTO diagnostic_reports (service_order_id, modality, result_status, result_text, abnormal_flag, entered_by, entered_at, released_by, released_at, facility_id)
       VALUES (?, 'lab', 'released', 'Normal CBC', 'normal', ?, NOW(), ?, NOW(), ?)`,
      [ord1.insertId, doc.id, doc.id, facA]
    );
    const [repDraft] = await pool.execute(
      `INSERT INTO diagnostic_reports (service_order_id, modality, result_status, result_text, abnormal_flag, entered_by, entered_at, facility_id)
       VALUES (?, 'lab', 'draft', 'Unreleased draft', 'normal', ?, NOW(), ?)`,
      [ord2.insertId, doc.id, facA]
    );
    createdReportIds.push(repRel.insertId, repDraft.insertId);

    const upStd = await request(baseUrl, 'POST', '/api/documents', {
      token: doc.token,
      body: { patient_id: pat1Id, visit_id: visit1Id, doc_type: 'lab_report', title: 'Patient Copy', original_filename: 'copy.pdf', content_base64: VALID_PDF.toString('base64'), confidentiality_level: 'standard' },
    });
    const stdDocId = upStd.json.data.id;

    const upRestr = await request(baseUrl, 'POST', '/api/documents', {
      token: doc.token,
      body: { patient_id: pat1Id, visit_id: visit1Id, doc_type: 'clinical_attachment', title: 'Restricted Note', original_filename: 'restr.pdf', content_base64: Buffer.concat([VALID_PDF, Buffer.from('%restr')]).toString('base64'), confidentiality_level: 'restricted' },
    });
    const restrDocId = upRestr.json.data.id;

    // 3. Portal Dashboard: Released only, Permitted docs only, Cross-patient denied, Guardian dependent allowed
    const meRes = await request(baseUrl, 'GET', '/api/portal/me', { token: pat1User.token });
    assert.equal(meRes.status, 200, meRes.text);
    assert.equal(meRes.json.data.released_results.length, 1);
    assert.equal(meRes.json.data.released_results[0].id, repRel.insertId);
    assert.equal(meRes.json.data.documents.some((d) => d.id === stdDocId), true);
    assert.equal(meRes.json.data.documents.some((d) => d.id === restrDocId), false);

    // Guardian views dependent child record
    const childDash = await request(baseUrl, 'GET', `/api/portal/me?patient_id=${childId}`, { token: pat1User.token });
    assert.equal(childDash.status, 200);
    assert.equal(childDash.json.data.profile.id, childId);

    // Cross-patient access denied (403)
    assert.equal((await request(baseUrl, 'GET', `/api/portal/me?patient_id=${pat2Id}`, { token: pat1User.token })).status, 403);

    // Document download: standard ok, restricted denied (403), pat2 denied (403)
    assert.equal((await request(baseUrl, 'GET', `/api/portal/documents/${stdDocId}/content`, { token: pat1User.token })).status, 200);
    assert.equal((await request(baseUrl, 'GET', `/api/portal/documents/${restrDocId}/content`, { token: pat1User.token })).status, 403);
    assert.equal((await request(baseUrl, 'GET', `/api/portal/documents/${stdDocId}/content`, { token: pat2User.token })).status, 403);

    // Patient cannot access internal staff endpoints (403)
    assert.equal((await request(baseUrl, 'GET', '/api/hr/employees', { token: pat1User.token })).status, 403);
    assert.equal((await request(baseUrl, 'GET', '/api/finance/reports/trial-balance', { token: pat1User.token })).status, 403);

    // 4. Appointments booking, conflict prevention & cancellation
    const book1 = await request(baseUrl, 'POST', '/api/portal/appointments', {
      token: pat1User.token,
      body: { facility_id: facA, doctor_id: doc.id, appointment_date: '2026-12-30', appointment_time: '10:00:00', reason: 'Follow-up' },
    });
    assert.equal(book1.status, 201, book1.text);
    const apptId = book1.json.data.id;
    createdApptIds.push(apptId);

    // Conflict for same patient at same slot (409)
    assert.equal((await request(baseUrl, 'POST', '/api/portal/appointments', {
      token: pat1User.token,
      body: { facility_id: facA, appointment_date: '2026-12-30', appointment_time: '10:00:00' },
    })).status, 409);

    // Conflict for pat2 booking same doctor at same slot (409)
    assert.equal((await request(baseUrl, 'POST', '/api/portal/appointments', {
      token: pat2User.token,
      body: { facility_id: facA, doctor_id: doc.id, appointment_date: '2026-12-30', appointment_time: '10:00:00' },
    })).status, 409);

    // pat2 cannot cancel pat1's appointment (403)
    assert.equal((await request(baseUrl, 'POST', `/api/portal/appointments/${apptId}/cancel`, {
      token: pat2User.token,
      body: { reason: 'Unauthorized' },
    })).status, 403);

    // pat1 cancels own appointment (200)
    assert.equal((await request(baseUrl, 'POST', `/api/portal/appointments/${apptId}/cancel`, {
      token: pat1User.token,
      body: { reason: 'Rescheduling' },
    })).status, 200);

    // 5. Account suspension revokes session & denies access
    const susp = await request(baseUrl, 'PATCH', `/api/portal/accounts/${acc1Id}/status`, {
      token: recep.token,
      body: { is_active: false, reason: 'KYC verification revoked' },
    });
    assert.equal(susp.status, 200);
    const afterSusp = await request(baseUrl, 'GET', '/api/portal/me', { token: pat1User.token });
    assert.ok([401, 403].includes(afterSusp.status));
  } finally {
    try {
      for (const pid of createdPatientIds) {
        const dir = path.join(STORAGE_ROOT, `patient_${pid}`);
        if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
      }
      if (createdPatientIds.length) {
        const pph = createdPatientIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM patient_documents WHERE patient_id IN (${pph})`, createdPatientIds);
        await pool.execute(`DELETE FROM patient_guardians WHERE patient_id IN (${pph})`, createdPatientIds);
      }
      if (createdPortalAccountIds.length) {
        await pool.execute(`DELETE FROM patient_portal_accounts WHERE id IN (${createdPortalAccountIds.map(() => '?').join(',')})`, createdPortalAccountIds);
      }
      if (createdApptIds.length) {
        await pool.execute(`DELETE FROM appointment_calendar_syncs WHERE appointment_id IN (${createdApptIds.map(() => '?').join(',')})`, createdApptIds);
        await pool.execute(`DELETE FROM appointments WHERE id IN (${createdApptIds.map(() => '?').join(',')})`, createdApptIds);
      }
      if (createdReportIds.length) {
        await pool.execute(`DELETE FROM diagnostic_reports WHERE id IN (${createdReportIds.map(() => '?').join(',')})`, createdReportIds);
      }
      if (createdOrderIds.length) {
        await pool.execute(`DELETE FROM service_orders WHERE id IN (${createdOrderIds.map(() => '?').join(',')})`, createdOrderIds);
      }
      if (createdServiceIds.length) {
        await pool.execute(`DELETE FROM services WHERE id IN (${createdServiceIds.map(() => '?').join(',')})`, createdServiceIds);
      }
      if (createdVisitIds.length) {
        await pool.execute(`DELETE FROM visits WHERE id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
      }
      if (createdPatientIds.length) {
        await pool.execute(`DELETE FROM patients WHERE id IN (${createdPatientIds.map(() => '?').join(',')})`, createdPatientIds);
      }
      if (createdUserIds.length) {
        if (schedId) await pool.execute(`DELETE FROM staff_schedules WHERE id = ?`, [schedId]);
        const uph = createdUserIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM notifications WHERE recipient_user_id IN (${uph})`, createdUserIds);
        await pool.execute(`DELETE FROM user_sessions WHERE user_id IN (${uph})`, createdUserIds);
        await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${uph})`, createdUserIds);
        await pool.execute(`DELETE FROM user_roles WHERE user_id IN (${uph})`, createdUserIds);
        await pool.execute(`DELETE FROM users WHERE id IN (${uph})`, createdUserIds);
      }
      if (createdFacilityIds.length) {
        const fph = createdFacilityIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM notifications WHERE facility_id IN (${fph})`, createdFacilityIds);
        if (deptA) await pool.execute(`DELETE FROM departments WHERE id = ?`, [deptA]);
        await pool.execute(`DELETE FROM facilities WHERE id IN (${fph})`, createdFacilityIds);
      }
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await pool.end();
    }
  }
});
