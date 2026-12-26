const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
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
  return { status: res.status, json: await res.json() };
}

async function loginAs(baseUrl, email, password) {
  const res = await request(baseUrl, 'POST', '/api/auth/login', { body: { email, password } });
  assert.equal(res.status, 200, `Login failed for ${email}: ${JSON.stringify(res.json)}`);
  return res.json.data.token;
}

function seedRoleUser(state, { id, email, fullName, roleName, extraPermNames = [] }) {
  const staffHash = state.users.find((u) => u.id === 4).password_hash;
  const role = state.roles.find((r) => r.name === roleName);
  assert.ok(role, `Role ${roleName} must exist in mockDb`);

  state.users.push({
    id,
    full_name: fullName,
    email,
    password_hash: staffHash,
    department_id: 2,
    license_no: null,
    signature_image: null,
    stamp_image: null,
    is_active: 1,
    created_at: '2026-12-01T09:00:00.000Z',
  });
  state.user_roles.push({
    id: 1000 + id,
    user_id: id,
    role_id: role.id,
    scope_type: 'unassigned',
    facility_id: null,
    department_id: null,
    is_active: 1,
    starts_at: null,
    expires_at: null,
  });

  for (const permCode of extraPermNames) {
    const perm = state.permissions.find((p) => p.permission_code === permCode || p.permission_name === permCode);
    if (perm && !state.role_permissions.some((rp) => rp.role_id === role.id && rp.permission_id === perm.id)) {
      state.role_permissions.push({ role_id: role.id, permission_id: perm.id });
    }
  }
}

