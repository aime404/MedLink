const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const bcrypt = require('bcryptjs');
require('dotenv').config();

const { pool } = require('../src/config/db');
const app = require('../src/app');

async function request(baseUrl, method, urlPath, { token = null, body = undefined } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

test('MEDLINK Stage 4B — Reporting RBAC, Facility/Dept Scoping, PII Redaction & Fail-Closed Audit Logging (medlink_test)', async (t) => {
  const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
  assert.equal(dbRow.db, 'medlink_test', 'Tests MUST run exclusively against medlink_test');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const suffix = Date.now();
  const passwordHash = bcrypt.hashSync('Password123!', 4);

  const createdUserIds = [];
  const createdFacilityIds = [];
  const createdDepartmentIds = [];
  const createdPatientIds = [];
  const createdVisitIds = [];
  const createdInvoiceIds = [];
  const createdInvoiceItemIds = [];
  const createdPaymentIds = [];
  const createdShiftIds = [];

  async function createUserWithRoles({ emailPrefix, fullName, roles = [] }) {
    const email = `${emailPrefix}_${suffix}@medlink.test`;
    const [uRes] = await pool.execute(
      `INSERT INTO users (email, password_hash, full_name, is_active, account_status, token_version)
       VALUES (?, ?, ?, 1, 'active', 1)`,
      [email, passwordHash, fullName]
    );
    const userId = uRes.insertId;
    createdUserIds.push(userId);

    for (const r of roles) {
      const [[roleRow]] = await pool.execute(
        `SELECT id FROM roles WHERE LOWER(name) = LOWER(?) LIMIT 1`,
        [r.roleName]
      );
      assert.ok(roleRow, `Role ${r.roleName} must exist in medlink_test`);
      await pool.execute(
        `INSERT INTO user_roles (user_id, role_id, facility_id, department_id, scope_type, is_active)
         VALUES (?, ?, ?, ?, ?, 1)`,
        [
          userId,
          roleRow.id,
          r.facilityId ?? null,
          r.departmentId ?? null,
          r.scopeType || 'org_wide',
        ]
      );
    }

    const loginRes = await request(baseUrl, 'POST', '/api/auth/login', {
      body: { email, password: 'Password123!' },
    });
    assert.equal(loginRes.status, 200, `Login failed for ${email}: ${JSON.stringify(loginRes.json)}`);
    assert.ok(loginRes.json.data?.token, `Missing token in login response for ${email}`);
    return { userId, email, token: loginRes.json.data.token };
  }

  try {
    // 1. Seed 2 facilities & 2 departments
    const [fA] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, default_tariff_level, is_active)
       VALUES (?, ?, 'hospital', 2, 1)`,
      [`[TEMP 4B] Facility A ${suffix}`, `4BA-${String(suffix).slice(-6)}`]
    );
    const facA = fA.insertId;
    createdFacilityIds.push(facA);

    const [fB] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, default_tariff_level, is_active)
       VALUES (?, ?, 'hospital', 2, 1)`,
      [`[TEMP 4B] Facility B ${suffix}`, `4BB-${String(suffix).slice(-6)}`]
    );
    const facB = fB.insertId;
    createdFacilityIds.push(facB);

    const [d1] = await pool.execute(
      `INSERT INTO departments (name, is_active) VALUES (?, 1)`,
      [`[TEMP 4B] Dept 1 ${suffix}`]
    );
    const dept1 = d1.insertId;
    createdDepartmentIds.push(dept1);

    const [d2] = await pool.execute(
      `INSERT INTO departments (name, is_active) VALUES (?, 1)`,
      [`[TEMP 4B] Dept 2 ${suffix}`]
    );
    const dept2 = d2.insertId;
    createdDepartmentIds.push(dept2);

    // 2. Seed actors
    const deptHead = await createUserWithRoles({
      emailPrefix: '4b_dept_head',
      fullName: 'Stage4B Dept Head',
      roles: [{ roleName: 'department_head', facilityId: facA, departmentId: dept1, scopeType: 'department' }],
    });
    await pool.execute(
      `INSERT INTO staff_assignments (user_id, department_id, is_primary, is_active, assigned_by)
       VALUES (?, ?, 1, 1, ?)`,
      [deptHead.userId, dept1, deptHead.userId]
    );

    const clinicalDir = await createUserWithRoles({
      emailPrefix: '4b_clin_dir',
      fullName: 'Stage4B Clinical Director',
      roles: [{ roleName: 'clinical_director', facilityId: facA, scopeType: 'facility' }],
    });

    const boardMember = await createUserWithRoles({
      emailPrefix: '4b_board',
      fullName: 'Stage4B Board Member',
      roles: [{ roleName: 'board_member', scopeType: 'org_wide' }],
    });

    const hmisOfficer = await createUserWithRoles({
      emailPrefix: '4b_hmis',
      fullName: 'Stage4B HMIS Officer',
      roles: [{ roleName: 'hmis_officer', facilityId: facA, scopeType: 'facility' }],
    });

    const financeMgrA = await createUserWithRoles({
      emailPrefix: '4b_fin_mgr_a',
      fullName: 'Stage4B Finance Manager A',
      roles: [{ roleName: 'finance_manager', facilityId: facA, scopeType: 'facility' }],
    });

    const dofMulti = await createUserWithRoles({
      emailPrefix: '4b_dof_multi',
      fullName: 'Stage4B DOF Multi',
      roles: [
        { roleName: 'director_of_finance', facilityId: facA, scopeType: 'facility' },
        { roleName: 'director_of_finance', facilityId: facB, scopeType: 'facility' },
      ],
    });

    const auditor = await createUserWithRoles({
      emailPrefix: '4b_auditor',
      fullName: 'Stage4B Auditor',
      roles: [{ roleName: 'auditor', scopeType: 'org_wide' }],
    });

    const cashierA = await createUserWithRoles({
      emailPrefix: '4b_cashier_a',
      fullName: 'Stage4B Cashier A',
      roles: [{ roleName: 'cashier', facilityId: facA, scopeType: 'facility' }],
    });

    const cashierB = await createUserWithRoles({
      emailPrefix: '4b_cashier_b',
      fullName: 'Stage4B Cashier B',
      roles: [{ roleName: 'cashier', facilityId: facB, scopeType: 'facility' }],
    });

    const sysAdmin = await createUserWithRoles({
      emailPrefix: '4b_admin',
      fullName: 'Stage4B System Admin',
      roles: [{ roleName: 'admin', scopeType: 'org_wide' }],
    });

    // 3. Seed patient, visits, invoices (with patient & insurer AR), shifts & payments in Fac A and Fac B
    const [pIns] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth, phone, nationality_group)
       VALUES (?, 'Stage4B Test Patient', 'F', '1992-05-10', '0788004400', 'RWANDAN')`,
      [`4B-${suffix}`]
    );
    const patientId = pIns.insertId;
    createdPatientIds.push(patientId);

    const [[svcRow]] = await pool.execute(`SELECT id FROM services LIMIT 1`);
    const [[insRow]] = await pool.execute(`SELECT id FROM insurers LIMIT 1`);
    assert.ok(svcRow, 'At least one service must exist');

    const [vA] = await pool.execute(
      `INSERT INTO visits (visit_no, patient_id, facility_id, visit_type, status, payer_type, payment_gate_enforced, created_by)
       VALUES (?, ?, ?, 'OPD', 'in_progress', 'self_pay', 1, ?)`,
      [`V4BA-${String(suffix).slice(-8)}`, patientId, facA, clinicalDir.userId]
    );
    const visitA = vA.insertId;
    createdVisitIds.push(visitA);

    const [vB] = await pool.execute(
      `INSERT INTO visits (visit_no, patient_id, facility_id, visit_type, status, payer_type, payment_gate_enforced, created_by)
       VALUES (?, ?, ?, 'OPD', 'in_progress', 'self_pay', 1, ?)`,
      [`V4BB-${String(suffix).slice(-8)}`, patientId, facB, clinicalDir.userId]
    );
    const visitB = vB.insertId;
    createdVisitIds.push(visitB);

    const [invA] = await pool.execute(
      `INSERT INTO invoices (invoice_no, patient_id, visit_id, facility_id, insurer_id, payer_type, status, subtotal_amount, total_amount, insurance_amount, patient_amount, created_by)
       VALUES (?, ?, ?, ?, ?, 'insurance', 'issued', 10000, 10000, 7000, 3000, ?)`,
      [`INV4BA-${suffix}`, patientId, visitA, facA, insRow ? insRow.id : null, financeMgrA.userId]
    );
    const invoiceA = invA.insertId;
    createdInvoiceIds.push(invoiceA);

    const [invB] = await pool.execute(
      `INSERT INTO invoices (invoice_no, patient_id, visit_id, facility_id, insurer_id, payer_type, status, subtotal_amount, total_amount, insurance_amount, patient_amount, created_by)
       VALUES (?, ?, ?, ?, ?, 'insurance', 'issued', 15000, 15000, 10000, 5000, ?)`,
      [`INV4BB-${suffix}`, patientId, visitB, facB, insRow ? insRow.id : null, financeMgrA.userId]
    );
    const invoiceB = invB.insertId;
    createdInvoiceIds.push(invoiceB);

    const [iiA] = await pool.execute(
      `INSERT INTO invoice_items (invoice_id, service_id, department_id, description, quantity, unit_price, line_total, eligible_amount, insurance_share, patient_share)
       VALUES (?, ?, ?, '4B Fac A Item', 1, 10000, 10000, 10000, 7000, 3000)`,
      [invoiceA, svcRow.id, dept1]
    );
    createdInvoiceItemIds.push(iiA.insertId);

    const [iiB] = await pool.execute(
      `INSERT INTO invoice_items (invoice_id, service_id, department_id, description, quantity, unit_price, line_total, eligible_amount, insurance_share, patient_share)
       VALUES (?, ?, ?, '4B Fac B Item', 1, 15000, 15000, 15000, 10000, 5000)`,
      [invoiceB, svcRow.id, dept2]
    );
    createdInvoiceItemIds.push(iiB.insertId);

    const [shA] = await pool.execute(
      `INSERT INTO cashier_shifts (shift_no, cashier_id, facility_id, opening_balance, status, opened_at)
       VALUES (?, ?, ?, 0, 'open', NOW())`,
      [`SH4BA-${String(suffix).slice(-8)}`, cashierA.userId, facA]
    );
    createdShiftIds.push(shA.insertId);

    const [shB] = await pool.execute(
      `INSERT INTO cashier_shifts (shift_no, cashier_id, facility_id, opening_balance, status, opened_at)
       VALUES (?, ?, ?, 0, 'open', NOW())`,
      [`SH4BB-${String(suffix).slice(-8)}`, cashierB.userId, facB]
    );
    createdShiftIds.push(shB.insertId);

    // --- TEST 1: Permission Separation (Operational vs Financial vs Patient AR vs Cashier) ---
    await t.test('1. Separates operational reporting from financial, patient-AR, and cashier reporting', async () => {
      // department_head: allowed on /hospital-ops/management/departments, blocked on financial reports
      const dhDept = await request(baseUrl, 'GET', '/api/hospital-ops/management/departments', { token: deptHead.token });
      assert.equal(dhDept.status, 200);
      assert.equal((await request(baseUrl, 'GET', '/api/finance/management/patient-ar', { token: deptHead.token })).status, 403);
      assert.equal((await request(baseUrl, 'GET', '/api/finance/management/cashier-performance', { token: deptHead.token })).status, 403);
      assert.equal((await request(baseUrl, 'GET', '/api/finance/reports/trial-balance', { token: deptHead.token })).status, 403);
      assert.equal((await request(baseUrl, 'GET', '/api/billing/reconciliation', { token: deptHead.token })).status, 403);

      // clinical_director: allowed on operational overview, blocked on patient AR & cashier perf
      assert.equal((await request(baseUrl, 'GET', '/api/hospital-ops/management/overview', { token: clinicalDir.token })).status, 200);
      assert.equal((await request(baseUrl, 'GET', '/api/finance/management/patient-ar', { token: clinicalDir.token })).status, 403);
      assert.equal((await request(baseUrl, 'GET', '/api/finance/management/cashier-performance', { token: clinicalDir.token })).status, 403);

      // hmis_officer: blocked from financial management endpoints
      assert.equal((await request(baseUrl, 'GET', '/api/finance/management/overview', { token: hmisOfficer.token })).status, 403);
      assert.equal((await request(baseUrl, 'GET', '/api/finance/management/patient-ar', { token: hmisOfficer.token })).status, 403);

      // board_member: allowed consolidated overview & redacted insurance receivables, blocked on patient AR & cashier perf
      const bmOver = await request(baseUrl, 'GET', '/api/finance/management/overview', { token: boardMember.token });
      assert.equal(bmOver.status, 200);
      const bmIns = await request(baseUrl, 'GET', '/api/finance/management/insurance-receivables', { token: boardMember.token });
      assert.equal(bmIns.status, 200);
      if (Array.isArray(bmIns.json.data?.items) && bmIns.json.data.items.length > 0) {
        assert.equal(bmIns.json.data.items[0].patient_id, null);
        assert.equal(bmIns.json.data.items[0].patient_no, 'Restricted');
        assert.equal(bmIns.json.data.items[0].patient_name, 'Restricted');
      }
      assert.equal((await request(baseUrl, 'GET', '/api/finance/management/patient-ar', { token: boardMember.token })).status, 403);
      assert.equal((await request(baseUrl, 'GET', '/api/finance/management/cashier-performance', { token: boardMember.token })).status, 403);

      // auditor: read-only access allowed, write/mutation blocked
      assert.equal((await request(baseUrl, 'GET', '/api/finance/management/overview', { token: auditor.token })).status, 200);
      assert.equal((await request(baseUrl, 'GET', '/api/finance/management/patient-ar', { token: auditor.token })).status, 200);
      assert.equal((await request(baseUrl, 'POST', '/api/finance/journal-entries', { token: auditor.token, body: {} })).status, 403);

      // cashier: allowed own cashier-performance, blocked from other cashier, patient-ar, and overview
      const cOwn = await request(baseUrl, 'GET', '/api/finance/management/cashier-performance', { token: cashierA.token });
      assert.equal(cOwn.status, 200);
      const cOther = await request(baseUrl, 'GET', `/api/finance/management/cashier-performance?cashier_id=${cashierB.userId}`, { token: cashierA.token });
      assert.equal(cOther.status, 403);
      assert.equal((await request(baseUrl, 'GET', '/api/finance/management/patient-ar', { token: cashierA.token })).status, 403);
      assert.equal((await request(baseUrl, 'GET', '/api/finance/management/overview', { token: cashierA.token })).status, 403);
    });

    // --- TEST 2: Facility & Department Scoping ---
    await t.test('2. Enforces facility and department scope server-side (prevents bypass by changing or omitting facility_id/department_id)', async () => {
      // financeMgrA is scoped to facA only -> requesting facB must return 403
      const crossFac = await request(baseUrl, 'GET', `/api/finance/management/overview?facility_id=${facB}`, { token: financeMgrA.token });
      assert.equal(crossFac.status, 403);

      // financeMgrA omitting facility_id -> only sees facA invoice, NOT facB invoice
      const scopedAr = await request(baseUrl, 'GET', '/api/finance/management/patient-ar?limit=200', { token: financeMgrA.token });
      assert.equal(scopedAr.status, 200);
      const arInvNos = (scopedAr.json.data?.items || []).map((r) => r.invoice_no);
      assert.ok(arInvNos.includes(`INV4BA-${suffix}`), 'Scoped finance manager should see Facility A invoice');
      assert.ok(!arInvNos.includes(`INV4BB-${suffix}`), 'Scoped finance manager MUST NOT see Facility B invoice');

      // dofMulti has both facA and facB -> can query both explicitly
      assert.equal((await request(baseUrl, 'GET', `/api/finance/management/overview?facility_id=${facA}`, { token: dofMulti.token })).status, 200);
      assert.equal((await request(baseUrl, 'GET', `/api/finance/management/overview?facility_id=${facB}`, { token: dofMulti.token })).status, 200);

      // deptHead scoped to dept1 -> requesting dept2 must return 403
      assert.equal((await request(baseUrl, 'GET', `/api/hospital-ops/management/departments?department_id=${dept2}`, { token: deptHead.token })).status, 403);
      const dhSelf = await request(baseUrl, 'GET', `/api/hospital-ops/management/departments?department_id=${dept1}`, { token: deptHead.token });
      assert.equal(dhSelf.status, 200);
    });

    // --- TEST 3: Audit Logging & Fail-Closed Behavior ---
    await t.test('3. Writes exactly 1 audit_logs entry for sensitive reports/exports, none for ordinary ops views, and fails closed if audit write fails', async () => {
      // Clear any prior audit rows for these test actors first
      await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (?, ?, ?)`, [financeMgrA.userId, clinicalDir.userId, dofMulti.userId]);

      // Sensitive financial report -> exactly 1 'view' audit row
      const arRes = await request(baseUrl, 'GET', `/api/finance/management/patient-ar?facility_id=${facA}`, { token: financeMgrA.token });
      assert.equal(arRes.status, 200);

      const [arAudits] = await pool.execute(
        `SELECT user_id, action, table_name, new_value FROM audit_logs WHERE user_id = ? AND action IN ('view', 'export', 'print')`,
        [financeMgrA.userId]
      );
      assert.equal(arAudits.length, 1);
      assert.equal(arAudits[0].action, 'view');
      assert.equal(arAudits[0].table_name, 'financial_reports');
      const payload = JSON.parse(arAudits[0].new_value);
      assert.equal(payload.report_type, 'management_patient_ar');
      assert.ok(!arAudits[0].new_value.includes(financeMgrA.token), 'Audit log must never contain JWT');

      // Export -> exactly 1 'export' audit row
      const expRes = await request(baseUrl, 'GET', `/api/hospital-ops/management/export?type=overview&facility_id=${facA}`, { token: clinicalDir.token });
      assert.equal(expRes.status, 200);
      const [expAudits] = await pool.execute(
        `SELECT user_id, action, table_name, new_value FROM audit_logs WHERE user_id = ? AND action IN ('view', 'export', 'print')`,
        [clinicalDir.userId]
      );
      assert.equal(expAudits.length, 1);
      assert.equal(expAudits[0].action, 'export');
      assert.equal(expAudits[0].table_name, 'operational_reports');

      // Ordinary operational view -> 0 new sensitive audit rows
      const opsRes = await request(baseUrl, 'GET', `/api/hospital-ops/management/overview?facility_id=${facA}`, { token: clinicalDir.token });
      assert.equal(opsRes.status, 200);
      const [afterOpsAudits] = await pool.execute(
        `SELECT id FROM audit_logs WHERE user_id = ? AND action IN ('view', 'export', 'print')`,
        [clinicalDir.userId]
      );
      assert.equal(afterOpsAudits.length, 1, 'Ordinary operational view must not create sensitive report audit log');

      // Fail-closed test: simulate audit_logs INSERT failure
      const origExecute = pool.execute.bind(pool);
      pool.execute = async (sql, params) => {
        if (typeof sql === 'string' && sql.includes('INSERT INTO audit_logs')) {
          throw new Error('Simulated audit_logs write failure');
        }
        return origExecute(sql, params);
      };
      try {
        const failRes = await request(baseUrl, 'GET', `/api/finance/management/overview?facility_id=${facA}`, { token: financeMgrA.token });
        assert.equal(failRes.status, 500, 'Sensitive report MUST fail closed when audit logging fails');
        assert.equal(failRes.json.data, undefined, 'Failed audit must not leak report payload');
      } finally {
        pool.execute = origExecute;
      }
    });

    // --- TEST 4: General Admin Excluded from Financial Reports & Operations ---
    await t.test('4. Blocks general admin from restricted financial reports/statements while preserving admin system management', async () => {
      const restrictedEndpoints = [
        '/api/finance/management/overview',
        '/api/finance/management/patient-ar',
        '/api/finance/management/insurance-receivables',
        '/api/finance/management/cashier-performance',
        '/api/finance/reports/trial-balance',
        '/api/finance/reports/income-statement',
        '/api/finance/reports/balance-sheet',
        '/api/finance/reports/aging',
        '/api/finance/reports/gl-reconciliation',
        '/api/billing/reconciliation',
        '/api/admin/dashboard/revenue',
      ];
      for (const ep of restrictedEndpoints) {
        const r = await request(baseUrl, 'GET', ep, { token: sysAdmin.token });
        assert.equal(r.status, 403, `Expected 403 for general admin on ${ep}, got ${r.status}`);
        assert.equal(r.json?.data, undefined, `Must not leak data to admin on ${ep}`);
      }
      // System administration endpoint remains accessible
      const usersRes = await request(baseUrl, 'GET', '/api/admin/users', { token: sysAdmin.token });
      assert.equal(usersRes.status, 200);
    });

    // --- TEST 5: Facility Scoping on Accounting Statements, Billing Reconciliation & Dashboard Revenue ---
    await t.test('5. Enforces facility scope on accounting statements, billing reconciliation, and dashboard revenue', async () => {
      const acctEndpoints = [
        '/api/finance/reports/trial-balance',
        '/api/finance/reports/income-statement',
        '/api/finance/reports/balance-sheet',
        '/api/finance/reports/aging',
        '/api/finance/reports/gl-reconciliation',
        '/api/billing/reconciliation',
        '/api/admin/dashboard/revenue',
      ];
      for (const ep of acctEndpoints) {
        const cross = await request(baseUrl, 'GET', `${ep}?facility_id=${facB}`, { token: financeMgrA.token });
        assert.equal(cross.status, 403, `Expected 403 for cross-facility on ${ep}`);

        const scoped = await request(baseUrl, 'GET', ep, { token: financeMgrA.token });
        assert.equal(scoped.status, 200, `Expected 200 for scoped facility on ${ep}`);
      }

      // Verify trial balance & balance sheet stay balanced under facility filter, and aging/reconciliation exclude facB
      const tbScoped = await request(baseUrl, 'GET', '/api/finance/reports/trial-balance', { token: financeMgrA.token });
      assert.equal(tbScoped.json.data.is_balanced, true);
      const bsScoped = await request(baseUrl, 'GET', '/api/finance/reports/balance-sheet', { token: financeMgrA.token });
      assert.equal(bsScoped.json.data.is_balanced, true);

      const agingScoped = await request(baseUrl, 'GET', '/api/finance/reports/aging', { token: financeMgrA.token });
      const agingInvNos = (agingScoped.json.data.patient_ar?.items || []).map((x) => x.invoice_no);
      assert.ok(agingInvNos.includes(`INV4BA-${suffix}`), 'Facility A invoice should appear in scoped aging');
      assert.ok(!agingInvNos.includes(`INV4BB-${suffix}`), 'Facility B invoice MUST NOT appear in scoped aging');

      const reconScoped = await request(baseUrl, 'GET', '/api/billing/reconciliation', { token: financeMgrA.token });
      assert.equal(reconScoped.json.data.invoicing_summary.active_invoice_count, 1);
      assert.equal(Number(reconScoped.json.data.invoicing_summary.total_invoiced), 10000);

      // Multi-facility DOF can query facA or facB explicitly
      const reconB = await request(baseUrl, 'GET', `/api/billing/reconciliation?facility_id=${facB}`, { token: dofMulti.token });
      assert.equal(reconB.status, 200);
      assert.equal(reconB.json.data.invoicing_summary.active_invoice_count, 1);
      assert.equal(Number(reconB.json.data.invoicing_summary.total_invoiced), 15000);
    });
  } finally {
    if (createdUserIds.length > 0) {
      const ph = createdUserIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${ph})`, createdUserIds).catch(() => {});
      await pool.execute(`DELETE FROM staff_assignments WHERE user_id IN (${ph})`, createdUserIds).catch(() => {});
      await pool.execute(`DELETE FROM user_roles WHERE user_id IN (${ph})`, createdUserIds).catch(() => {});
    }
    if (createdPaymentIds.length > 0) {
      await pool.execute(`DELETE FROM payments WHERE id IN (${createdPaymentIds.map(() => '?').join(',')})`, createdPaymentIds).catch(() => {});
    }
    if (createdShiftIds.length > 0) {
      await pool.execute(`DELETE FROM cashier_shifts WHERE id IN (${createdShiftIds.map(() => '?').join(',')})`, createdShiftIds).catch(() => {});
    }
    if (createdInvoiceItemIds.length > 0) {
      await pool.execute(`DELETE FROM invoice_items WHERE id IN (${createdInvoiceItemIds.map(() => '?').join(',')})`, createdInvoiceItemIds).catch(() => {});
    }
    if (createdInvoiceIds.length > 0) {
      await pool.execute(`DELETE FROM invoices WHERE id IN (${createdInvoiceIds.map(() => '?').join(',')})`, createdInvoiceIds).catch(() => {});
    }
    if (createdVisitIds.length > 0) {
      await pool.execute(`DELETE FROM visits WHERE id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds).catch(() => {});
    }
    if (createdPatientIds.length > 0) {
      await pool.execute(`DELETE FROM patients WHERE id IN (${createdPatientIds.map(() => '?').join(',')})`, createdPatientIds).catch(() => {});
    }
    if (createdUserIds.length > 0) {
      await pool.execute(`DELETE FROM users WHERE id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds).catch(() => {});
    }
    if (createdDepartmentIds.length > 0) {
      await pool.execute(`DELETE FROM departments WHERE id IN (${createdDepartmentIds.map(() => '?').join(',')})`, createdDepartmentIds).catch(() => {});
    }
    if (createdFacilityIds.length > 0) {
      await pool.execute(`DELETE FROM facilities WHERE id IN (${createdFacilityIds.map(() => '?').join(',')})`, createdFacilityIds).catch(() => {});
    }
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
});
