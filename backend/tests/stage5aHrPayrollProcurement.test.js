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

test('MEDLINK Stage 5A — HR, Payroll & Procurement End-to-End Integration (medlink_test)', async () => {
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
  const createdRuleIds = [];
  const createdPeriodIds = [];
  const createdRunIds = [];
  const createdVendorIds = [];
  const createdStoreIds = [];
  const createdDrugIds = [];
  const createdConsumableIds = [];
  const createdPrIds = [];
  const createdPoIds = [];
  const createdGrnIds = [];
  const createdApBillIds = [];
  const createdJeIds = [];

  try {
    // 1. Setup Facilities A & B, Departments, and Stores
    const [fA] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`[TEMP 5A] Fac A ${suffix}`, `F5AA${String(suffix).slice(-5)}`]
    );
    const [fB] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, is_active) VALUES (?, ?, 'clinic', 1)`,
      [`[TEMP 5A] Fac B ${suffix}`, `F5AB${String(suffix).slice(-5)}`]
    );
    const facA = fA.insertId;
    const facB = fB.insertId;
    createdFacilityIds.push(facA, facB);

    const [dA] = await pool.execute(
      `INSERT INTO departments (facility_id, name, type, is_active) VALUES (?, ?, 'clinical', 1)`,
      [facA, `[TEMP 5A] Dept A ${suffix}`]
    );
    const deptA = dA.insertId;
    createdDeptIds.push(deptA);

    const [stA] = await pool.execute(
      `INSERT INTO stores (facility_id, name, code, store_type, is_active) VALUES (?, ?, ?, 'main', 1)`,
      [facA, `[TEMP 5A] Main Store ${suffix}`, `S5A${String(suffix).slice(-6)}`]
    );
    const storeA = stA.insertId;
    createdStoreIds.push(storeA);

    // 2. Lookup roles
    const [roleRows] = await pool.execute(
      `SELECT id, name FROM roles WHERE name IN ('hr_officer', 'hr_manager', 'director_of_finance', 'finance_manager', 'accountant', 'procurement_officer', 'main_storekeeper', 'managing_director', 'admin', 'doctor')`
    );
    const rolesByName = Object.fromEntries(roleRows.map((r) => [r.name, r.id]));
    assert.ok(rolesByName.hr_officer && rolesByName.hr_manager && rolesByName.director_of_finance && rolesByName.accountant && rolesByName.procurement_officer && rolesByName.main_storekeeper && rolesByName.managing_director && rolesByName.admin && rolesByName.doctor);

    async function makeUser(prefix, roleName, facId) {
      const email = `${prefix}_${suffix}@medlink.test`;
      const [u] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, is_active, account_status, token_version) VALUES (?, ?, ?, 1, 'active', 1)`,
        [`[TEMP 5A] ${prefix}`, email, hash]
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
      return {
        id: userId,
        email,
        token: makeToken(userId, email, roleName, jti),
      };
    }

    const hrOfficer = await makeUser('hr_off', 'hr_officer', facA);
    const hrManager = await makeUser('hr_mgr', 'hr_manager', facA);
    const dof = await makeUser('dof', 'director_of_finance', facA);
    const finMgr = await makeUser('fin_mgr', 'finance_manager', facA);
    const accountant = await makeUser('acct', 'accountant', facA);
    const procOfficer = await makeUser('proc_off', 'procurement_officer', facA);
    const storekeeper = await makeUser('storek', 'main_storekeeper', facA);
    const mdUser = await makeUser('md_user', 'managing_director', facA);
    const adminUser = await makeUser('admin', 'admin', facA);
    const staffUser = await makeUser('staff_doc', 'doctor', facA);
    const facBUser = await makeUser('facb_hr', 'hr_officer', facB);
    await pool.execute(
      `INSERT INTO user_roles (user_id, role_id, facility_id, scope_type, is_active) VALUES (?, ?, ?, 'facility', 1)`,
      [facBUser.id, rolesByName.procurement_officer, facB]
    );

    // =========================================================================
    // MODULE A: HUMAN RESOURCES
    // =========================================================================
    const empNo = `EMP5A-${String(suffix).slice(-6)}`;
    const empRes = await request(baseUrl, 'POST', '/api/hr/employees', {
      token: hrOfficer.token,
      body: {
        employee_no: empNo,
        user_id: staffUser.id,
        full_name: '[TEMP 5A] Dr. Alice Staff',
        email: staffUser.email,
        phone: '+250788000111',
        facility_id: facA,
        department_id: deptA,
        job_title: 'Medical Officer',
        employment_type: 'full_time',
        hire_date: '2026-01-01',
      },
    });
    assert.equal(empRes.status, 201, empRes.text);
    const employeeId = empRes.json.data.id;
    createdEmployeeIds.push(employeeId);

    // Duplicate employee_no blocked
    const dupEmp = await request(baseUrl, 'POST', '/api/hr/employees', {
      token: hrOfficer.token,
      body: {
        employee_no: empNo,
        full_name: '[TEMP 5A] Dup Staff',
        facility_id: facA,
        job_title: 'Nurse',
        hire_date: '2026-01-01',
      },
    });
    assert.equal(dupEmp.status, 409);

    // Facility B user cannot see Facility A employee
    const facBEmpList = await request(baseUrl, 'GET', '/api/hr/employees', { token: facBUser.token });
    assert.equal(facBEmpList.status, 200);
    assert.ok(!facBEmpList.json.data.some((e) => e.id === employeeId), 'Facility B user must not see Facility A employees');

    // Contract
    const contractRes = await request(baseUrl, 'POST', `/api/hr/employees/${employeeId}/contracts`, {
      token: hrOfficer.token,
      body: {
        contract_no: `CTR5A-${String(suffix).slice(-6)}`,
        contract_type: 'permanent',
        start_date: '2026-01-01',
      },
    });
    assert.equal(contractRes.status, 201, contractRes.text);

    // Attendance + authorized correction
    const attRes = await request(baseUrl, 'POST', '/api/hr/attendance', {
      token: hrOfficer.token,
      body: {
        employee_id: employeeId,
        attendance_date: '2026-12-02',
        clock_in: '08:00:00',
        clock_out: '18:00:00',
        status: 'present',
        overtime_hours: 1,
      },
    });
    assert.equal(attRes.status, 201, attRes.text);
    const attId = attRes.json.data.id;

    // hr_officer without hr.approve cannot correct attendance
    const unauthCorrect = await request(baseUrl, 'PATCH', `/api/hr/attendance/${attId}/correct`, {
      token: hrOfficer.token,
      body: { status: 'present', overtime_hours: 3, correction_reason: 'Test' },
    });
    assert.equal(unauthCorrect.status, 403);

    // hr_manager corrects attendance to 3 overtime hours
    const authCorrect = await request(baseUrl, 'PATCH', `/api/hr/attendance/${attId}/correct`, {
      token: hrManager.token,
      body: { status: 'present', overtime_hours: 3, correction_reason: 'Approved emergency shift extension' },
    });
    assert.equal(authCorrect.status, 200, authCorrect.text);
    assert.equal(Number(authCorrect.json.data.overtime_hours), 3);

    // Leave types & leave approval (paid + unpaid)
    const ltRes = await request(baseUrl, 'GET', '/api/hr/leave-types', { token: staffUser.token });
    assert.equal(ltRes.status, 200);
    const annualType = ltRes.json.data.find((t) => t.code === 'ANNUAL');
    const unpaidType = ltRes.json.data.find((t) => t.code === 'UNPAID');
    assert.ok(annualType && unpaidType);

    // Staff applies for 2 days annual leave
    const reqAnnual = await request(baseUrl, 'POST', '/api/hr/leave-requests', {
      token: staffUser.token,
      body: {
        employee_id: employeeId,
        leave_type_id: annualType.id,
        start_date: '2026-12-03',
        end_date: '2026-12-04',
        days_requested: 2,
        reason: 'Annual rest',
      },
    });
    assert.equal(reqAnnual.status, 201, reqAnnual.text);

    const revAnnual = await request(baseUrl, 'POST', `/api/hr/leave-requests/${reqAnnual.json.data.id}/review`, {
      token: hrManager.token,
      body: { decision: 'approved', decision_reason: 'Approved' },
    });
    assert.equal(revAnnual.status, 200, revAnnual.text);

    // Staff applies for 1 day unpaid leave in Dec 2026
    const reqUnpaid = await request(baseUrl, 'POST', '/api/hr/leave-requests', {
      token: staffUser.token,
      body: {
        employee_id: employeeId,
        leave_type_id: unpaidType.id,
        start_date: '2026-12-05',
        end_date: '2026-12-05',
        days_requested: 1,
        reason: 'Personal unpaid day',
      },
    });
    assert.equal(reqUnpaid.status, 201, reqUnpaid.text);

    const revUnpaid = await request(baseUrl, 'POST', `/api/hr/leave-requests/${reqUnpaid.json.data.id}/review`, {
      token: hrManager.token,
      body: { decision: 'approved', decision_reason: 'Approved unpaid leave' },
    });
    assert.equal(revUnpaid.status, 200, revUnpaid.text);

    // Verify hr_attendance reflects on_leave for 2026-12-05
    const [[leaveAtt]] = await pool.execute(
      `SELECT status FROM hr_attendance WHERE employee_id = ? AND attendance_date = '2026-12-05'`,
      [employeeId]
    );
    assert.equal(leaveAtt.status, 'on_leave');

    // =========================================================================
    // MODULE B: PAYROLL MANAGEMENT & GL INTEGRATION
    // =========================================================================
    // Least privilege: admin MUST be blocked from payroll endpoints
    const adminPayrollCheck = await request(baseUrl, 'GET', '/api/hr/payroll/runs', { token: adminUser.token });
    assert.equal(adminPayrollCheck.status, 403, 'Admin must NOT have payroll access');

    // Configure test-fixture statutory rule (not inventing national rates; test-only fixture)
    const ruleCode = `T5A_STAT_${String(suffix).slice(-5)}`;
    const ruleRes = await request(baseUrl, 'POST', '/api/hr/payroll/statutory-rules', {
      token: dof.token,
      body: {
        rule_code: ruleCode,
        rule_name: '[TEMP 5A] Test Statutory Rule',
        effective_from: '2026-12-01',
        effective_to: '2026-12-31',
        employee_rate: 0.1,
        employer_rate: 0.05,
        fixed_amount: 0,
      },
    });
    assert.equal(ruleRes.status, 201, ruleRes.text);
    createdRuleIds.push(ruleRes.json.data.id);

    // Configure employee salary
    const cfgRes = await request(baseUrl, 'PUT', `/api/hr/employees/${employeeId}/payroll-config`, {
      token: accountant.token,
      body: {
        basic_salary: 300000,
        housing_allowance: 50000,
        transport_allowance: 0,
        other_allowance: 0,
        overtime_hourly_rate: 2000,
        loan_deduction: 10000,
        other_deduction: 0,
        effective_from: '2026-12-01',
      },
    });
    assert.equal(cfgRes.status, 200, cfgRes.text);

    // Create payroll period
    const perRes = await request(baseUrl, 'POST', '/api/hr/payroll/periods', {
      token: accountant.token,
      body: {
        period_code: `P5A-${String(suffix).slice(-6)}`,
        period_name: `[TEMP 5A] Dec 2026 ${suffix}`,
        facility_id: facA,
        start_date: '2026-12-01',
        end_date: '2026-12-31',
      },
    });
    assert.equal(perRes.status, 201, perRes.text);
    const periodId = perRes.json.data.id;
    createdPeriodIds.push(periodId);

    // Prepare payroll run (accountant)
    const runRes = await request(baseUrl, 'POST', '/api/hr/payroll/runs', {
      token: accountant.token,
      body: { period_id: periodId, facility_id: facA },
    });
    assert.equal(runRes.status, 201, runRes.text);
    const runId = runRes.json.data.id;
    createdRunIds.push(runId);
    assert.equal(runRes.json.data.status, 'draft');

    // Duplicate payroll run for same period/facility blocked
    const dupRun = await request(baseUrl, 'POST', '/api/hr/payroll/runs', {
      token: accountant.token,
      body: { period_id: periodId, facility_id: facA },
    });
    assert.equal(dupRun.status, 409);

    // Inspect payroll run detail: overtime = 3 * 2000 = 6000; unpaid_leave = 1/30 * 300000 = 10000
    const runDet = await request(baseUrl, 'GET', `/api/hr/payroll/runs/${runId}`, { token: accountant.token });
    assert.equal(runDet.status, 200);
    const empLine = runDet.json.data.items.find((it) => it.employee_id === employeeId);
    assert.ok(empLine);
    assert.equal(Number(empLine.overtime_amount), 6000);
    assert.equal(Number(empLine.unpaid_leave_deduction), 10000);
    assert.ok(Number(empLine.statutory_deductions) > 0);
    assert.ok(Number(empLine.employer_contributions) > 0);

    // Draft run has NO GL entry yet
    const [[draftRunRow]] = await pool.execute(`SELECT accrual_je_id FROM payroll_runs WHERE id = ?`, [runId]);
    assert.equal(draftRunRow.accrual_je_id, null);

    // Approve payroll run (Director of Finance -> SoD passed)
    const appRun = await request(baseUrl, 'POST', `/api/hr/payroll/runs/${runId}/approve`, { token: dof.token });
    assert.equal(appRun.status, 200, appRun.text);
    const accrualJeId = appRun.json.data.accrual_je_id;
    assert.ok(accrualJeId);
    createdJeIds.push(accrualJeId);

    // Verify accrual GL balance (5030/5035 vs 2150/2160/2170)
    const [[accrualBal]] = await pool.execute(
      `SELECT SUM(debit_amount) AS dr, SUM(credit_amount) AS cr FROM journal_entry_lines WHERE journal_entry_id = ?`,
      [accrualJeId]
    );
    assert.equal(Number(accrualBal.dr).toFixed(2), Number(accrualBal.cr).toFixed(2));

    // Disburse payroll run (Finance Manager)
    const payRun = await request(baseUrl, 'POST', `/api/hr/payroll/runs/${runId}/pay`, {
      token: finMgr.token,
      body: { payment_method: 'bank', payment_date: '2026-12-25', reference_no: `PAY5A-${suffix}` },
    });
    assert.equal(payRun.status, 200, payRun.text);
    const payJeId = payRun.json.data.payment_je_id;
    assert.ok(payJeId);
    createdJeIds.push(payJeId);

    const [[payBal]] = await pool.execute(
      `SELECT SUM(debit_amount) AS dr, SUM(credit_amount) AS cr FROM journal_entry_lines WHERE journal_entry_id = ?`,
      [payJeId]
    );
    assert.equal(Number(payBal.dr).toFixed(2), Number(payBal.cr).toFixed(2));

    // Self-service (/api/hr/me) shows employee profile, leave balances, and paid payslip
    const meRes = await request(baseUrl, 'GET', '/api/hr/me', { token: staffUser.token });
    assert.equal(meRes.status, 200, meRes.text);
    assert.equal(meRes.json.data.employee.id, employeeId);
    assert.ok(meRes.json.data.leave_balances.length >= 1);
    assert.ok(meRes.json.data.payslips.some((ps) => ps.run_id === runId && ps.run_status === 'paid'));

    // =========================================================================
    // MODULE C: PROCUREMENT, INVENTORY & AP INTEGRATION
    // =========================================================================
    const vendorCode = `V5A-${String(suffix).slice(-6)}`;
    const venRes = await request(baseUrl, 'POST', '/api/procurement/suppliers', {
      token: procOfficer.token,
      body: {
        vendor_code: vendorCode,
        name: `[TEMP 5A] MedSupply Ltd ${suffix}`,
        phone: '+250788222333',
        email: `sup_${suffix}@medlink.test`,
        tax_id: `TIN5A-${String(suffix).slice(-6)}`,
        supplier_category: 'pharmacy',
        supporting_doc_ref: 'RDB-REG-5A',
      },
    });
    assert.equal(venRes.status, 201, venRes.text);
    const vendorId = venRes.json.data.id;
    createdVendorIds.push(vendorId);

    // Duplicate supplier blocked
    const dupVen = await request(baseUrl, 'POST', '/api/procurement/suppliers', {
      token: procOfficer.token,
      body: {
        vendor_code: vendorCode,
        name: `[TEMP 5A] Dup Supplier`,
        supplier_category: 'pharmacy',
      },
    });
    assert.equal(dupVen.status, 409);

    // Create temporary test-only drug & consumable (never touch existing 5 unvalued drugs)
    const [[svcRow]] = await pool.execute(`SELECT id FROM services LIMIT 1`);
    assert.ok(svcRow, 'At least one service must exist in medlink_test');

    const [drugIns] = await pool.execute(
      `INSERT INTO drugs (code, name, unit, unit_price, unit_cost, stock_qty, is_active)
       VALUES (?, ?, 'tablet', 100.00, NULL, 0, 1)`,
      [`DR5A-${String(suffix).slice(-6)}`, `[TEMP 5A] Amox ${suffix}`]
    );
    const drugId = drugIns.insertId;
    createdDrugIds.push(drugId);

    const [consIns] = await pool.execute(
      `INSERT INTO consumable_items (store_id, service_id, item_code, name, unit_of_measure, stock_qty, unit_cost, is_active)
       VALUES (?, ?, ?, ?, 'box', 0, NULL, 1)`,
      [storeA, svcRow.id, `C5A-${String(suffix).slice(-6)}`, `[TEMP 5A] Gloves ${suffix}`]
    );
    const consId = consIns.insertId;
    createdConsumableIds.push(consId);

    // Purchase Request
    const prRes = await request(baseUrl, 'POST', '/api/procurement/purchase-requests', {
      token: procOfficer.token,
      body: {
        facility_id: facA,
        department_id: deptA,
        priority: 'high',
        justification: 'Stock replenishment',
        items: [
          { item_category: 'medicine', drug_id: drugId, item_description: '[TEMP 5A] Amox', quantity: 10, estimated_unit_cost: 500 },
          { item_category: 'consumable', consumable_item_id: consId, item_description: '[TEMP 5A] Gloves', quantity: 5, estimated_unit_cost: 1000 },
        ],
      },
    });
    assert.equal(prRes.status, 201, prRes.text);
    const prId = prRes.json.data.id;
    createdPrIds.push(prId);

    // Approve PR (Managing Director)
    const revPr = await request(baseUrl, 'POST', `/api/procurement/purchase-requests/${prId}/review`, {
      token: mdUser.token,
      body: { decision: 'approved', decision_reason: 'Budget available' },
    });
    assert.equal(revPr.status, 200, revPr.text);

    // Create PO linked to PR
    const poRes = await request(baseUrl, 'POST', '/api/procurement/purchase-orders', {
      token: procOfficer.token,
      body: {
        pr_id: prId,
        vendor_id: vendorId,
        facility_id: facA,
        store_id: storeA,
        order_date: '2026-12-25',
        expected_delivery_date: '2026-12-28',
        payment_terms: 'Net 30',
        items: [
          { item_category: 'medicine', drug_id: drugId, item_description: '[TEMP 5A] Amox', ordered_qty: 10, unit_cost: 500 },
          { item_category: 'consumable', consumable_item_id: consId, item_description: '[TEMP 5A] Gloves', ordered_qty: 5, unit_cost: 1000 },
        ],
      },
    });
    assert.equal(poRes.status, 201, poRes.text);
    const poId = poRes.json.data.id;
    createdPoIds.push(poId);
    const poItems = poRes.json.data.items;
    const drugPoItem = poItems.find((i) => i.drug_id === drugId);
    const consPoItem = poItems.find((i) => i.consumable_item_id === consId);

    // Count GL entries before PO approval
    const [[jeBeforePo]] = await pool.execute(`SELECT COUNT(*) AS cnt FROM journal_entries`);
    const appPo = await request(baseUrl, 'POST', `/api/procurement/purchase-orders/${poId}/approve`, { token: mdUser.token });
    assert.equal(appPo.status, 200, appPo.text);
    const [[jeAfterPo]] = await pool.execute(`SELECT COUNT(*) AS cnt FROM journal_entries`);
    assert.equal(jeAfterPo.cnt, jeBeforePo.cnt, 'PO approval must NOT post any GL expense');

    // Partial GRN (6 of 10 drugs received, 1 rejected; 5 of 5 consumables received, 0 damaged)
    const grn1Res = await request(baseUrl, 'POST', '/api/procurement/grns', {
      token: storekeeper.token,
      body: {
        po_id: poId,
        received_date: '2026-12-25',
        reference_no: `DN1-${suffix}`,
        notes: 'Partial drug delivery',
        items: [
          { po_item_id: drugPoItem.id, received_qty: 6, rejected_qty: 1, damaged_qty: 0 },
          { po_item_id: consPoItem.id, received_qty: 5, rejected_qty: 0, damaged_qty: 0 },
        ],
      },
    });
    assert.equal(grn1Res.status, 201, grn1Res.text);
    const grn1Id = grn1Res.json.data.id;
    createdGrnIds.push(grn1Id);
    assert.equal(grn1Res.json.data.po_status, 'partially_received');

    // Check stock updates
    const [[drugRow]] = await pool.execute(`SELECT stock_qty, unit_cost FROM drugs WHERE id = ?`, [drugId]);
    const [[consRow]] = await pool.execute(`SELECT stock_qty, unit_cost FROM consumable_items WHERE id = ?`, [consId]);
    assert.equal(Number(drugRow.stock_qty), 6);
    assert.equal(Number(drugRow.unit_cost), 500);
    assert.equal(Number(consRow.stock_qty), 5);
    assert.equal(Number(consRow.unit_cost), 1000);

    // Second GRN completing remaining 4 drugs
    const grn2Res = await request(baseUrl, 'POST', '/api/procurement/grns', {
      token: storekeeper.token,
      body: {
        po_id: poId,
        received_date: '2026-12-25',
        reference_no: `DN2-${suffix}`,
        items: [
          { po_item_id: drugPoItem.id, received_qty: 4, rejected_qty: 0, damaged_qty: 0 },
        ],
      },
    });
    assert.equal(grn2Res.status, 201, grn2Res.text);
    const grn2Id = grn2Res.json.data.id;
    createdGrnIds.push(grn2Id);
    assert.equal(grn2Res.json.data.po_status, 'received');

    const [[drugRowAfter]] = await pool.execute(`SELECT stock_qty FROM drugs WHERE id = ?`, [drugId]);
    assert.equal(Number(drugRowAfter.stock_qty), 10);

    // Create AP Bill from GRN 1 (total = 6*500 + 5*1000 = 8000)
    const billRes = await request(baseUrl, 'POST', `/api/procurement/grns/${grn1Id}/create-ap-bill`, {
      token: accountant.token,
      body: { bill_date: '2026-12-25', due_date: '2027-01-24' },
    });
    assert.equal(billRes.status, 201, billRes.text);
    const apBillId = billRes.json.data.id;
    createdApBillIds.push(apBillId);
    assert.equal(Number(billRes.json.data.total_amount), 8000);
    if (billRes.json.data.journal_entry_id) {
      createdJeIds.push(billRes.json.data.journal_entry_id);
    }

    // Duplicate AP bill from same GRN blocked
    const dupBill = await request(baseUrl, 'POST', `/api/procurement/grns/${grn1Id}/create-ap-bill`, {
      token: accountant.token,
      body: { bill_date: '2026-12-25' },
    });
    assert.equal(dupBill.status, 409);

    // Facility B user cannot see Facility A POs
    const facBPoList = await request(baseUrl, 'GET', '/api/procurement/purchase-orders', { token: facBUser.token });
    assert.equal(facBPoList.status, 200);
    assert.ok(!facBPoList.json.data.some((p) => p.id === poId));
  } finally {
    // Cleanup in strict reverse FK order
    try {
      if (createdGrnIds.length) {
        const ph = createdGrnIds.map(() => '?').join(',');
        const [giRows] = await pool.execute(`SELECT valuation_event_id FROM procurement_grn_items WHERE grn_id IN (${ph}) AND valuation_event_id IS NOT NULL`, createdGrnIds);
        const valIds = giRows.map((r) => r.valuation_event_id);
        await pool.execute(`DELETE FROM procurement_grn_items WHERE grn_id IN (${ph})`, createdGrnIds);
        if (valIds.length) {
          const vph = valIds.map(() => '?').join(',');
          await pool.execute(`DELETE FROM inventory_valuation_events WHERE id IN (${vph})`, valIds);
        }
        await pool.execute(`DELETE FROM procurement_grns WHERE id IN (${ph})`, createdGrnIds);
      }
      if (createdApBillIds.length) {
        const ph = createdApBillIds.map(() => '?').join(',');
        const [bRows] = await pool.execute(`SELECT journal_entry_id FROM ap_bills WHERE id IN (${ph}) AND journal_entry_id IS NOT NULL`, createdApBillIds);
        for (const br of bRows) {
          if (!createdJeIds.includes(br.journal_entry_id)) createdJeIds.push(br.journal_entry_id);
        }
        await pool.execute(`DELETE FROM ap_bill_payments WHERE bill_id IN (${ph})`, createdApBillIds);
        await pool.execute(`DELETE FROM ap_bills WHERE id IN (${ph})`, createdApBillIds);
      }
      if (createdPoIds.length) {
        const ph = createdPoIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM procurement_purchase_order_items WHERE po_id IN (${ph})`, createdPoIds);
        await pool.execute(`DELETE FROM procurement_purchase_orders WHERE id IN (${ph})`, createdPoIds);
      }
      if (createdPrIds.length) {
        const ph = createdPrIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM procurement_purchase_request_items WHERE pr_id IN (${ph})`, createdPrIds);
        await pool.execute(`DELETE FROM procurement_purchase_requests WHERE id IN (${ph})`, createdPrIds);
      }
      if (createdVendorIds.length) {
        const vph = createdVendorIds.map(() => '?').join(',');
        const [vbRows] = await pool.execute(`SELECT id, journal_entry_id FROM ap_bills WHERE vendor_id IN (${vph})`, createdVendorIds);
        for (const br of vbRows) {
          if (br.journal_entry_id && !createdJeIds.includes(br.journal_entry_id)) createdJeIds.push(br.journal_entry_id);
        }
        await pool.execute(`DELETE FROM ap_bill_payments WHERE bill_id IN (SELECT id FROM ap_bills WHERE vendor_id IN (${vph}))`, createdVendorIds);
        await pool.execute(`DELETE FROM ap_bills WHERE vendor_id IN (${vph})`, createdVendorIds);
        await pool.execute(`DELETE FROM ap_vendors WHERE id IN (${vph})`, createdVendorIds);
      }
      if (createdDrugIds.length) {
        const dph = createdDrugIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM drug_stock_movements WHERE drug_id IN (${dph})`, createdDrugIds);
        await pool.execute(`DELETE FROM drugs WHERE id IN (${dph})`, createdDrugIds);
      }
      if (createdConsumableIds.length) {
        const cph = createdConsumableIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM consumable_stock_movements WHERE consumable_item_id IN (${cph})`, createdConsumableIds);
        await pool.execute(`DELETE FROM consumable_items WHERE id IN (${cph})`, createdConsumableIds);
      }
      if (createdStoreIds.length) {
        await pool.execute(`DELETE FROM stores WHERE id IN (${createdStoreIds.map(() => '?').join(',')})`, createdStoreIds);
      }
      if (createdRunIds.length) {
        const ph = createdRunIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM payroll_run_items WHERE run_id IN (${ph})`, createdRunIds);
        await pool.execute(`DELETE FROM payroll_runs WHERE id IN (${ph})`, createdRunIds);
      }
      if (createdPeriodIds.length) {
        await pool.execute(`DELETE FROM payroll_periods WHERE id IN (${createdPeriodIds.map(() => '?').join(',')})`, createdPeriodIds);
      }
      if (createdRuleIds.length) {
        await pool.execute(`DELETE FROM payroll_statutory_rules WHERE id IN (${createdRuleIds.map(() => '?').join(',')})`, createdRuleIds);
      }
      if (createdEmployeeIds.length) {
        const ph = createdEmployeeIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM payroll_employee_configs WHERE employee_id IN (${ph})`, createdEmployeeIds);
        await pool.execute(`DELETE FROM hr_leave_requests WHERE employee_id IN (${ph})`, createdEmployeeIds);
        await pool.execute(`DELETE FROM hr_leave_balances WHERE employee_id IN (${ph})`, createdEmployeeIds);
        await pool.execute(`DELETE FROM hr_attendance WHERE employee_id IN (${ph})`, createdEmployeeIds);
        await pool.execute(`DELETE FROM hr_contracts WHERE employee_id IN (${ph})`, createdEmployeeIds);
        await pool.execute(`DELETE FROM hr_employees WHERE id IN (${ph})`, createdEmployeeIds);
      }
      if (createdJeIds.length) {
        const ph = createdJeIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (${ph})`, createdJeIds);
        await pool.execute(`DELETE FROM journal_entries WHERE id IN (${ph})`, createdJeIds);
      }
      if (createdUserIds.length) {
        const ph = createdUserIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${ph}))`, createdUserIds);
        await pool.execute(`DELETE FROM journal_entries WHERE posted_by IN (${ph})`, createdUserIds);
        await pool.execute(`DELETE FROM user_sessions WHERE user_id IN (${ph})`, createdUserIds);
        await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${ph})`, createdUserIds);
        await pool.execute(`DELETE FROM user_roles WHERE user_id IN (${ph})`, createdUserIds);
        await pool.execute(`DELETE FROM users WHERE id IN (${ph})`, createdUserIds);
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
