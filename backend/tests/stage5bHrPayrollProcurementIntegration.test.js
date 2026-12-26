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

test('MEDLINK Stage 5B — HR, Payroll & Procurement Full System Integration (medlink_test)', async () => {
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
  const createdPrIds = [];
  const createdPoIds = [];
  const createdGrnIds = [];
  const createdApBillIds = [];
  const createdJeIds = [];

  try {
    // 1. Setup isolated Facilities A & B, Departments, Store
    const [fA] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`[TEMP 5B] Fac A ${suffix}`, `F5BA${String(suffix).slice(-5)}`]
    );
    const [fB] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, is_active) VALUES (?, ?, 'clinic', 1)`,
      [`[TEMP 5B] Fac B ${suffix}`, `F5BB${String(suffix).slice(-5)}`]
    );
    const facA = fA.insertId;
    const facB = fB.insertId;
    createdFacilityIds.push(facA, facB);

    const [dA] = await pool.execute(
      `INSERT INTO departments (facility_id, name, type, is_active) VALUES (?, ?, 'clinical', 1)`,
      [facA, `[TEMP 5B] Dept A ${suffix}`]
    );
    const deptA = dA.insertId;
    createdDeptIds.push(deptA);

    const [stA] = await pool.execute(
      `INSERT INTO stores (facility_id, name, code, store_type, is_active) VALUES (?, ?, ?, 'main', 1)`,
      [facA, `[TEMP 5B] Main Store ${suffix}`, `S5B${String(suffix).slice(-6)}`]
    );
    const storeA = stA.insertId;
    createdStoreIds.push(storeA);

    // 2. Roles & Users
    const [roleRows] = await pool.execute(
      `SELECT id, name FROM roles WHERE name IN ('hr_officer', 'hr_manager', 'director_of_finance', 'finance_manager', 'accountant', 'procurement_officer', 'main_storekeeper', 'managing_director', 'admin', 'doctor')`
    );
    const rolesByName = Object.fromEntries(roleRows.map((r) => [r.name, r.id]));

    async function makeUser(prefix, roleName, facId) {
      const email = `${prefix}_${suffix}@medlink.test`;
      const [u] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, is_active, account_status, token_version) VALUES (?, ?, ?, 1, 'active', 1)`,
        [`[TEMP 5B] ${prefix}`, email, hash]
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

    const hrOfficer = await makeUser('5b_hr_off', 'hr_officer', facA);
    const hrManager = await makeUser('5b_hr_mgr', 'hr_manager', facA);
    const dof = await makeUser('5b_dof', 'director_of_finance', facA);
    const finMgr = await makeUser('5b_fin_mgr', 'finance_manager', facA);
    const accountant = await makeUser('5b_acct', 'accountant', facA);
    const procOfficer = await makeUser('5b_proc', 'procurement_officer', facA);
    const storekeeper = await makeUser('5b_store', 'main_storekeeper', facA);
    const mdUser = await makeUser('5b_md', 'managing_director', facA);
    const adminUser = await makeUser('5b_adm', 'admin', facA);
    const staffUser = await makeUser('5b_staff', 'doctor', facA);
    const inactiveStaffUser = await makeUser('5b_inact', 'doctor', facA);
    const facBUser = await makeUser('5b_facb', 'hr_officer', facB);
    await pool.execute(
      `INSERT INTO user_roles (user_id, role_id, facility_id, scope_type, is_active) VALUES (?, ?, ?, 'facility', 1)`,
      [facBUser.id, rolesByName.procurement_officer, facB]
    );
    await pool.execute(
      `INSERT INTO user_roles (user_id, role_id, facility_id, scope_type, is_active) VALUES (?, ?, ?, 'facility', 1)`,
      [facBUser.id, rolesByName.accountant, facB]
    );

    // =========================================================================
    // A. HR LIFECYCLE & ELIGIBILITY
    // =========================================================================
    const emp1Res = await request(baseUrl, 'POST', '/api/hr/employees', {
      token: hrOfficer.token,
      body: {
        employee_no: `EMP5B1-${String(suffix).slice(-5)}`,
        user_id: staffUser.id,
        full_name: '[TEMP 5B] Active Clinician',
        email: staffUser.email,
        facility_id: facA,
        department_id: deptA,
        job_title: 'Physician',
        employment_type: 'full_time',
        hire_date: '2026-01-01',
      },
    });
    assert.equal(emp1Res.status, 201, emp1Res.text);
    const emp1Id = emp1Res.json.data.id;
    createdEmployeeIds.push(emp1Id);

    // Second employee who will be marked terminated before payroll run
    const emp2Res = await request(baseUrl, 'POST', '/api/hr/employees', {
      token: hrOfficer.token,
      body: {
        employee_no: `EMP5B2-${String(suffix).slice(-5)}`,
        user_id: inactiveStaffUser.id,
        full_name: '[TEMP 5B] Terminated Staff',
        email: inactiveStaffUser.email,
        facility_id: facA,
        department_id: deptA,
        job_title: 'Nurse',
        employment_type: 'full_time',
        hire_date: '2026-01-01',
      },
    });
    assert.equal(emp2Res.status, 201, emp2Res.text);
    const emp2Id = emp2Res.json.data.id;
    createdEmployeeIds.push(emp2Id);

    // Contract for emp1
    const ctrRes = await request(baseUrl, 'POST', `/api/hr/employees/${emp1Id}/contracts`, {
      token: hrOfficer.token,
      body: { contract_no: `CTR5B-${String(suffix).slice(-5)}`, contract_type: 'permanent', start_date: '2026-01-01' },
    });
    assert.equal(ctrRes.status, 201);

    // Attendance + authorized correction to 4 overtime hours
    const attRes = await request(baseUrl, 'POST', '/api/hr/attendance', {
      token: hrOfficer.token,
      body: { employee_id: emp1Id, attendance_date: '2026-12-10', clock_in: '08:00:00', clock_out: '20:00:00', status: 'present', overtime_hours: 2 },
    });
    assert.equal(attRes.status, 201);
    assert.equal((await request(baseUrl, 'PATCH', `/api/hr/attendance/${attRes.json.data.id}/correct`, {
      token: hrOfficer.token,
      body: { status: 'present', overtime_hours: 4, correction_reason: 'Unauthorized' },
    })).status, 403);
    assert.equal((await request(baseUrl, 'PATCH', `/api/hr/attendance/${attRes.json.data.id}/correct`, {
      token: hrManager.token,
      body: { status: 'present', overtime_hours: 4, correction_reason: 'Verified overtime' },
    })).status, 200);

    // Leave: 1 approved unpaid leave + 1 pending unpaid leave + 1 rejected unpaid leave
    const ltRes = await request(baseUrl, 'GET', '/api/hr/leave-types', { token: staffUser.token });
    const unpaidType = ltRes.json.data.find((t) => t.code === 'UNPAID');
    assert.ok(unpaidType);

    const lrApproved = await request(baseUrl, 'POST', '/api/hr/leave-requests', {
      token: staffUser.token,
      body: { employee_id: emp1Id, leave_type_id: unpaidType.id, start_date: '2026-12-11', end_date: '2026-12-11', days_requested: 1, reason: 'Approved unpaid' },
    });
    assert.equal(lrApproved.status, 201);
    assert.equal((await request(baseUrl, 'POST', `/api/hr/leave-requests/${lrApproved.json.data.id}/review`, {
      token: hrManager.token,
      body: { decision: 'approved', decision_reason: 'OK' },
    })).status, 200);

    const lrPending = await request(baseUrl, 'POST', '/api/hr/leave-requests', {
      token: staffUser.token,
      body: { employee_id: emp1Id, leave_type_id: unpaidType.id, start_date: '2026-12-12', end_date: '2026-12-12', days_requested: 1, reason: 'Pending unpaid' },
    });
    assert.equal(lrPending.status, 201);

    const lrRejected = await request(baseUrl, 'POST', '/api/hr/leave-requests', {
      token: staffUser.token,
      body: { employee_id: emp1Id, leave_type_id: unpaidType.id, start_date: '2026-12-13', end_date: '2026-12-13', days_requested: 1, reason: 'Rejected unpaid' },
    });
    assert.equal(lrRejected.status, 201);
    assert.equal((await request(baseUrl, 'POST', `/api/hr/leave-requests/${lrRejected.json.data.id}/review`, {
      token: hrManager.token,
      body: { decision: 'rejected', decision_reason: 'Staffing need' },
    })).status, 200);

    // =========================================================================
    // B. PAYROLL END-TO-END & INDEPENDENT MATH VERIFICATION
    // =========================================================================
    // Configure statutory rule (test-only fixture 10% emp / 5% employer)
    const ruleRes = await request(baseUrl, 'POST', '/api/hr/payroll/statutory-rules', {
      token: dof.token,
      body: {
        rule_code: `T5B_STAT_${String(suffix).slice(-5)}`,
        rule_name: '[TEMP 5B] Test Rule',
        effective_from: '2026-12-01',
        effective_to: '2026-12-31',
        employee_rate: 0.1,
        employer_rate: 0.05,
        fixed_amount: 0,
      },
    });
    assert.equal(ruleRes.status, 201);
    createdRuleIds.push(ruleRes.json.data.id);

    // Configure emp1 and emp2, then mark emp2 terminated so emp2 is excluded
    await request(baseUrl, 'PUT', `/api/hr/employees/${emp1Id}/payroll-config`, {
      token: accountant.token,
      body: {
        basic_salary: 300000,
        housing_allowance: 50000,
        transport_allowance: 20000,
        other_allowance: 0,
        overtime_hourly_rate: 2000,
        loan_deduction: 10000,
        other_deduction: 5000,
        effective_from: '2026-12-01',
      },
    });
    await request(baseUrl, 'PUT', `/api/hr/employees/${emp2Id}/payroll-config`, {
      token: accountant.token,
      body: { basic_salary: 200000, effective_from: '2026-12-01' },
    });
    await pool.execute(`UPDATE hr_employees SET status = 'terminated' WHERE id = ?`, [emp2Id]);

    const perRes = await request(baseUrl, 'POST', '/api/hr/payroll/periods', {
      token: accountant.token,
      body: {
        period_code: `P5B-${String(suffix).slice(-6)}`,
        period_name: `[TEMP 5B] Dec 2026`,
        facility_id: facA,
        start_date: '2026-12-01',
        end_date: '2026-12-31',
      },
    });
    assert.equal(perRes.status, 201);
    const periodId = perRes.json.data.id;
    createdPeriodIds.push(periodId);

    // Prepare payroll run with bonus = 15,000 for emp1
    const runRes = await request(baseUrl, 'POST', '/api/hr/payroll/runs', {
      token: accountant.token,
      body: {
        period_id: periodId,
        facility_id: facA,
        bonuses_by_employee: { [emp1Id]: 15000 },
      },
    });
    assert.equal(runRes.status, 201, runRes.text);
    const runId = runRes.json.data.id;
    createdRunIds.push(runId);

    // Verify terminated emp2 is NOT in payroll run, and emp1 math matches independent calculation
    assert.equal(runRes.json.data.items.length, 1);
    const line1 = runRes.json.data.items[0];
    assert.equal(line1.employee_id, emp1Id);
    assert.equal(Number(line1.basic_salary), 300000);
    assert.equal(Number(line1.allowances), 70000);
    assert.equal(Number(line1.overtime_amount), 8000);
    assert.equal(Number(line1.bonuses), 15000);
    assert.equal(Number(line1.unpaid_leave_deduction), 10000); // Only approved unpaid leave (1 day = 10,000), not pending/rejected
    assert.equal(Number(line1.gross_pay), 383000);
    assert.equal(Number(line1.statutory_deductions), 38300);
    assert.equal(Number(line1.employer_contributions), 19150);
    assert.equal(Number(line1.loan_deductions), 10000);
    assert.equal(Number(line1.other_deductions), 5000);
    assert.equal(Number(line1.net_pay), 329700);

    // RBAC & SoD: admin blocked, accountant blocked from approve, DoF approves, duplicate approve blocked
    assert.equal((await request(baseUrl, 'POST', `/api/hr/payroll/runs/${runId}/approve`, { token: adminUser.token })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/hr/payroll/runs/${runId}/approve`, { token: accountant.token })).status, 403);
    const appRun = await request(baseUrl, 'POST', `/api/hr/payroll/runs/${runId}/approve`, { token: dof.token });
    assert.equal(appRun.status, 200, appRun.text);
    createdJeIds.push(appRun.json.data.accrual_je_id);
    assert.equal((await request(baseUrl, 'POST', `/api/hr/payroll/runs/${runId}/approve`, { token: dof.token })).status, 409);

    // SoD: approver (DoF) cannot pay; Finance Manager pays; duplicate pay blocked
    assert.equal((await request(baseUrl, 'POST', `/api/hr/payroll/runs/${runId}/pay`, {
      token: dof.token,
      body: { payment_method: 'bank', payment_date: '2026-12-25', reference_no: 'SOD-BLOCK' },
    })).status, 403);
    const payRun = await request(baseUrl, 'POST', `/api/hr/payroll/runs/${runId}/pay`, {
      token: finMgr.token,
      body: { payment_method: 'bank', payment_date: '2026-12-25', reference_no: `PAY5B-${suffix}` },
    });
    assert.equal(payRun.status, 200, payRun.text);
    createdJeIds.push(payRun.json.data.payment_je_id);
    assert.equal((await request(baseUrl, 'POST', `/api/hr/payroll/runs/${runId}/pay`, {
      token: finMgr.token,
      body: { payment_method: 'bank', payment_date: '2026-12-25', reference_no: `DUP-${suffix}` },
    })).status, 409);

    // =========================================================================
    // C. PROCUREMENT -> GRN -> INVENTORY -> AP BILL -> PAYMENT -> GL
    // =========================================================================
    const venRes = await request(baseUrl, 'POST', '/api/procurement/suppliers', {
      token: procOfficer.token,
      body: {
        vendor_code: `V5B-${String(suffix).slice(-6)}`,
        name: `[TEMP 5B] Pharma Supplier ${suffix}`,
        tax_id: `TIN5B-${String(suffix).slice(-6)}`,
        supplier_category: 'pharmacy',
        supporting_doc_ref: 'DOC-5B',
      },
    });
    assert.equal(venRes.status, 201);
    const vendorId = venRes.json.data.id;
    createdVendorIds.push(vendorId);

    const [drugIns] = await pool.execute(
      `INSERT INTO drugs (code, name, unit, unit_price, unit_cost, stock_qty, is_active)
       VALUES (?, ?, 'tablet', 100.00, NULL, 0, 1)`,
      [`DR5B-${String(suffix).slice(-6)}`, `[TEMP 5B] Paracetamol ${suffix}`]
    );
    const drugId = drugIns.insertId;
    createdDrugIds.push(drugId);

    const prRes = await request(baseUrl, 'POST', '/api/procurement/purchase-requests', {
      token: procOfficer.token,
      body: {
        facility_id: facA,
        department_id: deptA,
        priority: 'normal',
        justification: 'Ward restock',
        items: [{ item_category: 'medicine', drug_id: drugId, item_description: '[TEMP 5B] Paracetamol', quantity: 10, estimated_unit_cost: 500 }],
      },
    });
    assert.equal(prRes.status, 201);
    const prId = prRes.json.data.id;
    createdPrIds.push(prId);

    // Unauthorized PR approval blocked, MD approves
    assert.equal((await request(baseUrl, 'POST', `/api/procurement/purchase-requests/${prId}/review`, {
      token: procOfficer.token,
      body: { decision: 'approved' },
    })).status, 403);
    assert.equal((await request(baseUrl, 'POST', `/api/procurement/purchase-requests/${prId}/review`, {
      token: mdUser.token,
      body: { decision: 'approved', decision_reason: 'Approved' },
    })).status, 200);

    const poRes = await request(baseUrl, 'POST', '/api/procurement/purchase-orders', {
      token: procOfficer.token,
      body: {
        pr_id: prId,
        vendor_id: vendorId,
        facility_id: facA,
        store_id: storeA,
        order_date: '2026-12-25',
        items: [{ item_category: 'medicine', drug_id: drugId, item_description: '[TEMP 5B] Paracetamol', ordered_qty: 10, unit_cost: 500 }],
      },
    });
    assert.equal(poRes.status, 201);
    const poId = poRes.json.data.id;
    createdPoIds.push(poId);
    const poItemId = poRes.json.data.items[0].id;

    // PO approval must NOT post GL entries
    const [[jeBeforePo]] = await pool.execute(`SELECT COUNT(*) AS cnt FROM journal_entries`);
    assert.equal((await request(baseUrl, 'POST', `/api/procurement/purchase-orders/${poId}/approve`, { token: mdUser.token })).status, 200);
    const [[jeAfterPo]] = await pool.execute(`SELECT COUNT(*) AS cnt FROM journal_entries`);
    assert.equal(jeAfterPo.cnt, jeBeforePo.cnt);

    // Partial GRN: 6 received, 2 rejected, 1 damaged -> stock = 6 (rejected/damaged NOT added)
    const grn1 = await request(baseUrl, 'POST', '/api/procurement/grns', {
      token: storekeeper.token,
      body: {
        po_id: poId,
        received_date: '2026-12-25',
        reference_no: `DN5B1-${suffix}`,
        items: [{ po_item_id: poItemId, received_qty: 6, rejected_qty: 2, damaged_qty: 1 }],
      },
    });
    assert.equal(grn1.status, 201, grn1.text);
    createdGrnIds.push(grn1.json.data.id);

    // Over-receipt blocked (only 4 remaining, try 5)
    assert.equal((await request(baseUrl, 'POST', '/api/procurement/grns', {
      token: storekeeper.token,
      body: {
        po_id: poId,
        received_date: '2026-12-25',
        reference_no: `DN5B-OVR-${suffix}`,
        items: [{ po_item_id: poItemId, received_qty: 5, rejected_qty: 0, damaged_qty: 0 }],
      },
    })).status, 409);

    // Create AP Bill from GRN 1 (6 * 500 = 3,000) -> Approve -> Pay
    const billRes = await request(baseUrl, 'POST', `/api/procurement/grns/${grn1.json.data.id}/create-ap-bill`, {
      token: accountant.token,
      body: { bill_date: '2026-12-25', due_date: '2027-01-24' },
    });
    assert.equal(billRes.status, 201, billRes.text);
    const apBillId = billRes.json.data.id;
    createdApBillIds.push(apBillId);
    assert.equal(Number(billRes.json.data.total_amount), 3000);

    // Duplicate AP bill blocked
    assert.equal((await request(baseUrl, 'POST', `/api/procurement/grns/${grn1.json.data.id}/create-ap-bill`, {
      token: accountant.token,
      body: { bill_date: '2026-12-25' },
    })).status, 409);

    // Approve AP Bill (DoF != creator accountant) -> Dr 1200 / Cr 2010 = 3,000
    const appBill = await request(baseUrl, 'POST', `/api/finance/ap-bills/${apBillId}/approve`, {
      token: dof.token,
      body: { decision_reason: 'Matched to GRN' },
    });
    assert.equal(appBill.status, 200, appBill.text);
    createdJeIds.push(appBill.json.data.journal_entry_id);

    // Pay AP Bill (Accountant via cash) -> Dr 2010 / Cr 1010 = 3,000
    const payBill = await request(baseUrl, 'POST', `/api/finance/ap-bills/${apBillId}/pay`, {
      token: accountant.token,
      body: { amount: 3000, method: 'cash', payment_date: '2026-12-25', reference_no: `AP5B-${suffix}` },
    });
    assert.equal(payBill.status, 200, payBill.text);
    assert.equal(payBill.json.data.status, 'paid');

    // =========================================================================
    // D. FINANCE & MANAGEMENT REPORTING INTEGRATION + CROSS-FACILITY DENIAL
    // =========================================================================
    const tbRes = await request(baseUrl, 'GET', `/api/finance/reports/trial-balance?facility_id=${facA}`, { token: dof.token });
    assert.equal(tbRes.status, 200, tbRes.text);
    assert.equal(tbRes.json.data.is_balanced, true);
    const tbAccounts = tbRes.json.data.accounts || [];
    const byCode = Object.fromEntries(tbAccounts.map((a) => [a.account_code, a]));
    assert.equal(Number(byCode['5030'].total_debit), 383000);
    assert.equal(Number(byCode['5035'].total_debit), 19150);
    assert.equal(Number(byCode['1200'].total_debit), 3000);
    assert.equal(Number(byCode['2150'].net_balance), 0);
    assert.equal(Number(byCode['2010'].net_balance), 0);

    const isRes = await request(baseUrl, 'GET', `/api/finance/reports/income-statement?facility_id=${facA}`, { token: dof.token });
    assert.equal(isRes.status, 200, isRes.text);
    const totalExp = Number(isRes.json.data.total_expense);
    assert.equal(totalExp, 402150, 'Income statement must reflect payroll expenses (402,150) and NOT inventory purchase (3,000)');

    const bsRes = await request(baseUrl, 'GET', `/api/finance/reports/balance-sheet?facility_id=${facA}`, { token: dof.token });
    assert.equal(bsRes.status, 200, bsRes.text);

    const cfRes = await request(baseUrl, 'GET', `/api/finance/reports/cash-flow?facility_id=${facA}`, { token: dof.token });
    assert.equal(cfRes.status, 200, cfRes.text);

    const invValRes = await request(baseUrl, 'GET', `/api/finance/inventory-valuation`, { token: dof.token });
    assert.equal(invValRes.status, 200, invValRes.text);

    const subReconRes = await request(baseUrl, 'GET', `/api/finance/subledger-reconciliation?facility_id=${facA}`, { token: dof.token });
    assert.equal(subReconRes.status, 200, subReconRes.text);

    const mgmtRes = await request(baseUrl, 'GET', `/api/finance/management/overview?facility_id=${facA}`, { token: dof.token });
    assert.equal(mgmtRes.status, 200, mgmtRes.text);

    // Cross-facility access denial on financial reports
    assert.equal((await request(baseUrl, 'GET', `/api/finance/reports/trial-balance?facility_id=${facA}`, { token: facBUser.token })).status, 403);
    assert.equal((await request(baseUrl, 'GET', `/api/hr/employees`, { token: facBUser.token })).json.data.some((e) => e.id === emp1Id), false);
  } finally {
    try {
      if (createdGrnIds.length) {
        const ph = createdGrnIds.map(() => '?').join(',');
        const [giRows] = await pool.execute(`SELECT valuation_event_id FROM procurement_grn_items WHERE grn_id IN (${ph}) AND valuation_event_id IS NOT NULL`, createdGrnIds);
        const valIds = giRows.map((r) => r.valuation_event_id);
        await pool.execute(`DELETE FROM procurement_grn_items WHERE grn_id IN (${ph})`, createdGrnIds);
        if (valIds.length) {
          await pool.execute(`DELETE FROM inventory_valuation_events WHERE id IN (${valIds.map(() => '?').join(',')})`, valIds);
        }
        await pool.execute(`DELETE FROM procurement_grns WHERE id IN (${ph})`, createdGrnIds);
      }
      if (createdVendorIds.length) {
        const vph = createdVendorIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM ap_bill_payments WHERE bill_id IN (SELECT id FROM ap_bills WHERE vendor_id IN (${vph}))`, createdVendorIds);
        await pool.execute(`DELETE FROM ap_bills WHERE vendor_id IN (${vph})`, createdVendorIds);
      }
      if (createdPoIds.length) {
        const ph = createdPoIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM procurement_purchase_order_items WHERE po_id IN (${ph})`, createdPoIds);
        await pool.execute(`DELETE FROM procurement_purchase_orders WHERE id IN (${ph})`, createdPoIds);
      }
      if (createdVendorIds.length) {
        const vph = createdVendorIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM ap_vendors WHERE id IN (${vph})`, createdVendorIds);
      }
      if (createdPrIds.length) {
        const ph = createdPrIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM procurement_purchase_request_items WHERE pr_id IN (${ph})`, createdPrIds);
        await pool.execute(`DELETE FROM procurement_purchase_requests WHERE id IN (${ph})`, createdPrIds);
      }
      if (createdDrugIds.length) {
        const dph = createdDrugIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM drug_stock_movements WHERE drug_id IN (${dph})`, createdDrugIds);
        await pool.execute(`DELETE FROM drugs WHERE id IN (${dph})`, createdDrugIds);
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
