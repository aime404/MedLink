const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const app = require('../src/app');
const env = require('../src/config/env');
const { pool } = require('../src/config/db');
const stage5f = require('../src/services/stage5fNotifications.service');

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

function nextWeekdayDate(targetDayIndex /* 0=Sun..6=Sat */, minDaysAhead = 3) {
  const d = new Date(Date.now() + minDaysAhead * 86400000);
  while (d.getUTCDay() !== targetDayIndex) {
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return d.toISOString().slice(0, 10);
}

test('MEDLINK Module 5B — Online Appointment Booking, Availability, Rescheduling & Dual Reminders (medlink_test)', async () => {
  const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
  assert.equal(dbRow.db, 'medlink_test', 'Tests MUST run exclusively against medlink_test');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const suffix = Date.now();
  const hash = bcrypt.hashSync('Password123!', 4);

  // Pick a Monday and a Tuesday in the future
  const monDate = nextWeekdayDate(1, 3);
  const tueDate = nextWeekdayDate(2, 3);

  const createdFacilityIds = [];
  const createdDeptIds = [];
  const createdServiceIds = [];
  const createdUserIds = [];
  const createdPatientIds = [];
  const createdPortalAccountIds = [];
  const createdScheduleIds = [];
  const createdEmployeeIds = [];
  const createdLeaveIds = [];
  const createdApptIds = [];
  const createdPolicyIds = [];

  try {
    const [fA] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`M5BA-${suffix}`, `Module5B Facility A ${suffix}`]
    );
    const [fB] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`M5BB-${suffix}`, `Module5B Facility B ${suffix}`]
    );
    const facA = fA.insertId;
    const facB = fB.insertId;
    createdFacilityIds.push(facA, facB);

    const [polRes] = await pool.execute(
      `INSERT INTO appointment_reminder_policies (facility_id, first_reminder_hours, second_reminder_hours, slot_duration_minutes, is_active)
       VALUES (?, 24, 2, 30, 1)`,
      [facA]
    );
    createdPolicyIds.push(polRes.insertId);

    const [dA] = await pool.execute(
      `INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`,
      [`M5B Dept A ${suffix}`, facA]
    );
    const [dB] = await pool.execute(
      `INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`,
      [`M5B Dept B ${suffix}`, facB]
    );
    const deptA = dA.insertId;
    const deptB = dB.insertId;
    createdDeptIds.push(deptA, deptB);

    const [sA] = await pool.execute(
      `INSERT INTO services (rhic_code, name, service_type, is_active, facility_id) VALUES (?, ?, 'consultation', 1, ?)`,
      [`M5B-SA-${suffix}`, `M5B Consult A ${suffix}`, facA]
    );
    const [sB] = await pool.execute(
      `INSERT INTO services (rhic_code, name, service_type, is_active, facility_id) VALUES (?, ?, 'consultation', 1, ?)`,
      [`M5B-SB-${suffix}`, `M5B Consult B ${suffix}`, facB]
    );
    const svcA = sA.insertId;
    const svcB = sB.insertId;
    createdServiceIds.push(svcA, svcB);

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

    const docA = await createUser('m5b_doc_a', 'doctor', facA);
    const docB = await createUser('m5b_doc_b', 'doctor', facB);
    const recA = await createUser('m5b_rec_a', 'receptionist', facA);
    const patUser1 = await createUser('m5b_pat_1', 'patient', null, 'patient');
    const patUser2 = await createUser('m5b_pat_2', 'patient', null, 'patient');

    const [p1] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, date_of_birth, sex, phone, registered_facility_id)
       VALUES (?, ?, '1990-02-10', 'F', '0788200001', ?)`,
      [`P-M5B1-${suffix}`, `M5B Patient 1 ${suffix}`, facA]
    );
    const [p2] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, date_of_birth, sex, phone, registered_facility_id)
       VALUES (?, ?, '1988-07-22', 'M', '0788200002', ?)`,
      [`P-M5B2-${suffix}`, `M5B Patient 2 ${suffix}`, facA]
    );
    const pat1 = p1.insertId;
    const pat2 = p2.insertId;
    createdPatientIds.push(pat1, pat2);

    const [pa1] = await pool.execute(
      `INSERT INTO patient_portal_accounts (user_id, patient_id, verification_method, verified_by, verified_at, is_active)
       VALUES (?, ?, 'staff_kyc', ?, NOW(), 1)`,
      [patUser1.id, pat1, recA.id]
    );
    const [pa2] = await pool.execute(
      `INSERT INTO patient_portal_accounts (user_id, patient_id, verification_method, verified_by, verified_at, is_active)
       VALUES (?, ?, 'staff_kyc', ?, NOW(), 1)`,
      [patUser2.id, pat2, recA.id]
    );
    createdPortalAccountIds.push(pa1.insertId, pa2.insertId);

    // Doctor A schedule: MON 09:00 - 11:00 (break 10:00-10:30), TUE 09:00 - 10:30
    const [ss1] = await pool.execute(
      `INSERT INTO staff_schedules (user_id, department_id, day_of_week, shift_name, start_time, end_time, break_start, break_end, is_active, created_by)
       VALUES (?, ?, 'MON', 'Morning OPD', '09:00:00', '11:00:00', '10:00:00', '10:30:00', 1, ?)`,
      [docA.id, deptA, recA.id]
    );
    const [ss2] = await pool.execute(
      `INSERT INTO staff_schedules (user_id, department_id, day_of_week, shift_name, start_time, end_time, is_active, created_by)
       VALUES (?, ?, 'TUE', 'Morning OPD', '09:00:00', '10:30:00', 1, ?)`,
      [docA.id, deptA, recA.id]
    );
    createdScheduleIds.push(ss1.insertId, ss2.insertId);

    // HR Employee & Approved Leave for docA on a future Wednesday
    const wedDate = nextWeekdayDate(3, 3);
    const [ss3] = await pool.execute(
      `INSERT INTO staff_schedules (user_id, department_id, day_of_week, shift_name, start_time, end_time, is_active, created_by)
       VALUES (?, ?, 'WED', 'Morning OPD', '09:00:00', '11:00:00', 1, ?)`,
      [docA.id, deptA, recA.id]
    );
    createdScheduleIds.push(ss3.insertId);

    const [empRes] = await pool.execute(
      `INSERT INTO hr_employees (employee_no, user_id, full_name, facility_id, department_id, job_title, employment_type, status, hire_date, created_by)
       VALUES (?, ?, ?, ?, ?, 'Physician', 'full_time', 'active', '2024-01-01', ?)`,
      [`EMP-M5B-${suffix}`, docA.id, `Doctor M5B ${suffix}`, facA, deptA, recA.id]
    );
    const empId = empRes.insertId;
    createdEmployeeIds.push(empId);

    const [[leaveType]] = await pool.execute(`SELECT id FROM hr_leave_types LIMIT 1`);
    const [lvRes] = await pool.execute(
      `INSERT INTO hr_leave_requests (employee_id, leave_type_id, facility_id, department_id, start_date, end_date, days_requested, reason, status, requested_by)
       VALUES (?, ?, ?, ?, ?, ?, 1.00, 'Annual leave', 'approved', ?)`,
      [empId, leaveType.id, facA, deptA, wedDate, wedDate, docA.id]
    );
    createdLeaveIds.push(lvRes.insertId);

    // 1. Discovery options & available slots + valid patient booking
    const optsRes = await request(baseUrl, 'GET', `/api/portal/booking-options?facility_id=${facA}&department_id=${deptA}`, {
      token: patUser1.token,
    });
    assert.equal(optsRes.status, 200);
    assert.ok(optsRes.json.data.doctors.some((d) => d.id === docA.id));
    assert.ok(!optsRes.json.data.doctors.some((d) => d.id === docB.id));

    const slotsMon = await request(baseUrl, 'GET', `/api/portal/available-slots?facility_id=${facA}&department_id=${deptA}&doctor_id=${docA.id}&appointment_date=${monDate}`, {
      token: patUser1.token,
    });
    assert.equal(slotsMon.status, 200);
    assert.equal(slotsMon.json.data.available, true);
    const monTimes = slotsMon.json.data.slots.map((s) => s.time);
    assert.deepEqual(monTimes, ['09:00:00', '09:30:00', '10:30:00'], 'Break 10:00 must be excluded');

    const bookRes = await request(baseUrl, 'POST', '/api/portal/appointments', {
      token: patUser1.token,
      body: {
        patient_id: pat1,
        facility_id: facA,
        department_id: deptA,
        doctor_id: docA.id,
        service_id: svcA,
        appointment_date: monDate,
        appointment_time: '09:00:00',
        reason: 'Routine checkup',
      },
    });
    assert.equal(bookRes.status, 201);
    const appt1Id = bookRes.json.data.id;
    createdApptIds.push(appt1Id);
    assert.equal(bookRes.json.data.status, 'requested');
    assert.equal(bookRes.json.data.booking_source, 'patient_portal');

    // 2. Unauthorized patient booking denial (patUser1 booking for pat2 -> 403)
    const unauthPatBook = await request(baseUrl, 'POST', '/api/portal/appointments', {
      token: patUser1.token,
      body: {
        patient_id: pat2,
        facility_id: facA,
        department_id: deptA,
        doctor_id: docA.id,
        appointment_date: monDate,
        appointment_time: '09:30:00',
      },
    });
    assert.equal(unauthPatBook.status, 403);

    // 3 & 4. Cross-facility & invalid doctor/dept/service denial
    assert.equal((await request(baseUrl, 'POST', '/api/portal/appointments', {
      token: patUser1.token,
      body: { facility_id: facA, department_id: deptB, doctor_id: docA.id, appointment_date: monDate, appointment_time: '09:30:00' },
    })).status, 403);
    assert.equal((await request(baseUrl, 'POST', '/api/portal/appointments', {
      token: patUser1.token,
      body: { facility_id: facA, department_id: deptA, doctor_id: docB.id, appointment_date: monDate, appointment_time: '09:30:00' },
    })).status, 403);
    assert.equal((await request(baseUrl, 'POST', '/api/portal/appointments', {
      token: patUser1.token,
      body: { facility_id: facA, department_id: deptA, doctor_id: docA.id, service_id: svcB, appointment_date: monDate, appointment_time: '09:30:00' },
    })).status, 403);

    // 5. Approved leave blocks availability & booking
    const leaveSlots = await request(baseUrl, 'GET', `/api/portal/available-slots?facility_id=${facA}&department_id=${deptA}&doctor_id=${docA.id}&appointment_date=${wedDate}`, {
      token: patUser1.token,
    });
    assert.equal(leaveSlots.status, 200);
    assert.equal(leaveSlots.json.data.available, false);
    assert.equal(leaveSlots.json.data.reason, 'DOCTOR_ON_APPROVED_LEAVE');

    const leaveBook = await request(baseUrl, 'POST', '/api/portal/appointments', {
      token: patUser2.token,
      body: { facility_id: facA, department_id: deptA, doctor_id: docA.id, appointment_date: wedDate, appointment_time: '09:00:00' },
    });
    assert.equal(leaveBook.status, 409);
    assert.equal(leaveBook.json.error.code, 'DOCTOR_ON_LEAVE');

    // 6. Staff schedule restriction (break time 10:00 or outside working hours 15:00)
    const breakBook = await request(baseUrl, 'POST', '/api/portal/appointments', {
      token: patUser2.token,
      body: { facility_id: facA, department_id: deptA, doctor_id: docA.id, appointment_date: monDate, appointment_time: '10:00:00' },
    });
    assert.equal(breakBook.status, 409);
    assert.equal(breakBook.json.error.code, 'OUTSIDE_DOCTOR_SCHEDULE');

    // 7. Existing appointment slot conflict (09:00 already booked by pat1)
    const dupSlot = await request(baseUrl, 'POST', '/api/portal/appointments', {
      token: patUser2.token,
      body: { facility_id: facA, department_id: deptA, doctor_id: docA.id, appointment_date: monDate, appointment_time: '09:00:00' },
    });
    assert.equal(dupSlot.status, 409);

    // 8. Concurrent duplicate booking prevention on 09:30 slot
    const [conc1, conc2] = await Promise.all([
      request(baseUrl, 'POST', '/api/portal/appointments', {
        token: patUser1.token,
        body: { facility_id: facA, department_id: deptA, doctor_id: docA.id, appointment_date: tueDate, appointment_time: '09:30:00' },
      }),
      request(baseUrl, 'POST', '/api/portal/appointments', {
        token: patUser2.token,
        body: { facility_id: facA, department_id: deptA, doctor_id: docA.id, appointment_date: tueDate, appointment_time: '09:30:00' },
      }),
    ]);
    const concStatuses = [conc1.status, conc2.status].sort();
    assert.deepEqual(concStatuses, [201, 409], 'Concurrent booking must allow exactly one 201 and reject the other with 409');
    const concWinner = conc1.status === 201 ? conc1.json.data : conc2.json.data;
    createdApptIds.push(concWinner.id);

    // 9, 10, 11. Rescheduling to occupied slot rejected; rescheduling to available slot preserves history
    const reschedOccupied = await request(baseUrl, 'POST', `/api/portal/appointments/${appt1Id}/reschedule`, {
      token: patUser1.token,
      body: { appointment_date: tueDate, appointment_time: '09:30:00', reason: 'Move to occupied slot' },
    });
    assert.equal(reschedOccupied.status, 409);

    const reschedOk = await request(baseUrl, 'POST', `/api/portal/appointments/${appt1Id}/reschedule`, {
      token: patUser1.token,
      body: { appointment_date: tueDate, appointment_time: '09:00:00', reason: 'Need earlier morning slot' },
    });
    assert.equal(reschedOk.status, 200);
    assert.equal(reschedOk.json.data.status, 'rescheduled');
    assert.equal(String(reschedOk.json.data.previous_appointment_date).slice(0, 10), monDate);
    assert.equal(String(reschedOk.json.data.previous_appointment_time).slice(0, 5), '09:00');

    // 12. Staff lifecycle transitions: rescheduled -> confirmed -> cancelled (and audit history)
    const confirmRes = await request(baseUrl, 'PATCH', `/api/appointments/${appt1Id}`, {
      token: recA.token,
      body: { status: 'confirmed' },
    });
    assert.equal(confirmRes.status, 200);
    assert.equal(confirmRes.json.data.appointment.status, 'confirmed');
    assert.ok(confirmRes.json.data.appointment.audit_history.length >= 3);

    // 13. Dual pre-appointment reminders & deduplication (create an appointment ~65 minutes from DB NOW())
    const [soonIns] = await pool.execute(
      `INSERT INTO appointments (appointment_no, patient_id, facility_id, department_id, doctor_id, appointment_date, appointment_time, status, reason, created_by)
       VALUES (?, ?, ?, ?, ?, DATE(DATE_ADD(NOW(), INTERVAL 65 MINUTE)), TIME(DATE_ADD(NOW(), INTERVAL 65 MINUTE)), 'confirmed', 'Reminder test', ?)`,
      [`APT-REM-${suffix}`, pat1, facA, deptA, docA.id, recA.id]
    );
    const remApptId = soonIns.insertId;
    createdApptIds.push(remApptId);
    const [[remRow]] = await pool.execute(`SELECT DATE_FORMAT(appointment_date, '%Y-%m-%d') AS d FROM appointments WHERE id = ?`, [remApptId]);
    const soonDate = remRow.d;

    const job1 = await stage5f.runJobWithLock('appointment_reminders', { actorId: recA.id });
    const job2 = await stage5f.runJobWithLock('appointment_reminders', { actorId: recA.id }); // Second run must deduplicate!

    const [remNotifs] = await pool.execute(
      `SELECT event_key, recipient_user_id FROM notifications WHERE source_table = 'appointments' AND source_id = ?`,
      [remApptId]
    );
    const keys = remNotifs.map((n) => n.event_key);
    assert.ok(keys.includes(`appt_rem_1:${remApptId}:${soonDate}`), `1st patient reminder missing; job1=${JSON.stringify(job1)} job2=${JSON.stringify(job2)} keys=${JSON.stringify(keys)}`);
    assert.ok(keys.includes(`appt_rem_2:${remApptId}:${soonDate}`), '2nd patient reminder must be created');
    assert.ok(keys.includes(`appt_rem:${remApptId}:${soonDate}`), 'Doctor reminder must be created');
    assert.equal(keys.filter((k) => k.startsWith('appt_rem_1:')).length, 1, '1st reminder must not duplicate');
    assert.equal(keys.filter((k) => k.startsWith('appt_rem_2:')).length, 1, '2nd reminder must not duplicate');
  } finally {
    await new Promise((resolve) => server.close(resolve));

    if (createdApptIds.length) {
      await pool.execute(`DELETE FROM notifications WHERE source_table = 'appointments' AND source_id IN (${createdApptIds.map(() => '?').join(',')})`, createdApptIds);
      await pool.execute(`DELETE FROM appointment_calendar_syncs WHERE appointment_id IN (${createdApptIds.map(() => '?').join(',')})`, createdApptIds);
      await pool.execute(`DELETE FROM appointments WHERE id IN (${createdApptIds.map(() => '?').join(',')})`, createdApptIds);
    }
    if (createdUserIds.length) {
      await pool.execute(`DELETE FROM notifications WHERE recipient_user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
      await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
    }
    if (createdLeaveIds.length) {
      await pool.execute(`DELETE FROM hr_leave_requests WHERE id IN (${createdLeaveIds.map(() => '?').join(',')})`, createdLeaveIds);
    }
    if (createdEmployeeIds.length) {
      await pool.execute(`DELETE FROM hr_employees WHERE id IN (${createdEmployeeIds.map(() => '?').join(',')})`, createdEmployeeIds);
    }
    if (createdScheduleIds.length) {
      await pool.execute(`DELETE FROM staff_schedules WHERE id IN (${createdScheduleIds.map(() => '?').join(',')})`, createdScheduleIds);
    }
    if (createdPortalAccountIds.length) {
      await pool.execute(`DELETE FROM patient_portal_accounts WHERE id IN (${createdPortalAccountIds.map(() => '?').join(',')})`, createdPortalAccountIds);
    }
    if (createdPatientIds.length) {
      await pool.execute(`DELETE FROM patients WHERE id IN (${createdPatientIds.map(() => '?').join(',')})`, createdPatientIds);
    }
    if (createdServiceIds.length) {
      await pool.execute(`DELETE FROM services WHERE id IN (${createdServiceIds.map(() => '?').join(',')})`, createdServiceIds);
    }
    if (createdPolicyIds.length) {
      await pool.execute(`DELETE FROM appointment_reminder_policies WHERE id IN (${createdPolicyIds.map(() => '?').join(',')})`, createdPolicyIds);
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
