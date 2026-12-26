const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const app = require('../src/app');
const env = require('../src/config/env');
const { pool, withTransaction } = require('../src/config/db');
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
  return { status: res.status, json, text };
}

function nextWeekdayDate(targetDayIndex, minDaysAhead = 3) {
  const d = new Date(Date.now() + minDaysAhead * 86400000);
  while (d.getUTCDay() !== targetDayIndex) {
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return d.toISOString().slice(0, 10);
}

test('MEDLINK Module 6B — Virtual Consultation Foundation, Consent, Payment Gate & Security (medlink_test)', async () => {
  const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
  assert.equal(dbRow.db, 'medlink_test', 'Tests MUST run exclusively against medlink_test');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const suffix = Date.now();
  const hash = bcrypt.hashSync('Password123!', 4);
  const monDate = nextWeekdayDate(1, 3);
  const tueDate = nextWeekdayDate(2, 3);

  const createdFacilityIds = [];
  const createdDeptIds = [];
  const createdServiceIds = [];
  const createdUserIds = [];
  const createdPatientIds = [];
  const createdPortalAccountIds = [];
  const createdScheduleIds = [];
  const createdApptIds = [];
  const createdRoomIds = [];
  const createdVisitIds = [];

  try {
    const [fA] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`M6BA-${suffix}`, `M6B Facility A ${suffix}`]
    );
    const [fB] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`M6BB-${suffix}`, `M6B Facility B ${suffix}`]
    );
    const facA = fA.insertId;
    const facB = fB.insertId;
    createdFacilityIds.push(facA, facB);

    const [dA] = await pool.execute(
      `INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`,
      [`M6B Telemed A ${suffix}`, facA]
    );
    const [dB] = await pool.execute(
      `INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`,
      [`M6B Telemed B ${suffix}`, facB]
    );
    const deptA = dA.insertId;
    const deptB = dB.insertId;
    createdDeptIds.push(deptA, deptB);

    // Configured virtual service with tariff (15000 RWF) + unpriced virtual service
    const [sPriced] = await pool.execute(
      `INSERT INTO services (rhic_code, name, service_type, is_active, facility_id) VALUES (?, ?, 'consultation', 1, ?)`,
      [`M6B-VC-${suffix}`, `Virtual Consultation ${suffix}`, facA]
    );
    const [sUnpriced] = await pool.execute(
      `INSERT INTO services (rhic_code, name, service_type, is_active, facility_id) VALUES (?, ?, 'consultation', 1, ?)`,
      [`M6B-UN-${suffix}`, `Unpriced Virtual Consultation ${suffix}`, facA]
    );
    const svcPriced = sPriced.insertId;
    const svcUnpriced = sUnpriced.insertId;
    createdServiceIds.push(svcPriced, svcUnpriced);

    await pool.execute(
      `INSERT INTO service_prices (service_id, tariff_group_id, price_level1, price_level2, price_level3, currency, is_active)
       VALUES (?, 1, 15000.00, 15000.00, 15000.00, 'RWF', 1)`,
      [svcPriced]
    );

    const [roleRows] = await pool.execute(
      `SELECT id, name FROM roles WHERE name IN ('doctor', 'receptionist', 'patient')`
    );
    const roleMap = Object.fromEntries(roleRows.map((r) => [r.name, r.id]));

    async function createUser(prefix, roleName, facilityId, userType = 'staff') {
      const email = `${prefix}_${suffix}@medlink.test`;
      const [uRes] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, primary_facility_id, is_active, account_status, user_type)
         VALUES (?, ?, ?, ?, 1, 'active', ?)`,
        [`${prefix} ${suffix}`, email, hash, facilityId, userType]
      );
      const uid = uRes.insertId;
      createdUserIds.push(uid);
      await pool.execute(
        `INSERT INTO user_roles (user_id, role_id, facility_id, scope_type, is_active)
         VALUES (?, ?, ?, ?, 1)`,
        [uid, roleMap[roleName], facilityId, facilityId ? 'facility' : 'unassigned']
      );
      const jti = crypto.randomUUID();
      await pool.execute(
        `INSERT INTO user_sessions (jti, user_id, last_activity_at, idle_expires_at, absolute_expires_at, status)
         VALUES (?, ?, NOW(), DATE_ADD(NOW(), INTERVAL 2 HOUR), DATE_ADD(NOW(), INTERVAL 8 HOUR), 'active')`,
        [jti, uid]
      );
      return { id: uid, email, token: makeToken(uid, email, roleName, jti) };
    }

    const docA1 = await createUser('m6b_doc_a1', 'doctor', facA);
    const docA2 = await createUser('m6b_doc_a2', 'doctor', facA);
    const docB = await createUser('m6b_doc_b', 'doctor', facB);
    const recA = await createUser('m6b_rec_a', 'receptionist', facA);
    const patUser1 = await createUser('m6b_pat_1', 'patient', null, 'patient');
    const guardianUser = await createUser('m6b_guard', 'patient', null, 'patient');

    const [p1] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, date_of_birth, sex, phone, registered_facility_id)
       VALUES (?, ?, '1991-03-15', 'F', '0788300001', ?)`,
      [`P-M6B1-${suffix}`, `M6B Patient 1 ${suffix}`, facA]
    );
    const [pChild] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, date_of_birth, sex, phone, registered_facility_id)
       VALUES (?, ?, '2018-04-20', 'M', '0788300002', ?)`,
      [`P-M6BC-${suffix}`, `M6B Child ${suffix}`, facA]
    );
    const pat1 = p1.insertId;
    const patChild = pChild.insertId;
    createdPatientIds.push(pat1, patChild);

    const [pa1] = await pool.execute(
      `INSERT INTO patient_portal_accounts (user_id, patient_id, verification_method, verified_by, verified_at, is_active)
       VALUES (?, ?, 'staff_kyc', ?, NOW(), 1)`,
      [patUser1.id, pat1, recA.id]
    );
    createdPortalAccountIds.push(pa1.insertId);

    await pool.execute(
      `INSERT INTO patient_guardians (patient_id, guardian_user_id, relationship, legal_basis, scope_mask, consent_status, valid_from, granted_by)
       VALUES (?, ?, 'parent', 'parent_minor', ?, 'active', NOW(), ?)`,
      [patChild, guardianUser.id, JSON.stringify({ appointments: true, consent: true }), recA.id]
    );

    const [ss1] = await pool.execute(
      `INSERT INTO staff_schedules (user_id, department_id, day_of_week, shift_name, start_time, end_time, is_active, created_by)
       VALUES (?, ?, 'MON', 'Telehealth', '09:00:00', '12:00:00', 1, ?)`,
      [docA1.id, deptA, recA.id]
    );
    const [ss2] = await pool.execute(
      `INSERT INTO staff_schedules (user_id, department_id, day_of_week, shift_name, start_time, end_time, is_active, created_by)
       VALUES (?, ?, 'TUE', 'Telehealth', '09:00:00', '12:00:00', 1, ?)`,
      [docA1.id, deptA, recA.id]
    );
    createdScheduleIds.push(ss1.insertId, ss2.insertId);

    // 1. Physical appointment remains unchanged (no virtual room created)
    const physRes = await request(baseUrl, 'POST', '/api/portal/appointments', {
      token: patUser1.token,
      body: {
        facility_id: facA,
        department_id: deptA,
        doctor_id: docA1.id,
        service_id: svcPriced,
        consultation_mode: 'in_person',
        appointment_date: monDate,
        appointment_time: '09:00:00',
      },
    });
    assert.equal(physRes.status, 201);
    createdApptIds.push(physRes.json.data.id);
    const [physRooms] = await pool.execute(`SELECT id FROM virtual_consultation_rooms WHERE appointment_id = ?`, [physRes.json.data.id]);
    assert.equal(physRooms.length, 0);

    // 2 & 7. Unpriced virtual service rejected safely (422 TARIFF_NOT_CONFIGURED)
    const unpricedRes = await request(baseUrl, 'POST', '/api/portal/appointments', {
      token: patUser1.token,
      body: {
        facility_id: facA,
        department_id: deptA,
        doctor_id: docA1.id,
        service_id: svcUnpriced,
        consultation_mode: 'virtual',
        appointment_date: monDate,
        appointment_time: '09:30:00',
      },
    });
    assert.equal(unpricedRes.status, 422);
    assert.equal(unpricedRes.json.error.code, 'TARIFF_NOT_CONFIGURED');

    // 3. Invalid doctor/facility rejected (403)
    const crossFacRes = await request(baseUrl, 'POST', '/api/portal/appointments', {
      token: patUser1.token,
      body: {
        facility_id: facA,
        department_id: deptA,
        doctor_id: docB.id,
        service_id: svcPriced,
        consultation_mode: 'virtual',
        appointment_date: monDate,
        appointment_time: '09:30:00',
      },
    });
    assert.equal(crossFacRes.status, 403);

    // 2 & 8. Valid virtual appointment creation with configured tariff
    const virtRes = await request(baseUrl, 'POST', '/api/portal/appointments', {
      token: patUser1.token,
      body: {
        facility_id: facA,
        department_id: deptA,
        doctor_id: docA1.id,
        service_id: svcPriced,
        consultation_mode: 'virtual',
        preparation_instructions: 'Test audio and keep recent lab reports ready',
        appointment_date: monDate,
        appointment_time: '10:00:00',
        reason: 'Follow-up virtual review',
      },
    });
    assert.equal(virtRes.status, 201);
    const virtApptId = virtRes.json.data.id;
    createdApptIds.push(virtApptId);

    const [[room1]] = await pool.execute(`SELECT * FROM virtual_consultation_rooms WHERE appointment_id = ?`, [virtApptId]);
    assert.ok(room1);
    assert.equal(room1.status, 'scheduled');
    createdRoomIds.push(room1.id);
    createdVisitIds.push(room1.visit_id);

    // Verify configured tariff applied in billing_events & NO consultation created yet
    const [[beRow]] = await pool.execute(`SELECT unit_price, gross_amount FROM billing_events WHERE visit_id = ? LIMIT 1`, [room1.visit_id]);
    assert.equal(Number(beRow.unit_price), 15000);
    const [conRows] = await pool.execute(`SELECT id FROM consultations WHERE visit_id = ?`, [room1.visit_id]);
    assert.equal(conRows.length, 0);

    // 4. Duplicate active room prevention for same appointment
    await assert.rejects(
      () => withTransaction((conn) =>
        virtualConsultSvc.createVirtualRoomForAppointmentTx(conn, {
          appointmentId: virtApptId,
          patientId: pat1,
          doctorId: docA1.id,
          departmentId: deptA,
          facilityId: facA,
          serviceId: svcPriced,
          actorId: recA.id,
        })
      ),
      (err) => err.code === 'DUPLICATE_VIRTUAL_ROOM'
    );

    // 5. Missing consent blocks entering waiting room (403 CONSENT_REQUIRED)
    const noConsentWait = await request(baseUrl, 'POST', `/api/portal/virtual-consultations/${room1.id}/wait`, {
      token: patUser1.token,
    });
    assert.equal(noConsentWait.status, 403);
    assert.equal(noConsentWait.json.error.code, 'CONSENT_REQUIRED');

    // Record consent -> now unpaid patient blocked by payment gate (402 PAYMENT_CLEARANCE_REQUIRED)
    const consentRes = await request(baseUrl, 'POST', `/api/portal/virtual-consultations/${room1.id}/consent`, {
      token: patUser1.token,
      body: { relationship: 'self' },
    });
    assert.equal(consentRes.status, 201);
    assert.equal(consentRes.json.data.consent_status, 'consented');

    // 9 & 11. Payment gate enforced (unpaid cannot enter waiting room)
    const unpaidWait = await request(baseUrl, 'POST', `/api/portal/virtual-consultations/${room1.id}/wait`, {
      token: patUser1.token,
    });
    assert.equal(unpaidWait.status, 402);
    assert.equal(unpaidWait.json.error.code, 'PAYMENT_CLEARANCE_REQUIRED');

    // 10. Approved emergency exception unlocks waiting room
    await pool.execute(`UPDATE visits SET is_emergency_exception = 1 WHERE id = ?`, [room1.visit_id]);

    // Consent withdrawal blocks waiting room again
    const withdrawRes = await request(baseUrl, 'POST', `/api/portal/virtual-consultations/${room1.id}/consent/withdraw`, {
      token: patUser1.token,
      body: { reason: 'Prefer to review terms first' },
    });
    assert.equal(withdrawRes.status, 200);
    assert.equal((await request(baseUrl, 'POST', `/api/portal/virtual-consultations/${room1.id}/wait`, { token: patUser1.token })).status, 403);

    // Re-consent -> enter waiting room succeeds
    await request(baseUrl, 'POST', `/api/portal/virtual-consultations/${room1.id}/consent`, { token: patUser1.token, body: {} });
    const waitOk = await request(baseUrl, 'POST', `/api/portal/virtual-consultations/${room1.id}/wait`, { token: patUser1.token });
    assert.equal(waitOk.status, 200);
    assert.equal(waitOk.json.data.status, 'waiting');

    // 12 & 13. Cross-facility & unauthorized doctor admission denied (403)
    assert.equal((await request(baseUrl, 'POST', `/api/virtual-consultations/rooms/${room1.id}/admit`, { token: docB.token })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/virtual-consultations/rooms/${room1.id}/admit`, { token: docA2.token })).status, 403);

    // 14. Concurrent admission attempts: 1 succeeds (200), 1 fails (409)
    const [adm1, adm2] = await Promise.all([
      request(baseUrl, 'POST', `/api/virtual-consultations/rooms/${room1.id}/admit`, { token: docA1.token }),
      request(baseUrl, 'POST', `/api/virtual-consultations/rooms/${room1.id}/admit`, { token: docA1.token }),
    ]);
    assert.deepEqual([adm1.status, adm2.status].sort(), [200, 409]);

    // 15. Short-lived one-time join token issuance + replay rejection
    const tokRes = await request(baseUrl, 'POST', `/api/portal/virtual-consultations/${room1.id}/join-token`, { token: patUser1.token });
    assert.equal(tokRes.status, 200);
    const joinTok = tokRes.json.data.join_token;
    assert.ok(joinTok);
    assert.equal((await request(baseUrl, 'POST', `/api/virtual-consultations/rooms/${room1.id}/consume-token`, {
      token: patUser1.token,
      body: { join_token: joinTok },
    })).status, 200);
    assert.equal((await request(baseUrl, 'POST', `/api/virtual-consultations/rooms/${room1.id}/consume-token`, {
      token: patUser1.token,
      body: { join_token: joinTok },
    })).status, 409);

    // Start & end consultation lifecycle
    assert.equal((await request(baseUrl, 'POST', `/api/virtual-consultations/rooms/${room1.id}/start`, { token: docA1.token })).status, 200);
    const endRes = await request(baseUrl, 'POST', `/api/virtual-consultations/rooms/${room1.id}/end`, { token: docA1.token });
    assert.equal(endRes.status, 200);
    assert.equal(endRes.json.data.status, 'completed');

    // 6 & 15b. Guardian booking + room cancellation/expiry + audit trail
    const guardVirt = await request(baseUrl, 'POST', '/api/portal/appointments', {
      token: guardianUser.token,
      body: {
        patient_id: patChild,
        facility_id: facA,
        department_id: deptA,
        doctor_id: docA1.id,
        service_id: svcPriced,
        consultation_mode: 'virtual',
        appointment_date: tueDate,
        appointment_time: '10:00:00',
      },
    });
    assert.equal(guardVirt.status, 201);
    createdApptIds.push(guardVirt.json.data.id);
    const [[room2]] = await pool.execute(`SELECT * FROM virtual_consultation_rooms WHERE appointment_id = ?`, [guardVirt.json.data.id]);
    createdRoomIds.push(room2.id);
    createdVisitIds.push(room2.visit_id);

    const guardConsent = await request(baseUrl, 'POST', `/api/portal/virtual-consultations/${room2.id}/consent`, {
      token: guardianUser.token,
      body: { relationship: 'parent' },
    });
    assert.equal(guardConsent.status, 201);
    assert.equal((await request(baseUrl, 'POST', `/api/virtual-consultations/rooms/${room2.id}/expire`, { token: docA1.token })).status, 200);

    // 16. Audit trail integrity
    const [logs] = await pool.execute(`SELECT event_type FROM virtual_consultation_access_logs WHERE room_id = ?`, [room1.id]);
    assert.ok(logs.length >= 6);
  } finally {
    await new Promise((resolve) => server.close(resolve));

    if (createdRoomIds.length) {
      const rph = createdRoomIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM virtual_consultation_access_logs WHERE room_id IN (${rph})`, createdRoomIds);
      await pool.execute(`DELETE FROM virtual_consultation_access_tokens WHERE room_id IN (${rph})`, createdRoomIds);
      await pool.execute(`DELETE FROM virtual_consultation_consents WHERE room_id IN (${rph})`, createdRoomIds);
      await pool.execute(`DELETE FROM virtual_consultation_rooms WHERE id IN (${rph})`, createdRoomIds);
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
