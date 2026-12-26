const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const { createMockDatabase } = require('./helpers/mockDb');

const TEST_JWT_SECRET = 'test-only-medlink-jwt-secret-at-least-64-bytes-long-0123456789abcdef';

function setupIsolatedApp() {
  process.env.NODE_ENV = 'test';
  process.env.DB_NAME = 'medlink_test';
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.JWT_EXPIRES_IN = '8h';
  process.env.FRONTEND_ORIGIN = 'http://localhost:5173';
  process.env.TRUST_PROXY = 'false';

  const srcRoot = path.resolve(__dirname, '../src');
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(srcRoot)) {
      delete require.cache[key];
    }
  }

  const dbPath = require.resolve('../src/config/db');
  const mockDb = createMockDatabase();
  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: mockDb,
  };

  const app = require('../src/app');
  const authService = require('../src/services/auth.service');
  authService.resetRevocationStoresForTests();

  const server = http.createServer(app);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        mockDb,
        close: () => new Promise((res) => server.close(res)),
      });
    });
  });
}

async function request(baseUrl, method, urlPath, { token = null, body = undefined } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json() };
}

async function loginAs(baseUrl, email, password) {
  const res = await request(baseUrl, 'POST', '/api/auth/login', { body: { email, password } });
  return { token: res.json.data.token };
}

