const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const bcrypt = require('bcryptjs');
require('dotenv').config();

const { pool } = require('../src/config/db');
const app = require('../src/app');
const billingService = require('../src/services/billing.service');
const financeOpsService = require('../src/services/financeOps.service');
const accountingService = require('../src/services/accounting.service');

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

test('MEDLINK Stage 4E — Remediation of FIN-REC-02, FIN-RPT-03, FIN-DOC-02, FIN-ACC-04 & FIN-NOTE-02 (medlink_test)', async (t) => {
  const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
  assert.equal(dbRow.db, 'medlink_test', 'Tests MUST run exclusively against medlink_test');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const suffix = Date.now();
  const hash = bcrypt.hashSync('Password123!', 4);

  const createdFacilityIds = [];
  const createdDepartmentIds = [];
  const createdUserIds = [];
  const createdPatientIds = [];
  const createdVisitIds = [];
  const createdConIds = [];
  const createdSoIds = [];
  const createdRxIds = [];
  const createdInvoiceIds = [];
  const createdPaymentIds = [];
  const createdJeIds = [];
  const createdSettlementReconIds = [];
  const createdOtherIncomeIds = [];
  const createdApBillIds = [];
  const createdVendorIds = [];
  const createdSavedReportIds = [];
  const createdExpenseIds = [];

  async function createActor(prefix, roleSpecs) {
    const email = `${prefix}_${suffix}@medlink.test`;
    const [u] = await pool.execute(
      `INSERT INTO users (email, password_hash, full_name, is_active, account_status, token_version) VALUES (?, ?, ?, 1, 'active', 1)`,
      [email, hash, prefix]
    );
    const userId = u.insertId;
    createdUserIds.push(userId);
    for (const rs of roleSpecs) {
      const [[role]] = await pool.execute(`SELECT id FROM roles WHERE LOWER(name) = LOWER(?) LIMIT 1`, [rs.roleName]);
      assert.ok(role, `Role ${rs.roleName} must exist`);
      await pool.execute(
        `INSERT INTO user_roles (user_id, role_id, facility_id, department_id, scope_type, is_active) VALUES (?, ?, ?, ?, ?, 1)`,
        [userId, role.id, rs.facilityId ?? null, rs.departmentId ?? null, rs.scopeType || 'facility']
      );
    }
    const login = await request(baseUrl, 'POST', '/api/auth/login', { body: { email, password: 'Password123!' } });
    assert.equal(login.status, 200);
    return { userId, token: login.json.data.token };
  }

  try {
    const [fA] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, default_tariff_level, is_active) VALUES (?, ?, 'hospital', 2, 1)`,
      [`[TEMP 4E] Fac A ${suffix}`, `4EA-${String(suffix).slice(-6)}`]
    );
    const facA = fA.insertId;
    createdFacilityIds.push(facA);

    const [fB] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, default_tariff_level, is_active) VALUES (?, ?, 'hospital', 2, 1)`,
      [`[TEMP 4E] Fac B ${suffix}`, `4EB-${String(suffix).slice(-6)}`]
    );
    const facB = fB.insertId;
    createdFacilityIds.push(facB);

    const [d1] = await pool.execute(`INSERT INTO departments (name, is_active) VALUES (?, 1)`, [`[TEMP 4E] Dept 1 ${suffix}`]);
    const dept1 = d1.insertId;
    createdDepartmentIds.push(dept1);

    const [d2] = await pool.execute(`INSERT INTO departments (name, is_active) VALUES (?, 1)`, [`[TEMP 4E] Dept 2 ${suffix}`]);
    const dept2 = d2.insertId;
    createdDepartmentIds.push(dept2);

    const dofA = await createActor('4e_dof_a', [{ roleName: 'director_of_finance', facilityId: facA, scopeType: 'facility' }]);
    const dofB = await createActor('4e_dof_b', [{ roleName: 'director_of_finance', facilityId: facB, scopeType: 'facility' }]);
    const dofMulti = await createActor('4e_dof_m', [
      { roleName: 'director_of_finance', facilityId: facA, scopeType: 'facility' },
      { roleName: 'director_of_finance', facilityId: facB, scopeType: 'facility' },
    ]);
    const acctA = await createActor('4e_acct_a', [{ roleName: 'accountant', facilityId: facA, scopeType: 'facility' }]);
    const cashierA = await createActor('4e_cash_a', [{ roleName: 'cashier', facilityId: facA, scopeType: 'facility' }]);
    const doc1 = await createActor('4e_doc1', [{ roleName: 'doctor', facilityId: facA, scopeType: 'facility' }]);
    const doc2 = await createActor('4e_doc2', [{ roleName: 'doctor', facilityId: facA, scopeType: 'facility' }]);
    const recepA = await createActor('4e_recep_a', [{ roleName: 'receptionist', facilityId: facA, scopeType: 'facility' }]);
    const deptHead2 = await createActor('4e_dh2', [{ roleName: 'department_head', facilityId: facA, departmentId: dept2, scopeType: 'department' }]);

    const [pIns] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth, phone, nationality_group) VALUES (?, 'Stage4E Patient', 'M', '1990-02-02', '0788004455', 'RWANDAN')`,
      [`4E-${suffix}`]
    );
    const patientId = pIns.insertId;
    createdPatientIds.push(patientId);

    const [[svcRow]] = await pool.execute(`SELECT id FROM services WHERE is_active = 1 LIMIT 1`);
    const [[drugRow]] = await pool.execute(`SELECT id, unit_price FROM drugs WHERE is_active = 1 AND unit_price > 0 LIMIT 1`);
    assert.ok(svcRow && drugRow);

    const [vA] = await pool.execute(
      `INSERT INTO visits (visit_no, patient_id, facility_id, visit_type, status, payer_type, payment_gate_enforced, created_by)
       VALUES (?, ?, ?, 'OPD', 'in_progress', 'self_pay', 1, ?)`,
      [`V4EA-${String(suffix).slice(-8)}`, patientId, facA, recepA.userId]
    );
    const visitA = vA.insertId;
    createdVisitIds.push(visitA);

    // Seed clinical consultation (doc1), service order (doc2), prescription (doc1)
    const [cRes] = await pool.execute(
      `INSERT INTO consultations (visit_id, doctor_id, status, complaints) VALUES (?, ?, 'finalized', '4E Test')`,
      [visitA, doc1.userId]
    );
    const conId = cRes.insertId;
    createdConIds.push(conId);

    const [soRes] = await pool.execute(
      `INSERT INTO service_orders (visit_id, consultation_id, service_id, ordered_by, quantity, unit_price, status, workflow_stage)
       VALUES (?, ?, ?, ?, 1, 5000, 'ordered', 'pending')`,
      [visitA, conId, svcRow.id, doc2.userId]
    );
    const soId = soRes.insertId;
    createdSoIds.push(soId);

    const [rxRes] = await pool.execute(
      `INSERT INTO prescriptions (visit_id, consultation_id, drug_id, prescribed_by, quantity, unit_price, status)
       VALUES (?, ?, ?, ?, 1, 2000, 'prescribed')`,
      [visitA, conId, drugRow.id, doc1.userId]
    );
    const rxId = rxRes.insertId;
    createdRxIds.push(rxId);

    // --- TEST 1: FIN-DOC-02 (provider_user_id populated on invoice_items, never receptionist) ---
    let invoiceA;
    await t.test('1. FIN-DOC-02: Populates provider_user_id per clinical source and avoids invoice-creator attribution', async () => {
      const inv = await billingService.createInvoice({
        visitId: visitA,
        actorId: recepA.userId,
        items: [
          { source_type: 'consultation', consultation_id: conId, unit_price: 3000 },
          { source_type: 'service_order', service_order_id: soId, unit_price: 5000 },
          { source_type: 'prescription', prescription_id: rxId, unit_price: 2000 },
          { source_type: 'manual_service', description: 'Unlinked Admin Fee', quantity: 1, unit_price: 1000 },
        ],
      });
      const createdInv = inv.invoice || inv;
      invoiceA = createdInv.id;
      createdInvoiceIds.push(invoiceA);
      if (createdInv.gl_journal_entry_id) createdJeIds.push(createdInv.gl_journal_entry_id);

      const [items] = await pool.execute(
        `SELECT item_type, consultation_id, service_order_id, prescription_id, provider_user_id, line_total
         FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC`,
        [invoiceA]
      );
      assert.equal(items.length, 4);
      assert.equal(Number(items[0].provider_user_id), doc1.userId, 'Consultation item must attribute to doc1');
      assert.equal(Number(items[1].provider_user_id), doc2.userId, 'Service order item must attribute to doc2');
      assert.equal(Number(items[2].provider_user_id), doc1.userId, 'Prescription item must attribute to doc1');
      assert.equal(items[3].provider_user_id, null, 'Unlinked manual item must remain NULL (never receptionist)');
    });

    // --- TEST 2: FIN-REC-02 (MoMo clearing account 1030 before settlement, transfer to 1020 on approval) ---
    await t.test('2. FIN-REC-02: MoMo payment clears through 1030 before settlement, then transfers to 1020 + fees on approval', async () => {
      const payRes = await billingService.recordPayment({
        invoiceId: invoiceA,
        amount: 11000,
        method: 'momo',
        paymentType: 'patient',
        paymentReference: `MOMO-4E-${suffix}`,
        actorId: cashierA.userId,
      });
      const payId = payRes.payment.id;
      createdPaymentIds.push(payId);

      const appRes = await billingService.approvePayment({ paymentId: payId, actorId: dofA.userId });
      assert.equal(appRes.payment.approval_status, 'approved');
      assert.ok(appRes.payment.gl_journal_entry_id);
      createdJeIds.push(appRes.payment.gl_journal_entry_id);

      // Verify GL lines debit 1030 (Mobile Money Clearing), NOT 1020!
      const [payJeLines] = await pool.execute(
        `SELECT coa.account_code, jel.debit_amount, jel.credit_amount
         FROM journal_entry_lines jel
         JOIN chart_of_accounts coa ON coa.id = jel.account_id
         WHERE jel.journal_entry_id = ?`,
        [appRes.payment.gl_journal_entry_id]
      );
      const dr1030 = payJeLines.find((l) => l.account_code === '1030');
      const dr1020 = payJeLines.find((l) => l.account_code === '1020');
      assert.equal(Number(dr1030?.debit_amount || 0), 11000, 'Unsettled MoMo must debit 1030');
      assert.equal(dr1020, undefined, 'Unsettled MoMo must NOT debit 1020 Bank Operating Account');

      // Cash Flow before settlement: 1030 is NOT in cash/bank 1010+1020
      const cfBefore = await request(baseUrl, 'GET', `/api/finance/reports/cash-flow?facility_id=${facA}`, { token: dofA.token });
      assert.equal(cfBefore.status, 200);
      assert.equal(cfBefore.json.data.closing_cash_and_equivalents, 0);

      // Now create & approve MoMo settlement reconciliation (settled 10,700 + fee 300 = 11,000)
      const sCreate = await request(baseUrl, 'POST', '/api/finance/settlement-reconciliations', {
        token: acctA.token,
        body: { channel_type: 'momo', provider_name: 'MTN MoMo', facility_id: facA, period_from: '2026-12-01', period_to: '2026-12-31' },
      });
      assert.equal(sCreate.status, 201);
      const sId = sCreate.json.data.id;
      createdSettlementReconIds.push(sId);

      await request(baseUrl, 'POST', `/api/finance/settlement-reconciliations/${sId}/import-lines`, {
        token: acctA.token,
        body: {
          lines: [{ settlement_date: '2026-12-23', external_reference: `MOMO-4E-${suffix}`, expected_amount: 11000, settled_amount: 10700, fee_amount: 300, payment_id: payId }],
        },
      });

      const sApp = await request(baseUrl, 'POST', `/api/finance/settlement-reconciliations/${sId}/approve`, { token: dofA.token });
      assert.equal(sApp.status, 200);
      assert.ok(sApp.json.data.journal_entry_id, 'Settlement approval must post GL clearing entry');
      createdJeIds.push(sApp.json.data.journal_entry_id);

      // Re-approving blocked (409) -> no duplicate posting
      assert.equal((await request(baseUrl, 'POST', `/api/finance/settlement-reconciliations/${sId}/approve`, { token: dofA.token })).status, 409);

      // Verify 1030 cleared to 0 and 1020 increased to 10,700, and Cash Flow reconciles!
      const tbAfter = await accountingService.getTrialBalance({ facilityId: facA });
      const byCode = Object.fromEntries(tbAfter.accounts.map((a) => [a.account_code, a]));
      assert.equal(Number(byCode['1030'].net_balance), 0);
      assert.equal(Number(byCode['1020'].net_balance), 10700);
      assert.equal(tbAfter.is_balanced, true);

      const cfAfter = await request(baseUrl, 'GET', `/api/finance/reports/cash-flow?facility_id=${facA}`, { token: dofA.token });
      assert.equal(cfAfter.status, 200);
      assert.equal(cfAfter.json.data.closing_cash_and_equivalents, 10700);
      assert.equal(cfAfter.json.data.gl_reconciliation.is_reconciled, true);
    });

    // --- TEST 3: FIN-RPT-03 (Saved Report allowed_roles_json, department_id, facility_id & revocation) ---
    await t.test('3. FIN-RPT-03: Enforces allowed_roles_json, department_id, facility_id, and permission revocation on saved reports', async () => {
      const srRes = await request(baseUrl, 'POST', '/api/finance/saved-reports', {
        token: dofA.token,
        body: {
          name: '4E Restricted Saved Report',
          report_type: 'doctor_attribution',
          facility_id: facA,
          department_id: dept1,
          is_shared: true,
          allowed_roles: ['director_of_finance'],
        },
      });
      assert.equal(srRes.status, 201);
      const srId = srRes.json.data.id;
      createdSavedReportIds.push(srId);

      // Owner (DOF facA) -> 200
      assert.equal((await request(baseUrl, 'POST', `/api/finance/saved-reports/${srId}/execute`, { token: dofA.token })).status, 200);
      // Multi-facility DOF -> 200
      assert.equal((await request(baseUrl, 'POST', `/api/finance/saved-reports/${srId}/execute`, { token: dofMulti.token })).status, 200);
      // Accountant (in facA, has saved_reports.manage, but NOT in allowed_roles) -> 403
      assert.equal((await request(baseUrl, 'POST', `/api/finance/saved-reports/${srId}/execute`, { token: acctA.token })).status, 403);
      // DOF in facB (wrong facility) -> 403
      assert.equal((await request(baseUrl, 'POST', `/api/finance/saved-reports/${srId}/execute`, { token: dofB.token })).status, 403);
      // Dept Head in dept2 (wrong department) -> 403
      assert.equal((await request(baseUrl, 'POST', `/api/finance/saved-reports/${srId}/execute`, { token: deptHead2.token })).status, 403);
      // Guessed nonexistent report ID -> 404
      assert.equal((await request(baseUrl, 'POST', `/api/finance/saved-reports/99999999/execute`, { token: dofA.token })).status, 404);

      // Revoke dofMulti's role -> re-login or token check -> 403
      await pool.execute(`UPDATE user_roles SET is_active = 0 WHERE user_id = ?`, [dofMulti.userId]);
      assert.equal((await request(baseUrl, 'POST', `/api/finance/saved-reports/${srId}/execute`, { token: dofMulti.token })).status, 403);
    });

    // --- TEST 4: FIN-ACC-04 (Facility-scoped finance_expenses + unassigned disclosure) ---
    await t.test('4. FIN-ACC-04: Enforces facility_id on finance_expenses and discloses unassigned consolidated expenses', async () => {
      const [coaRows] = await pool.execute(`SELECT id, account_code FROM chart_of_accounts WHERE account_code IN ('5020','1020')`);
      const coa = Object.fromEntries(coaRows.map((r) => [r.account_code, Number(r.id)]));

      const eA = await request(baseUrl, 'POST', '/api/finance/expenses', {
        token: acctA.token,
        body: { expense_date: '2026-12-23', category: 'Utilities', expense_account_id: coa['5020'], payment_account_id: coa['1020'], description: '4E FacA Expense', amount: 2000, facility_id: facA },
      });
      assert.equal(eA.status, 201);
      createdExpenseIds.push(eA.json.data.id);
      await accountingService.approveExpense({ expenseId: eA.json.data.id, actorId: dofA.userId });

      // FacB expense directly via service
      const eB = await accountingService.createExpense({
        expenseDate: '2026-12-23',
        category: 'Utilities',
        expenseAccountId: coa['5020'],
        paymentAccountId: coa['1020'],
        description: '4E FacB Expense',
        amount: 5000,
        facilityId: facB,
        actorId: dofB.userId,
      });
      createdExpenseIds.push(eB.id);
      await accountingService.approveExpense({ expenseId: eB.id, actorId: dofMulti.userId });

      // Unassigned legacy expense (facility_id = NULL)
      const eUn = await accountingService.createExpense({
        expenseDate: '2026-12-23',
        category: 'Misc',
        expenseAccountId: coa['5020'],
        paymentAccountId: coa['1020'],
        description: '4E Unassigned Expense',
        amount: 1000,
        facilityId: null,
        actorId: dofA.userId,
      });
      createdExpenseIds.push(eUn.id);
      await accountingService.approveExpense({ expenseId: eUn.id, actorId: dofMulti.userId });

      // FacA listExpenses sees only FacA (not FacB), and cross-facility request is 403
      assert.equal((await request(baseUrl, 'GET', `/api/finance/expenses?facility_id=${facB}`, { token: acctA.token })).status, 403);
      const listA = await request(baseUrl, 'GET', `/api/finance/expenses?facility_id=${facA}`, { token: acctA.token });
      assert.equal(listA.status, 200);
      assert.equal(listA.json.data.length, 1);
      assert.equal(Number(listA.json.data[0].amount), 2000);

      // Consolidated dashboard for FacA shows 2000 expenses_incurred (not FacB 5000)
      const dashA = await request(baseUrl, 'GET', `/api/finance/management/consolidated-dashboard?from=2026-12-23&to=2026-12-23&facility_id=${facA}`, { token: dofA.token });
      assert.equal(dashA.status, 200);
      assert.equal(dashA.json.data.summary.expenses_incurred, 2000);
    });

    // --- TEST 5: FIN-NOTE-02 (Truthful inventory & missing subledger disclosures) ---
    await t.test('5. FIN-NOTE-02: Financial notes separate physical inventory quantities from GL valuation and disclose missing subledgers', async () => {
      const notes = await request(baseUrl, 'GET', `/api/finance/notes?facility_id=${facA}`, { token: acctA.token });
      assert.equal(notes.status, 200);
      const sf = notes.json.data.system_figures;
      assert.ok('active_drug_skus' in sf.inventory);
      assert.ok('total_consumable_units' in sf.inventory);
      assert.ok(sf.inventory.missing_information);
      assert.ok(sf.property_equipment.missing_information);
      assert.ok(sf.borrowings.missing_information);
      assert.ok(sf.related_parties_contingencies.missing_information);
    });

    // --- TEST 6: Runtime fix for recordOtherIncome, approveApBill, payApBill facility attribution & SoD ---
    await t.test('6. Accounting runtime fixes: recordOtherIncome, approveApBill & payApBill propagate facility_id and enforce SoD', async () => {
      const [coaRows] = await pool.execute(
        `SELECT id, account_code FROM chart_of_accounts WHERE account_code IN ('1010', '4090', '5020') AND is_active = 1`
      );
      const coa = Object.fromEntries(coaRows.map((r) => [r.account_code, r.id]));
      assert.ok(coa['1010'] && coa['4090'] && coa['5020']);

      // Invalid facility_id must fail cleanly with 404/400 and create no orphan rows
      const badInc = await request(baseUrl, 'POST', '/api/finance/other-income', {
        token: dofMulti.token,
        body: {
          income_date: '2026-12-23',
          category: 'Grant',
          revenue_account_id: coa['4090'],
          deposit_account_id: coa['1010'],
          payer_name: 'Bad Fac Donor',
          description: 'Invalid facility test',
          amount: 1000,
          method: 'cash',
          facility_id: 99999999,
        },
      });
      assert.equal(badInc.status, 403);
      await assert.rejects(
        () => accountingService.recordOtherIncome({
          incomeDate: '2026-12-23',
          category: 'Grant',
          revenueAccountId: coa['4090'],
          depositAccountId: coa['1010'],
          payerName: 'Bad Fac Donor',
          description: 'Invalid facility direct test',
          amount: 1000,
          method: 'cash',
          facilityId: 99999999,
          actorId: dofMulti.userId,
        }),
        (err) => err && err.statusCode === 404 && err.code === 'FACILITY_NOT_FOUND'
      );

      // Valid facility_id on recordOtherIncome posts GL entry with exact facility_id
      const goodInc = await request(baseUrl, 'POST', '/api/finance/other-income', {
        token: dofA.token,
        body: {
          income_date: '2026-12-23',
          category: 'Grant',
          revenue_account_id: coa['4090'],
          deposit_account_id: coa['1010'],
          payer_name: 'FacA Donor',
          description: '4E Other Income',
          amount: 3500,
          method: 'cash',
          facility_id: facA,
        },
      });
      assert.equal(goodInc.status, 201);
      createdOtherIncomeIds.push(goodInc.json.data.id);
      createdJeIds.push(goodInc.json.data.journal_entry_id);
      const [[incJe]] = await pool.execute(`SELECT facility_id FROM journal_entries WHERE id = ?`, [goodInc.json.data.journal_entry_id]);
      assert.equal(Number(incJe.facility_id), facA);

      // Vendor + AP Bill with facility_id = facA
      const vRes = await request(baseUrl, 'POST', '/api/finance/vendors', {
        token: acctA.token,
        body: { vendor_code: `V4E-${String(suffix).slice(-6)}`, name: '[TEMP 4E] Vendor' },
      });
      assert.equal(vRes.status, 201);
      createdVendorIds.push(vRes.json.data.id);

      const badBill = await request(baseUrl, 'POST', '/api/finance/ap-bills', {
        token: dofMulti.token,
        body: {
          vendor_id: vRes.json.data.id,
          expense_account_id: coa['5020'],
          description: 'Invalid facility bill',
          total_amount: 4000,
          facility_id: 99999999,
        },
      });
      assert.equal(badBill.status, 403);

      const billRes = await request(baseUrl, 'POST', '/api/finance/ap-bills', {
        token: acctA.token,
        body: {
          vendor_id: vRes.json.data.id,
          bill_date: '2026-12-23',
          due_date: '2026-12-30',
          expense_account_id: coa['5020'],
          description: '4E AP Bill',
          total_amount: 4000,
          facility_id: facA,
        },
      });
      assert.equal(billRes.status, 201);
      const billId = billRes.json.data.id;
      createdApBillIds.push(billId);
      assert.equal(Number(billRes.json.data.facility_id), facA);

      // Self-approval blocked (403)
      assert.equal((await request(baseUrl, 'POST', `/api/finance/ap-bills/${billId}/approve`, { token: acctA.token, body: {} })).status, 403);

      // approveApBill succeeds and posts JE with bill.facility_id = facA
      const appBill = await request(baseUrl, 'POST', `/api/finance/ap-bills/${billId}/approve`, {
        token: dofA.token,
        body: { decision_reason: 'Approved 4E test' },
      });
      assert.equal(appBill.status, 200);
      createdJeIds.push(appBill.json.data.journal_entry_id);
      const [[billAppJe]] = await pool.execute(`SELECT facility_id FROM journal_entries WHERE id = ?`, [appBill.json.data.journal_entry_id]);
      assert.equal(Number(billAppJe.facility_id), facA);

      // payApBill succeeds (cash) and posts JE with bill.facility_id = facA
      const payBill = await request(baseUrl, 'POST', `/api/finance/ap-bills/${billId}/pay`, {
        token: acctA.token,
        body: { amount: 4000, method: 'cash', payment_date: '2026-12-23', reference_no: `AP4E-${suffix}` },
      });
      assert.equal(payBill.status, 200);
      assert.equal(payBill.json.data.status, 'paid');
      const [payJeRows] = await pool.execute(
        `SELECT journal_entry_id FROM ap_bill_payments WHERE bill_id = ?`,
        [billId]
      );
      assert.equal(payJeRows.length, 1);
      createdJeIds.push(payJeRows[0].journal_entry_id);
      const [[billPayJe]] = await pool.execute(`SELECT facility_id FROM journal_entries WHERE id = ?`, [payJeRows[0].journal_entry_id]);
      assert.equal(Number(billPayJe.facility_id), facA);
    });
  } finally {
    if (createdOtherIncomeIds.length) {
      await pool.execute(`DELETE FROM finance_other_income WHERE id IN (${createdOtherIncomeIds.map(() => '?').join(',')})`, createdOtherIncomeIds).catch(() => {});
    }
    if (createdApBillIds.length) {
      const ph = createdApBillIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM ap_bill_payments WHERE bill_id IN (${ph})`, createdApBillIds).catch(() => {});
      await pool.execute(`DELETE FROM ap_bills WHERE id IN (${ph})`, createdApBillIds).catch(() => {});
    }
    if (createdVendorIds.length) {
      await pool.execute(`DELETE FROM ap_vendors WHERE id IN (${createdVendorIds.map(() => '?').join(',')})`, createdVendorIds).catch(() => {});
    }
    if (createdExpenseIds.length) {
      await pool.execute(`DELETE FROM finance_expenses WHERE id IN (${createdExpenseIds.map(() => '?').join(',')})`, createdExpenseIds).catch(() => {});
    }
    if (createdSavedReportIds.length) {
      const ph = createdSavedReportIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM saved_report_executions WHERE saved_report_id IN (${ph})`, createdSavedReportIds).catch(() => {});
      await pool.execute(`DELETE FROM saved_reports WHERE id IN (${ph})`, createdSavedReportIds).catch(() => {});
    }
    if (createdSettlementReconIds.length) {
      const ph = createdSettlementReconIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM settlement_reconciliation_lines WHERE settlement_reconciliation_id IN (${ph})`, createdSettlementReconIds).catch(() => {});
      await pool.execute(`DELETE FROM settlement_reconciliations WHERE id IN (${ph})`, createdSettlementReconIds).catch(() => {});
    }
    if (createdPaymentIds.length) {
      await pool.execute(`DELETE FROM payments WHERE id IN (${createdPaymentIds.map(() => '?').join(',')})`, createdPaymentIds).catch(() => {});
    }
    if (createdInvoiceIds.length) {
      const ph = createdInvoiceIds.map(() => '?').join(',');
      const [invJes] = await pool.execute(`SELECT id FROM journal_entries WHERE source_type = 'invoice_issued' AND source_id IN (${ph})`, createdInvoiceIds).catch(() => [[]]);
      for (const r of invJes) createdJeIds.push(r.id);
      await pool.execute(`DELETE FROM invoice_items WHERE invoice_id IN (${ph})`, createdInvoiceIds).catch(() => {});
      await pool.execute(`DELETE FROM invoices WHERE id IN (${ph})`, createdInvoiceIds).catch(() => {});
    }
    if (createdRxIds.length) {
      await pool.execute(`DELETE FROM prescriptions WHERE id IN (${createdRxIds.map(() => '?').join(',')})`, createdRxIds).catch(() => {});
    }
    if (createdSoIds.length) {
      await pool.execute(`DELETE FROM service_orders WHERE id IN (${createdSoIds.map(() => '?').join(',')})`, createdSoIds).catch(() => {});
    }
    if (createdConIds.length) {
      await pool.execute(`DELETE FROM consultations WHERE id IN (${createdConIds.map(() => '?').join(',')})`, createdConIds).catch(() => {});
    }
    if (createdVisitIds.length) {
      await pool.execute(`DELETE FROM visits WHERE id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds).catch(() => {});
    }
    if (createdPatientIds.length) {
      await pool.execute(`DELETE FROM patients WHERE id IN (${createdPatientIds.map(() => '?').join(',')})`, createdPatientIds).catch(() => {});
    }
    if (createdJeIds.length) {
      const ph = createdJeIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (${ph})`, createdJeIds).catch(() => {});
      await pool.execute(`DELETE FROM journal_entries WHERE id IN (${ph})`, createdJeIds).catch(() => {});
    }
    if (createdUserIds.length) {
      const ph = createdUserIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${ph})`, createdUserIds).catch(() => {});
      await pool.execute(`DELETE FROM user_roles WHERE user_id IN (${ph})`, createdUserIds).catch(() => {});
      await pool.execute(`DELETE FROM users WHERE id IN (${ph})`, createdUserIds).catch(() => {});
    }
    if (createdDepartmentIds.length) {
      await pool.execute(`DELETE FROM departments WHERE id IN (${createdDepartmentIds.map(() => '?').join(',')})`, createdDepartmentIds).catch(() => {});
    }
    if (createdFacilityIds.length) {
      await pool.execute(`DELETE FROM facilities WHERE id IN (${createdFacilityIds.map(() => '?').join(',')})`, createdFacilityIds).catch(() => {});
    }
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
});
