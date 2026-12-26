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
  return { status: res.status, json, text, headers: res.headers };
}

test('MEDLINK Stage 5C — HR, Payroll, Procurement, AP & Inventory Management Dashboards (medlink_test)', async () => {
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

  try {
    const [fA] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`[TEMP 5C] Fac A ${suffix}`, `F5CA${String(suffix).slice(-5)}`]
    );
    const [fB] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, is_active) VALUES (?, ?, 'clinic', 1)`,
      [`[TEMP 5C] Fac B ${suffix}`, `F5CB${String(suffix).slice(-5)}`]
    );
    const facA = fA.insertId;
    const facB = fB.insertId;
    createdFacilityIds.push(facA, facB);

    const [dA] = await pool.execute(
      `INSERT INTO departments (facility_id, name, type, is_active) VALUES (?, ?, 'clinical', 1)`,
      [facA, `[TEMP 5C] Dept A ${suffix}`]
    );
    const deptA = dA.insertId;
    createdDeptIds.push(deptA);

    const [stA] = await pool.execute(
      `INSERT INTO stores (facility_id, name, code, store_type, is_active) VALUES (?, ?, ?, 'main', 1)`,
      [facA, `[TEMP 5C] Store A ${suffix}`, `S5C${String(suffix).slice(-6)}`]
    );
    const storeA = stA.insertId;
    createdStoreIds.push(storeA);

    const [roleRows] = await pool.execute(
      `SELECT id, name FROM roles WHERE name IN ('hr_officer', 'hr_manager', 'director_of_finance', 'finance_manager', 'accountant', 'procurement_officer', 'main_storekeeper', 'managing_director', 'admin')`
    );
    const rolesByName = Object.fromEntries(roleRows.map((r) => [r.name, r.id]));

    async function makeUser(prefix, roleName, facId) {
      const email = `${prefix}_${suffix}@medlink.test`;
      const [u] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, is_active, account_status, token_version) VALUES (?, ?, ?, 1, 'active', 1)`,
        [`[TEMP 5C] ${prefix}`, email, hash]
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

    const hrOfficer = await makeUser('5c_hr_off', 'hr_officer', facA);
    const dof = await makeUser('5c_dof', 'director_of_finance', facA);
    const finMgr = await makeUser('5c_fin_mgr', 'finance_manager', facA);
    const accountant = await makeUser('5c_acct', 'accountant', facA);
    const procOfficer = await makeUser('5c_proc', 'procurement_officer', facA);
    const storekeeper = await makeUser('5c_store', 'main_storekeeper', facA);
    const mdUser = await makeUser('5c_md', 'managing_director', facA);
    const adminUser = await makeUser('5c_adm', 'admin', facA);
    const facBUser = await makeUser('5c_facb', 'hr_officer', facB);
    await pool.execute(
      `INSERT INTO user_roles (user_id, role_id, facility_id, scope_type, is_active) VALUES (?, ?, ?, 'facility', 1)`,
      [facBUser.id, rolesByName.director_of_finance, facB]
    );

    // Seed HR records (2 active + 1 inactive)
    const e1 = await request(baseUrl, 'POST', '/api/hr/employees', {
      token: hrOfficer.token,
      body: { employee_no: `E5C1-${String(suffix).slice(-5)}`, full_name: '[TEMP 5C] Emp 1', facility_id: facA, department_id: deptA, job_title: 'MD', hire_date: '2026-12-01' },
    });
    const e2 = await request(baseUrl, 'POST', '/api/hr/employees', {
      token: hrOfficer.token,
      body: { employee_no: `E5C2-${String(suffix).slice(-5)}`, full_name: '[TEMP 5C] Emp 2', facility_id: facA, department_id: deptA, job_title: 'RN', hire_date: '2026-12-01' },
    });
    const e3 = await request(baseUrl, 'POST', '/api/hr/employees', {
      token: hrOfficer.token,
      body: { employee_no: `E5C3-${String(suffix).slice(-5)}`, full_name: '[TEMP 5C] Emp 3', facility_id: facA, department_id: deptA, job_title: 'Tech', hire_date: '2026-01-01' },
    });
    createdEmployeeIds.push(e1.json.data.id, e2.json.data.id, e3.json.data.id);
    await pool.execute(`UPDATE hr_employees SET status = 'terminated' WHERE id = ?`, [e3.json.data.id]);

    await request(baseUrl, 'POST', '/api/hr/attendance', {
      token: hrOfficer.token,
      body: { employee_id: e1.json.data.id, attendance_date: '2026-12-15', status: 'present', overtime_hours: 2 },
    });

    // Seed Payroll run (paid)
    await request(baseUrl, 'PUT', `/api/hr/employees/${e1.json.data.id}/payroll-config`, {
      token: accountant.token,
      body: { basic_salary: 200000, overtime_hourly_rate: 1000, effective_from: '2026-12-01' },
    });
    const perRes = await request(baseUrl, 'POST', '/api/hr/payroll/periods', {
      token: accountant.token,
      body: { period_code: `P5C-${String(suffix).slice(-6)}`, period_name: '[TEMP 5C] Dec 2026', facility_id: facA, start_date: '2026-12-01', end_date: '2026-12-31' },
    });
    createdPeriodIds.push(perRes.json.data.id);
    const runRes = await request(baseUrl, 'POST', '/api/hr/payroll/runs', {
      token: accountant.token,
      body: { period_id: perRes.json.data.id, facility_id: facA },
    });
    createdRunIds.push(runRes.json.data.id);
    await request(baseUrl, 'POST', `/api/hr/payroll/runs/${runRes.json.data.id}/approve`, { token: dof.token });
    await request(baseUrl, 'POST', `/api/hr/payroll/runs/${runRes.json.data.id}/pay`, {
      token: finMgr.token,
      body: { payment_method: 'bank', payment_date: '2026-12-25', reference_no: `P5C-${suffix}` },
    });

    // Seed Procurement -> GRN -> AP Bill (approved unpaid = 2,500)
    const venRes = await request(baseUrl, 'POST', '/api/procurement/suppliers', {
      token: procOfficer.token,
      body: { vendor_code: `V5C-${String(suffix).slice(-6)}`, name: `[TEMP 5C] Vendor`, supplier_category: 'pharmacy' },
    });
    createdVendorIds.push(venRes.json.data.id);

    const [drugIns] = await pool.execute(
      `INSERT INTO drugs (code, name, unit, unit_price, unit_cost, stock_qty, reorder_level, is_active) VALUES (?, ?, 'box', 100, NULL, 0, 10, 1)`,
      [`DR5C-${String(suffix).slice(-6)}`, `[TEMP 5C] Drug`]
    );
    createdDrugIds.push(drugIns.insertId);

    const prRes = await request(baseUrl, 'POST', '/api/procurement/purchase-requests', {
      token: procOfficer.token,
      body: { facility_id: facA, department_id: deptA, justification: 'Restock', items: [{ item_category: 'medicine', drug_id: drugIns.insertId, item_description: '[TEMP 5C] Drug', quantity: 5 }] },
    });
    createdPrIds.push(prRes.json.data.id);
    await request(baseUrl, 'POST', `/api/procurement/purchase-requests/${prRes.json.data.id}/review`, { token: mdUser.token, body: { decision: 'approved' } });

    const poRes = await request(baseUrl, 'POST', '/api/procurement/purchase-orders', {
      token: procOfficer.token,
      body: { pr_id: prRes.json.data.id, vendor_id: venRes.json.data.id, facility_id: facA, store_id: storeA, order_date: '2026-12-25', items: [{ item_category: 'medicine', drug_id: drugIns.insertId, item_description: '[TEMP 5C] Drug', ordered_qty: 5, unit_cost: 500 }] },
    });
    createdPoIds.push(poRes.json.data.id);
    await request(baseUrl, 'POST', `/api/procurement/purchase-orders/${poRes.json.data.id}/approve`, { token: mdUser.token });

    const grnRes = await request(baseUrl, 'POST', '/api/procurement/grns', {
      token: storekeeper.token,
      body: { po_id: poRes.json.data.id, received_date: '2026-12-25', reference_no: `G5C-${suffix}`, items: [{ po_item_id: poRes.json.data.items[0].id, received_qty: 5, rejected_qty: 1, damaged_qty: 0 }] },
    });
    createdGrnIds.push(grnRes.json.data.id);

    const billRes = await request(baseUrl, 'POST', `/api/procurement/grns/${grnRes.json.data.id}/create-ap-bill`, {
      token: accountant.token,
      body: { bill_date: '2026-12-25', due_date: '2027-01-24' },
    });
    await request(baseUrl, 'POST', `/api/finance/ap-bills/${billRes.json.data.id}/approve`, { token: dof.token });

    // =========================================================================
    // TEST STAGE 5C DASHBOARD ENDPOINTS & SECURITY
    // =========================================================================
    // 1. HR Dashboard
    const hrDash = await request(baseUrl, 'GET', `/api/stage5c/hr?facility_id=${facA}&from=2026-12-01&to=2026-12-31`, { token: hrOfficer.token });
    assert.equal(hrDash.status, 200, hrDash.text);
    assert.equal(hrDash.json.data.workforce.active_employees, 2);
    assert.equal(hrDash.json.data.workforce.inactive_employees, 1);
    assert.equal(hrDash.json.data.workforce.new_hires_in_period, 2);
    assert.equal(hrDash.json.data.attendance.present_count, 1);
    assert.equal(hrDash.json.data.attendance.total_overtime_hours, 2);

    // 2. Payroll Dashboard & Confidentiality (admin blocked 403, dof allowed 200)
    assert.equal((await request(baseUrl, 'GET', `/api/stage5c/payroll?facility_id=${facA}`, { token: adminUser.token })).status, 403);
    const payDash = await request(baseUrl, 'GET', `/api/stage5c/payroll?facility_id=${facA}&page=1&limit=1`, { token: dof.token });
    assert.equal(payDash.status, 200, payDash.text);
    assert.equal(payDash.json.data.kpis.total_gross, 202000);
    assert.equal(payDash.json.data.kpis.paid_net, 202000);
    assert.equal(payDash.json.data.gl_reconciliation.gl_5030_salaries_expense, 202000);
    assert.equal(payDash.json.data.gl_reconciliation.unpaid_payroll_matches_2150, true);
    assert.equal(payDash.json.data.register.items.length, 1);

    // 3. Procurement Dashboard
    const procDash = await request(baseUrl, 'GET', `/api/stage5c/procurement?facility_id=${facA}`, { token: procOfficer.token });
    assert.equal(procDash.status, 200, procDash.text);
    assert.equal(procDash.json.data.purchase_requests.approved_prs, 1);
    assert.equal(procDash.json.data.purchase_orders.completed_pos, 1, JSON.stringify(procDash.json.data));
    assert.equal(procDash.json.data.receiving.total_received_qty, 5);
    assert.equal(procDash.json.data.receiving.total_rejected_qty, 1);

    // 4. Suppliers & AP Dashboard reconciled to GL 2010
    const apDash = await request(baseUrl, 'GET', `/api/stage5c/suppliers-ap?facility_id=${facA}`, { token: dof.token });
    assert.equal(apDash.status, 200, apDash.text);
    assert.equal(apDash.json.data.ap_summary.open_payable_balance, 2500);
    assert.equal(apDash.json.data.ap_summary.gl_2010_accounts_payable, 2500);
    assert.equal(apDash.json.data.ap_summary.reconciled_to_gl_2010, true);

    // 5. Inventory Purchasing Analytics (preserves 5 unvalued active drugs disclosure)
    const invDash = await request(baseUrl, 'GET', `/api/stage5c/inventory-purchasing?facility_id=${facA}`, { token: dof.token });
    assert.equal(invDash.status, 200, invDash.text);
    assert.ok(invDash.json.data.valuation.unvalued_sku_count >= 5);
    assert.ok(invDash.json.data.valuation.missing_cost_disclosure);

    // 6. Cross-facility access denial
    assert.equal((await request(baseUrl, 'GET', `/api/stage5c/hr?facility_id=${facA}`, { token: facBUser.token })).status, 403);
    assert.equal((await request(baseUrl, 'GET', `/api/stage5c/payroll?facility_id=${facA}`, { token: facBUser.token })).status, 403);

    // 7. Audited Exports (CSV, Excel, PDF) & Unauthorized Export block
    assert.equal((await request(baseUrl, 'GET', `/api/stage5c/export?report_type=payroll_dashboard&format=csv&facility_id=${facA}`, { token: adminUser.token })).status, 403);
    const csvExp = await request(baseUrl, 'GET', `/api/stage5c/export?report_type=payroll_dashboard&format=csv&facility_id=${facA}`, { token: dof.token });
    assert.equal(csvExp.status, 200);
    assert.ok(csvExp.text.includes('department'));

    const xlsExp = await request(baseUrl, 'GET', `/api/stage5c/export?report_type=procurement_dashboard&format=excel&facility_id=${facA}`, { token: dof.token });
    assert.equal(xlsExp.status, 200);
    assert.ok(xlsExp.text.includes('Workbook'));

    const pdfExp = await request(baseUrl, 'GET', `/api/stage5c/export?report_type=supplier_ap_dashboard&format=pdf&facility_id=${facA}`, { token: dof.token });
    assert.equal(pdfExp.status, 200);
    assert.ok(pdfExp.text.startsWith('%PDF-1.4'));

    // Verify audit_logs captured view and export events
    const [auditRows] = await pool.execute(
      `SELECT action, table_name FROM audit_logs WHERE user_id = ? AND action IN ('view','export')`,
      [dof.id]
    );
    assert.ok(auditRows.some((r) => r.action === 'view'));
    assert.ok(auditRows.some((r) => r.action === 'export'));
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
        await pool.execute(`DELETE FROM ap_vendors WHERE id IN (${createdVendorIds.map(() => '?').join(',')})`, createdVendorIds);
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
