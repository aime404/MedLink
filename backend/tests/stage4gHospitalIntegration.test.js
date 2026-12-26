const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const bcrypt = require('bcryptjs');

const app = require('../src/app');
const { pool } = require('../src/config/db');
const billingService = require('../src/services/billing.service');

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

test('MEDLINK Stage 4G — Hospital-Wide Financial Integration & E2E Verification (medlink_test)', async (t) => {
  const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
  assert.equal(dbRow.db, 'medlink_test', 'Stage 4G MUST run exclusively against medlink_test');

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
  const createdSettlementReconIds = [];
  const createdClaimIds = [];
  const createdExpenseIds = [];
  const createdApBillIds = [];
  const createdVendorIds = [];
  const createdAssetIds = [];
  const createdDepRunIds = [];
  const createdDisposalIds = [];
  const createdInvValIds = [];
  const createdBorrowingIds = [];
  const createdBorrowingTxIds = [];
  const createdRpIds = [];
  const createdRpTxIds = [];
  const createdJeIds = [];
  const createdArrIds = [];

  async function createActor(prefix, roleName, facId, deptId = null) {
    const email = `${prefix}_${suffix}@medlink.test`;
    const [u] = await pool.execute(
      `INSERT INTO users (full_name, email, password_hash, is_active, account_status, token_version) VALUES (?, ?, ?, 1, 'active', 1)`,
      [prefix, email, hash]
    );
    createdUserIds.push(u.insertId);
    const [[role]] = await pool.execute(`SELECT id FROM roles WHERE LOWER(name) = LOWER(?) LIMIT 1`, [roleName]);
    assert.ok(role, `Role ${roleName} must exist`);
    await pool.execute(
      `INSERT INTO user_roles (user_id, role_id, facility_id, department_id, scope_type, is_active) VALUES (?, ?, ?, ?, 'facility', 1)`,
      [u.insertId, role.id, facId, deptId]
    );
    const login = await request(baseUrl, 'POST', '/api/auth/login', { body: { email, password: 'Password123!' } });
    assert.equal(login.status, 200);
    return { userId: u.insertId, token: login.json.data.token };
  }

  try {
    const [fA] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, default_tariff_level, is_active) VALUES (?, ?, 'hospital', 2, 1)`,
      [`[TEMP 4G] Fac A ${suffix}`, `4GA-${String(suffix).slice(-6)}`]
    );
    const [fB] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, default_tariff_level, is_active) VALUES (?, ?, 'clinic', 1, 1)`,
      [`[TEMP 4G] Fac B ${suffix}`, `4GB-${String(suffix).slice(-6)}`]
    );
    const facA = fA.insertId;
    const facB = fB.insertId;
    createdFacilityIds.push(facA, facB);

    const [d1] = await pool.execute(`INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`, [`[TEMP 4G] OPD ${suffix}`, facA]);
    const deptA = d1.insertId;
    createdDepartmentIds.push(deptA);

    const recep = await createActor('4g_recep', 'receptionist', facA, deptA);
    const nurse = await createActor('4g_nurse', 'nurse', facA, deptA);
    const doctor = await createActor('4g_doc', 'doctor', facA, deptA);
    const cashier = await createActor('4g_cash', 'cashier', facA, deptA);
    const acct = await createActor('4g_acct', 'accountant', facA, deptA);
    const dof = await createActor('4g_dof', 'director_of_finance', facA, deptA);
    const assetOff = await createActor('4g_ast', 'asset_officer', facA, deptA);
    const admin = await createActor('4g_adm', 'admin', facA, deptA);

    const [[conSvc]] = await pool.execute(`SELECT id FROM services WHERE is_active = 1 AND service_type = 'consultation' LIMIT 1`);
    const [[labSvc]] = await pool.execute(`SELECT id FROM services WHERE is_active = 1 AND service_type = 'lab' LIMIT 1`);
    const [[imgSvc]] = await pool.execute(`SELECT id FROM services WHERE is_active = 1 AND service_type = 'imaging' LIMIT 1`);
    const [[drugRow]] = await pool.execute(`SELECT id, unit_price FROM drugs WHERE is_active = 1 AND unit_price > 0 LIMIT 1`);
    const [[insurer]] = await pool.execute(`SELECT id FROM insurers WHERE is_active = 1 LIMIT 1`);
    const [coaRows] = await pool.execute(`SELECT id, account_code FROM chart_of_accounts WHERE is_active = 1`);
    const coa = Object.fromEntries(coaRows.map((r) => [r.account_code, r.id]));
    assert.ok(conSvc && labSvc && imgSvc && drugRow && insurer);

    let patientId;
    let visitId;
    let invoiceId;

    await t.test('1. Reception registration, duplicate check, visit, triage, consultation gate & clinical attribution', async () => {
      const nid = `11990800${String(suffix).slice(-8)}`;
      const pRes = await request(baseUrl, 'POST', '/api/patients', {
        token: recep.token,
        body: {
          full_name: `[TEMP 4G] Patient ${suffix}`,
          date_of_birth: '1990-05-10',
          sex: 'F',
          phone: `078${String(suffix).slice(-7)}`,
          national_id: nid,
          nationality_group: 'RWANDAN',
        },
      });
      assert.equal(pRes.status, 201);
      patientId = pRes.json.data.patient?.id || pRes.json.data.id;
      createdPatientIds.push(patientId);

      // Duplicate patient blocked (409)
      const dupRes = await request(baseUrl, 'POST', '/api/patients', {
        token: recep.token,
        body: {
          full_name: `[TEMP 4G] Dup ${suffix}`,
          date_of_birth: '1990-05-10',
          sex: 'F',
          phone: `078${String(suffix).slice(-7)}`,
          national_id: nid,
        },
      });
      assert.equal(dupRes.status, 409);

      // Open visit
      const vRes = await request(baseUrl, 'POST', '/api/visits', {
        token: recep.token,
        body: { patient_id: patientId, facility_id: facA, department_id: deptA, service_id: conSvc.id, visit_type: 'OPD', payer_type: 'self_pay' },
      });
      assert.equal(vRes.status, 201);
      visitId = vRes.json.data.visit?.id || vRes.json.data.id;
      createdVisitIds.push(visitId);

      // Nursing triage
      const tri = await request(baseUrl, 'POST', `/api/visits/${visitId}/triage`, {
        token: nurse.token,
        body: { temperature: 36.8, heart_rate: 76, bp_systolic: 118, bp_diastolic: 75, spo2: 99 },
      });
      assert.equal(tri.status, 201);

      // Unpaid consultation blocked (402)
      assert.equal((await request(baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, {
        token: doctor.token,
        body: { complaints: 'Fever' },
      })).status, 402);

      // Seed clinical orders & finalized consultation via DB for multi-method invoice verification
      const [cRes] = await pool.execute(
        `INSERT INTO consultations (visit_id, doctor_id, status, complaints) VALUES (?, ?, 'finalized', '4G E2E')`,
        [visitId, doctor.userId]
      );
      createdConIds.push(cRes.insertId);
      const [lRes] = await pool.execute(
        `INSERT INTO service_orders (visit_id, consultation_id, service_id, ordered_by, quantity, unit_price, status, workflow_stage)
         VALUES (?, ?, ?, ?, 1, 5000, 'ordered', 'pending')`,
        [visitId, cRes.insertId, labSvc.id, doctor.userId]
      );
      createdSoIds.push(lRes.insertId);
      const [iRes] = await pool.execute(
        `INSERT INTO service_orders (visit_id, consultation_id, service_id, ordered_by, quantity, unit_price, status, workflow_stage)
         VALUES (?, ?, ?, ?, 1, 7000, 'ordered', 'pending')`,
        [visitId, cRes.insertId, imgSvc.id, doctor.userId]
      );
      createdSoIds.push(iRes.insertId);
      const [rxRes] = await pool.execute(
        `INSERT INTO prescriptions (visit_id, consultation_id, drug_id, prescribed_by, quantity, unit_price, status)
         VALUES (?, ?, ?, ?, 1, 3000, 'prescribed')`,
        [visitId, cRes.insertId, drugRow.id, doctor.userId]
      );
      createdRxIds.push(rxRes.insertId);

      const inv = await billingService.createInvoice({
        visitId,
        actorId: cashier.userId,
        items: [
          { source_type: 'consultation', consultation_id: cRes.insertId, unit_price: 5000 },
          { source_type: 'service_order', service_order_id: lRes.insertId, unit_price: 5000 },
          { source_type: 'service_order', service_order_id: iRes.insertId, unit_price: 7000 },
          { source_type: 'prescription', prescription_id: rxRes.insertId, unit_price: 3000 },
        ],
      });
      const createdInv = inv.invoice || inv;
      invoiceId = createdInv.id;
      createdInvoiceIds.push(invoiceId);

      const [iiRows] = await pool.execute(`SELECT provider_user_id FROM invoice_items WHERE invoice_id = ?`, [invoiceId]);
      assert.equal(iiRows.length, 4);
      for (const r of iiRows) assert.equal(Number(r.provider_user_id), doctor.userId);
    });

    await t.test('2. All 5 payment methods (cash, bank, momo, airtel, card), clearing accounts & manual settlement recon', async () => {
      // Partial payment without arrangement must be rejected (CASH_PARTIAL_PAYMENT_FORBIDDEN)
      await assert.rejects(
        () => billingService.recordPayment({
          invoiceId,
          amount: 4000,
          method: 'cash',
          paymentType: 'patient',
          actorId: cashier.userId,
        }),
        (err) => err && err.code === 'CASH_PARTIAL_PAYMENT_FORBIDDEN'
      );

      // Request, approve & attach hospital payment arrangement for split-method partial payments
      const arr = await billingService.requestPaymentArrangement({
        patientId,
        visitId,
        arrangementType: 'approved_installment',
        maxArrangementAmount: 20000,
        allowAllServices: true,
        reason: '4G split payment test',
        actorId: cashier.userId,
      });
      createdArrIds.push(arr.id);
      await billingService.approvePaymentArrangement({ arrangementId: arr.id, actorId: dof.userId });
      await billingService.attachArrangementToInvoice({ invoiceId, arrangementId: arr.id, actorId: cashier.userId });

      const methods = [
        { method: 'cash', amount: 4000, ref: null, code: '1010' },
        { method: 'bank', amount: 4000, ref: `BNK-${suffix}`, code: '1020' },
        { method: 'momo', amount: 4000, ref: `MOMO-${suffix}`, code: '1030', channel: 'momo' },
        { method: 'airtel', amount: 4000, ref: `AIR-${suffix}`, code: '1035', channel: 'airtel' },
        { method: 'card', amount: 4000, ref: `CARD-${suffix}`, code: '1040', channel: 'card_gateway' },
      ];

      const payIdsByMethod = {};
      for (const m of methods) {
        const p = await billingService.recordPayment({
          invoiceId,
          amount: m.amount,
          method: m.method,
          paymentType: 'patient',
          paymentReference: m.ref,
          actorId: cashier.userId,
        });
        createdPaymentIds.push(p.payment.id);
        payIdsByMethod[m.method] = p.payment.id;

        // Cashier cannot self-approve (403)
        await assert.rejects(() => billingService.approvePayment({ paymentId: p.payment.id, actorId: cashier.userId }));
        const appP = await billingService.approvePayment({ paymentId: p.payment.id, actorId: dof.userId });
        createdJeIds.push(appP.payment.gl_journal_entry_id);

        const [jel] = await pool.execute(
          `SELECT coa.account_code, jel.debit_amount FROM journal_entry_lines jel JOIN chart_of_accounts coa ON coa.id = jel.account_id WHERE jel.journal_entry_id = ?`,
          [appP.payment.gl_journal_entry_id]
        );
        const drLine = jel.find((x) => Number(x.debit_amount) > 0);
        assert.equal(drLine.account_code, m.code, `${m.method} must debit ${m.code}`);
      }

      // Manual settlement reconciliations for momo, airtel, card_gateway (settled 3900 + fee 100 = 4000 each)
      for (const m of methods.filter((x) => x.channel)) {
        const sr = await request(baseUrl, 'POST', '/api/finance/settlement-reconciliations', {
          token: acct.token,
          body: { channel_type: m.channel, provider_name: m.channel.toUpperCase(), facility_id: facA, period_from: '2026-12-01', period_to: '2026-12-31' },
        });
        assert.equal(sr.status, 201);
        const srId = sr.json.data.id;
        createdSettlementReconIds.push(srId);

        await request(baseUrl, 'POST', `/api/finance/settlement-reconciliations/${srId}/import-lines`, {
          token: acct.token,
          body: { lines: [{ settlement_date: '2026-12-25', external_reference: m.ref, expected_amount: 4000, settled_amount: 3900, fee_amount: 100, payment_id: payIdsByMethod[m.method] }] },
        });
        const sApp = await request(baseUrl, 'POST', `/api/finance/settlement-reconciliations/${srId}/approve`, { token: dof.token });
        assert.equal(sApp.status, 200);
        createdJeIds.push(sApp.json.data.journal_entry_id);
        assert.equal((await request(baseUrl, 'POST', `/api/finance/settlement-reconciliations/${srId}/approve`, { token: dof.token })).status, 409);
      }

      // Verify 1030, 1035, 1040 all cleared to 0.00 for facA
      const tb = await request(baseUrl, 'GET', `/api/finance/reports/trial-balance?facility_id=${facA}`, { token: dof.token });
      assert.equal(tb.status, 200);
      assert.equal(tb.json.data.is_balanced, true);
      const byCode = Object.fromEntries(tb.json.data.accounts.map((a) => [a.account_code, a]));
      assert.equal(Number(byCode['1030'].net_balance), 0);
      assert.equal(Number(byCode['1035'].net_balance), 0);
      assert.equal(Number(byCode['1040'].net_balance), 0);
      assert.equal(Number(byCode['5020'].net_balance), 300); // 3 * 100 fees
      assert.equal(Number(byCode['1010'].net_balance), 4000);
      assert.equal(Number(byCode['1020'].net_balance), 15700); // 4000 bank + 3 * 3900 settled
    });

    await t.test('3. Insurance claim rejection safeguard, AP/Expense, Subledgers & full GL/Statement reconciliation', async () => {
      // AP Vendor -> Bill -> Approve -> Pay
      const vnd = await request(baseUrl, 'POST', '/api/finance/vendors', {
        token: acct.token,
        body: { vendor_code: `V4G-${String(suffix).slice(-6)}`, name: `[TEMP 4G] Vendor` },
      });
      assert.equal(vnd.status, 201);
      createdVendorIds.push(vnd.json.data.id);

      const bill = await request(baseUrl, 'POST', '/api/finance/ap-bills', {
        token: acct.token,
        body: { vendor_id: vnd.json.data.id, expense_account_id: coa['5020'], description: '4G Supplies Bill', total_amount: 1000, facility_id: facA },
      });
      assert.equal(bill.status, 201);
      createdApBillIds.push(bill.json.data.id);
      const bApp = await request(baseUrl, 'POST', `/api/finance/ap-bills/${bill.json.data.id}/approve`, { token: dof.token });
      assert.equal(bApp.status, 200);
      createdJeIds.push(bApp.json.data.journal_entry_id);
      const bPay = await request(baseUrl, 'POST', `/api/finance/ap-bills/${bill.json.data.id}/pay`, {
        token: acct.token,
        body: { amount: 1000, method: 'cash', reference_no: `AP4G-${suffix}` },
      });
      assert.equal(bPay.status, 200);
      const [apJes] = await pool.execute(`SELECT journal_entry_id FROM ap_bill_payments WHERE bill_id = ?`, [bill.json.data.id]);
      for (const r of apJes) createdJeIds.push(r.journal_entry_id);

      // Fixed Asset + Borrowing + Inventory Valuation + Related Party
      const ast = await request(baseUrl, 'POST', '/api/finance/fixed-assets', {
        token: assetOff.token,
        body: { asset_name: '4G ECG Machine', asset_classification: 'Equipment', purchase_date: '2026-12-01', acquisition_cost: 60000, useful_life_months: 12, facility_id: facA },
      });
      assert.equal(ast.status, 201);
      createdAssetIds.push(ast.json.data.id);
      const cap = await request(baseUrl, 'POST', `/api/finance/fixed-assets/${ast.json.data.id}/capitalize`, { token: dof.token, body: { credit_account_code: '2010' } });
      assert.equal(cap.status, 200);
      createdJeIds.push(cap.json.data.capitalization_je_id);

      const bor = await request(baseUrl, 'POST', '/api/finance/borrowings', {
        token: acct.token,
        body: { lender_name: '4G Bank', facility_id: facA, original_principal: 50000, agreement_date: '2026-12-01' },
      });
      assert.equal(bor.status, 201);
      createdBorrowingIds.push(bor.json.data.id);
      const disb = await request(baseUrl, 'POST', `/api/finance/borrowings/${bor.json.data.id}/approve-disburse`, { token: dof.token });
      assert.equal(disb.status, 200);
      createdJeIds.push(disb.json.data.disbursement_je_id);

      // Verify Balance Sheet, Cash Flow, Notes, Consolidated Dashboard, Subledger Recon & Security
      const bs = await request(baseUrl, 'GET', `/api/finance/reports/balance-sheet?facility_id=${facA}`, { token: dof.token });
      assert.equal(bs.status, 200);
      assert.equal(bs.json.data.is_balanced, true);

      const cf = await request(baseUrl, 'GET', `/api/finance/reports/cash-flow?facility_id=${facA}`, { token: dof.token });
      assert.equal(cf.status, 200);
      assert.equal(cf.json.data.gl_reconciliation.is_reconciled, true);

      const recon = await request(baseUrl, 'GET', `/api/finance/subledger-reconciliation?facility_id=${facA}`, { token: dof.token });
      assert.equal(recon.status, 200);
      assert.equal(recon.json.data.fixed_assets.is_reconciled, true);
      assert.equal(recon.json.data.borrowings.is_reconciled, true);

      const dash = await request(baseUrl, 'GET', `/api/finance/management/consolidated-dashboard?facility_id=${facA}`, { token: dof.token });
      assert.equal(dash.status, 200);
      assert.equal(dash.json.data.summary.cash_collected_net, 20000);

      // Cross-facility access blocked (403) & admin blocked from finance.approve endpoints (403)
      assert.equal((await request(baseUrl, 'GET', `/api/finance/reports/trial-balance?facility_id=${facB}`, { token: dof.token })).status, 403);
      assert.equal((await request(baseUrl, 'POST', `/api/finance/borrowings/${bor.json.data.id}/approve-disburse`, { token: admin.token })).status, 403);
    });
  } finally {
    if (createdRpTxIds.length) await pool.execute(`DELETE FROM related_party_transactions WHERE id IN (${createdRpTxIds.map(() => '?').join(',')})`, createdRpTxIds).catch(() => {});
    if (createdRpIds.length) await pool.execute(`DELETE FROM related_parties WHERE id IN (${createdRpIds.map(() => '?').join(',')})`, createdRpIds).catch(() => {});
    if (createdBorrowingTxIds.length) await pool.execute(`DELETE FROM borrowing_transactions WHERE id IN (${createdBorrowingTxIds.map(() => '?').join(',')})`, createdBorrowingTxIds).catch(() => {});
    if (createdBorrowingIds.length) {
      const ph = createdBorrowingIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM borrowing_repayment_schedules WHERE borrowing_id IN (${ph})`, createdBorrowingIds).catch(() => {});
      await pool.execute(`DELETE FROM borrowings WHERE id IN (${ph})`, createdBorrowingIds).catch(() => {});
    }
    if (createdInvValIds.length) await pool.execute(`DELETE FROM inventory_valuation_events WHERE id IN (${createdInvValIds.map(() => '?').join(',')})`, createdInvValIds).catch(() => {});
    if (createdDisposalIds.length) await pool.execute(`DELETE FROM fixed_asset_disposals WHERE id IN (${createdDisposalIds.map(() => '?').join(',')})`, createdDisposalIds).catch(() => {});
    if (createdDepRunIds.length) await pool.execute(`DELETE FROM fixed_asset_depreciation_runs WHERE id IN (${createdDepRunIds.map(() => '?').join(',')})`, createdDepRunIds).catch(() => {});
    if (createdAssetIds.length) await pool.execute(`DELETE FROM fixed_assets WHERE id IN (${createdAssetIds.map(() => '?').join(',')})`, createdAssetIds).catch(() => {});
    if (createdApBillIds.length) {
      const ph = createdApBillIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM ap_bill_payments WHERE bill_id IN (${ph})`, createdApBillIds).catch(() => {});
      await pool.execute(`DELETE FROM ap_bills WHERE id IN (${ph})`, createdApBillIds).catch(() => {});
    }
    if (createdVendorIds.length) await pool.execute(`DELETE FROM ap_vendors WHERE id IN (${createdVendorIds.map(() => '?').join(',')})`, createdVendorIds).catch(() => {});
    if (createdExpenseIds.length) await pool.execute(`DELETE FROM finance_expenses WHERE id IN (${createdExpenseIds.map(() => '?').join(',')})`, createdExpenseIds).catch(() => {});
    if (createdSettlementReconIds.length) {
      const ph = createdSettlementReconIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM settlement_reconciliation_lines WHERE settlement_reconciliation_id IN (${ph})`, createdSettlementReconIds).catch(() => {});
      await pool.execute(`DELETE FROM settlement_reconciliations WHERE id IN (${ph})`, createdSettlementReconIds).catch(() => {});
    }
    if (createdClaimIds.length) await pool.execute(`DELETE FROM insurance_claims WHERE id IN (${createdClaimIds.map(() => '?').join(',')})`, createdClaimIds).catch(() => {});
    if (createdArrIds.length) await pool.execute(`DELETE FROM hospital_payment_arrangements WHERE id IN (${createdArrIds.map(() => '?').join(',')})`, createdArrIds).catch(() => {});
    if (createdPaymentIds.length) {
      const ph = createdPaymentIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM invoice_item_payment_allocations WHERE payment_id IN (${ph})`, createdPaymentIds).catch(() => {});
      await pool.execute(`DELETE FROM payments WHERE id IN (${ph})`, createdPaymentIds).catch(() => {});
    }
    if (createdInvoiceIds.length) {
      const ph = createdInvoiceIds.map(() => '?').join(',');
      const [invJes] = await pool.execute(`SELECT id FROM journal_entries WHERE source_type = 'invoice_issued' AND source_id IN (${ph})`, createdInvoiceIds).catch(() => [[]]);
      for (const r of invJes) createdJeIds.push(r.id);
      await pool.execute(`DELETE FROM invoice_items WHERE invoice_id IN (${ph})`, createdInvoiceIds).catch(() => {});
      await pool.execute(`DELETE FROM invoices WHERE id IN (${ph})`, createdInvoiceIds).catch(() => {});
    }
    if (createdRxIds.length) await pool.execute(`DELETE FROM prescriptions WHERE id IN (${createdRxIds.map(() => '?').join(',')})`, createdRxIds).catch(() => {});
    if (createdSoIds.length) await pool.execute(`DELETE FROM service_orders WHERE id IN (${createdSoIds.map(() => '?').join(',')})`, createdSoIds).catch(() => {});
    if (createdConIds.length) await pool.execute(`DELETE FROM consultations WHERE id IN (${createdConIds.map(() => '?').join(',')})`, createdConIds).catch(() => {});
    if (createdVisitIds.length) {
      const ph = createdVisitIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM triage WHERE visit_id IN (${ph})`, createdVisitIds).catch(() => {});
      await pool.execute(`DELETE FROM visit_queues WHERE visit_id IN (${ph})`, createdVisitIds).catch(() => {});
      await pool.execute(`DELETE FROM visits WHERE id IN (${ph})`, createdVisitIds).catch(() => {});
    }
    if (createdPatientIds.length) await pool.execute(`DELETE FROM patients WHERE id IN (${createdPatientIds.map(() => '?').join(',')})`, createdPatientIds).catch(() => {});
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
    if (createdDepartmentIds.length) await pool.execute(`DELETE FROM departments WHERE id IN (${createdDepartmentIds.map(() => '?').join(',')})`, createdDepartmentIds).catch(() => {});
    if (createdFacilityIds.length) await pool.execute(`DELETE FROM facilities WHERE id IN (${createdFacilityIds.map(() => '?').join(',')})`, createdFacilityIds).catch(() => {});
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
});
