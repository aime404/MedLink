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

// Minimal valid 1x1 PNG & minimal valid PDF buffers
const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
]);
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
  return { status: res.status, json, text, buf, headers: res.headers };
}

test('MEDLINK Module 1A — Patient Documents, Radiology & Dental X-Ray Prerequisite (medlink_test)', async () => {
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
  const createdOrderIds = [];

  try {
    const [fA] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`[TEMP M1A] Fac A ${suffix}`, `F1AA${String(suffix).slice(-5)}`]
    );
    const [fB] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, is_active) VALUES (?, ?, 'clinic', 1)`,
      [`[TEMP M1A] Fac B ${suffix}`, `F1AB${String(suffix).slice(-5)}`]
    );
    const facA = fA.insertId;
    const facB = fB.insertId;
    createdFacilityIds.push(facA, facB);

    const [roleRows] = await pool.execute(`SELECT id, name FROM roles WHERE name IN ('doctor', 'nurse', 'clinical_director')`);
    const rolesByName = Object.fromEntries(roleRows.map((r) => [r.name, r.id]));

    async function makeUser(prefix, roleName, facId) {
      const email = `${prefix}_${suffix}@medlink.test`;
      const [u] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, is_active, account_status, token_version) VALUES (?, ?, ?, 1, 'active', 1)`,
        [`[TEMP M1A] ${prefix}`, email, hash]
      );
      const userId = u.insertId;
      createdUserIds.push(userId);
      await pool.execute(
        `INSERT INTO user_roles (user_id, role_id, facility_id, scope_type, is_active) VALUES (?, ?, ?, 'facility', 1)`,
        [userId, rolesByName[roleName], facId]
      );
      const jti = crypto.randomUUID();
      await pool.execute(
        `INSERT INTO user_sessions (jti, user_id, last_activity_at, idle_expires_at, absolute_expires_at, status)
         VALUES (?, ?, NOW(), DATE_ADD(NOW(), INTERVAL 2 HOUR), DATE_ADD(NOW(), INTERVAL 8 HOUR), 'active')`,
        [jti, userId]
      );
      return { id: userId, email, token: makeToken(userId, email, roleName, jti) };
    }

    const docA = await makeUser('m1a_docA', 'doctor', facA);
    const nurseA = await makeUser('m1a_nurA', 'nurse', facA);
    const cdA = await makeUser('m1a_cdA', 'clinical_director', facA);
    const docB = await makeUser('m1a_docB', 'doctor', facB);

    // Seed 2 patients, 1 visit, 1 dental service (requires_dental_xray = 1), 1 service order
    const [p1] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth) VALUES (?, 'Alice Test', 'F', '1990-01-01')`,
      [`P1A-${String(suffix).slice(-6)}`]
    );
    const [p2] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth) VALUES (?, 'Bob Other', 'M', '1988-05-05')`,
      [`P1B-${String(suffix).slice(-6)}`]
    );
    const pat1Id = p1.insertId;
    const pat2Id = p2.insertId;
    createdPatientIds.push(pat1Id, pat2Id);

    const [v1] = await pool.execute(
      `INSERT INTO visits (visit_no, patient_id, facility_id, visit_type, payer_type, status) VALUES (?, ?, ?, 'opd', 'self_pay', 'in_progress')`,
      [`V1A-${String(suffix).slice(-6)}`, pat1Id, facA]
    );
    const visit1Id = v1.insertId;
    createdVisitIds.push(visit1Id);

    const [svcIns] = await pool.execute(
      `INSERT INTO services (rhic_code, name, service_type, billing_trigger, requires_dental_xray, facility_id, is_active)
       VALUES (?, '[TEMP M1A] Root Canal', 'procedure', 'on_completion', 1, ?, 1)`,
      [`DENT-${String(suffix).slice(-5)}`, facA]
    );
    createdServiceIds.push(svcIns.insertId);

    const [ordIns] = await pool.execute(
      `INSERT INTO service_orders (visit_id, service_id, ordered_by, quantity, unit_price, status, payment_gate_status, workflow_stage, facility_id)
       VALUES (?, ?, ?, 1, 10000.00, 'paid', 'released_for_service', 'in_progress', ?)`,
      [visit1Id, svcIns.insertId, docA.id, facA]
    );
    const orderId = ordIns.insertId;
    createdOrderIds.push(orderId);

    // 1. Reject invalid magic-byte content masquerading as PNG
    const badFile = await request(baseUrl, 'POST', '/api/documents', {
      token: docA.token,
      body: {
        patient_id: pat1Id,
        visit_id: visit1Id,
        doc_type: 'radiology_image',
        title: 'Fake PNG',
        original_filename: 'evil.png',
        content_base64: Buffer.from('NOT_A_PNG_SCRIPT').toString('base64'),
      },
    });
    assert.equal(badFile.status, 400);
    assert.equal(badFile.json.error.code, 'UNSUPPORTED_FILE_TYPE');

    // 2. Reject oversized file (> 5 MB)
    const bigBuf = Buffer.concat([VALID_PNG, Buffer.alloc(5 * 1024 * 1024 + 64, 0)]);
    const bigFile = await request(baseUrl, 'POST', '/api/documents', {
      token: docA.token,
      body: {
        patient_id: pat1Id,
        doc_type: 'radiology_image',
        title: 'Huge Image',
        original_filename: 'huge.png',
        content_base64: bigBuf.toString('base64'),
      },
    });
    assert.equal(bigFile.status, 400);
    assert.equal(bigFile.json.error.code, 'FILE_TOO_LARGE');

    // 3. Reject patient-visit mismatch
    const mismatchRes = await request(baseUrl, 'POST', '/api/documents', {
      token: docA.token,
      body: {
        patient_id: pat2Id,
        visit_id: visit1Id,
        doc_type: 'lab_report',
        title: 'Mismatch',
        original_filename: 'rep.pdf',
        content_base64: VALID_PDF.toString('base64'),
      },
    });
    assert.equal(mismatchRes.status, 400);
    assert.equal(mismatchRes.json.error.code, 'PATIENT_VISIT_MISMATCH');

    // 4. Dental X-ray prerequisite blocks completion before upload
    const blockedDent = await request(baseUrl, 'POST', `/api/documents/orders/${orderId}/complete-procedure`, { token: docA.token });
    assert.equal(blockedDent.status, 409);
    assert.equal(blockedDent.json.error.code, 'DENTAL_XRAY_REQUIRED');

    // 5. Authorized upload of Dental X-ray PNG linked to patient, visit, and order
    const upPng = await request(baseUrl, 'POST', '/api/documents', {
      token: docA.token,
      body: {
        patient_id: pat1Id,
        visit_id: visit1Id,
        service_order_id: orderId,
        doc_type: 'dental_xray',
        title: 'Pre-op Molar X-Ray',
        original_filename: 'molar.png',
        content_base64: VALID_PNG.toString('base64'),
      },
    });
    assert.equal(upPng.status, 201, upPng.text);
    const pngDocId = upPng.json.data.id;
    assert.equal(upPng.json.data.mime_type, 'image/png');

    // Duplicate upload blocked (409 DUPLICATE_DOCUMENT)
    const dupUp = await request(baseUrl, 'POST', '/api/documents', {
      token: docA.token,
      body: {
        patient_id: pat1Id,
        visit_id: visit1Id,
        service_order_id: orderId,
        doc_type: 'dental_xray',
        title: 'Duplicate X-Ray',
        original_filename: 'molar2.png',
        content_base64: VALID_PNG.toString('base64'),
      },
    });
    assert.equal(dupUp.status, 409);
    assert.equal(dupUp.json.error.code, 'DUPLICATE_DOCUMENT');

    // Dental procedure now completes cleanly (200)
    const okDent = await request(baseUrl, 'POST', `/api/documents/orders/${orderId}/complete-procedure`, { token: docA.token });
    assert.equal(okDent.status, 200);
    assert.equal(okDent.json.data.status, 'done');

    // 6. Cross-facility isolation: docB (Fac B) cannot list or download Fac A documents
    const facBList = await request(baseUrl, 'GET', `/api/documents?patient_id=${pat1Id}`, { token: docB.token });
    assert.equal(facBList.status, 200);
    assert.equal(facBList.json.data.length, 0);
    assert.equal((await request(baseUrl, 'GET', `/api/documents/${pngDocId}/content`, { token: docB.token })).status, 403);

    // 7. Authorized download returns exact PNG bytes & nosniff header + records view audit
    const dlRes = await request(baseUrl, 'GET', `/api/documents/${pngDocId}/content?inline=1`, { token: nurseA.token });
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(Buffer.compare(dlRes.buf, VALID_PNG), 0);

    // 8. Sealed document restricted from nurse, allowed for clinical_director
    const upSealed = await request(baseUrl, 'POST', '/api/documents', {
      token: docA.token,
      body: {
        patient_id: pat1Id,
        doc_type: 'clinical_attachment',
        title: 'Sealed Report',
        original_filename: 'sealed.pdf',
        content_base64: VALID_PDF.toString('base64'),
        confidentiality_level: 'sealed',
      },
    });
    assert.equal(upSealed.status, 201);
    const sealedId = upSealed.json.data.id;
    assert.equal((await request(baseUrl, 'GET', `/api/documents/${sealedId}/content`, { token: nurseA.token })).status, 403);
    assert.equal((await request(baseUrl, 'GET', `/api/documents/${sealedId}/content`, { token: cdA.token })).status, 200);

    // Verify audit events recorded
    const [audits] = await pool.execute(
      `SELECT action FROM audit_logs WHERE table_name = 'patient_documents' AND record_id IN (?, ?)`,
      [pngDocId, sealedId]
    );
    assert.ok(audits.some((a) => a.action === 'create'));
    assert.ok(audits.some((a) => a.action === 'view'));
  } finally {
    try {
      for (const pid of createdPatientIds) {
        const dir = path.join(STORAGE_ROOT, `patient_${pid}`);
        if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
      }
      if (createdPatientIds.length) {
        await pool.execute(`DELETE FROM patient_documents WHERE patient_id IN (${createdPatientIds.map(() => '?').join(',')})`, createdPatientIds);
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
        const uph = createdUserIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM user_sessions WHERE user_id IN (${uph})`, createdUserIds);
        await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${uph})`, createdUserIds);
        await pool.execute(`DELETE FROM user_roles WHERE user_id IN (${uph})`, createdUserIds);
        await pool.execute(`DELETE FROM users WHERE id IN (${uph})`, createdUserIds);
      }
      if (createdFacilityIds.length) {
        await pool.execute(`DELETE FROM facilities WHERE id IN (${createdFacilityIds.map(() => '?').join(',')})`, createdFacilityIds);
      }
    } finally {
      await new Promise((resolve) => server.close(resolve));
      await pool.end();
    }
  }
});
