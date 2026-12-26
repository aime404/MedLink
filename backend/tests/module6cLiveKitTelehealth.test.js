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
const virtualConsultSvc = require('../src/services/virtualConsultation.service');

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
  return { status: res.status, json, text, headers: res.headers };
}

function nextWeekdayDate(targetDayIndex, minDaysAhead = 3) {
  const d = new Date(Date.now() + minDaysAhead * 86400000);
  while (d.getUTCDay() !== targetDayIndex) {
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return d.toISOString().slice(0, 10);
}

test('MEDLINK Module 6C — LiveKit Telehealth Token, Chat, Document Exchange & Security (medlink_test)', async () => {
  const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
  assert.equal(dbRow.db, 'medlink_test', 'Tests MUST run exclusively against medlink_test');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const origLiveKit = {
    url: process.env.LIVEKIT_URL,
    key: process.env.LIVEKIT_API_KEY,
    secret: process.env.LIVEKIT_API_SECRET,
  };

  const suffix = Date.now();
  const hash = bcrypt.hashSync('Password123!', 4);
  const monDate = nextWeekdayDate(1, 3);

  const createdFacilityIds = [];
  const createdDeptIds = [];
  const createdServiceIds = [];
  const createdUserIds = [];
  const createdPatientIds = [];
  const createdScheduleIds = [];
  const createdApptIds = [];
  const createdRoomIds = [];
  const createdVisitIds = [];
  const createdDocumentIds = [];
  const createdFilePaths = [];

  try {
    const [fA] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`M6CA-${suffix}`, `M6C Facility A ${suffix}`]
    );
    const [fB] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`M6CB-${suffix}`, `M6C Facility B ${suffix}`]
    );
    const facA = fA.insertId;
    const facB = fB.insertId;
    createdFacilityIds.push(facA, facB);

    const [dA] = await pool.execute(
      `INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`,
      [`M6C Telemed A ${suffix}`, facA]
    );
    const [dB] = await pool.execute(
      `INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`,
      [`M6C Telemed B ${suffix}`, facB]
    );
    const deptA = dA.insertId;
    const deptB = dB.insertId;
    createdDeptIds.push(deptA, deptB);

    const [sPriced] = await pool.execute(
      `INSERT INTO services (rhic_code, name, service_type, is_active, facility_id) VALUES (?, ?, 'consultation', 1, ?)`,
      [`M6C-VC-${suffix}`, `M6C Virtual Consultation ${suffix}`, facA]
    );
    const pricedServiceId = sPriced.insertId;
    createdServiceIds.push(pricedServiceId);
    await pool.execute(
      `INSERT INTO service_prices (service_id, tariff_group_id, price_level1, price_level2, price_level3, currency, is_active)
       VALUES (?, 1, 15000.00, 15000.00, 15000.00, 'RWF', 1)`,
      [pricedServiceId]
    );

    const [[docRole]] = await pool.execute(`SELECT id FROM roles WHERE name = 'doctor' LIMIT 1`);
    const [[patRole]] = await pool.execute(`SELECT id FROM roles WHERE name = 'patient' LIMIT 1`);
    assert.ok(docRole && patRole);

    const createUser = async (tag, roleId, roleName, facId, deptId, active = 1) => {
      const email = `m6c_${tag}_${suffix}@medlink.test`;
      const userType = roleName === 'patient' ? 'patient' : 'staff';
      const [uRes] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, primary_facility_id, is_active, account_status, user_type)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [`M6C ${tag} ${suffix}`, email, hash, facId, active, active ? 'active' : 'suspended', userType]
      );
      const userId = uRes.insertId;
      createdUserIds.push(userId);
      await pool.execute(
        `INSERT INTO user_roles (user_id, role_id, facility_id, scope_type, is_active)
         VALUES (?, ?, ?, ?, 1)`,
        [userId, roleId, facId, facId ? 'facility' : 'unassigned']
      );

      const jti = crypto.randomUUID();
      await pool.execute(
        `INSERT INTO user_sessions (jti, user_id, last_activity_at, idle_expires_at, absolute_expires_at, status)
         VALUES (?, ?, NOW(), DATE_ADD(NOW(), INTERVAL 2 HOUR), DATE_ADD(NOW(), INTERVAL 8 HOUR), 'active')`,
        [jti, userId]
      );
      return { id: userId, email, token: makeToken(userId, email, roleName, jti) };
    };

    const docA1 = await createUser('docA1', docRole.id, 'doctor', facA, deptA, 1);
    const docA2 = await createUser('docA2', docRole.id, 'doctor', facA, deptA, 1);
    const docB1 = await createUser('docB1', docRole.id, 'doctor', facB, deptB, 1);
    const patUser1 = await createUser('pat1', patRole.id, 'patient', null, null, 1);
    const patUser2 = await createUser('pat2', patRole.id, 'patient', null, null, 1);
    const inactiveDoc = await createUser('inactiveDoc', docRole.id, 'doctor', facA, deptA, 0);

    const createPatient = async (tag, userId) => {
      const [pRes] = await pool.execute(
        `INSERT INTO patients (patient_no, full_name, date_of_birth, sex, phone, registered_facility_id)
         VALUES (?, ?, '1991-05-12', 'F', '+250780000111', ?)`,
        [`M6C-${tag}-${String(suffix).slice(-6)}`, `M6C Patient ${tag} ${suffix}`, facA]
      );
      const pid = pRes.insertId;
      createdPatientIds.push(pid);
      await pool.execute(
        `INSERT INTO patient_portal_accounts (user_id, patient_id, verification_method, verified_by, verified_at, is_active)
         VALUES (?, ?, 'staff_kyc', ?, NOW(), 1)`,
        [userId, pid, docA1.id]
      );
      return pid;
    };

    const pat1Id = await createPatient('p1', patUser1.id);
    const pat2Id = await createPatient('p2', patUser2.id);

    const [schRes] = await pool.execute(
      `INSERT INTO staff_schedules (user_id, department_id, day_of_week, shift_name, start_time, end_time, is_active, created_by)
       VALUES (?, ?, 'MON', 'morning', '08:00:00', '17:00:00', 1, ?)`,
      [docA1.id, deptA, docA1.id]
    );
    createdScheduleIds.push(schRes.insertId);

    // 1. Fail-closed when LIVEKIT_* env vars are unset
    delete process.env.LIVEKIT_URL;
    delete process.env.LIVEKIT_API_KEY;
    delete process.env.LIVEKIT_API_SECRET;

    const statusUnconfigured = await request(baseUrl, 'GET', '/api/virtual-consultations/livekit-status', { token: docA1.token });
    assert.equal(statusUnconfigured.status, 200);
    assert.equal(statusUnconfigured.json.data.configured, false);
    assert.deepEqual(statusUnconfigured.json.data.missing_env_keys.sort(), ['LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'LIVEKIT_URL']);

    // Book virtual appointment as patUser1
    const bookRes = await request(baseUrl, 'POST', '/api/portal/appointments', {
      token: patUser1.token,
      body: {
        facility_id: facA,
        department_id: deptA,
        doctor_id: docA1.id,
        service_id: pricedServiceId,
        consultation_mode: 'virtual',
        appointment_date: monDate,
        appointment_time: '09:00:00',
        reason: 'Module 6C telehealth test',
      },
    });
    assert.equal(bookRes.status, 201, `Booking failed: ${bookRes.text}`);
    const apptId = bookRes.json.data.id;
    createdApptIds.push(apptId);
    const [[room]] = await pool.execute(`SELECT * FROM virtual_consultation_rooms WHERE appointment_id = ? LIMIT 1`, [apptId]);
    assert.ok(room);
    createdRoomIds.push(room.id);
    if (room.visit_id) createdVisitIds.push(room.visit_id);

    // Record consent and clear payment (mark visit emergency for test clearance, then test unpaid on a second room)
    const consentRes = await request(baseUrl, 'POST', `/api/portal/virtual-consultations/${room.id}/consent`, {
      token: patUser1.token,
      body: { relationship: 'self' },
    });
    assert.equal(consentRes.status, 201);

    await pool.execute(`UPDATE visits SET is_emergency_exception = 1 WHERE id = ?`, [room.visit_id]);

    const waitRes = await request(baseUrl, 'POST', `/api/portal/virtual-consultations/${room.id}/wait`, {
      token: patUser1.token,
      body: {},
    });
    assert.equal(waitRes.status, 200);

    const admitRes = await request(baseUrl, 'POST', `/api/virtual-consultations/rooms/${room.id}/admit`, {
      token: docA1.token,
      body: {},
    });
    assert.equal(admitRes.status, 200);

    // Still unconfigured -> 503 LIVEKIT_NOT_CONFIGURED
    const unconfTokenRes = await request(baseUrl, 'POST', `/api/portal/virtual-consultations/${room.id}/livekit-token`, {
      token: patUser1.token,
      body: {},
    });
    assert.equal(unconfTokenRes.status, 503);
    assert.equal(unconfTokenRes.json.error.code, 'LIVEKIT_NOT_CONFIGURED');

    // 2. Configure mock LiveKit env vars for JWT minting & claim verification (NOT live media)
    process.env.LIVEKIT_URL = 'wss://mock-livekit.medlink.test';
    process.env.LIVEKIT_API_KEY = 'devkey_medlink_test';
    process.env.LIVEKIT_API_SECRET = 'super-secret-medlink-livekit-test-key-32bytes';

    const statusConfigured = await request(baseUrl, 'GET', '/api/virtual-consultations/livekit-status', { token: docA1.token });
    assert.equal(statusConfigured.status, 200);
    assert.equal(statusConfigured.json.data.configured, true);
    assert.equal(statusConfigured.json.data.recording_enabled, false);

    // 3. Valid doctor & patient LiveKit token issuance + least-privilege claims
    const docTokenRes = await request(baseUrl, 'POST', `/api/virtual-consultations/rooms/${room.id}/livekit-token`, {
      token: docA1.token,
      body: {},
    });
    assert.equal(docTokenRes.status, 200, `Doc token failed: ${docTokenRes.text}`);
    assert.equal(docTokenRes.json.data.recording_enabled, false);
    const docClaims = jwt.verify(docTokenRes.json.data.token, process.env.LIVEKIT_API_SECRET);
    assert.equal(docClaims.sub, `doctor:${docA1.id}`);
    assert.equal(docClaims.video.room, room.room_code);
    assert.equal(docClaims.video.roomJoin, true);
    assert.equal(docClaims.video.roomAdmin, true);
    assert.equal(docClaims.video.roomRecord, false);

    const patTokenRes = await request(baseUrl, 'POST', `/api/portal/virtual-consultations/${room.id}/livekit-token`, {
      token: patUser1.token,
      body: {},
    });
    assert.equal(patTokenRes.status, 200, `Patient token failed: ${patTokenRes.text}`);
    assert.equal(patTokenRes.json.data.recording_enabled, false);
    const patClaims = jwt.verify(patTokenRes.json.data.token, process.env.LIVEKIT_API_SECRET);
    assert.equal(patClaims.sub, `patient:${patUser1.id}`);
    assert.equal(patClaims.video.room, room.room_code);
    assert.equal(patClaims.video.roomJoin, true);
    assert.equal(patClaims.video.roomAdmin, false);
    assert.equal(patClaims.video.roomCreate, false);
    assert.equal(patClaims.video.roomRecord, false);

    // Token hash + access log persisted
    const patHash = crypto.createHash('sha256').update(patTokenRes.json.data.token).digest('hex');
    const [[tokenRow]] = await pool.execute(
      `SELECT id FROM virtual_consultation_access_tokens WHERE room_id = ? AND token_hash = ? LIMIT 1`,
      [room.id, patHash]
    );
    assert.ok(tokenRow, 'Expected SHA-256 token hash persisted in virtual_consultation_access_tokens');

    // 4. Unauthorized doctor (same facility, not assigned) -> 403
    const unauthDocRes = await request(baseUrl, 'POST', `/api/virtual-consultations/rooms/${room.id}/livekit-token`, {
      token: docA2.token,
      body: {},
    });
    assert.equal(unauthDocRes.status, 403);

    // 5. Cross-facility doctor -> 403
    const crossFacDocRes = await request(baseUrl, 'POST', `/api/virtual-consultations/rooms/${room.id}/livekit-token`, {
      token: docB1.token,
      body: {},
    });
    assert.equal(crossFacDocRes.status, 403);

    // 6. Cross-patient -> 403
    const crossPatRes = await request(baseUrl, 'POST', `/api/portal/virtual-consultations/${room.id}/livekit-token`, {
      token: patUser2.token,
      body: {},
    });
    assert.equal(crossPatRes.status, 403);

    // 7. Inactive user -> 401/403
    const inactiveRes = await request(baseUrl, 'POST', `/api/virtual-consultations/rooms/${room.id}/livekit-token`, {
      token: inactiveDoc.token,
      body: {},
    });
    assert.ok([401, 403].includes(inactiveRes.status));

    // 8. Persistent chat + client_message_id idempotency + isolation
    const cid = `msg-${suffix}-1`;
    const sendPatMsg = await request(baseUrl, 'POST', `/api/portal/virtual-consultations/${room.id}/messages`, {
      token: patUser1.token,
      body: { message_text: 'Hello doctor, I have a headache.', client_message_id: cid },
    });
    assert.equal(sendPatMsg.status, 201);
    assert.equal(sendPatMsg.json.data.sender_role, 'patient');

    // Idempotent resend returns same message ID
    const resendPatMsg = await request(baseUrl, 'POST', `/api/portal/virtual-consultations/${room.id}/messages`, {
      token: patUser1.token,
      body: { message_text: 'Hello doctor, I have a headache.', client_message_id: cid },
    });
    assert.equal(resendPatMsg.status, 201);
    assert.equal(resendPatMsg.json.data.id, sendPatMsg.json.data.id);

    const docMsgs = await request(baseUrl, 'GET', `/api/virtual-consultations/rooms/${room.id}/messages`, {
      token: docA1.token,
    });
    assert.equal(docMsgs.status, 200);
    assert.equal(docMsgs.json.data.length, 1);

    const crossPatMsgs = await request(baseUrl, 'GET', `/api/portal/virtual-consultations/${room.id}/messages`, {
      token: patUser2.token,
    });
    assert.equal(crossPatMsgs.status, 403);

    // 9. Document upload, magic-byte validation, download auth, and restricted confidentiality filtering
    const badMagic = await request(baseUrl, 'POST', `/api/portal/virtual-consultations/${room.id}/documents`, {
      token: patUser1.token,
      body: {
        title: 'Fake PDF',
        original_filename: 'fake.pdf',
        content_base64: Buffer.from('NOT_A_REAL_PDF_HEADER').toString('base64'),
      },
    });
    assert.equal(badMagic.status, 400);

    const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');
    const upPatDoc = await request(baseUrl, 'POST', `/api/portal/virtual-consultations/${room.id}/documents`, {
      token: patUser1.token,
      body: {
        doc_type: 'other',
        title: 'Prior Lab PDF',
        original_filename: 'prior_lab.pdf',
        content_base64: pdfBytes.toString('base64'),
      },
    });
    assert.equal(upPatDoc.status, 201, `Upload failed: ${upPatDoc.text}`);
    const patDocId = upPatDoc.json.data.id;
    createdDocumentIds.push(patDocId);
    const [[docPathRow]] = await pool.execute(`SELECT file_path FROM patient_documents WHERE id = ?`, [patDocId]);
    if (docPathRow?.file_path) createdFilePaths.push(docPathRow.file_path);

    // Doctor uploads a clinical note and it is marked restricted -> patient must NOT see or download it
    const pdfBytesRestricted = Buffer.from('%PDF-1.4\n% restricted clinician note\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');
    const upDocRestricted = await request(baseUrl, 'POST', `/api/virtual-consultations/rooms/${room.id}/documents`, {
      token: docA1.token,
      body: {
        doc_type: 'other',
        title: 'Restricted Clinician Note',
        original_filename: 'restricted.pdf',
        content_base64: pdfBytesRestricted.toString('base64'),
      },
    });
    assert.equal(upDocRestricted.status, 201, `Restricted upload failed: ${upDocRestricted.text}`);
    const restrictedDocId = upDocRestricted.json.data.id;
    createdDocumentIds.push(restrictedDocId);
    await pool.execute(`UPDATE patient_documents SET confidentiality_level = 'restricted' WHERE id = ?`, [restrictedDocId]);
    const [[resPathRow]] = await pool.execute(`SELECT file_path FROM patient_documents WHERE id = ?`, [restrictedDocId]);
    if (resPathRow?.file_path) createdFilePaths.push(resPathRow.file_path);

    const patListDocs = await request(baseUrl, 'GET', `/api/portal/virtual-consultations/${room.id}/documents`, {
      token: patUser1.token,
    });
    assert.equal(patListDocs.status, 200);
    assert.equal(patListDocs.json.data.some((d) => d.document_id === patDocId), true);
    assert.equal(patListDocs.json.data.some((d) => d.document_id === restrictedDocId), false);

    const patDlRestricted = await request(baseUrl, 'GET', `/api/portal/virtual-consultations/${room.id}/documents/${restrictedDocId}/content`, {
      token: patUser1.token,
    });
    assert.equal(patDlRestricted.status, 403);

    const docDlPatFile = await request(baseUrl, 'GET', `/api/virtual-consultations/rooms/${room.id}/documents/${patDocId}/content`, {
      token: docA1.token,
    });
    assert.equal(docDlPatFile.status, 200);

    const crossPatDl = await request(baseUrl, 'GET', `/api/portal/virtual-consultations/${room.id}/documents/${patDocId}/content`, {
      token: patUser2.token,
    });
    assert.equal(crossPatDl.status, 403);

    // 10. Withdrawn consent blocks patient LiveKit token -> 403 CONSENT_REQUIRED
    await pool.execute(`UPDATE virtual_consultation_consents SET consent_status = 'withdrawn', withdrawn_at = NOW() WHERE room_id = ?`, [room.id]);
    const withdrawnTokenRes = await request(baseUrl, 'POST', `/api/portal/virtual-consultations/${room.id}/livekit-token`, {
      token: patUser1.token,
      body: {},
    });
    assert.equal(withdrawnTokenRes.status, 403);
    assert.equal(withdrawnTokenRes.json.error.code, 'CONSENT_REQUIRED');

    // Restore consent, revoke emergency -> unpaid visit blocks patient token -> 402
    await pool.execute(`UPDATE virtual_consultation_consents SET consent_status = 'consented', withdrawn_at = NULL WHERE room_id = ?`, [room.id]);
    await pool.execute(`UPDATE visits SET is_emergency_exception = 0 WHERE id = ?`, [room.visit_id]);
    const unpaidTokenRes = await request(baseUrl, 'POST', `/api/portal/virtual-consultations/${room.id}/livekit-token`, {
      token: patUser1.token,
      body: {},
    });
    assert.equal(unpaidTokenRes.status, 402);

    // 11. Expired room blocks token issuance -> 409 ROOM_NOT_ACTIVE
    await pool.execute(`UPDATE virtual_consultation_rooms SET status = 'expired' WHERE id = ?`, [room.id]);
    const expiredTokenRes = await request(baseUrl, 'POST', `/api/virtual-consultations/rooms/${room.id}/livekit-token`, {
      token: docA1.token,
      body: {},
    });
    assert.equal(expiredTokenRes.status, 409);
    assert.equal(expiredTokenRes.json.error.code, 'ROOM_NOT_ACTIVE');
  } finally {
    if (origLiveKit.url === undefined) delete process.env.LIVEKIT_URL; else process.env.LIVEKIT_URL = origLiveKit.url;
    if (origLiveKit.key === undefined) delete process.env.LIVEKIT_API_KEY; else process.env.LIVEKIT_API_KEY = origLiveKit.key;
    if (origLiveKit.secret === undefined) delete process.env.LIVEKIT_API_SECRET; else process.env.LIVEKIT_API_SECRET = origLiveKit.secret;

    await new Promise((resolve) => server.close(resolve));

    for (const rel of createdFilePaths) {
      try {
        const abs = path.isAbsolute(rel) ? rel : path.resolve(__dirname, '../storage/patient_documents', rel);
        if (fs.existsSync(abs)) fs.unlinkSync(abs);
      } catch {}
    }

    if (createdRoomIds.length) {
      const rph = createdRoomIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM virtual_consultation_documents WHERE room_id IN (${rph})`, createdRoomIds);
      await pool.execute(`DELETE FROM virtual_consultation_messages WHERE room_id IN (${rph})`, createdRoomIds);
      await pool.execute(`DELETE FROM virtual_consultation_access_logs WHERE room_id IN (${rph})`, createdRoomIds);
      await pool.execute(`DELETE FROM virtual_consultation_access_tokens WHERE room_id IN (${rph})`, createdRoomIds);
      await pool.execute(`DELETE FROM virtual_consultation_consents WHERE room_id IN (${rph})`, createdRoomIds);
      await pool.execute(`DELETE FROM virtual_consultation_rooms WHERE id IN (${rph})`, createdRoomIds);
    }
    if (createdDocumentIds.length) {
      const dph = createdDocumentIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM patient_document_access_logs WHERE document_id IN (${dph})`, createdDocumentIds).catch(() => {});
      await pool.execute(`DELETE FROM patient_documents WHERE id IN (${dph})`, createdDocumentIds);
    }
    if (createdVisitIds.length) {
      const vph = createdVisitIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM patient_consents WHERE visit_id IN (${vph})`, createdVisitIds);
      await pool.execute(`DELETE FROM billing_events WHERE visit_id IN (${vph})`, createdVisitIds);
    }
    if (createdApptIds.length) {
      const aph = createdApptIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM appointment_calendar_syncs WHERE appointment_id IN (${aph})`, createdApptIds);
      await pool.execute(`DELETE FROM appointments WHERE id IN (${aph})`, createdApptIds);
    }
    if (createdVisitIds.length) {
      await pool.execute(`DELETE FROM visits WHERE id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
    }
    if (createdScheduleIds.length) {
      await pool.execute(`DELETE FROM staff_schedules WHERE id IN (${createdScheduleIds.map(() => '?').join(',')})`, createdScheduleIds);
    }
    if (createdPatientIds.length) {
      const pph = createdPatientIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM patient_guardians WHERE patient_id IN (${pph})`, createdPatientIds);
      await pool.execute(`DELETE FROM patient_portal_accounts WHERE patient_id IN (${pph})`, createdPatientIds);
      await pool.execute(`DELETE FROM patients WHERE id IN (${pph})`, createdPatientIds);
    }
    if (createdServiceIds.length) {
      const sph = createdServiceIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM service_prices WHERE service_id IN (${sph})`, createdServiceIds);
      await pool.execute(`DELETE FROM services WHERE id IN (${sph})`, createdServiceIds);
    }
    if (createdUserIds.length) {
      const uph = createdUserIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM notifications WHERE recipient_user_id IN (${uph})`, createdUserIds);
      await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${uph})`, createdUserIds);
      await pool.execute(`DELETE FROM user_sessions WHERE user_id IN (${uph})`, createdUserIds);
      await pool.execute(`DELETE FROM user_roles WHERE user_id IN (${uph})`, createdUserIds);
      await pool.execute(`DELETE FROM users WHERE id IN (${uph})`, createdUserIds);
    }
    if (createdDeptIds.length) {
      await pool.execute(`DELETE FROM departments WHERE id IN (${createdDeptIds.map(() => '?').join(',')})`, createdDeptIds);
    }
    if (createdFacilityIds.length) {
      const fph = createdFacilityIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM notifications WHERE facility_id IN (${fph})`, createdFacilityIds);
      await pool.execute(`DELETE FROM facilities WHERE id IN (${fph})`, createdFacilityIds);
    }
  }
});
