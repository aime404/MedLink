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

test('MEDLINK Stage P2 — Guardian Portal Permissions & Receptionist Arrival Handoff (medlink_test)', async () => {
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
  const createdGuardianLinks = [];
  const createdApptIds = [];

  try {
    // 1. Verify guardian role has portal.self.view and portal.appointments.manage
    const [permRows] = await pool.execute(
      `SELECT p.permission_code
       FROM roles r
       JOIN role_permissions rp ON rp.role_id = r.id
       JOIN permissions p ON p.id = rp.permission_id
       WHERE r.name = 'guardian'
         AND p.permission_code IN ('portal.self.view', 'portal.appointments.manage')`
    );
    const guardianPerms = permRows.map((r) => r.permission_code);
    assert.ok(guardianPerms.includes('portal.self.view'), 'guardian must have portal.self.view');
    assert.ok(guardianPerms.includes('portal.appointments.manage'), 'guardian must have portal.appointments.manage');

    // 2. Setup Facilities, Departments, Services
    const [fA] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`P2-A-${suffix}`, `StageP2 Facility A ${suffix}`]
    );
    const [fB] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`P2-B-${suffix}`, `StageP2 Facility B ${suffix}`]
    );
    const facA = fA.insertId;
    const facB = fB.insertId;
    createdFacilityIds.push(facA, facB);

    const [dA] = await pool.execute(
      `INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`,
      [`P2 Dept A ${suffix}`, facA]
    );
    const [dB] = await pool.execute(
      `INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`,
      [`P2 Dept B ${suffix}`, facB]
    );
    const deptA = dA.insertId;
    const deptB = dB.insertId;
    createdDeptIds.push(deptA, deptB);

    const [sA] = await pool.execute(
      `INSERT INTO services (rhic_code, name, service_type, is_active, facility_id) VALUES (?, ?, 'consultation', 1, ?)`,
      [`P2-SA-${suffix}`, `P2 Consult A ${suffix}`, facA]
    );
    const svcA = sA.insertId;
    createdServiceIds.push(svcA);

    // 3. Create Guardian user and Receptionist user
    const [roleRows] = await pool.execute(`SELECT id, name FROM roles WHERE name IN ('guardian', 'receptionist')`);
    const roleMap = Object.fromEntries(roleRows.map((r) => [r.name, r.id]));

    async function createUser(prefix, roleName, userType, assignments) {
      const email = `${prefix}_${suffix}@medlink.test`;
      const primaryFac = assignments[0]?.facilityId || null;
      const [uRes] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, primary_facility_id, is_active, account_status, user_type)
         VALUES (?, ?, ?, ?, 1, 'active', ?)`,
        [`${prefix} ${suffix}`, email, hash, primaryFac, userType]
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

    const guardianUser = await createUser('p2_guard', 'guardian', 'patient', [{ facilityId: null, scopeType: 'unassigned' }]);
    const recA = await createUser('p2_rec_a', 'receptionist', 'staff', [{ facilityId: facA, scopeType: 'facility' }]);

    // 4. Create dependant patient & unrelated patient
    const [pDep] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, date_of_birth, sex, phone, registered_facility_id)
       VALUES (?, ?, '2018-04-12', 'F', '0788300001', ?)`,
      [`P2D-${shortSuffix}`, `P2 Dependant ${suffix}`, facA]
    );
    const [pOther] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, date_of_birth, sex, phone, registered_facility_id)
       VALUES (?, ?, '1988-09-01', 'M', '0788300002', ?)`,
      [`P2O-${shortSuffix}`, `P2 Other ${suffix}`, facB]
    );
    const patDep = pDep.insertId;
    const patOther = pOther.insertId;
    createdPatientIds.push(patDep, patOther);

    const [pgRes] = await pool.execute(
      `INSERT INTO patient_guardians (patient_id, guardian_user_id, relationship, legal_basis, scope_mask, consent_status, valid_from)
       VALUES (?, ?, 'parent', 'parent_minor', '{"portal":true,"appointments":true}', 'active', DATE_SUB(NOW(), INTERVAL 1 DAY))`,
      [patDep, guardianUser.id]
    );
    createdGuardianLinks.push(pgRes.insertId);

    // 5. Guardian Portal Access Tests
    const guardMe = await request(baseUrl, 'GET', `/api/portal/me?patient_id=${patDep}`, { token: guardianUser.token });
    assert.equal(guardMe.status, 200, `Expected guardian /portal/me to return 200, got ${guardMe.status}: ${guardMe.text}`);
    assert.equal(guardMe.json?.data?.profile?.id, patDep);
    assert.ok(Array.isArray(guardMe.json?.data?.dependents) && guardMe.json.data.dependents.length >= 1);

    const guardBookingOpts = await request(baseUrl, 'GET', `/api/portal/booking-options?patient_id=${patDep}`, { token: guardianUser.token });
    assert.equal(guardBookingOpts.status, 200, 'Guardian can access portal booking options');

    const guardCross = await request(baseUrl, 'GET', `/api/portal/me?patient_id=${patOther}`, { token: guardianUser.token });
    assert.equal(guardCross.status, 403, 'Guardian cannot access unrelated patient');

    // 6. Receptionist Eligible Arrivals Facility Scoping
    const apptDate = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const [aA] = await pool.execute(
      `INSERT INTO appointments (appointment_no, patient_id, facility_id, department_id, service_id, appointment_date, appointment_time, status, created_by)
       VALUES (?, ?, ?, ?, ?, ?, '09:30:00', 'confirmed', ?)`,
      [`AP2A-${shortSuffix}`, patDep, facA, deptA, svcA, apptDate, recA.id]
    );
    const [aB] = await pool.execute(
      `INSERT INTO appointments (appointment_no, patient_id, facility_id, department_id, service_id, appointment_date, appointment_time, status, created_by)
       VALUES (?, ?, ?, ?, ?, ?, '10:30:00', 'confirmed', ?)`,
      [`AP2B-${shortSuffix}`, patOther, facB, deptB, svcA, apptDate, recA.id]
    );
    const apptA = aA.insertId;
    const apptB = aB.insertId;
    createdApptIds.push(apptA, apptB);

    const eligRes = await request(baseUrl, 'GET', `/api/visits/eligible-appointments`, { token: recA.token });
    assert.equal(eligRes.status, 200);
    const eligIds = (eligRes.json?.data?.appointments || []).map((a) => a.id);
    assert.ok(eligIds.includes(apptA), 'Receptionist sees Facility A scheduled arrival');
    assert.ok(!eligIds.includes(apptB), 'Receptionist must NOT see Facility B scheduled arrival');
  } finally {
    if (createdApptIds.length) {
      await pool.execute(`DELETE FROM appointments WHERE id IN (${createdApptIds.map(() => '?').join(',')})`, createdApptIds);
    }
    if (createdGuardianLinks.length) {
      await pool.execute(`DELETE FROM patient_guardians WHERE id IN (${createdGuardianLinks.map(() => '?').join(',')})`, createdGuardianLinks);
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
