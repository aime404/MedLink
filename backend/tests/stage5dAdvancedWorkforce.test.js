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

test('MEDLINK Stage 5D — Advanced HR & Workforce Management (medlink_test)', async () => {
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
  const createdEmployeeIds = [];
  const createdTemplateIds = [];
  const createdAssignmentIds = [];
  const createdTargetIds = [];
  const createdOvertimeIds = [];
  const createdCredIds = [];
  const createdProgIds = [];
  const createdSessIds = [];
  const createdReviewIds = [];
  const createdPeriodIds = [];
  const createdRunIds = [];

  try {
    const [fA] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`[TEMP 5D] Fac A ${suffix}`, `F5DA${String(suffix).slice(-5)}`]
    );
    const [fB] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, is_active) VALUES (?, ?, 'clinic', 1)`,
      [`[TEMP 5D] Fac B ${suffix}`, `F5DB${String(suffix).slice(-5)}`]
    );
    const facA = fA.insertId;
    const facB = fB.insertId;
    createdFacilityIds.push(facA, facB);

    const [dA] = await pool.execute(
      `INSERT INTO departments (facility_id, name, type, is_active) VALUES (?, ?, 'clinical', 1)`,
      [facA, `[TEMP 5D] ICU ${suffix}`]
    );
    const deptA = dA.insertId;
    createdDeptIds.push(deptA);

    const [roleRows] = await pool.execute(
      `SELECT id, name FROM roles WHERE name IN ('hr_officer', 'hr_manager', 'accountant', 'director_of_finance', 'doctor')`
    );
    const rolesByName = Object.fromEntries(roleRows.map((r) => [r.name, r.id]));

    async function makeUser(prefix, roleName, facId) {
      const email = `${prefix}_${suffix}@medlink.test`;
      const [u] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, is_active, account_status, token_version) VALUES (?, ?, ?, 1, 'active', 1)`,
        [`[TEMP 5D] ${prefix}`, email, hash]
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

    const hrOfficer = await makeUser('5d_hr_off', 'hr_officer', facA);
    const hrManager = await makeUser('5d_hr_mgr', 'hr_manager', facA);
    const accountant = await makeUser('5d_acct', 'accountant', facA);
    const nurse1User = await makeUser('5d_nurse1', 'doctor', facA);
    const nurse2User = await makeUser('5d_nurse2', 'doctor', facA);

    // Register 2 employees (Nurse 1 & Nurse 2)
    const emp1Res = await request(baseUrl, 'POST', '/api/hr/employees', {
      token: hrOfficer.token,
      body: { employee_no: `N5D1-${String(suffix).slice(-5)}`, user_id: nurse1User.id, full_name: '[TEMP 5D] Nurse One', facility_id: facA, department_id: deptA, job_title: 'Registered Nurse', hire_date: '2026-01-01' },
    });
    const emp2Res = await request(baseUrl, 'POST', '/api/hr/employees', {
      token: hrOfficer.token,
      body: { employee_no: `N5D2-${String(suffix).slice(-5)}`, user_id: nurse2User.id, full_name: '[TEMP 5D] Nurse Two', facility_id: facA, department_id: deptA, job_title: 'Registered Nurse', hire_date: '2026-01-01' },
    });
    const emp1Id = emp1Res.json.data.id;
    const emp2Id = emp2Res.json.data.id;
    createdEmployeeIds.push(emp1Id, emp2Id);

    // =========================================================================
    // MODULE D: CREDENTIAL POLICY & VERIFICATION GATE
    // =========================================================================
    // Require verified licence for "Registered Nurse"
    const polRes = await request(baseUrl, 'PUT', '/api/stage5d/credential-policies', {
      token: hrManager.token,
      body: { facility_id: facA, job_title_pattern: 'Registered Nurse', requires_verified_licence: true },
    });
    assert.equal(polRes.status, 200);

    // Create shift templates
    const tplMorning = await request(baseUrl, 'POST', '/api/stage5d/shift-templates', {
      token: hrOfficer.token,
      body: { facility_id: facA, department_id: deptA, name: 'Morning Shift', shift_type: 'morning', start_time: '07:00:00', end_time: '15:00:00', duration_minutes: 480, min_rest_hours: 8 },
    });
    assert.equal(tplMorning.status, 201, tplMorning.text);
    const tplMorningId = tplMorning.json.data.id;
    createdTemplateIds.push(tplMorningId);

    const tplNight = await request(baseUrl, 'POST', '/api/stage5d/shift-templates', {
      token: hrOfficer.token,
      body: { facility_id: facA, department_id: deptA, name: 'Night Shift', shift_type: 'night', start_time: '20:00:00', end_time: '06:00:00', duration_minutes: 600, min_rest_hours: 8 },
    });
    assert.equal(tplNight.status, 201);
    createdTemplateIds.push(tplNight.json.data.id);

    // Shift assignment for Nurse 1 MUST fail (409 CREDENTIAL_REQUIRED) before verified licence!
    const blockedShift = await request(baseUrl, 'POST', '/api/stage5d/shifts', {
      token: hrOfficer.token,
      body: { facility_id: facA, department_id: deptA, employee_id: emp1Id, template_id: tplMorningId, shift_date: '2026-12-20' },
    });
    assert.equal(blockedShift.status, 409);
    assert.equal(blockedShift.json.error.code, 'CREDENTIAL_REQUIRED');

    // Submit licences for both nurses
    const cred1 = await request(baseUrl, 'POST', '/api/stage5d/credentials', {
      token: nurse1User.token,
      body: { employee_id: emp1Id, credential_type: 'licence', institution: 'NCNM', award_name: 'RN Licence', licence_number: `RN1-${suffix}`, issue_date: '2025-01-01', expiry_date: '2027-12-31' },
    });
    const cred2 = await request(baseUrl, 'POST', '/api/stage5d/credentials', {
      token: nurse2User.token,
      body: { employee_id: emp2Id, credential_type: 'licence', institution: 'NCNM', award_name: 'RN Licence', licence_number: `RN2-${suffix}`, issue_date: '2025-01-01', expiry_date: '2027-12-31' },
    });
    createdCredIds.push(cred1.json.data.id, cred2.json.data.id);

    // hr_officer without hr.credentials.verify cannot verify (403); hr_manager verifies
    assert.equal((await request(baseUrl, 'POST', `/api/stage5d/credentials/${cred1.json.data.id}/verify`, {
      token: hrOfficer.token,
      body: { decision: 'verified' },
    })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/stage5d/credentials/${cred1.json.data.id}/verify`, {
      token: hrManager.token,
      body: { decision: 'verified', verification_notes: 'Checked registry' },
    })).status, 200);
    assert.equal((await request(baseUrl, 'POST', `/api/stage5d/credentials/${cred2.json.data.id}/verify`, {
      token: hrManager.token,
      body: { decision: 'verified', verification_notes: 'Checked registry' },
    })).status, 200);

    // =========================================================================
    // MODULE A & B: SHIFT SCHEDULING, CONFLICTS, SWAPS & COVERAGE
    // =========================================================================
    // Assign recurring 2-day morning shift to Nurse 1 (Dec 20 & Dec 21)
    const asg1 = await request(baseUrl, 'POST', '/api/stage5d/shifts', {
      token: hrOfficer.token,
      body: { facility_id: facA, department_id: deptA, employee_id: emp1Id, template_id: tplMorningId, shift_date: '2026-12-20', repeat_days: 2 },
    });
    assert.equal(asg1.status, 201, asg1.text);
    const asg1Ids = asg1.json.data.assignments.map((a) => a.id);
    createdAssignmentIds.push(...asg1Ids);

    // Overlap check: cannot assign overlapping shift on Dec 20
    const overlapRes = await request(baseUrl, 'POST', '/api/stage5d/shifts', {
      token: hrOfficer.token,
      body: { facility_id: facA, department_id: deptA, employee_id: emp1Id, template_id: tplMorningId, shift_date: '2026-12-20' },
    });
    assert.equal(overlapRes.status, 409);
    assert.equal(overlapRes.json.error.code, 'SHIFT_OVERLAP');

    // Rest-period check: Night shift on Dec 20 ends at Dec 21 06:00 (< 8 hrs before Dec 21 07:00)
    const restRes = await request(baseUrl, 'POST', '/api/stage5d/shifts', {
      token: hrOfficer.token,
      body: { facility_id: facA, department_id: deptA, employee_id: emp1Id, template_id: tplNight.json.data.id, shift_date: '2026-12-20' },
    });
    assert.equal(restRes.status, 409);
    assert.equal(restRes.json.error.code, 'REST_PERIOD_VIOLATION');

    // Approved leave conflict check
    const ltRes = await request(baseUrl, 'GET', '/api/hr/leave-types', { token: nurse2User.token });
    const annual = ltRes.json.data.find((t) => t.code === 'ANNUAL');
    const lvReq = await request(baseUrl, 'POST', '/api/hr/leave-requests', {
      token: nurse2User.token,
      body: { employee_id: emp2Id, leave_type_id: annual.id, start_date: '2026-12-22', end_date: '2026-12-22', days_requested: 1, reason: 'Rest' },
    });
    await request(baseUrl, 'POST', `/api/hr/leave-requests/${lvReq.json.data.id}/review`, { token: hrManager.token, body: { decision: 'approved' } });
    const leaveShiftRes = await request(baseUrl, 'POST', '/api/stage5d/shifts', {
      token: hrOfficer.token,
      body: { facility_id: facA, department_id: deptA, employee_id: emp2Id, template_id: tplMorningId, shift_date: '2026-12-22' },
    });
    assert.equal(leaveShiftRes.status, 409);
    assert.equal(leaveShiftRes.json.error.code, 'LEAVE_CONFLICT');

    // Assign Nurse 2 on Dec 23, then swap Dec 21 (Nurse 1) <-> Dec 23 (Nurse 2)
    const asg2 = await request(baseUrl, 'POST', '/api/stage5d/shifts', {
      token: hrOfficer.token,
      body: { facility_id: facA, department_id: deptA, employee_id: emp2Id, template_id: tplMorningId, shift_date: '2026-12-23' },
    });
    createdAssignmentIds.push(asg2.json.data.id);

    const swapRes = await request(baseUrl, 'POST', '/api/stage5d/shifts/swap', {
      token: hrOfficer.token,
      body: { assignment_a_id: asg1Ids[1], assignment_b_id: asg2.json.data.id, reason: 'Mutual schedule swap' },
    });
    assert.equal(swapRes.status, 200);

    // Status update requires reason (400 without, 200 with)
    assert.equal((await request(baseUrl, 'PATCH', `/api/stage5d/shifts/${asg1Ids[0]}/status`, {
      token: hrOfficer.token,
      body: { status: 'confirmed', reason: '' },
    })).status, 400);
    assert.equal((await request(baseUrl, 'PATCH', `/api/stage5d/shifts/${asg1Ids[0]}/status`, {
      token: hrOfficer.token,
      body: { status: 'confirmed', reason: 'Staff confirmed' },
    })).status, 200);

    // Module B: Staffing target (required = 3) & Coverage gap on 2026-12-20 (assigned = 1 -> gap = 2)
    const tgtRes = await request(baseUrl, 'POST', '/api/stage5d/staffing-targets', {
      token: hrManager.token,
      body: { facility_id: facA, department_id: deptA, shift_type: 'morning', required_role: 'Registered Nurse', required_count: 3, effective_from: '2026-12-01' },
    });
    assert.equal(tgtRes.status, 201);
    createdTargetIds.push(tgtRes.json.data.id);

    const covRes = await request(baseUrl, 'GET', `/api/stage5d/coverage?facility_id=${facA}&date=2026-12-20`, { token: hrOfficer.token });
    assert.equal(covRes.status, 200);
    assert.equal(covRes.json.data.items[0].required_count, 3);
    assert.equal(covRes.json.data.items[0].assigned_count, 1);
    assert.equal(covRes.json.data.items[0].gap, 2);
    assert.equal(covRes.json.data.items[0].is_understaffed, true);

    // =========================================================================
    // MODULE C: OVERTIME APPROVAL & PAYROLL INTEGRATION (NO DUPLICATES)
    // =========================================================================
    const otAppReq = await request(baseUrl, 'POST', '/api/stage5d/overtime', {
      token: nurse1User.token,
      body: { employee_id: emp1Id, shift_assignment_id: asg1Ids[0], work_date: '2026-12-20', start_time: '15:00:00', end_time: '18:00:00', requested_hours: 3, reason: 'ICU handover coverage' },
    });
    assert.equal(otAppReq.status, 201);
    createdOvertimeIds.push(otAppReq.json.data.id);

    // Pending overtime (2 hrs) — MUST NOT enter payroll!
    const otPendReq = await request(baseUrl, 'POST', '/api/stage5d/overtime', {
      token: nurse1User.token,
      body: { employee_id: emp1Id, work_date: '2026-12-21', start_time: '15:00:00', end_time: '17:00:00', requested_hours: 2, reason: 'Unapproved extra hours' },
    });
    createdOvertimeIds.push(otPendReq.json.data.id);

    // Self-approval blocked (403); hrManager approves 3 hrs
    assert.equal((await request(baseUrl, 'POST', `/api/stage5d/overtime/${otAppReq.json.data.id}/review`, {
      token: nurse1User.token,
      body: { decision: 'approved' },
    })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/stage5d/overtime/${otAppReq.json.data.id}/review`, {
      token: hrManager.token,
      body: { decision: 'approved', approved_hours: 3, decision_reason: 'Verified shift extension' },
    })).status, 200);

    // Configure payroll & run Dec 2026 -> MUST include ONLY 3 approved hrs (3 * 2,000 = 6,000)
    await request(baseUrl, 'PUT', `/api/hr/employees/${emp1Id}/payroll-config`, {
      token: accountant.token,
      body: { basic_salary: 200000, overtime_hourly_rate: 2000, effective_from: '2026-12-01' },
    });
    const per1 = await request(baseUrl, 'POST', '/api/hr/payroll/periods', {
      token: accountant.token,
      body: { period_code: `P5D1-${String(suffix).slice(-5)}`, period_name: '[TEMP 5D] Dec 2026', facility_id: facA, start_date: '2026-12-01', end_date: '2026-12-31' },
    });
    createdPeriodIds.push(per1.json.data.id);
    const run1 = await request(baseUrl, 'POST', '/api/hr/payroll/runs', {
      token: accountant.token,
      body: { period_id: per1.json.data.id, facility_id: facA },
    });
    assert.equal(run1.status, 201, run1.text);
    createdRunIds.push(run1.json.data.id);
    assert.equal(Number(run1.json.data.items[0].overtime_amount), 6000);

    // Second period/run in same date range MUST NOT double-count the same approved overtime!
    const per2 = await request(baseUrl, 'POST', '/api/hr/payroll/periods', {
      token: accountant.token,
      body: { period_code: `P5D2-${String(suffix).slice(-5)}`, period_name: '[TEMP 5D] Dec 2026 Sup', facility_id: facA, start_date: '2026-12-01', end_date: '2026-12-31' },
    });
    createdPeriodIds.push(per2.json.data.id);
    const run2 = await request(baseUrl, 'POST', '/api/hr/payroll/runs', {
      token: accountant.token,
      body: { period_id: per2.json.data.id, facility_id: facA },
    });
    createdRunIds.push(run2.json.data.id);
    assert.equal(Number(run2.json.data.items[0].overtime_amount), 0, 'Approved overtime already stamped to run1 must NOT double-post');

    // =========================================================================
    // MODULE E & F & G: TRAINING, COMPETENCY, PERFORMANCE & ALERTS
    // =========================================================================
    const prog = await request(baseUrl, 'POST', '/api/stage5d/training/programmes', {
      token: hrOfficer.token,
      body: { facility_id: facA, title: 'ICU Life Support', required_job_title: 'Registered Nurse', refresher_months: 12 },
    });
    assert.equal(prog.status, 201);
    createdProgIds.push(prog.json.data.id);

    const sess = await request(baseUrl, 'POST', '/api/stage5d/training/sessions', {
      token: hrOfficer.token,
      body: { programme_id: prog.json.data.id, session_date: '2026-12-18', trainer_name: 'Dr. Trainer', location: 'Sim Lab' },
    });
    createdSessIds.push(sess.json.data.id);

    const enr = await request(baseUrl, 'POST', '/api/stage5d/training/enrolments', {
      token: hrOfficer.token,
      body: { session_id: sess.json.data.id, employee_id: emp1Id, attendance_status: 'attended', completion_status: 'completed', certificate_ref: 'CERT-5D' },
    });
    assert.equal(enr.status, 200);

    const comp = await request(baseUrl, 'POST', '/api/stage5d/training/competencies', {
      token: hrOfficer.token,
      body: { programme_id: prog.json.data.id, employee_id: emp1Id, assessment_date: '2026-12-19', result: 'competent', notes: 'Passed practical' },
    });
    assert.equal(comp.status, 201);

    // Performance review + self-only acknowledgement
    const rev = await request(baseUrl, 'POST', '/api/stage5d/performance-reviews', {
      token: hrManager.token,
      body: { employee_id: emp1Id, review_period_label: 'Q4 2026', review_date: '2026-12-24', rating: 5, feedback: 'Excellent ICU care', status: 'submitted' },
    });
    assert.equal(rev.status, 201);
    createdReviewIds.push(rev.json.data.id);

    // Nurse 2 cannot see or acknowledge Nurse 1's review
    const n2Reviews = await request(baseUrl, 'GET', '/api/stage5d/performance-reviews', { token: nurse2User.token });
    assert.equal(n2Reviews.json.data.some((r) => r.id === rev.json.data.id), false);
    assert.equal((await request(baseUrl, 'POST', `/api/stage5d/performance-reviews/${rev.json.data.id}/acknowledge`, { token: nurse2User.token })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/stage5d/performance-reviews/${rev.json.data.id}/acknowledge`, {
      token: nurse1User.token,
      body: { employee_comments: 'Thank you' },
    })).status, 200);

    // Alerts
    const alertsRes = await request(baseUrl, 'GET', `/api/stage5d/alerts?facility_id=${facA}`, { token: hrOfficer.token });
    assert.equal(alertsRes.status, 200);
    assert.ok(alertsRes.json.data.unapproved_overtime.length >= 1);
    assert.ok(alertsRes.json.data.coverage_gaps.length >= 1);
  } finally {
    try {
      if (createdReviewIds.length) {
        await pool.execute(`DELETE FROM hr_performance_reviews WHERE id IN (${createdReviewIds.map(() => '?').join(',')})`, createdReviewIds);
      }
      if (createdProgIds.length) {
        const pph = createdProgIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM hr_competency_assessments WHERE programme_id IN (${pph})`, createdProgIds);
        if (createdSessIds.length) {
          const sph = createdSessIds.map(() => '?').join(',');
          await pool.execute(`DELETE FROM hr_training_enrolments WHERE session_id IN (${sph})`, createdSessIds);
          await pool.execute(`DELETE FROM hr_training_sessions WHERE id IN (${sph})`, createdSessIds);
        }
        await pool.execute(`DELETE FROM hr_training_programmes WHERE id IN (${pph})`, createdProgIds);
      }
      if (createdOvertimeIds.length) {
        await pool.execute(`DELETE FROM hr_overtime_requests WHERE id IN (${createdOvertimeIds.map(() => '?').join(',')})`, createdOvertimeIds);
      }
      if (createdRunIds.length) {
        const rph = createdRunIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM payroll_run_items WHERE run_id IN (${rph})`, createdRunIds);
        await pool.execute(`DELETE FROM payroll_runs WHERE id IN (${rph})`, createdRunIds);
      }
      if (createdPeriodIds.length) {
        await pool.execute(`DELETE FROM payroll_periods WHERE id IN (${createdPeriodIds.map(() => '?').join(',')})`, createdPeriodIds);
      }
      if (createdTargetIds.length) {
        await pool.execute(`DELETE FROM hr_staffing_targets WHERE id IN (${createdTargetIds.map(() => '?').join(',')})`, createdTargetIds);
      }
      if (createdAssignmentIds.length) {
        const aph = createdAssignmentIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM hr_shift_audit_events WHERE assignment_id IN (${aph})`, createdAssignmentIds);
        await pool.execute(`DELETE FROM hr_shift_assignments WHERE id IN (${aph})`, createdAssignmentIds);
      }
      if (createdTemplateIds.length) {
        await pool.execute(`DELETE FROM hr_shift_templates WHERE id IN (${createdTemplateIds.map(() => '?').join(',')})`, createdTemplateIds);
      }
      if (createdCredIds.length) {
        await pool.execute(`DELETE FROM hr_staff_credentials WHERE id IN (${createdCredIds.map(() => '?').join(',')})`, createdCredIds);
      }
      if (createdFacilityIds.length) {
        await pool.execute(`DELETE FROM hr_facility_credential_policies WHERE facility_id IN (${createdFacilityIds.map(() => '?').join(',')})`, createdFacilityIds);
      }
      if (createdEmployeeIds.length) {
        const eph = createdEmployeeIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM payroll_employee_configs WHERE employee_id IN (${eph})`, createdEmployeeIds);
        await pool.execute(`DELETE FROM hr_leave_requests WHERE employee_id IN (${eph})`, createdEmployeeIds);
        await pool.execute(`DELETE FROM hr_leave_balances WHERE employee_id IN (${eph})`, createdEmployeeIds);
        await pool.execute(`DELETE FROM hr_attendance WHERE employee_id IN (${eph})`, createdEmployeeIds);
        await pool.execute(`DELETE FROM hr_contracts WHERE employee_id IN (${eph})`, createdEmployeeIds);
        await pool.execute(`DELETE FROM hr_employees WHERE id IN (${eph})`, createdEmployeeIds);
      }
      if (createdUserIds.length) {
        const uph = createdUserIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM user_sessions WHERE user_id IN (${uph})`, createdUserIds);
        await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${uph})`, createdUserIds);
        await pool.execute(`DELETE FROM user_roles WHERE user_id IN (${uph})`, createdUserIds);
        await pool.execute(`DELETE FROM users WHERE id IN (${uph})`, createdUserIds);
      }
      if (createdDeptIds.length) {
        await pool.execute(`DELETE FROM departments WHERE id IN (${createdDeptIds.map(() => '?').join(',')})`, createdDeptIds);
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