describe('MEDLINK Stage 8 — Universal Pay-Before-Service Enforcement & Per-Item Isolation', () => {
  let ctx;
  let adminToken;
  let receptionistToken;
  let nurseToken;
  let doctorToken;
  let cashierToken;
  let financeDirToken;
  let labToken;
  let imagingToken;
  let pharmacistToken;

  async function collectAndApprovePayment(invoiceId, body) {
    const payRes = await request(ctx.baseUrl, 'POST', `/api/billing/invoices/${invoiceId}/payments`, {
      token: cashierToken,
      body,
    });
    assert.equal(payRes.status, 201);
    assert.equal(payRes.json.data.payment.approval_status, 'pending_approval');
    const appRes = await request(ctx.baseUrl, 'POST', `/api/finance/payments/${payRes.json.data.payment.id}/approve`, {
      token: financeDirToken,
      body: {},
    });
    assert.equal(appRes.status, 200);
    return appRes;
  }

  beforeEach(async () => {
    ctx = await setupIsolatedApp();
    const state = ctx.mockDb.getState();

    // Seed approved official-style tariffs across Consultation, Nursing Procedure, Lab, Imaging, and Drugs
    state.services.push(
      {
        id: 10,
        rhic_code: 'S8-CON-OPD',
        ichi_code: null,
        speciality: 'General Medicine',
        name: 'General OPD Doctor Consultation',
        service_type: 'consultation',
        is_active: 1,
      },
      {
        id: 11,
        rhic_code: 'S8-NRS-WND',
        ichi_code: null,
        speciality: 'Nursing',
        name: 'Wound Dressing Procedure',
        service_type: 'nursing',
        is_active: 1,
      },
      {
        id: 12,
        rhic_code: 'S8-NRS-NEB',
        ichi_code: null,
        speciality: 'Nursing',
        name: 'Nebulization Therapy',
        service_type: 'procedure',
        is_active: 1,
      }
    );

    // Department 2 configured with General OPD Doctor Consultation (auto-attached when opening OPD visit)
    state.department_services = [
      { id: 1, department_id: 2, service_id: 10, is_active: 1 },
      { id: 2, department_id: 2, service_id: 11, is_active: 1 },
      { id: 3, department_id: 2, service_id: 12, is_active: 1 },
      { id: 4, department_id: 2, service_id: 1, is_active: 1 },
      { id: 5, department_id: 2, service_id: 2, is_active: 1 },
    ];

    state.service_prices.push(
      // Group 2 (Private / Self-pay Rwandans)
      { id: 1, service_id: 10, tariff_group_id: 2, price_level1: 3000, price_level2: 4500, price_level3: 6000, is_active: 1 },
      { id: 2, service_id: 11, tariff_group_id: 2, price_level1: 2000, price_level2: 2500, price_level3: 3000, is_active: 1 },
      { id: 3, service_id: 12, tariff_group_id: 2, price_level1: 2500, price_level2: 3000, price_level3: 3500, is_active: 1 },
      { id: 4, service_id: 1, tariff_group_id: 2, price_level1: 4000, price_level2: 5000, price_level3: 6000, is_active: 1 },
      { id: 5, service_id: 2, tariff_group_id: 2, price_level1: 8000, price_level2: 10000, price_level3: 12000, is_active: 1 },
      // Group 1 (RAMA / MMI insured tariff)
      { id: 6, service_id: 10, tariff_group_id: 1, price_level1: 2500, price_level2: 3500, price_level3: 5000, is_active: 1 },
      { id: 7, service_id: 1, tariff_group_id: 1, price_level1: 3000, price_level2: 4000, price_level3: 5000, is_active: 1 }
    );

    // Ensure role permissions match canonical specialist duties
    seedRoleUser(state, {
      id: 20,
      email: 's8.reception@medlink.test',
      fullName: 'S8 Receptionist',
      roleName: 'receptionist',
      extraPermNames: ['patients.create', 'patients.view', 'visits.create', 'visits.view', 'visits.update', 'appointments.create', 'appointments.update', 'appointments.view'],
    });
    seedRoleUser(state, {
      id: 21,
      email: 's8.nurse@medlink.test',
      fullName: 'S8 Nurse',
      roleName: 'nurse',
      extraPermNames: ['visits.view', 'triage.record', 'triage.view', 'nursing.procedures.record', 'orders.view'],
    });
    seedRoleUser(state, {
      id: 22,
      email: 's8.cashier@medlink.test',
      fullName: 'S8 Cashier',
      roleName: 'cashier',
      extraPermNames: ['billing.view', 'finance.invoices.create', 'finance.invoices.view', 'finance.payments.collect', 'finance.payments.reverse', 'billing.clearance.approve'],
    });
    seedRoleUser(state, {
      id: 23,
      email: 's8.lab@medlink.test',
      fullName: 'S8 Lab Tech',
      roleName: 'lab',
      extraPermNames: ['lab.view', 'lab.specimen', 'lab.result'],
    });
    seedRoleUser(state, {
      id: 24,
      email: 's8.imaging@medlink.test',
      fullName: 'S8 Radiologist',
      roleName: 'imaging',
      extraPermNames: ['imaging.view', 'imaging.report', 'imaging.verify'],
    });
    seedRoleUser(state, {
      id: 25,
      email: 's8.pharmacist@medlink.test',
      fullName: 'S8 Pharmacist',
      roleName: 'pharmacist',
      extraPermNames: ['pharmacy.view', 'pharmacy.dispense'],
    });
    seedRoleUser(state, {
      id: 26,
      email: 's8.fdir@medlink.test',
      fullName: 'S8 Finance Director',
      roleName: 'director_of_finance',
      extraPermNames: ['finance.payments.approve', 'finance.approve', 'finance.invoices.view'],
    });

    // Give seeded doctor (user 4, role 4) standard clinical permissions
    for (const permCode of [
      'visits.view',
      'consultations.create',
      'consultations.update',
      'consultations.view',
      'orders.create',
      'orders.view',
      'prescriptions.create',
      'prescriptions.view',
    ]) {
      const perm = state.permissions.find((p) => p.permission_code === permCode || p.permission_name === permCode);
      if (perm && !state.role_permissions.some((rp) => rp.role_id === 4 && rp.permission_id === perm.id)) {
        state.role_permissions.push({ role_id: 4, permission_id: perm.id });
      }
    }

    adminToken = await loginAs(ctx.baseUrl, 'admin@stmichel.rw', 'AdminTest123');
    doctorToken = await loginAs(ctx.baseUrl, 'doctor@stmichel.rw', 'StaffTest123');
    receptionistToken = await loginAs(ctx.baseUrl, 's8.reception@medlink.test', 'StaffTest123');
    nurseToken = await loginAs(ctx.baseUrl, 's8.nurse@medlink.test', 'StaffTest123');
    cashierToken = await loginAs(ctx.baseUrl, 's8.cashier@medlink.test', 'StaffTest123');
    financeDirToken = await loginAs(ctx.baseUrl, 's8.fdir@medlink.test', 'StaffTest123');
    labToken = await loginAs(ctx.baseUrl, 's8.lab@medlink.test', 'StaffTest123');
    imagingToken = await loginAs(ctx.baseUrl, 's8.imaging@medlink.test', 'StaffTest123');
    pharmacistToken = await loginAs(ctx.baseUrl, 's8.pharmacist@medlink.test', 'StaffTest123');
  });

  afterEach(async () => {
    if (ctx) await ctx.close();
  });

  it('1. Enforces individual per-service payment gates across Nursing Procedures, Consultation, Lab, Imaging & Pharmacy with zero cross-service leakage', async () => {
    // A. Administrative patient registration & walk-in visit opening + routine nursing triage succeed without invented fees
    const patRes = await request(ctx.baseUrl, 'POST', '/api/patients', {
      token: receptionistToken,
      body: {
        full_name: 'Stage8 SelfPay Patient',
        sex: 'F',
        date_of_birth: '1994-05-14',
        phone: '+250788990011',
        nationality_group: 'RWANDAN',
      },
    });
    assert.equal(patRes.status, 201);
    const patientId = patRes.json.data.patient.id;

    // Receptionist opens visit WITHOUT passing service_id; department_services auto-attaches consultation service 10
    const visRes = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: receptionistToken,
      body: {
        patient_id: patientId,
        department_id: 2,
        visit_type: 'OPD',
        payer_type: 'self_pay',
        tariff_level: 1,
        initial_queue_status: 'waiting_triage',
      },
    });
    assert.equal(visRes.status, 201);
    const visitId = visRes.json.data.visit.id;
    assert.equal(Number(visRes.json.data.visit.service_id), 10);

    // Routine Nursing Triage (vitals) is non-billable intake and succeeds cleanly
    const triRes = await request(ctx.baseUrl, 'POST', `/api/visits/${visitId}/triage`, {
      token: nurseToken,
      body: {
        temperature: 37.8,
        bp_systolic: 122,
        bp_diastolic: 78,
        heart_rate: 84,
        spo2: 98,
        presenting_symptoms: 'Fever and laceration needing dressing',
        sent_to_doctor_id: 4,
      },
    });
    assert.equal(triRes.status, 201);

    // B. Nurse attempts direct delivery of unpaid Wound Dressing -> BLOCKED (402)
    const directNrsBlocked = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/nursing-procedures`, {
      token: nurseToken,
      body: { service_id: 11, quantity: 1, mode: 'deliver', notes: 'Attempt unpaid dressing' },
    });
    assert.equal(directNrsBlocked.status, 402);
    assert.equal(directNrsBlocked.json.error.code, 'PAYMENT_CLEARANCE_REQUIRED');

    // Verify blocked attempt was recorded in audit_logs out-of-transaction
    const liveState = ctx.mockDb.getState();
    assert.ok(
      liveState.audit_logs.some((a) => String(a.reason || '').startsWith('PAYMENT_GATE_BLOCKED')),
      'Blocked service delivery must emit PAYMENT_GATE_BLOCKED audit log'
    );

    // Nurse orders two separate procedures (Wound Dressing #11 & Nebulization #12) for billing
    const ordNrsA = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/nursing-procedures`, {
      token: nurseToken,
      body: { service_id: 11, quantity: 1, mode: 'order', notes: 'Order wound dressing' },
    });
    assert.equal(ordNrsA.status, 201);
    const nrsOrderAId = ordNrsA.json.data.service_order_id;

    const ordNrsB = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/nursing-procedures`, {
      token: nurseToken,
      body: { service_id: 12, quantity: 1, mode: 'order', notes: 'Order nebulization' },
    });
    assert.equal(ordNrsB.status, 201);
    const nrsOrderBId = ordNrsB.json.data.service_order_id;

    // Completing Wound Dressing BEFORE payment is BLOCKED (402)
    const compNrsABlocked = await request(ctx.baseUrl, 'POST', `/api/clinical/service-orders/${nrsOrderAId}/complete`, {
      token: nurseToken,
      body: { result_text: 'Attempt before payment' },
    });
    assert.equal(compNrsABlocked.status, 402);

    // Cashier invoices & collects ONLY for Wound Dressing (2,000 RWF)
    const invNrsA = await request(ctx.baseUrl, 'POST', '/api/billing/invoices', {
      token: cashierToken,
      body: {
        visit_id: visitId,
        payer_type: 'self_pay',
        issue_immediately: true,
        items: [{ source_type: 'service_order', source_id: nrsOrderAId }],
      },
    });
    assert.equal(invNrsA.status, 201);
    assert.equal(Number(invNrsA.json.data.invoice.total_amount), 2000);

    const payNrsA = await collectAndApprovePayment(invNrsA.json.data.invoice.id, {
      amount: 2000,
      method: 'cash',
      payment_type: 'patient',
    });
    assert.equal(payNrsA.status, 200);

    // STRICT ISOLATION CHECK 1: Paying Wound Dressing clears Wound Dressing ONLY — Nebulization AND Doctor Consultation remain BLOCKED!
    const compNrsBBlocked = await request(ctx.baseUrl, 'POST', `/api/clinical/service-orders/${nrsOrderBId}/complete`, {
      token: nurseToken,
      body: { result_text: 'Should remain blocked' },
    });
    assert.equal(compNrsBBlocked.status, 402);

    const consultBlocked = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, {
      token: doctorToken,
      body: { complaints: 'Fever and headache', assessment: 'Suspected malaria' },
    });
    assert.equal(consultBlocked.status, 402);
    assert.equal(consultBlocked.json.error.code, 'PAYMENT_CLEARANCE_REQUIRED');

    // Nurse completes paid Wound Dressing -> SUCCEEDS (200)
    const compNrsAPass = await request(ctx.baseUrl, 'POST', `/api/clinical/service-orders/${nrsOrderAId}/complete`, {
      token: nurseToken,
      body: { result_text: 'Sterile dressing completed' },
    });
    assert.equal(compNrsAPass.status, 200);
    assert.equal(compNrsAPass.json.data.status, 'done');

    // C. Cashier invoices & collects Doctor Consultation fee (3,000 RWF via visit_consultation)
    const chargeable1 = await request(ctx.baseUrl, 'GET', `/api/billing/visits/${visitId}/chargeable-events`, {
      token: cashierToken,
    });
    assert.equal(chargeable1.status, 200);
    assert.ok(
      chargeable1.json.data.chargeable_items.some((e) => e.source_type === 'visit_consultation' && Number(e.unit_price) === 3000),
      'Chargeable events must expose configured visit_consultation fee'
    );

    const invCon = await request(ctx.baseUrl, 'POST', '/api/billing/invoices', {
      token: cashierToken,
      body: {
        visit_id: visitId,
        payer_type: 'self_pay',
        issue_immediately: true,
        items: [{ source_type: 'visit_consultation', source_id: visitId }],
      },
    });
    assert.equal(invCon.status, 201);
    assert.equal(Number(invCon.json.data.invoice.total_amount), 3000);

    await collectAndApprovePayment(invCon.json.data.invoice.id, {
      amount: 3000,
      method: 'cash',
      payment_type: 'patient',
    });

    // Doctor can now record Consultation, order Lab + Imaging, and prescribe medication
    const consultPass = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, {
      token: doctorToken,
      body: { complaints: 'Fever and cough', assessment: 'Malaria vs Pneumonia', status: 'finalized' },
    });
    assert.equal(consultPass.status, 201);
    const conId = consultPass.json.data.consultation.id;

    const labOrdRes = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
      token: doctorToken,
      body: { consultation_id: conId, service_id: 1, quantity: 1 },
    });
    assert.equal(labOrdRes.status, 201);
    const labOrderId = labOrdRes.json.data.service_order.id;

    const imgOrdRes = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
      token: doctorToken,
      body: { consultation_id: conId, service_id: 2, quantity: 1 },
    });
    assert.equal(imgOrdRes.status, 201);
    const imgOrderId = imgOrdRes.json.data.service_order.id;

    const rxRes = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, {
      token: doctorToken,
      body: { consultation_id: conId, drug_id: 1, dose: '500mg', frequency: 'TID', duration_days: 3, quantity: 10 },
    });
    assert.equal(rxRes.status, 201);
    const rxId = rxRes.json.data.prescription.id;

    // STRICT ISOLATION CHECK 2: Consultation & Nursing payments do NOT clear Lab, Imaging, or Pharmacy!
    assert.equal(
      (await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/specimens`, {
        token: labToken,
        body: { specimen_type: 'Whole Blood' },
      })).status,
      402
    );
    assert.equal(
      (await request(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrderId}/schedule`, {
        token: imagingToken,
        body: { scheduled_for: '2026-12-20T10:00:00.000Z' },
      })).status,
      402
    );
    assert.equal(
      (await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
        token: pharmacistToken,
        body: { quantity_dispensed: 4 },
      })).status,
      402
    );

    // D. Cashier invoices & collects ONLY Lab (4,000 RWF) -> Lab clears, Imaging & Pharmacy stay BLOCKED!
    const invLab = await request(ctx.baseUrl, 'POST', '/api/billing/invoices', {
      token: cashierToken,
      body: {
        visit_id: visitId,
        payer_type: 'self_pay',
        issue_immediately: true,
        items: [{ source_type: 'service_order', source_id: labOrderId }],
      },
    });
    assert.equal(invLab.status, 201);
    assert.equal(Number(invLab.json.data.invoice.total_amount), 4000);
    await collectAndApprovePayment(invLab.json.data.invoice.id, {
      amount: 4000,
      method: 'cash',
      payment_type: 'patient',
    });

    // Lab now succeeds, while Imaging and Pharmacy STILL return 402!
    const labSpecPass = await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/specimens`, {
      token: labToken,
      body: { specimen_type: 'Whole Blood' },
    });
    assert.equal(labSpecPass.status, 201);

    assert.equal(
      (await request(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrderId}/schedule`, {
        token: imagingToken,
        body: { scheduled_for: '2026-12-20T10:00:00.000Z' },
      })).status,
      402
    );
    assert.equal(
      (await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
        token: pharmacistToken,
        body: { quantity_dispensed: 4 },
      })).status,
      402
    );

    // E. Cashier invoices & collects Imaging (8,000 RWF), then reverses payment -> gate re-locks immediately!
    const invImg = await request(ctx.baseUrl, 'POST', '/api/billing/invoices', {
      token: cashierToken,
      body: {
        visit_id: visitId,
        payer_type: 'self_pay',
        issue_immediately: true,
        items: [{ source_type: 'service_order', source_id: imgOrderId }],
      },
    });
    assert.equal(invImg.status, 201);
    const payImg = await collectAndApprovePayment(invImg.json.data.invoice.id, {
      amount: 8000,
      method: 'momo',
      payment_reference: 'MOMO-IMG-01',
      payment_type: 'patient',
    });
    assert.equal(payImg.status, 200);

    // Independent finance/admin officer reverses Imaging payment before delivery -> Imaging MUST re-lock (402)!
    const revImg = await request(ctx.baseUrl, 'POST', `/api/billing/payments/${payImg.json.data.payment.id}/reverse`, {
      token: adminToken,
      body: { reason: 'Wrong MoMo reference entered' },
    });
    assert.equal(revImg.status, 200);

    assert.equal(
      (await request(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrderId}/schedule`, {
        token: imagingToken,
        body: { scheduled_for: '2026-12-20T10:00:00.000Z' },
      })).status,
      402
    );

    // Re-collect Imaging payment -> Imaging now succeeds!
    await collectAndApprovePayment(invImg.json.data.invoice.id, {
      amount: 8000,
      method: 'cash',
      payment_type: 'patient',
    });
    assert.equal(
      (await request(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrderId}/schedule`, {
        token: imagingToken,
        body: { scheduled_for: '2026-12-20T10:00:00.000Z' },
      })).status,
      200
    );

    // F. Pharmacy quantity-level clearance: pay for 4 tablets (400 RWF out of 10 prescribed) -> 4 dispense succeeds, remaining 6 stay blocked!
    const invRxPart = await request(ctx.baseUrl, 'POST', '/api/billing/invoices', {
      token: cashierToken,
      body: {
        visit_id: visitId,
        payer_type: 'self_pay',
        issue_immediately: true,
        items: [{ source_type: 'prescription', source_id: rxId, quantity: 4 }],
      },
    });
    assert.equal(invRxPart.status, 201);
    assert.equal(Number(invRxPart.json.data.invoice.total_amount), 400);

    await collectAndApprovePayment(invRxPart.json.data.invoice.id, {
      amount: 400,
      method: 'cash',
      payment_type: 'patient',
    });

    // Attempting to dispense 6 when only 4 were paid -> BLOCKED (402)!
    const rxOverDispBlocked = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
      token: pharmacistToken,
      body: { quantity_dispensed: 6 },
    });
    assert.equal(rxOverDispBlocked.status, 402);

    // Dispensing 4 paid tablets -> SUCCEEDS (201)!
    const rxPartDispPass = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
      token: pharmacistToken,
      body: { quantity_dispensed: 4, notes: 'Partial dispense matching paid qty' },
    });
    assert.equal(rxPartDispPass.status, 201);

    // Attempting to dispense remaining 6 without paying -> BLOCKED (402)!
    assert.equal(
      (await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
        token: pharmacistToken,
        body: { quantity_dispensed: 6 },
      })).status,
      402
    );
  });

  it('2. Enforces cross-patient & cross-visit isolation and blocks appointment check-in bypass', async () => {
    // Appointment check-in must enforce payment_gate_enforced = 1
    const apptCheckIn = await request(ctx.baseUrl, 'POST', '/api/appointments/2/check-in', {
      token: receptionistToken,
      body: {},
    });
    assert.equal(apptCheckIn.status, 201);
    const checkedInVisitId = apptCheckIn.json.data.visit.id;
    const gateCheck = await request(ctx.baseUrl, 'GET', `/api/finance/visits/${checkedInVisitId}/payment-gates`, {
      token: adminToken,
    });
    assert.equal(gateCheck.status, 200);
    assert.equal(Number(gateCheck.json.data.visit.payment_gate_enforced), 1);

    // Doctor consultation on checked-in appointment visit is blocked until consultation fee is cleared
    const apptConsultBlocked = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${checkedInVisitId}/consultations`, {
      token: doctorToken,
      body: { complaints: 'Appointment check-in must not bypass payment gate' },
    });
    assert.equal(apptConsultBlocked.status, 402);

    // Open a second patient's visit, pay Consultation + Lab on Patient 2, and confirm Patient 1's checked-in visit remains blocked!
    const pat2 = await request(ctx.baseUrl, 'POST', '/api/patients', {
      token: receptionistToken,
      body: { full_name: 'Stage8 Other Patient', sex: 'M', date_of_birth: '1988-02-10', phone: '+250788990022' },
    });
    const vis2 = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: receptionistToken,
      body: { patient_id: pat2.json.data.patient.id, department_id: 2, visit_type: 'OPD', payer_type: 'self_pay', tariff_level: 1 },
    });
    const visit2Id = vis2.json.data.visit.id;

    const inv2 = await request(ctx.baseUrl, 'POST', '/api/billing/invoices', {
      token: cashierToken,
      body: {
        visit_id: visit2Id,
        payer_type: 'self_pay',
        issue_immediately: true,
        items: [{ source_type: 'visit_consultation', source_id: visit2Id }],
      },
    });
    await collectAndApprovePayment(inv2.json.data.invoice.id, {
      amount: 3000,
      method: 'cash',
      payment_type: 'patient',
    });

    // Patient 2 is cleared, Patient 1 remains blocked!
    assert.equal(
      (await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visit2Id}/consultations`, {
        token: doctorToken,
        body: { complaints: 'Paid patient 2 consultation' },
      })).status,
      201
    );
    assert.equal(
      (await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${checkedInVisitId}/consultations`, {
        token: doctorToken,
        body: { complaints: 'Unpaid patient 1 consultation' },
      })).status,
      402
    );
  });

  it('3. Enforces insurance patient-share vs insurer-share, blocks pending/rejected preauthorization, and prevents rejected claim debt conversion', async () => {
    const state = ctx.mockDb.getState();
    const today = new Date().toISOString().slice(0, 10);

    // Seed verified RAMA insurer (15% copay / 85% insurer share, tariff_group_id = 1)
    state.insurers.push({
      id: 1,
      name: 'RSSB / RAMA',
      code: 'RAMA',
      tariff_group_id: 1,
      copay_percent: 15,
      is_active: 1,
    });
    state.insurance_plans.push({
      id: 1,
      insurer_id: 1,
      plan_code: 'RAMA-STD',
      plan_name: 'RAMA Standard 85/15',
      default_copay_percent: 15,
      requires_preauthorization: 0,
      is_active: 1,
    });
    state.patient_insurances.push({
      id: 1,
      patient_id: 1,
      insurer_id: 1,
      plan_id: 1,
      card_number: 'RAMA-000991',
      eligibility_status: 'pending',
      preauth_required: 1,
      preauth_status: 'pending',
      valid_from: '2025-01-01',
      valid_to: '2028-12-31',
      is_active: 1,
    });

    const visRes = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: receptionistToken,
      body: {
        patient_id: 1,
        department_id: 2,
        visit_type: 'OPD',
        payer_type: 'shared_payment',
        patient_insurance_id: 1,
        tariff_level: 1,
      },
    });
    assert.equal(visRes.status, 201);
    const visitId = visRes.json.data.visit.id;

    // A. Pending eligibility blocks service delivery with INSURANCE_AUTH_REQUIRED (402)
    const blockPendingElig = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, {
      token: doctorToken,
      body: { complaints: 'Attempt with unverified eligibility' },
    });
    assert.equal(blockPendingElig.status, 402);
    assert.equal(blockPendingElig.json.error.code, 'INSURANCE_AUTH_REQUIRED');

    // Verify eligibility, but preauth is still 'pending' -> STILL BLOCKED (402)!
    ctx.mockDb.getState().patient_insurances[0].eligibility_status = 'verified';
    const blockPendingPreauth = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, {
      token: doctorToken,
      body: { complaints: 'Attempt with pending preauthorization' },
    });
    assert.equal(blockPendingPreauth.status, 402);
    assert.equal(blockPendingPreauth.json.error.code, 'INSURANCE_AUTH_REQUIRED');

    // Reject preauthorization -> STILL BLOCKED (402)!
    ctx.mockDb.getState().patient_insurances[0].preauth_status = 'rejected';
    const blockRejectedPreauth = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, {
      token: doctorToken,
      body: { complaints: 'Attempt with rejected preauthorization' },
    });
    assert.equal(blockRejectedPreauth.status, 402);

    // B. Approve preauthorization -> now requires ONLY patient's 15% copay on RAMA tariff (2,500 * 15% = 375 RWF; insurer = 2,125 RWF)
    ctx.mockDb.getState().patient_insurances[0].preauth_status = 'approved';

    const gateSummary = await request(ctx.baseUrl, 'GET', `/api/finance/visits/${visitId}/payment-gates`, {
      token: adminToken,
    });
    assert.equal(gateSummary.status, 200);
    assert.equal(Number(gateSummary.json.data.consultation_gate.patient_responsibility), 375);
    assert.equal(Number(gateSummary.json.data.consultation_gate.insurer_responsibility), 2125);
    assert.equal(gateSummary.json.data.consultation_gate.cleared, false);

    // Issue invoice for Consultation: total 2,500, patient_amount 375, insurance_amount 2,125
    const invIns = await request(ctx.baseUrl, 'POST', '/api/billing/invoices', {
      token: cashierToken,
      body: {
        visit_id: visitId,
        payer_type: 'shared_payment',
        patient_insurance_id: 1,
        issue_immediately: true,
        items: [{ source_type: 'visit_consultation', source_id: visitId }],
      },
    });
    assert.equal(invIns.status, 201);
    assert.equal(Number(invIns.json.data.invoice.total_amount), 2500);
    assert.equal(Number(invIns.json.data.invoice.patient_amount), 375);
    assert.equal(Number(invIns.json.data.invoice.insurance_amount), 2125);

    // Before patient pays their 375 RWF copay -> BLOCKED (402)
    assert.equal(
      (await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, {
        token: doctorToken,
        body: { complaints: 'Copay unpaid' },
      })).status,
      402
    );

    // Patient pays ONLY their 375 RWF copay (insurer 2,125 RWF remains unpaid receivable) -> Consultation CLEARS!
    const payCopay = await collectAndApprovePayment(invIns.json.data.invoice.id, {
      amount: 375,
      method: 'cash',
      payment_type: 'patient',
    });
    assert.equal(payCopay.status, 200);

    const conAfterCopay = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, {
      token: doctorToken,
      body: { complaints: 'Insured patient cleared after paying 15% copay only' },
    });
    assert.equal(conAfterCopay.status, 201);

    // C. Submit & reject insurance claim -> patient_amount MUST remain 375 (rejected claim NEVER auto-converts to patient debt!)
    const claimCreate = await request(ctx.baseUrl, 'POST', '/api/billing/claims', {
      token: adminToken,
      body: { invoice_id: invIns.json.data.invoice.id, amount_claimed: 2125, notes: `Submitted ${today}` },
    });
    assert.equal(claimCreate.status, 201);
    const claimId = claimCreate.json.data.claim.id;

    const rejRes = await request(ctx.baseUrl, 'POST', `/api/billing/claims/${claimId}/adjudicate`, {
      token: adminToken,
      body: { decision: 'rejected', decision_reason: 'Missing referral stamp' },
    });
    assert.equal(rejRes.status, 200);

    const invAfterReject = await request(ctx.baseUrl, 'GET', `/api/billing/invoices/${invIns.json.data.invoice.id}`, {
      token: adminToken,
    });
    assert.equal(Number(invAfterReject.json.data.invoice.patient_amount), 375);
    assert.equal(Number(invAfterReject.json.data.invoice.patient_balance), 0);
  });

  it('4. Restricts emergency exceptions strictly to clinicians (blocking Receptionist & Cashier) and tracks unpaid financial follow-up', async () => {
    const patRes = await request(ctx.baseUrl, 'POST', '/api/patients', {
      token: receptionistToken,
      body: { full_name: 'Stage8 Emergency Patient', sex: 'M', date_of_birth: '1979-11-03', phone: '+250788990044' },
    });
    const visRes = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: receptionistToken,
      body: { patient_id: patRes.json.data.patient.id, department_id: 2, visit_type: 'Emergency', payer_type: 'self_pay', tariff_level: 2 },
    });
    const visitId = visRes.json.data.visit.id;

    // Receptionist MUST be denied (403)
    const recDenied = await request(ctx.baseUrl, 'POST', `/api/finance/visits/${visitId}/emergency-exception`, {
      token: receptionistToken,
      body: { reason: 'Receptionist attempting bypass' },
    });
    assert.equal(recDenied.status, 403);

    // Cashier (even with billing.clearance.approve) MUST be denied (403)
    const cshDenied = await request(ctx.baseUrl, 'POST', `/api/finance/visits/${visitId}/emergency-exception`, {
      token: cashierToken,
      body: { reason: 'Cashier attempting bypass' },
    });
    assert.equal(cshDenied.status, 403);

    // Unpaid consultation is blocked before emergency authorization
    assert.equal(
      (await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, {
        token: doctorToken,
        body: { complaints: 'Acute respiratory distress' },
      })).status,
      402
    );

    // Doctor authorizes documented emergency exception -> 200
    const docAuth = await request(ctx.baseUrl, 'POST', `/api/finance/visits/${visitId}/emergency-exception`, {
      token: doctorToken,
      body: { reason: 'Life-threatening acute bronchospasm requiring immediate emergency intervention' },
    });
    assert.equal(docAuth.status, 200);
    assert.equal(docAuth.json.data.financial_followup_required, true);

    // Urgent consultation and emergency nebulization now proceed immediately
    const emergCon = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, {
      token: doctorToken,
      body: { complaints: 'Acute bronchospasm', assessment: 'Severe asthma exacerbation' },
    });
    assert.equal(emergCon.status, 201);

    const emergNeb = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/nursing-procedures`, {
      token: nurseToken,
      body: { service_id: 12, quantity: 1, mode: 'deliver', notes: 'STAT salbutamol nebulization delivered' },
    });
    assert.equal(emergNeb.status, 201);

    // Finance follow-up endpoint lists this emergency visit with outstanding balance for collection
    const followups = await request(ctx.baseUrl, 'GET', '/api/finance/emergency-exceptions', {
      token: adminToken,
    });
    assert.equal(followups.status, 200);
    const tracked = followups.json.data.find((f) => Number(f.visit_id) === Number(visitId));
    assert.ok(tracked, 'Emergency exception visit must appear in financial follow-up list');
    assert.ok(
      Number(tracked.unbilled_events_amount) > 0,
      'Delivered emergency services must remain tracked as unbilled financial follow-up obligations'
    );
    assert.notEqual(tracked.followup_status, 'reconciled');
  });
});
