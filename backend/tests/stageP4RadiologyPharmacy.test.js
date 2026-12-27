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

test('MEDLINK Stage P4 — Radiology Document Permissions & Pharmacy Stock Requisition Integration (medlink_test)', async () => {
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
  const createdServiceIds = [];
  const createdUserIds = [];
  const createdPatientIds = [];
  const createdVisitIds = [];
  const createdOrderIds = [];
  const createdDocumentIds = [];

  try {
    // 1. Verify imaging and pharmacist permissions in medlink_test
    const [permRows] = await pool.execute(
      `SELECT r.name AS role_name, p.permission_code
       FROM roles r
       JOIN role_permissions rp ON rp.role_id = r.id
       JOIN permissions p ON p.id = rp.permission_id
       WHERE (r.name = 'imaging' AND p.permission_code IN ('documents.view', 'documents.upload'))
          OR (r.name = 'pharmacist' AND p.permission_code IN ('requests.view', 'requests.create'))`
    );
    const hasImgView = permRows.some((r) => r.role_name === 'imaging' && r.permission_code === 'documents.view');
    const hasImgUpload = permRows.some((r) => r.role_name === 'imaging' && r.permission_code === 'documents.upload');
    const hasPhView = permRows.some((r) => r.role_name === 'pharmacist' && r.permission_code === 'requests.view');
    const hasPhCreate = permRows.some((r) => r.role_name === 'pharmacist' && r.permission_code === 'requests.create');
    assert.ok(hasImgView && hasImgUpload, 'imaging role must have documents.view & documents.upload');
    assert.ok(hasPhView && hasPhCreate, 'pharmacist role must have requests.view & requests.create');

    // 2. Facilities, Dept, Imaging Service, Users
    const [fA] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`P4-A-${suffix}`, `StageP4 Facility A ${suffix}`]
    );
    const facA = fA.insertId;
    createdFacilityIds.push(facA);

    const [dA] = await pool.execute(
      `INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`,
      [`P4 Pharmacy Dept ${suffix}`, facA]
    );
    const deptA = dA.insertId;
    createdDeptIds.push(deptA);

    const [sImg] = await pool.execute(
      `INSERT INTO services (rhic_code, name, service_type, is_active, facility_id) VALUES (?, ?, 'imaging', 1, ?)`,
      [`P4-IMG-${suffix}`, `P4 Chest X-Ray ${suffix}`, facA]
    );
    const svcImg = sImg.insertId;
    createdServiceIds.push(svcImg);

    const [roleRows] = await pool.execute(`SELECT id, name FROM roles WHERE name IN ('imaging', 'pharmacist', 'doctor')`);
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

    const imgA = await createUser('p4_img_a', 'imaging', [{ facilityId: facA, scopeType: 'facility' }]);
    const pharmA = await createUser('p4_pharm_a', 'pharmacist', [{ facilityId: facA, scopeType: 'facility' }]);
    const docA = await createUser('p4_doc_a', 'doctor', [{ facilityId: facA, scopeType: 'facility' }]);

    // 3. Patient, Visit, Imaging Order
    const [pA] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, date_of_birth, sex, phone, registered_facility_id)
       VALUES (?, ?, '1993-07-21', 'M', '0788500001', ?)`,
      [`P4A-${shortSuffix}`, `StageP4 Patient A ${suffix}`, facA]
    );
    const patA = pA.insertId;
    createdPatientIds.push(patA);

    const [vA] = await pool.execute(
      `INSERT INTO visits (visit_no, patient_id, facility_id, service_id, payer_type, visit_type, is_new_case, status, created_by)
       VALUES (?, ?, ?, ?, 'self_pay', 'OPD', 1, 'in_progress', ?)`,
      [`VP4A-${shortSuffix}`, patA, facA, svcImg, docA.id]
    );
    const visitA = vA.insertId;
    createdVisitIds.push(visitA);

    const [ioA] = await pool.execute(
      `INSERT INTO service_orders (visit_id, service_id, ordered_by, quantity, unit_price, priority, status, payment_gate_status, workflow_stage)
       VALUES (?, ?, ?, 1, 12000.00, 'routine', 'paid', 'payment_confirmed', 'pending')`,
      [visitA, svcImg, docA.id]
    );
    const imgOrderA = ioA.insertId;
    createdOrderIds.push(imgOrderA);

    // 4. Radiology workflow + Document Upload / View
    const docUpload = await request(baseUrl, 'POST', `/api/documents`, {
      token: imgA.token,
      body: {
        patient_id: patA,
        visit_id: visitA,
        service_order_id: imgOrderA,
        doc_type: 'radiology_image',
        title: `Chest X-Ray DICOM Summary ${suffix}`,
        original_filename: `cxr_${shortSuffix}.png`,
        mime_type: 'image/png',
        content_base64: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]).toString('base64'),
      },
    });
    assert.equal(docUpload.status, 201, `Imaging document upload failed: ${docUpload.text}`);
    const docId = docUpload.json?.data?.document?.id || docUpload.json?.data?.id;
    if (docId) createdDocumentIds.push(docId);

    const docList = await request(baseUrl, 'GET', `/api/documents?patient_id=${patA}`, { token: imgA.token });
    assert.equal(docList.status, 200, `Imaging document list failed: ${docList.text}`);

    // 5. Pharmacist stock requisition access via Module 8
    const reqList = await request(baseUrl, 'GET', `/api/requests-requisitions/requests`, { token: pharmA.token });
    assert.equal(reqList.status, 200, `Pharmacist requests list failed: ${reqList.text}`);
  } finally {
    if (createdDocumentIds.length) {
      await pool.execute(`DELETE FROM patient_documents WHERE id IN (${createdDocumentIds.map(() => '?').join(',')})`, createdDocumentIds);
    }
    if (createdOrderIds.length) {
      await pool.execute(`DELETE FROM service_orders WHERE id IN (${createdOrderIds.map(() => '?').join(',')})`, createdOrderIds);
    }
    if (createdVisitIds.length) {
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