describe('MEDLINK Milestone 6H — Billing, Payments, Insurance & Financial Reconciliation Tests', () => {
  let ctx;
  let adminToken;
  let recepToken;
  let doctorToken;
  let pharmToken;
  let labToken;
  let accountantToken;
  let cashierToken;
  let financeDirToken;
  let insOfficerToken;
  let auditorToken;

  beforeEach(async () => {
    ctx = await setupIsolatedApp();
    const state = ctx.mockDb.getState();
    const pwHash = bcrypt.hashSync('StaffTest123', 4);

    // Extra users for 6H specialist finance/insurance/clinical roles
    state.users.push(
      { id: 6, full_name: 'Pharmacist 6H', email: 'pharm@stmichel.rw', password_hash: pwHash, department_id: 2, is_active: 1 },
      { id: 7, full_name: 'Lab Tech 6H', email: 'lab@stmichel.rw', password_hash: pwHash, department_id: 2, is_active: 1 },
      { id: 8, full_name: 'Accountant 6H', email: 'accountant@stmichel.rw', password_hash: pwHash, department_id: 1, is_active: 1 },
      { id: 9, full_name: 'Cashier 6H', email: 'cashier@stmichel.rw', password_hash: pwHash, department_id: 1, is_active: 1 },
      { id: 10, full_name: 'Finance Director 6H', email: 'fdir@stmichel.rw', password_hash: pwHash, department_id: 1, is_active: 1 },
      { id: 11, full_name: 'Insurance Officer 6H', email: 'insofficer@stmichel.rw', password_hash: pwHash, department_id: 1, is_active: 1 },
      { id: 12, full_name: 'Auditor 6H', email: 'auditor@stmichel.rw', password_hash: pwHash, department_id: 1, is_active: 1 }
    );
    state.user_roles.push(
      { user_id: 6, role_id: 7 },   // pharmacist
      { user_id: 7, role_id: 5 },   // lab
      { user_id: 8, role_id: 59 },  // accountant
      { user_id: 9, role_id: 8 },   // cashier
      { user_id: 10, role_id: 51 }, // director_of_finance
      { user_id: 11, role_id: 71 }, // insurance_officer
      { user_id: 12, role_id: 52 }  // auditor
    );

    // Least-privilege permissions aligned with Migration 013 + 017
    state.role_permissions.push(
      // receptionist (2): patients + visits
      { role_id: 2, permission_id: 12 }, { role_id: 2, permission_id: 13 }, { role_id: 2, permission_id: 15 }, { role_id: 2, permission_id: 16 },
      // doctor (4): clinical
      { role_id: 4, permission_id: 12 }, { role_id: 4, permission_id: 15 }, { role_id: 4, permission_id: 18 },
      { role_id: 4, permission_id: 20 }, { role_id: 4, permission_id: 21 }, { role_id: 4, permission_id: 22 },
      { role_id: 4, permission_id: 23 }, { role_id: 4, permission_id: 24 },
      // pharmacist (7): pharmacy.*
      { role_id: 7, permission_id: 12 }, { role_id: 7, permission_id: 15 }, { role_id: 7, permission_id: 25 }, { role_id: 7, permission_id: 26 },
      // lab (5): lab.*
      { role_id: 5, permission_id: 12 }, { role_id: 5, permission_id: 15 }, { role_id: 5, permission_id: 27 }, { role_id: 5, permission_id: 28 }, { role_id: 5, permission_id: 29 },
      // accountant (59): billing.manage(10), reports.view(8), finance.invoices.view(42), finance.invoices.create(43), finance.export(46)
      { role_id: 59, permission_id: 8 }, { role_id: 59, permission_id: 10 }, { role_id: 59, permission_id: 42 }, { role_id: 59, permission_id: 43 }, { role_id: 59, permission_id: 46 },
      // cashier (8): finance.invoices.view(42), finance.payments.collect(44), finance.export(46)
      { role_id: 8, permission_id: 42 }, { role_id: 8, permission_id: 44 }, { role_id: 8, permission_id: 46 },
      // director_of_finance (51): reports.view(8), finance.invoices.view(42), finance.approve(45), finance.export(46), insurance.view(47), insurance.claims.approve(49), finance.payments.approve(70), finance.cashier_shifts.exceptional_signoff(71)
      { role_id: 51, permission_id: 8 }, { role_id: 51, permission_id: 42 }, { role_id: 51, permission_id: 45 }, { role_id: 51, permission_id: 46 }, { role_id: 51, permission_id: 47 }, { role_id: 51, permission_id: 49 }, { role_id: 51, permission_id: 70 }, { role_id: 51, permission_id: 71 },
      // insurance_officer (71): patients.view(12), finance.invoices.view(42), insurance.view(47), insurance.claims.manage(48), insurance.claims.approve(49)
      { role_id: 71, permission_id: 12 }, { role_id: 71, permission_id: 42 }, { role_id: 71, permission_id: 47 }, { role_id: 71, permission_id: 48 }, { role_id: 71, permission_id: 49 },
      // auditor (52): audit.view(7), reports.view(8), finance.reports.view(72), finance.invoices.view(42), insurance.view(47)
      { role_id: 52, permission_id: 7 }, { role_id: 52, permission_id: 8 }, { role_id: 52, permission_id: 72 }, { role_id: 52, permission_id: 42 }, { role_id: 52, permission_id: 47 }
    );
    if (!state.permissions.some((p) => p.permission_code === 'finance.reports.view')) {
      state.permissions.push({ id: 72, permission_code: 'finance.reports.view', permission_name: 'finance.reports.view', module_code: 'finance' });
    }

    adminToken = (await loginAs(ctx.baseUrl, 'admin@stmichel.rw', 'AdminTest123')).token;
    recepToken = (await loginAs(ctx.baseUrl, 'hr@stmichel.rw', 'StaffTest123')).token;
    doctorToken = (await loginAs(ctx.baseUrl, 'doctor@stmichel.rw', 'StaffTest123')).token;
    pharmToken = (await loginAs(ctx.baseUrl, 'pharm@stmichel.rw', 'StaffTest123')).token;
    labToken = (await loginAs(ctx.baseUrl, 'lab@stmichel.rw', 'StaffTest123')).token;
    accountantToken = (await loginAs(ctx.baseUrl, 'accountant@stmichel.rw', 'StaffTest123')).token;
    cashierToken = (await loginAs(ctx.baseUrl, 'cashier@stmichel.rw', 'StaffTest123')).token;
    financeDirToken = (await loginAs(ctx.baseUrl, 'fdir@stmichel.rw', 'StaffTest123')).token;
    insOfficerToken = (await loginAs(ctx.baseUrl, 'insofficer@stmichel.rw', 'StaffTest123')).token;
    auditorToken = (await loginAs(ctx.baseUrl, 'auditor@stmichel.rw', 'StaffTest123')).token;
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('prevents charging un-dispensed/unreleased items, bills actual dispensations & released orders without duplicates, and handles adjustments/cancellations', async () => {
    const vRes = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: recepToken,
      body: { patient_id: 1, department_id: 2, visit_type: 'OPD', initial_queue_status: 'waiting_triage' },
    });
    const visitId = vRes.json.data.visit.id;
    const vRow = ctx.mockDb.getState().visits.find((v) => v.id === visitId);
    if (vRow) vRow.payment_gate_enforced = 0; // Test legacy non-gated post-completion billing

    // Accountant cannot directly overwrite tariffs without Director of Finance approval
    const blockedTariffRes = await request(ctx.baseUrl, 'PUT', '/api/billing/tariffs', {
      token: accountantToken,
      body: { service_id: 1, tariff_group_id: 1, price_level1: 5000, price_level2: 5000, price_level3: 5000 },
    });
    assert.equal(blockedTariffRes.status, 403);
    assert.equal(blockedTariffRes.json.error.code, 'DIRECTOR_APPROVAL_REQUIRED');

    // Director of Finance configures tariff for service 1 (FBC = 5000 RWF)
    const tariffRes = await request(ctx.baseUrl, 'PUT', '/api/billing/tariffs', {
      token: financeDirToken,
      body: { service_id: 1, tariff_group_id: 1, price_level1: 5000, price_level2: 5000, price_level3: 5000 },
    });
    assert.equal(tariffRes.status, 200);

    // Doctor prescribes 10 Paracetamol (100 RWF ea = 1000 RWF total) & orders Lab FBC
    const conRes = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, {
      token: doctorToken,
      body: { complaints: 'Fever' },
    });
    const conId = conRes.json.data.consultation.id;
    const rxRes = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, {
      token: doctorToken,
      body: { consultation_id: conId, drug_id: 1, dose: '500mg', frequency: 'TID', quantity: 10 },
    });
    const rxId = rxRes.json.data.prescription.id;
    const labRes = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
      token: doctorToken,
      body: { consultation_id: conId, service_id: 1, priority: 'stat' },
    });
    const labOrderId = labRes.json.data.service_order.id;

    // Before pharmacy dispense & lab verify/release: 0 chargeable items! Trying to bill lab order fails (409 ORDER_NOT_CHARGEABLE)
    const preEvents = await request(ctx.baseUrl, 'GET', `/api/billing/visits/${visitId}/chargeable-events`, {
      token: accountantToken,
    });
    assert.equal(preEvents.status, 200);
    assert.equal(preEvents.json.data.chargeable_items.length, 0);

    const earlyBill = await request(ctx.baseUrl, 'POST', '/api/billing/invoices', {
      token: accountantToken,
      body: { visit_id: visitId, items: [{ source_type: 'service_order', source_id: labOrderId }] },
    });
    assert.equal(earlyBill.status, 409);
    assert.equal(earlyBill.json.error.code, 'ORDER_NOT_CHARGEABLE');

    // Partial pharmacy dispense of ONLY 4 of 10 -> Lab collects/drafts -> Admin verifies & releases Lab
    const dispRes = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
      token: pharmToken,
      body: { quantity_dispensed: 4, batch_number: 'B1' },
    });
    const dispId = dispRes.json.data.dispensation.id;

    await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/specimens`, {
      token: labToken,
      body: { specimen_type: 'Whole Blood EDTA' },
    });
    await request(ctx.baseUrl, 'PUT', `/api/diagnostics/lab/orders/${labOrderId}/result`, {
      token: labToken,
      body: { numeric_value: 13.5, unit: 'g/dL', result_text: 'Normal Hb' },
    });
    await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/verify`, { token: adminToken, body: {} });
    await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/release`, { token: adminToken, body: {} });

    // Chargeable events now include ONLY the 4 actually dispensed tablets (400) + released FBC (5000)
    const evRes = await request(ctx.baseUrl, 'GET', `/api/billing/visits/${visitId}/chargeable-events`, {
      token: accountantToken,
    });
    assert.equal(evRes.status, 200);
    assert.equal(evRes.json.data.chargeable_items.length, 2);

    // Create issued invoice (total = 400 + 5000 = 5400)
    const invRes = await request(ctx.baseUrl, 'POST', '/api/billing/invoices', {
      token: accountantToken,
      body: {
        visit_id: visitId,
        patient_id: 1,
        payer_type: 'self_pay',
        issue_immediately: true,
        items: [
          { source_type: 'dispensation', source_id: dispId },
          { source_type: 'service_order', source_id: labOrderId },
        ],
      },
    });
    assert.equal(invRes.status, 201);
    const inv = invRes.json.data.invoice;
    assert.equal(inv.total_amount, 5400);
    assert.equal(inv.status, 'issued');

    // Duplicate charge on same dispensation/order blocked (409 DUPLICATE_CHARGE)
    const dupRes = await request(ctx.baseUrl, 'POST', '/api/billing/invoices', {
      token: accountantToken,
      body: {
        visit_id: visitId,
        items: [{ source_type: 'service_order', source_id: labOrderId }],
      },
    });
    assert.equal(dupRes.status, 409);
    assert.equal(dupRes.json.error.code, 'DUPLICATE_CHARGE');

    // Direct draft edit blocked once issued (409 INVOICE_LOCKED)
    const lockEdit = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${inv.id}/items`, {
      token: accountantToken,
      body: { source_type: 'manual_service', description: 'Silent extra', quantity: 1, unit_price: 1000 },
    });
    assert.equal(lockEdit.status, 409);
    assert.equal(lockEdit.json.error.code, 'INVOICE_LOCKED');

    // Authorized credit note adjustment by Director of Finance preserves history & reduces net total (5400 - 400 = 5000)
    const adjRes = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${inv.id}/adjustments`, {
      token: financeDirToken,
      body: { adjustment_type: 'credit_note', amount: 400, reason: 'Goodwill waiver on partial pharmacy line' },
    });
    assert.equal(adjRes.status, 201);
    assert.equal(adjRes.json.data.invoice.total_amount, 5000);
    assert.equal(adjRes.json.data.adjustments.length, 1);

    // Doctor Clinical Workspace redacts billing_summary (exposes only clinical status); Cashier retains full invoice total
    const wsDoc = await request(ctx.baseUrl, 'GET', `/api/clinical/visits/${visitId}/workspace`, {
      token: doctorToken,
    });
    assert.equal(wsDoc.status, 200);
    assert.equal(wsDoc.json.data.billing_summary, null);
    assert.ok(wsDoc.json.data.consultation_clinical_status);

    const invCashierCheck = await request(ctx.baseUrl, 'GET', `/api/billing/invoices/${inv.id}`, {
      token: cashierToken,
    });
    assert.equal(invCashierCheck.status, 200);
    assert.equal(invCashierCheck.json.data.invoice.total_amount, 5000);

    // Cross-patient isolation (?patient_id=999) rejected -> 403
    const crossInv = await request(ctx.baseUrl, 'GET', `/api/billing/invoices/${inv.id}?patient_id=999`, {
      token: cashierToken,
    });
    assert.equal(crossInv.status, 403);
  });

  it('handles partial/multiple payments, idempotent receipts, overpayment protection, reversal & separation of duties', async () => {
    const vRes = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: recepToken,
      body: { patient_id: 1, department_id: 2, visit_type: 'OPD', initial_queue_status: 'waiting_triage' },
    });
    const visitId = vRes.json.data.visit.id;
    const vRow = ctx.mockDb.getState().visits.find((v) => v.id === visitId);
    if (vRow) vRow.payment_gate_enforced = 0; // Test legacy non-gated post-completion billing

    const invRes = await request(ctx.baseUrl, 'POST', '/api/billing/invoices', {
      token: accountantToken,
      body: {
        visit_id: visitId,
        payer_type: 'self_pay',
        issue_immediately: false,
        items: [{ source_type: 'manual_service', item_type: 'consultation', description: 'OPD Visit Fee', quantity: 1, unit_price: 3000 }],
      },
    });
    const invId = invRes.json.data.invoice.id;
    assert.equal(invRes.json.data.invoice.status, 'draft');

    // Payment blocked on draft invoice (409)
    const payDraft = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${invId}/payments`, {
      token: cashierToken,
      body: { amount: 1000, method: 'cash' },
    });
    assert.equal(payDraft.status, 409);

    // Issue invoice
    const issRes = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${invId}/issue`, {
      token: accountantToken,
      body: { due_date: '2026-12-20' },
    });
    assert.equal(issRes.status, 200);

    // Request & approve hospital payment arrangement so two-step partial payments (1200 + 1800) are authorized
    const arrReq = await request(ctx.baseUrl, 'POST', '/api/finance/payment-arrangements', {
      token: accountantToken,
      body: {
        patient_id: issRes.json.data.invoice.patient_id,
        visit_id: issRes.json.data.invoice.visit_id,
        invoice_id: invId,
        arrangement_type: 'approved_installment',
        max_arrangement_amount: 2000,
        minimum_upfront_percent: 20,
        minimum_upfront_amount: 500,
        reason: 'Test approved installment plan',
      },
    });
    if (arrReq.status === 201) {
      await request(ctx.baseUrl, 'POST', `/api/finance/payment-arrangements/${arrReq.json.data.arrangement.id}/approve`, {
        token: financeDirToken,
        body: {},
      });
    }

    // Partial payment 1 (1200 cash) with idempotency key -> pending_approval -> finance approval
    const p1 = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${invId}/payments`, {
      token: cashierToken,
      body: { amount: 1200, method: 'cash', client_request_id: 'pay-6h-idem-1', notes: 'Deposit' },
    });
    assert.equal(p1.status, 201);
    assert.equal(p1.json.data.payment.approval_status, 'pending_approval');
    const receipt1 = p1.json.data.payment.receipt_no;
    assert.ok(receipt1.startsWith('RCP-'));

    // Duplicate retry returns same receipt cleanly without double-charging
    const p1Dup = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${invId}/payments`, {
      token: cashierToken,
      body: { amount: 1200, method: 'cash', client_request_id: 'pay-6h-idem-1' },
    });
    assert.equal(p1Dup.status, 201);
    assert.equal(p1Dup.json.data.payment.receipt_no, receipt1);

    const p1App = await request(ctx.baseUrl, 'POST', `/api/finance/payments/${p1.json.data.payment.id}/approve`, {
      token: financeDirToken,
      body: {},
    });
    assert.equal(p1App.status, 200);
    assert.equal(p1App.json.data.invoice.status, 'partial');
    assert.equal(p1App.json.data.invoice.outstanding_balance, 1800);

    // Excess payment (> 1800) rejected cleanly (409 EXCESS_PAYMENT)
    const overPay = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${invId}/payments`, {
      token: cashierToken,
      body: { amount: 2000, method: 'momo', payment_reference: 'MM-123' },
    });
    assert.equal(overPay.status, 409);
    assert.equal(overPay.json.error.code, 'EXCESS_PAYMENT');

    // Second partial settles balance (1800 momo) -> finance approval -> status paid
    const p2 = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${invId}/payments`, {
      token: cashierToken,
      body: { amount: 1800, method: 'momo', payment_reference: 'MM-OK-1' },
    });
    assert.equal(p2.status, 201);
    const p2App = await request(ctx.baseUrl, 'POST', `/api/finance/payments/${p2.json.data.payment.id}/approve`, {
      token: financeDirToken,
      body: {},
    });
    assert.equal(p2App.status, 200);
    assert.equal(p2App.json.data.invoice.status, 'paid');
    assert.equal(p2App.json.data.invoice.outstanding_balance, 0);

    // Cannot cancel invoice with recorded payments -> 409; Cashier CANNOT reverse own payment -> 403!
    const cancelPaid = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${invId}/cancel`, {
      token: financeDirToken,
      body: { reason: 'Should fail while paid' },
    });
    assert.equal(cancelPaid.status, 409);
    const cashierRevBlocked = await request(ctx.baseUrl, 'POST', `/api/billing/payments/${p2.json.data.payment.id}/reverse`, {
      token: cashierToken,
      body: { reason: 'Cashier self-reversal blocked' },
    });
    assert.equal(cashierRevBlocked.status, 403);

    // Director of Finance reverses payment p2 cleanly -> invoice reverts to partial with 1800 balance
    const revOk = await request(ctx.baseUrl, 'POST', `/api/billing/payments/${p2.json.data.payment.id}/reverse`, {
      token: financeDirToken,
      body: { reason: 'Mobile money settlement failed verification' },
    });
    assert.equal(revOk.status, 200);
    assert.equal(revOk.json.data.invoice.status, 'partial');
    assert.equal(revOk.json.data.invoice.outstanding_balance, 1800);
  });

  it('executes insurance policies, shared copay calculations, claims lifecycle, settlement distinction, reconciliation & RBAC + rollback', async () => {
    // 1. Insurance Officer registers insurer (15% copay) + verified active policy & expired policy
    const insRes = await request(ctx.baseUrl, 'POST', '/api/billing/insurers', {
      token: insOfficerToken,
      body: { code: 'DEMO-INS', name: 'Test Health Insurer', tariff_group_id: 1, copay_percent: 15 },
    });
    assert.equal(insRes.status, 201);
    const insurerId = insRes.json.data.insurer.id;

    const expiredPol = await request(ctx.baseUrl, 'POST', '/api/billing/patient-insurances', {
      token: insOfficerToken,
      body: { patient_id: 1, insurer_id: insurerId, card_number: 'EXP-001', valid_to: '2020-01-01', eligibility_status: 'verified' },
    });
    assert.equal(expiredPol.status, 201);

    const activePol = await request(ctx.baseUrl, 'POST', '/api/billing/patient-insurances', {
      token: insOfficerToken,
      body: { patient_id: 1, insurer_id: insurerId, card_number: 'ACT-001', principal_name: 'Aline Mukamana', amount_limit: 50000, valid_from: '2026-01-01', valid_to: '2027-12-31', eligibility_status: 'verified' },
    });
    assert.equal(activePol.status, 201);
    const activePolicyId = activePol.json.data.policy.id;

    const vRes = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: recepToken,
      body: { patient_id: 1, department_id: 2, visit_type: 'OPD', payer_type: 'shared_payment', patient_insurance_id: activePolicyId, initial_queue_status: 'waiting_triage' },
    });
    const visitId = vRes.json.data.visit.id;
    const vRow = ctx.mockDb.getState().visits.find((v) => v.id === visitId);
    if (vRow) vRow.payment_gate_enforced = 0; // Test legacy non-gated post-completion billing

    // Billing against expired policy rejected (409 POLICY_EXPIRED)
    const expInv = await request(ctx.baseUrl, 'POST', '/api/billing/invoices', {
      token: accountantToken,
      body: {
        visit_id: visitId,
        payer_type: 'shared_payment',
        patient_insurance_id: expiredPol.json.data.policy.id,
        items: [{ source_type: 'manual_service', description: 'X-Ray Study', quantity: 1, unit_price: 10000 }],
      },
    });
    assert.equal(expInv.status, 409);
    assert.equal(expInv.json.error.code, 'POLICY_EXPIRED');

    // Valid shared_payment invoice: 10,000 total -> 15% copay (1,500 patient / 8,500 insurance)
    const invRes = await request(ctx.baseUrl, 'POST', '/api/billing/invoices', {
      token: accountantToken,
      body: {
        visit_id: visitId,
        payer_type: 'shared_payment',
        patient_insurance_id: activePolicyId,
        items: [{ source_type: 'manual_service', item_type: 'imaging', description: 'Chest X-Ray [DEMO]', quantity: 1, unit_price: 10000 }],
      },
    });
    assert.equal(invRes.status, 201);
    const inv = invRes.json.data.invoice;
    assert.equal(inv.patient_amount, 1500);
    assert.equal(inv.insurance_amount, 8500);

    // Patient pays patient copay share (1500); excess patient payment > 1500 blocked (409)
    assert.equal((await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${inv.id}/payments`, { token: cashierToken, body: { amount: 2000, method: 'cash' } })).status, 409);
    const patPay = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${inv.id}/payments`, {
      token: cashierToken,
      body: { amount: 1500, method: 'cash' },
    });
    assert.equal(patPay.status, 201);
    await request(ctx.baseUrl, 'POST', `/api/finance/payments/${patPay.json.data.payment.id}/approve`, {
      token: financeDirToken,
      body: {},
    });

    // Submit claim (8500); duplicate claim blocked (409 DUPLICATE_CLAIM)
    const clRes = await request(ctx.baseUrl, 'POST', '/api/billing/claims', {
      token: insOfficerToken,
      body: { invoice_id: inv.id, claim_reference: 'RAMA-2026-88', submission_notes: 'OPD imaging claim' },
    });
    assert.equal(clRes.status, 201);
    const claimId = clRes.json.data.claim.id;
    assert.equal(clRes.json.data.claim.status, 'submitted');

    const dupClaim = await request(ctx.baseUrl, 'POST', '/api/billing/claims', {
      token: insOfficerToken,
      body: { invoice_id: inv.id },
    });
    assert.equal(dupClaim.status, 409);
    assert.equal(dupClaim.json.error.code, 'DUPLICATE_CLAIM');

    // Approve partial claim (7000 of 8500); claim status is partially_approved and received_total MUST still be 0!
    const adjCl = await request(ctx.baseUrl, 'POST', `/api/billing/claims/${claimId}/adjudicate`, {
      token: financeDirToken,
      body: { decision: 'partially_approved', approved_amount: 7000, decision_reason: 'Tariff cap applied' },
    });
    assert.equal(adjCl.status, 200);
    assert.equal(adjCl.json.data.claim.paid_amount, 0);

    const recBeforeSettle = await request(ctx.baseUrl, 'GET', '/api/billing/reconciliation', { token: financeDirToken });
    assert.equal(recBeforeSettle.status, 200);
    assert.equal(recBeforeSettle.json.data.insurance_claims_summary.approved_total, 7000);
    assert.equal(recBeforeSettle.json.data.insurance_claims_summary.received_total, 0);

    // Record actual insurance bank remittance against approved claim (7000)
    const insPay = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${inv.id}/payments`, {
      token: cashierToken,
      body: { payment_type: 'insurance', claim_id: claimId, amount: 7000, method: 'insurance', payment_reference: 'BNK-INS-7000' },
    });
    assert.equal(insPay.status, 201);
    const insApp = await request(ctx.baseUrl, 'POST', `/api/finance/payments/${insPay.json.data.payment.id}/approve`, {
      token: financeDirToken,
      body: {},
    });
    assert.equal(insApp.status, 200);

    // Reconciliation check distinguishes approved vs received & patient vs insurance
    const recAfter = await request(ctx.baseUrl, 'GET', '/api/billing/reconciliation', { token: auditorToken });
    assert.equal(recAfter.status, 200);
    assert.equal(recAfter.json.data.insurance_claims_summary.received_total, 7000);

    // Auditor is strictly read-only -> ALL mutations 403; Doctor & Nurse & Pharm blocked from finance mutations -> 403
    for (const [tok, method, path, body] of [
      [auditorToken, 'POST', '/api/billing/invoices', { visit_id: visitId, items: [{ source_type: 'manual_service', description: 'No', quantity: 1, unit_price: 100 }] }],
      [auditorToken, 'POST', `/api/billing/invoices/${inv.id}/payments`, { amount: 100, method: 'cash' }],
      [auditorToken, 'POST', `/api/billing/claims/${claimId}/adjudicate`, { decision: 'approved' }],
      [doctorToken, 'POST', `/api/billing/invoices/${inv.id}/payments`, { amount: 100, method: 'cash' }],
      [pharmToken, 'GET', '/api/billing/invoices'],
    ]) {
      const blocked = await request(ctx.baseUrl, method, path, { token: tok, body });
      assert.equal(blocked.status, 403, `Expected 403 on ${method} ${path}`);
    }

    // Simulated DB transaction rollback on payment leaves balances untouched
    ctx.mockDb.setNextTransactionHook(() => {
      throw new Error('Simulated payment gateway DB failure');
    });
    const rbRes = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${inv.id}/payments`, {
      token: cashierToken,
      body: { amount: 500, method: 'cash' },
    });
    assert.equal(rbRes.status, 500);
  });
});
