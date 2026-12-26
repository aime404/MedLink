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

test('MEDLINK Stage 5E — Hospital Operations Integration, Approval Center & Alerts (medlink_test)', async () => {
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
  const createdTargetIds = [];
  const createdOvertimeIds = [];
  const createdPeriodIds = [];
  const createdRunIds = [];
  const createdPrIds = [];
  const createdAlertIds = [];

  try {
    const [fA] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`[TEMP 5E] Fac A ${suffix}`, `F5EA${String(suffix).slice(-5)}`]
    );
    const [fB] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, is_active) VALUES (?, ?, 'clinic', 1)`,
      [`[TEMP 5E] Fac B ${suffix}`, `F5EB${String(suffix).slice(-5)}`]
    );
    const facA = fA.insertId;
    const facB = fB.insertId;
    createdFacilityIds.push(facA, facB);

    const [dA1] = await pool.execute(
      `INSERT INTO departments (facility_id, name, type, is_active) VALUES (?, ?, 'clinical', 1)`,
      [facA, `[TEMP 5E] Dept A1 ${suffix}`]
    );
    const [dA2] = await pool.execute(
      `INSERT INTO departments (facility_id, name, type, is_active) VALUES (?, ?, 'clinical', 1)`,
      [facA, `[TEMP 5E] Dept A2 ${suffix}`]
    );
    const deptA1 = dA1.insertId;
    const deptA2 = dA2.insertId;
    createdDeptIds.push(deptA1, deptA2);

    const [roleRows] = await pool.execute(
      `SELECT id, name FROM roles WHERE name IN ('managing_director', 'director_of_finance', 'hr_manager', 'hr_officer', 'accountant', 'procurement_officer', 'department_head', 'doctor')`
    );
    const rolesByName = Object.fromEntries(roleRows.map((r) => [r.name, r.id]));

    async function makeUser(prefix, roleName, facId, deptId = null) {
      const email = `${prefix}_${suffix}@medlink.test`;
      const [u] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, is_active, account_status, token_version) VALUES (?, ?, ?, 1, 'active', 1)`,
        [`[TEMP 5E] ${prefix}`, email, hash]
      );
      const userId = u.insertId;
      createdUserIds.push(userId);
      await pool.execute(
        `INSERT INTO user_roles (user_id, role_id, facility_id, department_id, scope_type, is_active) VALUES (?, ?, ?, ?, ?, 1)`,
        [userId, rolesByName[roleName], facId, deptId, deptId ? 'department' : 'facility']
      );
      const jti = crypto.randomUUID();
      await pool.execute(
        `INSERT INTO user_sessions (jti, user_id, last_activity_at, idle_expires_at, absolute_expires_at, status)
         VALUES (?, ?, NOW(), DATE_ADD(NOW(), INTERVAL 2 HOUR), DATE_ADD(NOW(), INTERVAL 8 HOUR), 'active')`,
        [jti, userId]
      );
      return { id: userId, email, token: makeToken(userId, email, roleName, jti) };
    }

    const mdUser = await makeUser('5e_md', 'managing_director', facA);
    const dofUser = await makeUser('5e_dof', 'director_of_finance', facA);
    const hrMgr = await makeUser('5e_hrmgr', 'hr_manager', facA);
    const hrOff = await makeUser('5e_hroff', 'hr_officer', facA);
    const acctUser = await makeUser('5e_acct', 'accountant', facA);
    const procOff = await makeUser('5e_proc', 'procurement_officer', facA);
    const deptHead1 = await makeUser('5e_dh1', 'department_head', facA, deptA1);
    const staffUser = await makeUser('5e_staff', 'doctor', facA);
    const facBUser = await makeUser('5e_facb', 'managing_director', facB);

    // Seed employee, staffing target (understaffed), overtime request, payroll run, and PR
    const empRes = await request(baseUrl, 'POST', '/api/hr/employees', {
      token: hrOff.token,
      body: { employee_no: `E5E-${String(suffix).slice(-5)}`, user_id: staffUser.id, full_name: '[TEMP 5E] Clinician', facility_id: facA, department_id: deptA1, job_title: 'Medical Officer', hire_date: '2026-01-01' },
    });
    const empId = empRes.json.data.id;
    createdEmployeeIds.push(empId);

    const tgtRes = await request(baseUrl, 'POST', '/api/stage5d/staffing-targets', {
      token: hrMgr.token,
      body: { facility_id: facA, department_id: deptA1, shift_type: 'morning', required_role: 'Medical Officer', required_count: 2, effective_from: '2026-12-01' },
    });
    createdTargetIds.push(tgtRes.json.data.id);

    const otRes = await request(baseUrl, 'POST', '/api/stage5d/overtime', {
      token: staffUser.token,
      body: { employee_id: empId, work_date: '2026-12-25', start_time: '16:00:00', end_time: '18:00:00', requested_hours: 2, reason: 'Emergency ward' },
    });
    createdOvertimeIds.push(otRes.json.data.id);

    await request(baseUrl, 'PUT', `/api/hr/employees/${empId}/payroll-config`, {
      token: acctUser.token,
      body: { basic_salary: 250000, overtime_hourly_rate: 1500, effective_from: '2026-12-01' },
    });
    const perRes = await request(baseUrl, 'POST', '/api/hr/payroll/periods', {
      token: acctUser.token,
      body: { period_code: `P5E-${String(suffix).slice(-5)}`, period_name: '[TEMP 5E] Dec 2026', facility_id: facA, start_date: '2026-12-01', end_date: '2026-12-31' },
    });
    createdPeriodIds.push(perRes.json.data.id);
    const runRes = await request(baseUrl, 'POST', '/api/hr/payroll/runs', {
      token: acctUser.token,
      body: { period_id: perRes.json.data.id, facility_id: facA },
    });
    createdRunIds.push(runRes.json.data.id);

    const prRes = await request(baseUrl, 'POST', '/api/procurement/purchase-requests', {
      token: procOff.token,
      body: { facility_id: facA, department_id: deptA1, priority: 'high', justification: 'Urgent supplies', items: [{ item_category: 'consumable', item_description: 'Gloves', quantity: 10 }] },
    });
    createdPrIds.push(prRes.json.data.id);

    // =========================================================================
    // 1. MODULE A — UNIFIED OPERATIONS DASHBOARD & ROLE BOUNDARIES
    // =========================================================================
    const mdOv = await request(baseUrl, 'GET', `/api/stage5e/overview?facility_id=${facA}`, { token: mdUser.token });
    assert.equal(mdOv.status, 200, mdOv.text);
    assert.ok(mdOv.json.data.workforce_operations.unapproved_overtime_count >= 1);
    assert.ok(mdOv.json.data.inventory_and_procurement.unvalued_sku_count >= 5);

    // HR Manager lacks finance.reports.view -> financial_operations MUST be restricted
    const hrOv = await request(baseUrl, 'GET', `/api/stage5e/overview?facility_id=${facA}`, { token: hrMgr.token });
    assert.equal(hrOv.status, 200);
    assert.equal(hrOv.json.data.financial_operations.restricted, true);

    // Cross-facility access denied (403)
    assert.equal((await request(baseUrl, 'GET', `/api/stage5e/overview?facility_id=${facA}`, { token: facBUser.token })).status, 403);

    // =========================================================================
    // 2. MODULE B — DEPARTMENT MANAGEMENT & SCOPING
    // =========================================================================
    const dh1Ok = await request(baseUrl, 'GET', `/api/stage5e/departments/${deptA1}`, { token: deptHead1.token });
    assert.equal(dh1Ok.status, 200, dh1Ok.text);
    assert.equal(dh1Ok.json.data.staff.active_staff, 1);

    // Department Head 1 cannot access unassigned Dept A2 (403)
    const dh1Denied = await request(baseUrl, 'GET', `/api/stage5e/departments/${deptA2}`, { token: deptHead1.token });
    assert.equal(dh1Denied.status, 403);

    // =========================================================================
    // 3. MODULE C — CENTRALIZED APPROVAL CENTER (RBAC + SoD + NO DUPLICATES)
    // =========================================================================
    const appList = await request(baseUrl, 'GET', `/api/stage5e/approvals?facility_id=${facA}`, { token: dofUser.token });
    assert.equal(appList.status, 200);
    assert.ok(appList.json.data.some((i) => i.request_type === 'payroll_run' && i.id === runRes.json.data.id));

    // HR Officer cannot approve payroll_run (403); HR Manager cannot approve purchase_request (403); Accountant cannot self-approve payroll_run (403)
    assert.equal((await request(baseUrl, 'POST', '/api/stage5e/approvals/decide', {
      token: hrOff.token,
      body: { facility_id: facA, request_type: 'payroll_run', record_id: runRes.json.data.id, decision: 'approved' },
    })).status, 403);
    assert.equal((await request(baseUrl, 'POST', '/api/stage5e/approvals/decide', {
      token: hrMgr.token,
      body: { facility_id: facA, request_type: 'purchase_request', record_id: prRes.json.data.id, decision: 'approved' },
    })).status, 403);
    assert.equal((await request(baseUrl, 'POST', '/api/stage5e/approvals/decide', {
      token: acctUser.token,
      body: { facility_id: facA, request_type: 'payroll_run', record_id: runRes.json.data.id, decision: 'approved' },
    })).status, 403);

    // Self-approval blocked: staffUser (requester) cannot approve own overtime
    assert.equal((await request(baseUrl, 'POST', '/api/stage5e/approvals/decide', {
      token: staffUser.token,
      body: { facility_id: facA, request_type: 'overtime_request', record_id: otRes.json.data.id, decision: 'approved' },
    })).status, 403);

    // HR Manager approves overtime via Approval Center
    assert.equal((await request(baseUrl, 'POST', '/api/stage5e/approvals/decide', {
      token: hrMgr.token,
      body: { facility_id: facA, request_type: 'overtime_request', record_id: otRes.json.data.id, decision: 'approved' },
    })).status, 200);

    // DoF approves payroll_run via Approval Center; duplicate approval blocked (409)
    assert.equal((await request(baseUrl, 'POST', '/api/stage5e/approvals/decide', {
      token: dofUser.token,
      body: { facility_id: facA, request_type: 'payroll_run', record_id: runRes.json.data.id, decision: 'approved' },
    })).status, 200);
    assert.equal((await request(baseUrl, 'POST', '/api/stage5e/approvals/decide', {
      token: dofUser.token,
      body: { facility_id: facA, request_type: 'payroll_run', record_id: runRes.json.data.id, decision: 'approved' },
    })).status, 409);

    // MD approves purchase_request via Approval Center
    assert.equal((await request(baseUrl, 'POST', '/api/stage5e/approvals/decide', {
      token: mdUser.token,
      body: { facility_id: facA, request_type: 'purchase_request', record_id: prRes.json.data.id, decision: 'approved' },
    })).status, 200);

    // =========================================================================
    // 4. MODULE D — OPERATIONAL ALERTS, DEDUP, ESCALATION & RESOLUTION
    // =========================================================================
    const sync1 = await request(baseUrl, 'POST', '/api/stage5e/alerts/sync', { token: mdUser.token, body: { facility_id: facA } });
    assert.equal(sync1.status, 200);
    assert.ok(sync1.json.data.newly_created >= 1);

    // Second sync MUST NOT create duplicate alerts for same unresolved source
    const sync2 = await request(baseUrl, 'POST', '/api/stage5e/alerts/sync', { token: mdUser.token, body: { facility_id: facA } });
    assert.equal(sync2.status, 200);
    assert.equal(sync2.json.data.newly_created, 0);

    const alList = await request(baseUrl, 'GET', `/api/stage5e/alerts?facility_id=${facA}`, { token: mdUser.token });
    assert.equal(alList.status, 200);
    for (const a of alList.json.data) createdAlertIds.push(a.id);
    const targetAlert = alList.json.data.find((a) => a.alert_type === 'understaffed_shift' && a.source_id === tgtRes.json.data.id);
    assert.ok(targetAlert);

    // Acknowledge -> Escalate -> Resolve (requires notes)
    assert.equal((await request(baseUrl, 'POST', `/api/stage5e/alerts/${targetAlert.id}/transition`, {
      token: mdUser.token,
      body: { facility_id: facA, action: 'acknowledged' },
    })).json.data.status, 'acknowledged');

    const escRes = await request(baseUrl, 'POST', `/api/stage5e/alerts/${targetAlert.id}/transition`, {
      token: mdUser.token,
      body: { facility_id: facA, action: 'escalated', notes: 'Need locum coverage' },
    });
    assert.equal(escRes.json.data.status, 'escalated');
    assert.equal(escRes.json.data.escalation_level, 1);

    assert.equal((await request(baseUrl, 'POST', `/api/stage5e/alerts/${targetAlert.id}/transition`, {
      token: mdUser.token,
      body: { facility_id: facA, action: 'resolved', notes: '' },
    })).status, 400);

    assert.equal((await request(baseUrl, 'POST', `/api/stage5e/alerts/${targetAlert.id}/transition`, {
      token: mdUser.token,
      body: { facility_id: facA, action: 'resolved', notes: 'Covered via shift swap' },
    })).json.data.status, 'resolved');
  } finally {
    try {
      if (createdFacilityIds.length) {
        const fph = createdFacilityIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM operational_alert_events WHERE alert_id IN (SELECT id FROM operational_alerts WHERE facility_id IN (${fph}))`, createdFacilityIds);
        await pool.execute(`DELETE FROM operational_alerts WHERE facility_id IN (${fph})`, createdFacilityIds);
      }
      if (createdPrIds.length) {
        const ph = createdPrIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM procurement_purchase_request_items WHERE pr_id IN (${ph})`, createdPrIds);
        await pool.execute(`DELETE FROM procurement_purchase_requests WHERE id IN (${ph})`, createdPrIds);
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
        await pool.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${uph}))`, createdUserIds);
        await pool.execute(`DELETE FROM journal_entries WHERE posted_by IN (${uph})`, createdUserIds);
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
