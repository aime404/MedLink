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
  const res = await request(baseUrl, 'POST', '/api/auth/login', {
    body: { email, password },
  });
  return { token: res.json.data.token };
}

describe('MEDLINK — Pharmacy Management & Medication Dispensing Tests', () => {
  let ctx;
  let adminToken;
  let doctorToken;
  let recepToken;
  let nurseToken;
  let pharmacistToken;

  beforeEach(async () => {
    ctx = await setupIsolatedApp();
    const state = ctx.mockDb.getState();

    // Create isolated pharmacy and nursing users on mockDb
    const bcrypt = require('bcryptjs');
    const pwHash = bcrypt.hashSync('StaffTest123', 10);
    state.users.push(
      {
        id: 6,
        full_name: 'Nurse User',
        email: 'nurse@stmichel.rw',
        password_hash: pwHash,
        department_id: 2,
        is_active: 1,
        created_at: '2026-12-01T08:25:00.000Z',
      },
      {
        id: 7,
        full_name: 'Pharmacist User',
        email: 'pharmacist@stmichel.rw',
        password_hash: pwHash,
        department_id: 2,
        is_active: 1,
        created_at: '2026-12-01T08:30:00.000Z',
      }
    );
    state.user_roles.push({ user_id: 6, role_id: 3 }, { user_id: 7, role_id: 7 });

    // Configure least-privilege permissions strictly per Migration 008 + 009
    // Role 2 (receptionist): 12,13,14,15,16,17
    // Role 3 (nurse): 12,15,18,19,20
    // Role 4 (doctor): 12,15,18,20,21,22,23,24
    // Role 7 (pharmacist): 12 (patients.view), 15 (visits.view), 25 (pharmacy.view), 26 (pharmacy.dispense)
    state.role_permissions.push(
      { role_id: 2, permission_id: 12 },
      { role_id: 2, permission_id: 13 },
      { role_id: 2, permission_id: 14 },
      { role_id: 2, permission_id: 15 },
      { role_id: 2, permission_id: 16 },
      { role_id: 2, permission_id: 17 },
      { role_id: 3, permission_id: 12 },
      { role_id: 3, permission_id: 15 },
      { role_id: 3, permission_id: 18 },
      { role_id: 3, permission_id: 19 },
      { role_id: 3, permission_id: 20 },
      { role_id: 4, permission_id: 12 },
      { role_id: 4, permission_id: 15 },
      { role_id: 4, permission_id: 18 },
      { role_id: 4, permission_id: 20 },
      { role_id: 4, permission_id: 21 },
      { role_id: 4, permission_id: 22 },
      { role_id: 4, permission_id: 23 },
      { role_id: 4, permission_id: 24 },
      { role_id: 7, permission_id: 12 },
      { role_id: 7, permission_id: 15 },
      { role_id: 7, permission_id: 25 },
      { role_id: 7, permission_id: 26 }
    );

    adminToken = (await loginAs(ctx.baseUrl, 'admin@stmichel.rw', 'AdminTest123')).token;
    recepToken = (await loginAs(ctx.baseUrl, 'hr@stmichel.rw', 'StaffTest123')).token;
    doctorToken = (await loginAs(ctx.baseUrl, 'doctor@stmichel.rw', 'StaffTest123')).token;
    nurseToken = (await loginAs(ctx.baseUrl, 'nurse@stmichel.rw', 'StaffTest123')).token;
    pharmacistToken = (await loginAs(ctx.baseUrl, 'pharmacist@stmichel.rw', 'StaffTest123')).token;
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('executes authorized partial and full dispensing, updates stock, reflects in patient history, and records audit events', async () => {
    // 1. Receptionist opens visit, Doctor prescribes qty 9 of Paracetamol (initial stock 500)
    const vRes = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: recepToken,
      body: { patient_id: 1, department_id: 2, visit_type: 'OPD', initial_queue_status: 'waiting_triage' },
    });
    assert.equal(vRes.status, 201);
    const visitId = vRes.json.data.visit.id;

    const rxRes = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, {
      token: doctorToken,
      body: { drug_id: 1, dose: '500mg', frequency: 'TID', duration_days: 3, quantity: 9 },
    });
    assert.equal(rxRes.status, 201);
    const rxId = rxRes.json.data.prescription.id;

    // 2. Pharmacist reviews dashboard & queue
    const dashRes = await request(ctx.baseUrl, 'GET', '/api/pharmacy/dashboard', { token: pharmacistToken });
    assert.equal(dashRes.status, 200);
    assert.equal(dashRes.json.data.summary.pending_count, 1);

    const queueRes = await request(ctx.baseUrl, 'GET', '/api/pharmacy/prescriptions?status=pending_queue', {
      token: pharmacistToken,
    });
    assert.equal(queueRes.status, 200);
    assert.equal(queueRes.json.data.prescriptions.length, 1);
    assert.equal(queueRes.json.data.prescriptions[0].remaining_quantity, 9);

    // 3. Partial dispensing (4 of 9)
    const partRes = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
      token: pharmacistToken,
      body: {
        quantity_dispensed: 4,
        batch_number: 'LOT-P1',
        notes: 'Initial 4 tablets issued',
        client_request_id: 'req-partial-001',
      },
    });
    assert.equal(partRes.status, 201);
    assert.equal(partRes.json.data.prescription.status, 'partially_dispensed');
    assert.equal(partRes.json.data.prescription.dispensed_quantity, 4);
    assert.equal(partRes.json.data.prescription.remaining_quantity, 5);
    assert.equal(partRes.json.data.prescription.drug_stock_qty, 496);
    assert.equal(partRes.json.data.dispensation.dispense_type, 'partial');

    // Doctor cannot cancel a partially dispensed prescription -> 409
    const cancelBlocked = await request(ctx.baseUrl, 'POST', `/api/clinical/prescriptions/${rxId}/cancel`, {
      token: doctorToken,
    });
    assert.equal(cancelBlocked.status, 409);

    // Duplicate submission with same client_request_id -> 409 DUPLICATE_DISPENSATION
    const dupRes = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
      token: pharmacistToken,
      body: {
        quantity_dispensed: 2,
        client_request_id: 'req-partial-001',
      },
    });
    assert.equal(dupRes.status, 409);
    assert.equal(dupRes.json.error.code, 'DUPLICATE_DISPENSATION');

    // Dispensing beyond remaining quantity (6 > 5) -> 409 QUANTITY_EXCEEDED
    const overRes = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
      token: pharmacistToken,
      body: { quantity_dispensed: 6, client_request_id: 'req-over-001' },
    });
    assert.equal(overRes.status, 409);
    assert.equal(overRes.json.error.code, 'QUANTITY_EXCEEDED');

    // 4. Complete dispensing remaining 5 -> status 'dispensed', stock 491
    const fullRes = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
      token: pharmacistToken,
      body: {
        quantity_dispensed: 5,
        batch_number: 'LOT-P2',
        notes: 'Balance dispensed',
        client_request_id: 'req-full-002',
      },
    });
    assert.equal(fullRes.status, 201);
    assert.equal(fullRes.json.data.prescription.status, 'dispensed');
    assert.equal(fullRes.json.data.prescription.dispensed_quantity, 9);
    assert.equal(fullRes.json.data.prescription.remaining_quantity, 0);
    assert.equal(fullRes.json.data.prescription.drug_stock_qty, 491);
    assert.equal(fullRes.json.data.dispensing_history.length, 2);

    // Further dispense after full completion -> 409 INVALID_STATUS_TRANSITION
    const extraRes = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
      token: pharmacistToken,
      body: { quantity_dispensed: 1, client_request_id: 'req-extra-003' },
    });
    assert.equal(extraRes.status, 409);

    // 5. Patient history & Admin audit logs reflect dispensing
    const patHist = await request(ctx.baseUrl, 'GET', '/api/patients/1/history', { token: adminToken });
    assert.equal(patHist.status, 200);
    assert.equal(patHist.json.data.history.prescriptions[0].status, 'dispensed');
    assert.equal(patHist.json.data.history.prescriptions[0].dispensed_quantity, 9);

    const auditRes = await request(ctx.baseUrl, 'GET', '/api/admin/audit-logs?table_name=prescription_dispensations', {
      token: adminToken,
    });
    assert.equal(auditRes.status, 200);
    assert.equal(auditRes.json.data.items.length, 2);
  });

  it('supports dispensing reversal, enforces stock & invalid prescription checks, and rolls back failed transactions atomically', async () => {
    const state = ctx.mockDb.getState();

    // Create visit + prescription for drug 2 (Amoxicillin, qty 10)
    const vRes = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: recepToken,
      body: { patient_id: 1, department_id: 2, visit_type: 'OPD', initial_queue_status: 'waiting_triage' },
    });
    const visitId = vRes.json.data.visit.id;

    const rxRes = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, {
      token: doctorToken,
      body: { drug_id: 2, dose: '500mg', frequency: 'TID', duration_days: 5, quantity: 10 },
    });
    const rxId = rxRes.json.data.prescription.id;

    // Non-existent prescription -> 404
    const notFoundRes = await request(ctx.baseUrl, 'POST', '/api/pharmacy/prescriptions/99999/dispense', {
      token: pharmacistToken,
      body: { quantity_dispensed: 1 },
    });
    assert.equal(notFoundRes.status, 404);

    // Invalid quantity -> 400
    const badQtyRes = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
      token: pharmacistToken,
      body: { quantity_dispensed: 0 },
    });
    assert.equal(badQtyRes.status, 400);

    // Simulated transaction failure inside DB rolls back completely (stock stays 300, no dispensation stored)
    ctx.mockDb.setNextTransactionHook(async () => {
      throw new Error('Simulated DB transaction failure');
    });
    const txFailRes = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
      token: pharmacistToken,
      body: { quantity_dispensed: 5 },
    });
    assert.equal(txFailRes.status, 500);
    assert.equal(ctx.mockDb.getState().drugs.find((d) => d.id === 2).stock_qty, 300);
    assert.equal(ctx.mockDb.getState().prescription_dispensations.length, 0);

    // Insufficient stock check -> 409 INSUFFICIENT_STOCK
    ctx.mockDb.getState().drugs.find((d) => d.id === 2).stock_qty = 3;
    const stockFailRes = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
      token: pharmacistToken,
      body: { quantity_dispensed: 5 },
    });
    assert.equal(stockFailRes.status, 409);
    assert.equal(stockFailRes.json.error.code, 'INSUFFICIENT_STOCK');
    ctx.mockDb.getState().drugs.find((d) => d.id === 2).stock_qty = 300;

    // Dispense 4 then reverse cleanly
    const dispRes = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
      token: pharmacistToken,
      body: { quantity_dispensed: 4, notes: 'To be corrected' },
    });
    assert.equal(dispRes.status, 201);
    const dispId = dispRes.json.data.dispensation.id;
    assert.equal(ctx.mockDb.getState().drugs.find((d) => d.id === 2).stock_qty, 296);

    const revRes = await request(ctx.baseUrl, 'POST', `/api/pharmacy/dispensations/${dispId}/reverse`, {
      token: pharmacistToken,
      body: { reason: 'Wrong strength verified before handoff' },
    });
    assert.equal(revRes.status, 200);
    assert.equal(revRes.json.data.prescription.status, 'prescribed');
    assert.equal(revRes.json.data.prescription.dispensed_quantity, 0);
    assert.equal(revRes.json.data.prescription.drug_stock_qty, 300);

    // Reversing already reversed dispensation -> 409 ALREADY_REVERSED
    const dupRevRes = await request(ctx.baseUrl, 'POST', `/api/pharmacy/dispensations/${dispId}/reverse`, {
      token: pharmacistToken,
      body: { reason: 'Duplicate reversal attempt' },
    });
    assert.equal(dupRevRes.status, 409);
    assert.equal(dupRevRes.json.error.code, 'ALREADY_REVERSED');
  });

  it('grants Admin full pharmacy access (view, dispense, reverse) while blocking Receptionist/Nurse/Doctor and preserving cross-role boundaries', async () => {
    const vRes = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: recepToken,
      body: { patient_id: 1, department_id: 2, visit_type: 'OPD', initial_queue_status: 'waiting_triage' },
    });
    const visitId = vRes.json.data.visit.id;
    const rxRes = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, {
      token: doctorToken,
      body: { drug_id: 1, dose: '500mg', frequency: 'BID', quantity: 6 },
    });
    const rxId = rxRes.json.data.prescription.id;

    // 1. Admin CAN read Pharmacy dashboard, prescription queue, dispensations, and stock (pharmacy.view)
    for (const endpoint of [
      '/api/pharmacy/dashboard',
      '/api/pharmacy/prescriptions',
      `/api/pharmacy/prescriptions/${rxId}`,
      '/api/pharmacy/dispensations',
      '/api/pharmacy/drugs',
    ]) {
      const r = await request(ctx.baseUrl, 'GET', endpoint, { token: adminToken });
      assert.equal(r.status, 200, `Expected 200 pharmacy access for admin on ${endpoint}`);
    }

    // 2. Admin CAN dispense AND reverse dispensations (pharmacy.dispense) -> 201 & 200
    const adminDisp = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
      token: adminToken,
      body: { quantity_dispensed: 2, batch_number: 'ADM-B1' },
    });
    assert.equal(adminDisp.status, 201);
    assert.equal(adminDisp.json.data.prescription.status, 'partially_dispensed');

    const adminRev = await request(
      ctx.baseUrl,
      'POST',
      `/api/pharmacy/dispensations/${adminDisp.json.data.dispensation.id}/reverse`,
      { token: adminToken, body: { reason: 'Admin pharmacy reversal verification' } }
    );
    assert.equal(adminRev.status, 200);
    assert.equal(adminRev.json.data.prescription.status, 'prescribed');

    // 3. Receptionist, Nurse, and Doctor are blocked from ALL pharmacy view and dispense endpoints -> 403
    for (const [label, tok] of [
      ['receptionist', recepToken],
      ['nurse', nurseToken],
      ['doctor', doctorToken],
    ]) {
      const dash = await request(ctx.baseUrl, 'GET', '/api/pharmacy/dashboard', { token: tok });
      assert.equal(dash.status, 403, `Expected 403 dashboard for ${label}`);

      const list = await request(ctx.baseUrl, 'GET', '/api/pharmacy/prescriptions', { token: tok });
      assert.equal(list.status, 403, `Expected 403 list for ${label}`);

      const disp = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
        token: tok,
        body: { quantity_dispensed: 2 },
      });
      assert.equal(disp.status, 403, `Expected 403 dispense for ${label}`);
    }

    // Conversely, Pharmacist cannot create consultations, prescribe medications, record triage, or access admin users/roles -> 403
    for (const [method, endpoint, body] of [
      ['POST', `/api/clinical/visits/${visitId}/consultations`, { complaints: 'Unauthorized' }],
      ['POST', `/api/clinical/visits/${visitId}/prescriptions`, { drug_id: 1, dose: '500mg', frequency: 'OD', quantity: 5 }],
      ['POST', `/api/visits/${visitId}/triage`, { temperature: 37.0 }],
      ['GET', '/api/admin/users'],
      ['GET', '/api/admin/audit-logs'],
    ]) {
      const r = await request(ctx.baseUrl, method, endpoint, { token: pharmacistToken, body });
      assert.equal(r.status, 403, `Expected 403 for pharmacist ${method} ${endpoint}`);
    }
  });

  it('supports pharmacist Rx rejection/cancellation with reason, blocks cancel on partial dispense, exposes instructions & audit history, and logs blocked 403 access', async () => {
    const vRes = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: recepToken,
      body: { patient_id: 1, department_id: 2, visit_type: 'OPD', initial_queue_status: 'waiting_triage' },
    });
    const visitId = vRes.json.data.visit.id;
    const stockBefore = ctx.mockDb.getState().drugs.find((d) => d.id === 1).stock_qty;

    // Consultation + two prescriptions with instructions
    const conRes = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, {
      token: doctorToken,
      body: { complaints: 'Acute sinusitis' },
    });
    assert.equal(conRes.status, 201);
    const conId = conRes.json.data.consultation.id;

    const rx1Res = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, {
      token: doctorToken,
      body: {
        consultation_id: conId,
        drug_id: 1,
        dose: '500mg',
        frequency: 'TID',
        duration_days: 5,
        instructions: 'Take with warm water',
        quantity: 10,
      },
    });
    const rx2Res = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, {
      token: doctorToken,
      body: {
        consultation_id: conId,
        drug_id: 2,
        dose: '500mg',
        frequency: 'TID',
        duration_days: 3,
        instructions: 'PRN fever',
        quantity: 6,
      },
    });
    const rx1Id = rx1Res.json.data.prescription.id;
    const rx2Id = rx2Res.json.data.prescription.id;

    // 1. Detail exposes consultation_id & instructions
    const detRes = await request(ctx.baseUrl, 'GET', `/api/pharmacy/prescriptions/${rx1Id}`, { token: pharmacistToken });
    assert.equal(detRes.status, 200);
    assert.equal(detRes.json.data.prescription.consultation_id, conId);
    assert.equal(detRes.json.data.prescription.instructions, 'Take with warm water');

    // 2. Short/missing reason rejected (400)
    const badCancel = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rx1Id}/cancel`, {
      token: pharmacistToken,
      body: { reason: 'no' },
    });
    assert.equal(badCancel.status, 400);

    // 3. Valid Pharmacist rejection/cancellation -> status cancelled, reason + cancelled_by_name + audit_history
    const cancelRes = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rx1Id}/cancel`, {
      token: pharmacistToken,
      body: { reason: 'Patient reported beta-lactam allergy risk' },
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.json.data.prescription.status, 'cancelled');
    assert.equal(cancelRes.json.data.prescription.status_reason, 'Patient reported beta-lactam allergy risk');
    assert.ok(cancelRes.json.data.prescription.cancelled_by_name);
    assert.ok(cancelRes.json.data.audit_history.length >= 2);
    assert.equal(ctx.mockDb.getState().drugs.find((d) => d.id === 1).stock_qty, stockBefore);

    // 4. Partially dispensed Rx cannot be cancelled directly without reversal (409)
    const partDisp = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rx2Id}/dispense`, {
      token: pharmacistToken,
      body: { quantity_dispensed: 2 },
    });
    assert.equal(partDisp.status, 201);
    const blockedCancel = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rx2Id}/cancel`, {
      token: pharmacistToken,
      body: { reason: 'Attempt cancel after partial dispense' },
    });
    assert.equal(blockedCancel.status, 409);

    // 5. Blocked 403 dispense attempt by Doctor writes rbac_access_denied audit entry
    const unauthDisp = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rx2Id}/dispense`, {
      token: doctorToken,
      body: { quantity_dispensed: 1 },
    });
    assert.equal(unauthDisp.status, 403);
    const deniedAudits = ctx.mockDb
      .getState()
      .audit_logs.filter((a) => a.table_name === 'rbac_access_denied' && a.user_id === 4);
    assert.ok(deniedAudits.length >= 1, 'Expected 403 access attempt to be audited');
  });
});
