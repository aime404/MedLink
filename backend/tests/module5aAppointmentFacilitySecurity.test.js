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

function futureDateStr(daysAhead = 5) {
  const d = new Date(Date.now() + daysAhead * 86400000);
  return d.toISOString().slice(0, 10);
}

test('MEDLINK Module 5A — Appointment & Analytics Multi-Facility & Department Security (medlink_test)', async () => {
  const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
  assert.equal(dbRow.db, 'medlink_test', 'Tests MUST run exclusively against medlink_test');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const suffix = Date.now();
  const hash = bcrypt.hashSync('Password123!', 4);
  const apptDate = futureDateStr(7);

  const createdFacilityIds = [];
  const createdDeptIds = [];
  const createdServiceIds = [];
  const createdUserIds = [];
  const createdPatientIds = [];
  const createdApptIds = [];
  const createdVisitIds = [];

  try {
    const [fA] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`M5A-A-${suffix}`, `Module5A Facility A ${suffix}`]
    );
    const [fB] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`M5A-B-${suffix}`, `Module5A Facility B ${suffix}`]
    );
    const facA = fA.insertId;
    const facB = fB.insertId;
    createdFacilityIds.push(facA, facB);

    const [dA1] = await pool.execute(
      `INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`,
      [`M5A Dept A1 ${suffix}`, facA]
    );
    const [dA2] = await pool.execute(
      `INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`,
      [`M5A Dept A2 ${suffix}`, facA]
    );
    const [dB1] = await pool.execute(
      `INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`,
      [`M5A Dept B1 ${suffix}`, facB]
    );
    const deptA1 = dA1.insertId;
    const deptA2 = dA2.insertId;
    const deptB1 = dB1.insertId;
    createdDeptIds.push(deptA1, deptA2, deptB1);

    const [sA] = await pool.execute(
      `INSERT INTO services (rhic_code, name, service_type, is_active, facility_id) VALUES (?, ?, 'consultation', 1, ?)`,
      [`M5A-SA-${suffix}`, `M5A Consult A ${suffix}`, facA]
    );
    const [sB] = await pool.execute(
      `INSERT INTO services (rhic_code, name, service_type, is_active, facility_id) VALUES (?, ?, 'consultation', 1, ?)`,
      [`M5A-SB-${suffix}`, `M5A Consult B ${suffix}`, facB]
    );
    const svcA = sA.insertId;
    const svcB = sB.insertId;
    createdServiceIds.push(svcA, svcB);

    const [roleRows] = await pool.execute(
      `SELECT id, name FROM roles WHERE name IN ('receptionist', 'doctor', 'clinical_director', 'department_head')`
    );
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

    const recA = await createUser('m5a_rec_a', 'receptionist', [{ facilityId: facA, scopeType: 'facility' }]);
    const recB = await createUser('m5a_rec_b', 'receptionist', [{ facilityId: facB, scopeType: 'facility' }]);
    const recMulti = await createUser('m5a_rec_multi', 'receptionist', [
      { facilityId: facA, scopeType: 'facility' },
      { facilityId: facB, scopeType: 'facility' },
    ]);
    const docA = await createUser('m5a_doc_a', 'doctor', [{ facilityId: facA, scopeType: 'facility' }]);
    const docB = await createUser('m5a_doc_b', 'doctor', [{ facilityId: facB, scopeType: 'facility' }]);
    const cdA = await createUser('m5a_cd_a', 'clinical_director', [{ facilityId: facA, scopeType: 'facility' }]);
    const dhDeptA1 = await createUser('m5a_dh_d1', 'department_head', [
      { facilityId: facA, departmentId: deptA1, scopeType: 'department' },
    ]);

    const [pA] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, date_of_birth, sex, phone, registered_facility_id)
       VALUES (?, ?, '1991-05-12', 'M', '0788100001', ?)`,
      [`P-M5AA-${suffix}`, `M5A Patient A ${suffix}`, facA]
    );
    const [pB] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, date_of_birth, sex, phone, registered_facility_id)
       VALUES (?, ?, '1992-06-15', 'F', '0788100002', ?)`,
      [`P-M5AB-${suffix}`, `M5A Patient B ${suffix}`, facB]
    );
    const patA = pA.insertId;
    const patB = pB.insertId;
    createdPatientIds.push(patA, patB);

    // Create Facility A appointment & Facility B appointment
    const createARes = await request(baseUrl, 'POST', '/api/appointments', {
      token: recA.token,
      body: {
        patient_id: patA,
        department_id: deptA1,
        doctor_id: docA.id,
        service_id: svcA,
        appointment_date: apptDate,
        appointment_time: '09:00',
        reason: 'Facility A consultation',
      },
    });
    assert.equal(createARes.status, 201);
    const apptAId = createARes.json.data.appointment.id;
    createdApptIds.push(apptAId);
    assert.equal(Number(createARes.json.data.appointment.facility_id), facA);

    const createA2Res = await request(baseUrl, 'POST', '/api/appointments', {
      token: recA.token,
      body: {
        patient_id: patA,
        department_id: deptA2,
        doctor_id: docA.id,
        service_id: svcA,
        appointment_date: apptDate,
        appointment_time: '10:00',
        reason: 'Facility A Dept 2 consultation',
      },
    });
    assert.equal(createA2Res.status, 201);
    const apptA2Id = createA2Res.json.data.appointment.id;
    createdApptIds.push(apptA2Id);

    const createBRes = await request(baseUrl, 'POST', '/api/appointments', {
      token: recB.token,
      body: {
        patient_id: patB,
        department_id: deptB1,
        doctor_id: docB.id,
        service_id: svcB,
        appointment_date: apptDate,
        appointment_time: '09:30',
        reason: 'Facility B consultation',
      },
    });
    assert.equal(createBRes.status, 201);
    const apptBId = createBRes.json.data.appointment.id;
    createdApptIds.push(apptBId);
    assert.equal(Number(createBRes.json.data.appointment.facility_id), facB);

    // 1 & 2. Facility A lists only Facility A appointments; Facility B excluded & explicit ?facility_id=facB -> 403
    const listARes = await request(baseUrl, 'GET', `/api/appointments?date_from=${apptDate}&date_to=${apptDate}`, {
      token: recA.token,
    });
    assert.equal(listARes.status, 200);
    const listAIds = listARes.json.data.appointments.map((a) => a.id);
    assert.ok(listAIds.includes(apptAId));
    assert.ok(!listAIds.includes(apptBId), 'Facility A listing must exclude Facility B appointments');
    assert.equal(listARes.json.data.summary.scheduled, 2, 'Facility A summary must exclude Facility B counts');

    assert.equal(
      (await request(baseUrl, 'GET', `/api/appointments?facility_id=${facB}`, { token: recA.token })).status,
      403
    );

    // 3. Cross-facility appointment detail denied (403)
    assert.equal((await request(baseUrl, 'GET', `/api/appointments/${apptBId}`, { token: recA.token })).status, 403);

    // 4. Cross-facility appointment update denied (403)
    assert.equal(
      (await request(baseUrl, 'PATCH', `/api/appointments/${apptBId}`, {
        token: recA.token,
        body: { status: 'confirmed' },
      })).status,
      403
    );

    // 5. Cross-facility cancellation denied (403)
    assert.equal(
      (await request(baseUrl, 'POST', `/api/appointments/${apptBId}/cancel`, {
        token: recA.token,
        body: { reason: 'Unauthorized cross-facility cancel' },
      })).status,
      403
    );

    // 6. Cross-facility check-in denied (403)
    assert.equal(
      (await request(baseUrl, 'POST', `/api/appointments/${apptBId}/check-in`, {
        token: recA.token,
        body: {},
      })).status,
      403
    );

    // 7. Creation cannot use another facility's doctor (403)
    assert.equal(
      (await request(baseUrl, 'POST', '/api/appointments', {
        token: recA.token,
        body: {
          patient_id: patA,
          department_id: deptA1,
          doctor_id: docB.id,
          appointment_date: apptDate,
          appointment_time: '11:00',
        },
      })).status,
      403
    );

    // 8. Creation cannot use another facility's department or service (403)
    assert.equal(
      (await request(baseUrl, 'POST', '/api/appointments', {
        token: recA.token,
        body: {
          patient_id: patA,
          department_id: deptB1,
          appointment_date: apptDate,
          appointment_time: '11:30',
        },
      })).status,
      403
    );
    assert.equal(
      (await request(baseUrl, 'POST', '/api/appointments', {
        token: recA.token,
        body: {
          patient_id: patA,
          department_id: deptA1,
          service_id: svcB,
          appointment_date: apptDate,
          appointment_time: '12:00',
        },
      })).status,
      403
    );

    // 9. Manipulated facility_id cannot override trusted authorization on create or update
    assert.equal(
      (await request(baseUrl, 'POST', '/api/appointments', {
        token: recA.token,
        body: {
          facility_id: facB,
          patient_id: patA,
          department_id: deptA1,
          appointment_date: apptDate,
          appointment_time: '12:30',
        },
      })).status,
      403
    );
    assert.equal(
      (await request(baseUrl, 'PATCH', `/api/appointments/${apptAId}`, {
        token: recMulti.token,
        body: { facility_id: facB, notes: 'Attempt facility reassignment' },
      })).status,
      403
    );

    // 10. Multi-facility user retains legitimate access across Facility A & Facility B
    const multiList = await request(baseUrl, 'GET', `/api/appointments?date_from=${apptDate}&date_to=${apptDate}`, {
      token: recMulti.token,
    });
    assert.equal(multiList.status, 200);
    const multiIds = multiList.json.data.appointments.map((a) => a.id);
    assert.ok(multiIds.includes(apptAId));
    assert.ok(multiIds.includes(apptBId));

    // 11. Appointment analytics exclude unauthorized facilities & deny explicit ?facility_id=facB
    const analyticsA = await request(baseUrl, 'GET', `/api/admin/dashboard/appointments?from=${apptDate}&to=${apptDate}`, {
      token: cdA.token,
    });
    assert.equal(analyticsA.status, 200);
    assert.equal(analyticsA.json.data.summary.total, 2, 'Analytics must count only Facility A appointments');
    assert.equal(
      (await request(baseUrl, 'GET', `/api/admin/dashboard/appointments?facility_id=${facB}`, { token: cdA.token })).status,
      403
    );

    // 12. Department-scoped user sees only authorized department appointments & analytics
    const deptList = await request(baseUrl, 'GET', `/api/appointments?date_from=${apptDate}&date_to=${apptDate}`, {
      token: dhDeptA1.token,
    });
    assert.equal(deptList.status, 200);
    const deptApptIds = deptList.json.data.appointments.map((a) => a.id);
    assert.ok(deptApptIds.includes(apptAId));
    assert.ok(!deptApptIds.includes(apptA2Id), 'Department-scoped user must not see Dept A2 appointment');
    assert.equal((await request(baseUrl, 'GET', `/api/appointments/${apptA2Id}`, { token: dhDeptA1.token })).status, 403);

    const deptAnalytics = await request(baseUrl, 'GET', `/api/admin/dashboard/appointments?from=${apptDate}&to=${apptDate}`, {
      token: dhDeptA1.token,
    });
    assert.equal(deptAnalytics.status, 200, JSON.stringify(deptAnalytics.json));
    assert.equal(deptAnalytics.json.data.summary.total, 1);

    // 13. Authorized check-in succeeds and prevents duplicate check-in (409)
    const checkInRes = await request(baseUrl, 'POST', `/api/appointments/${apptAId}/check-in`, {
      token: recA.token,
      body: { visit_type: 'OPD', payer_type: 'self_pay' },
    });
    assert.equal(checkInRes.status, 201);
    const visitId = checkInRes.json.data.visit.id;
    createdVisitIds.push(visitId);
    assert.equal(checkInRes.json.data.appointment.status, 'checked_in');

    const dupCheckIn = await request(baseUrl, 'POST', `/api/appointments/${apptAId}/check-in`, {
      token: recA.token,
      body: { visit_type: 'OPD', payer_type: 'self_pay' },
    });
    assert.equal(dupCheckIn.status, 409);
  } finally {
    await new Promise((resolve) => server.close(resolve));

    if (createdUserIds.length) {
      await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
    }
    if (createdVisitIds.length) {
      await pool.execute(`DELETE FROM billing_events WHERE visit_id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
      await pool.execute(`DELETE FROM visit_queues WHERE visit_id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
      await pool.execute(`DELETE FROM visits WHERE id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
    }
    if (createdApptIds.length) {
      await pool.execute(`DELETE FROM appointment_calendar_syncs WHERE appointment_id IN (${createdApptIds.map(() => '?').join(',')})`, createdApptIds);
      await pool.execute(`DELETE FROM appointments WHERE id IN (${createdApptIds.map(() => '?').join(',')})`, createdApptIds);
    }
    if (createdPatientIds.length) {
      await pool.execute(`DELETE FROM patients WHERE id IN (${createdPatientIds.map(() => '?').join(',')})`, createdPatientIds);
    }
    if (createdServiceIds.length) {
      await pool.execute(`DELETE FROM services WHERE id IN (${createdServiceIds.map(() => '?').join(',')})`, createdServiceIds);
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
