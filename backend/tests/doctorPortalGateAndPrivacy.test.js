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
  mockDb.getState().enforcePaymentGates = true;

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
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

describe('MEDLINK — Doctor Portal Payment Privacy, 4-State Clinical Status & Queue/API Gate Enforcement', () => {
  let ctx;
  let recepToken;
  let nurseToken;
  let doctorToken;
  let cashierToken;
  let financeDirToken;

  function seedUser(state, { id, email, fullName, roleName, perms = [] }) {
    const hash = bcrypt.hashSync('Password123!', 4);
    let role = state.roles.find((r) => r.name === roleName);
    if (!role) {
      role = { id: state.roles.length + 10, name: roleName, is_active: 1 };
      state.roles.push(role);
    }
    for (const code of perms) {
      let p = state.permissions.find((x) => x.permission_code === code || x.permission_name === code);
      if (!p) {
        p = { id: state.permissions.length + 100, permission_code: code, permission_name: code, module_code: code.split('.')[0] };
        state.permissions.push(p);
      }
      if (!state.role_permissions.some((rp) => rp.role_id === role.id && rp.permission_id === p.id)) {
        state.role_permissions.push({ role_id: role.id, permission_id: p.id });
      }
    }
    state.users.push({ id, email, password_hash: hash, full_name: fullName, is_active: 1, account_status: 'active', token_version: 1 });
    state.user_roles.push({ user_id: id, role_id: role.id });
  }

  beforeEach(async () => {
    ctx = await setupIsolatedApp();
    const state = ctx.mockDb.getState();
    state.services = state.services || [];
    state.services.push(
      { id: 10, rhic_code: 'DG-CON-001', speciality: 'General Medicine', name: 'General OPD Doctor Consultation', service_type: 'consultation', is_active: 1 },
      { id: 11, rhic_code: 'DG-NRS-001', speciality: 'Nursing', name: 'Wound Dressing', service_type: 'nursing', is_active: 1 }
    );
    state.department_services = state.department_services || [];
    state.department_services.push(
      { id: 1, department_id: 2, service_id: 10, is_active: 1 },
      { id: 2, department_id: 2, service_id: 11, is_active: 1 },
      { id: 3, department_id: 2, service_id: 1, is_active: 1 }
    );
    state.service_prices = state.service_prices || [];
    state.service_prices.push(
      { id: 1, service_id: 10, tariff_group_id: 2, price_level1: 3000, price_level2: 4500, price_level3: 6000, is_active: 1 },
      { id: 2, service_id: 11, tariff_group_id: 2, price_level1: 2000, price_level2: 2500, price_level3: 3000, is_active: 1 },
      { id: 3, service_id: 1, tariff_group_id: 2, price_level1: 4000, price_level2: 5000, price_level3: 6000, is_active: 1 }
    );
    seedUser(state, { id: 20, email: 'dg.rec@medlink.test', fullName: 'DG Recep', roleName: 'receptionist', perms: ['patients.create', 'patients.view', 'visits.create', 'visits.view', 'visits.update', 'visits.manage_queue'] });
    seedUser(state, { id: 21, email: 'dg.nurse@medlink.test', fullName: 'DG Nurse', roleName: 'nurse', perms: ['visits.view', 'triage.record', 'triage.view', 'nursing.procedures.record'] });
    seedUser(state, { id: 22, email: 'dg.cash@medlink.test', fullName: 'DG Cashier', roleName: 'cashier', perms: ['billing.view', 'finance.invoices.create', 'finance.invoices.view', 'finance.payments.collect', 'finance.payments.reverse'] });
    seedUser(state, { id: 26, email: 'dg.fdir@medlink.test', fullName: 'DG FinDir', roleName: 'director_of_finance', perms: ['finance.payments.approve', 'finance.approve', 'finance.invoices.view'] });
    seedUser(state, { id: 27, email: 'dg.doc@medlink.test', fullName: 'DG Doctor', roleName: 'doctor', perms: ['visits.view', 'consultations.create', 'consultations.update', 'consultations.view', 'orders.create', 'orders.view', 'prescriptions.create', 'prescriptions.view'] });

    recepToken = (await request(ctx.baseUrl, 'POST', '/api/auth/login', { body: { email: 'dg.rec@medlink.test', password: 'Password123!' } })).json.data.token;
    nurseToken = (await request(ctx.baseUrl, 'POST', '/api/auth/login', { body: { email: 'dg.nurse@medlink.test', password: 'Password123!' } })).json.data.token;
    doctorToken = (await request(ctx.baseUrl, 'POST', '/api/auth/login', { body: { email: 'dg.doc@medlink.test', password: 'Password123!' } })).json.data.token;
    cashierToken = (await request(ctx.baseUrl, 'POST', '/api/auth/login', { body: { email: 'dg.cash@medlink.test', password: 'Password123!' } })).json.data.token;
    financeDirToken = (await request(ctx.baseUrl, 'POST', '/api/auth/login', { body: { email: 'dg.fdir@medlink.test', password: 'Password123!' } })).json.data.token;
  });

  afterEach(async () => {
    if (ctx) await ctx.close();
  });

  async function createTriagedVisit(suffix) {
    const patRes = await request(ctx.baseUrl, 'POST', '/api/patients', {
      token: recepToken,
      body: { full_name: `DocGate Patient ${suffix}`, sex: 'F', date_of_birth: '1993-04-10', phone: `+25078800${suffix}`, nationality_group: 'RWANDAN' },
    });
    assert.equal(patRes.status, 201);
    const visRes = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: recepToken,
      body: { patient_id: patRes.json.data.patient.id, department_id: 2, visit_type: 'OPD', payer_type: 'self_pay', tariff_level: 1, initial_queue_status: 'waiting_triage' },
    });
    assert.equal(visRes.status, 201);
    const visitId = visRes.json.data.visit.id;
    const triRes = await request(ctx.baseUrl, 'POST', `/api/visits/${visitId}/triage`, {
      token: nurseToken,
      body: { temperature: 37.2, bp_systolic: 120, bp_diastolic: 80, heart_rate: 76, spo2: 99, presenting_symptoms: 'Fever', sent_to_doctor_id: 27 },
    });
    assert.equal(triRes.status, 201);
    return visitId;
  }

  it('enforces 4 clinical states, redacts financial details for doctors, and blocks direct finance API calls', async () => {
    const visitId = await createTriagedVisit('101');

    // 1. State: Not Cleared -> doctor workspace & payment-gates redact RWF/invoices; direct finance endpoints -> 403
    const wsNotCleared = await request(ctx.baseUrl, 'GET', `/api/clinical/visits/${visitId}/workspace`, { token: doctorToken });
    assert.equal(wsNotCleared.status, 200);
    assert.equal(wsNotCleared.json.data.billing_summary, null);
    assert.equal(wsNotCleared.json.data.consultation_clinical_status.status, 'not_cleared');

    const gateDoc1 = await request(ctx.baseUrl, 'GET', `/api/finance/visits/${visitId}/payment-gates`, { token: doctorToken });
    assert.equal(gateDoc1.status, 200);
    assert.equal(gateDoc1.json.data.consultation_gate.clinical_status.status, 'not_cleared');
    assert.equal(gateDoc1.json.data.consultation_gate.patient_responsibility, undefined);
    assert.equal(gateDoc1.json.data.consultation_gate.insurer_responsibility, undefined);
    assert.equal(gateDoc1.json.data.consultation_gate.invoice_nos, undefined);

    // Direct API security for Doctor
    assert.equal((await request(ctx.baseUrl, 'GET', `/api/billing/visits/${visitId}/billing-events`, { token: doctorToken })).status, 403);
    assert.equal((await request(ctx.baseUrl, 'GET', `/api/billing/visits/${visitId}/coverage-preview`, { token: doctorToken })).status, 403);
    assert.equal((await request(ctx.baseUrl, 'GET', `/api/finance/emergency-exceptions`, { token: doctorToken })).status, 403);

    // Cashier invoices consultation & records payment -> Pending Authorization
    const invCon = await request(ctx.baseUrl, 'POST', '/api/billing/invoices', {
      token: cashierToken,
      body: { visit_id: visitId, payer_type: 'self_pay', issue_immediately: true, items: [{ source_type: 'visit_consultation', source_id: visitId }] },
    });
    assert.equal(invCon.status, 201);
    const invId = invCon.json.data.invoice.id;

    // Doctor cannot collect payment directly
    assert.equal(
      (await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${invId}/payments`, { token: doctorToken, body: { amount: 3000, method: 'cash' } })).status,
      403
    );

    const payRes = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${invId}/payments`, {
      token: cashierToken,
      body: { amount: 3000, method: 'cash', payment_type: 'patient' },
    });
    assert.equal(payRes.status, 201);
    const payId = payRes.json.data.payment.id;

    // Doctor cannot approve, reverse, or refund payment directly
    assert.equal((await request(ctx.baseUrl, 'POST', `/api/finance/payments/${payId}/approve`, { token: doctorToken, body: {} })).status, 403);
    assert.equal((await request(ctx.baseUrl, 'POST', `/api/billing/payments/${payId}/reverse`, { token: doctorToken, body: { reason: 'Doctor cannot reverse' } })).status, 403);
    assert.equal((await request(ctx.baseUrl, 'POST', `/api/billing/payments/${payId}/refund`, { token: doctorToken, body: { amount: 1000, method: 'cash', reason: 'Doctor cannot refund' } })).status, 403);
    assert.equal((await request(ctx.baseUrl, 'POST', `/api/billing/refund-requests`, { token: doctorToken, body: { payment_id: payId, requested_amount: 1000, refund_method: 'cash', reason: 'Doctor cannot request refund' } })).status, 403);

    // 2. State: Pending Authorization (queue + workspace + gate summary)
    const qPending = await request(ctx.baseUrl, 'GET', '/api/clinical/doctor-queue', { token: doctorToken });
    const qRow = qPending.json.data.visits.find((v) => v.id === visitId);
    assert.equal(qRow.consultation_clinical_status.status, 'pending_authorization');

    const gateDocPend = await request(ctx.baseUrl, 'GET', `/api/finance/visits/${visitId}/payment-gates`, { token: doctorToken });
    assert.equal(gateDocPend.json.data.consultation_gate.cleared, false);
    assert.equal(gateDocPend.json.data.consultation_gate.clinical_status.status, 'pending_authorization');

    // Authorized Finance screen still sees full financial breakdown
    const gateCashier = await request(ctx.baseUrl, 'GET', `/api/finance/visits/${visitId}/payment-gates`, { token: cashierToken });
    assert.equal(Number(gateCashier.json.data.consultation_gate.patient_responsibility), 3000);

    // 3. State: Cleared after Finance Director approves
    assert.equal((await request(ctx.baseUrl, 'POST', `/api/finance/payments/${payId}/approve`, { token: financeDirToken, body: {} })).status, 200);
    const gateDocCleared = await request(ctx.baseUrl, 'GET', `/api/finance/visits/${visitId}/payment-gates`, { token: doctorToken });
    assert.equal(gateDocCleared.json.data.consultation_gate.cleared, true);
    assert.equal(gateDocCleared.json.data.consultation_gate.clinical_status.status, 'cleared');

    // 4. State: Emergency Authorized on separate visit
    const emgVisitId = await createTriagedVisit('102');
    assert.equal(
      (await request(ctx.baseUrl, 'POST', `/api/finance/visits/${emgVisitId}/emergency-exception`, { token: doctorToken, body: { reason: 'Acute airway compromise' } })).status,
      200
    );
    const gateEmg = await request(ctx.baseUrl, 'GET', `/api/finance/visits/${emgVisitId}/payment-gates`, { token: doctorToken });
    assert.equal(gateEmg.json.data.consultation_gate.cleared, true);
    assert.equal(gateEmg.json.data.consultation_gate.clinical_status.status, 'emergency_authorized');
  });

  it('enforces consultation clearance on queue transition to in_consultation, prescriptions, and service orders', async () => {
    const visitId = await createTriagedVisit('201');

    // 1. Uncleared cannot enter in_consultation, prescribe, or order labs/imaging
    const qUnpaid = await request(ctx.baseUrl, 'PATCH', `/api/visits/${visitId}/queue`, { token: recepToken, body: { queue_status: 'in_consultation' } });
    assert.equal(qUnpaid.status, 402);

    const rxUnpaid = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, {
      token: doctorToken,
      body: { drug_id: 1, dose: '500mg', frequency: 'BID', duration_days: 3, quantity: 6 },
    });
    assert.equal(rxUnpaid.status, 402);

    const ordUnpaid = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
      token: doctorToken,
      body: { service_id: 1, quantity: 1 },
    });
    assert.equal(ordUnpaid.status, 402);

    // 2. Concurrent attempts to enter in_consultation cannot bypass gate, and visit/queue remain intact
    const [c1, c2] = await Promise.all([
      request(ctx.baseUrl, 'PATCH', `/api/visits/${visitId}/queue`, { token: recepToken, body: { queue_status: 'in_consultation' } }),
      request(ctx.baseUrl, 'PATCH', `/api/visits/${visitId}/queue`, { token: recepToken, body: { queue_status: 'in_consultation' } }),
    ]);
    assert.equal(c1.status, 402);
    assert.equal(c2.status, 402);

    const vCheck = await request(ctx.baseUrl, 'GET', `/api/visits/${visitId}`, { token: doctorToken });
    assert.equal(vCheck.json.data.visit.queue_status, 'awaiting_doctor');

    // 3. Paying a separate nursing procedure does NOT clear consultation for in_consultation
    const nrsOrd = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/nursing-procedures`, {
      token: nurseToken,
      body: { service_id: 11, quantity: 1, mode: 'order' },
    });
    assert.equal(nrsOrd.status, 201);
    const invNrs = await request(ctx.baseUrl, 'POST', '/api/billing/invoices', {
      token: cashierToken,
      body: { visit_id: visitId, payer_type: 'self_pay', issue_immediately: true, items: [{ source_type: 'service_order', source_id: nrsOrd.json.data.service_order_id }] },
    });
    const payNrs = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${invNrs.json.data.invoice.id}/payments`, {
      token: cashierToken,
      body: { amount: invNrs.json.data.invoice.total_amount, method: 'cash', payment_type: 'patient' },
    });
    await request(ctx.baseUrl, 'POST', `/api/finance/payments/${payNrs.json.data.payment.id}/approve`, { token: financeDirToken, body: {} });
    assert.equal(
      (await request(ctx.baseUrl, 'PATCH', `/api/visits/${visitId}/queue`, { token: recepToken, body: { queue_status: 'in_consultation' } })).status,
      402
    );

    // 4. Pending authorization and rejected payment on consultation still block in_consultation
    const invCon = await request(ctx.baseUrl, 'POST', '/api/billing/invoices', {
      token: cashierToken,
      body: { visit_id: visitId, payer_type: 'self_pay', issue_immediately: true, items: [{ source_type: 'visit_consultation', source_id: visitId }] },
    });
    const invConId = invCon.json.data.invoice.id;
    const payPend = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${invConId}/payments`, {
      token: cashierToken,
      body: { amount: 3000, method: 'cash', payment_type: 'patient' },
    });
    assert.equal(
      (await request(ctx.baseUrl, 'PATCH', `/api/visits/${visitId}/queue`, { token: recepToken, body: { queue_status: 'in_consultation' } })).status,
      402
    );
    const rejRes = await request(ctx.baseUrl, 'POST', `/api/finance/payments/${payPend.json.data.payment.id}/reject`, {
      token: financeDirToken,
      body: { reason: 'Invalid receipt' },
    });
    assert.equal(rejRes.status, 200, JSON.stringify(rejRes.json));
    assert.equal(
      (await request(ctx.baseUrl, 'PATCH', `/api/visits/${visitId}/queue`, { token: recepToken, body: { queue_status: 'in_consultation' } })).status,
      402
    );

    // 5. Approved consultation payment on a cleared visit unlocks in_consultation, prescriptions, and service orders
    const clearedVisitId = await createTriagedVisit('203');
    const invCleared = await request(ctx.baseUrl, 'POST', '/api/billing/invoices', {
      token: cashierToken,
      body: { visit_id: clearedVisitId, payer_type: 'self_pay', issue_immediately: true, items: [{ source_type: 'visit_consultation', source_id: clearedVisitId }] },
    });
    const payOk = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${invCleared.json.data.invoice.id}/payments`, {
      token: cashierToken,
      body: { amount: 3000, method: 'cash', payment_type: 'patient', client_request_id: 'dg-pay-ok-1' },
    });
    assert.equal(payOk.status, 201, JSON.stringify(payOk.json));
    await request(ctx.baseUrl, 'POST', `/api/finance/payments/${payOk.json.data.payment.id}/approve`, { token: financeDirToken, body: {} });
    assert.equal(
      (await request(ctx.baseUrl, 'PATCH', `/api/visits/${clearedVisitId}/queue`, { token: recepToken, body: { queue_status: 'in_consultation' } })).status,
      200
    );
    assert.equal(
      (await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${clearedVisitId}/prescriptions`, {
        token: doctorToken,
        body: { drug_id: 1, dose: '500mg', frequency: 'BID', duration_days: 3, quantity: 6 },
      })).status,
      201
    );
    assert.equal(
      (await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${clearedVisitId}/service-orders`, {
        token: doctorToken,
        body: { service_id: 1, quantity: 1 },
      })).status,
      201
    );

    // 6. Emergency authorized visit also unlocks in_consultation
    const emgVisitId = await createTriagedVisit('202');
    await request(ctx.baseUrl, 'POST', `/api/finance/visits/${emgVisitId}/emergency-exception`, {
      token: doctorToken,
      body: { reason: 'Emergency sepsis protocol' },
    });
    assert.equal(
      (await request(ctx.baseUrl, 'PATCH', `/api/visits/${emgVisitId}/queue`, { token: recepToken, body: { queue_status: 'in_consultation' } })).status,
      200
    );
  });
});
