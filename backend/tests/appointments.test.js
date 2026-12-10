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

function getFutureDate(daysAhead = 2) {
  const dt = new Date();
  dt.setDate(dt.getDate() + daysAhead);
  return dt.toISOString().slice(0, 10);
}

describe('MEDLINK Milestone 6E — Appointments Management & Check-In Tests', () => {
  let ctx;
  let adminToken;
  let recepToken;
  let docToken;

  beforeEach(async () => {
    ctx = await setupIsolatedApp();
    adminToken = (await loginAs(ctx.baseUrl, 'admin@stmichel.rw', 'AdminTest123')).token;
    const state = ctx.mockDb.getState();
    // Grant Receptionist (role 2) appointments.view (37), create (38), update (39), cancel (40), visits.* (15,16,17)
    // Grant Doctor (role 4) appointments.view (37) only
    state.role_permissions.push(
      { role_id: 2, permission_id: 15 },
      { role_id: 2, permission_id: 16 },
      { role_id: 2, permission_id: 17 },
      { role_id: 2, permission_id: 37 },
      { role_id: 2, permission_id: 38 },
      { role_id: 2, permission_id: 39 },
      { role_id: 2, permission_id: 40 },
      { role_id: 4, permission_id: 37 }
    );
    recepToken = (await loginAs(ctx.baseUrl, 'hr@stmichel.rw', 'StaffTest123')).token;
    docToken = (await loginAs(ctx.baseUrl, 'doctor@stmichel.rw', 'StaffTest123')).token;
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('books appointments, prevents slot & patient duplicates, logs audit history, and checks in atomically to visits', async () => {
    const slotDate = getFutureDate(3);

    // 1. Receptionist books an appointment -> 201
    const bookRes = await request(ctx.baseUrl, 'POST', '/api/appointments', {
      token: recepToken,
      body: {
        patient_id: 1,
        department_id: 2,
        doctor_id: 4,
        service_id: 1,
        appointment_date: slotDate,
        appointment_time: '09:30',
        reason: 'Hypertension follow-up',
      },
    });
    assert.equal(bookRes.status, 201);
    const appt = bookRes.json.data.appointment;
    assert.match(appt.appointment_no, /^APT-\d{4}-[0-9A-F]{6}$/);
    assert.equal(appt.appointment_time, '09:30');
    assert.equal(appt.status, 'scheduled');

    // 2. Same patient same date+time -> 409 CONFLICT
    const dupPatientRes = await request(ctx.baseUrl, 'POST', '/api/appointments', {
      token: recepToken,
      body: {
        patient_id: 1,
        department_id: 2,
        appointment_date: slotDate,
        appointment_time: '09:30',
      },
    });
    assert.equal(dupPatientRes.status, 409);
    assert.equal(dupPatientRes.json.error.code, 'APPOINTMENT_CONFLICT');

    // 3. Past date booking -> 400
    const pastRes = await request(ctx.baseUrl, 'POST', '/api/appointments', {
      token: recepToken,
      body: {
        patient_id: 1,
        department_id: 2,
        appointment_date: '2020-01-15',
        appointment_time: '10:00',
      },
    });
    assert.equal(pastRes.status, 400);

    // 4. Confirm + Reschedule updates slot and appends audit logs
    const reschedRes = await request(ctx.baseUrl, 'PATCH', `/api/appointments/${appt.id}`, {
      token: recepToken,
      body: {
        status: 'confirmed',
        appointment_time: '10:30',
        reason: 'Moved to late morning clinic',
      },
    });
    assert.equal(reschedRes.status, 200);
    assert.equal(reschedRes.json.data.appointment.status, 'confirmed');
    assert.equal(reschedRes.json.data.appointment.appointment_time, '10:30');

    // 5. Detail endpoint returns audit history
    const detailRes = await request(ctx.baseUrl, 'GET', `/api/appointments/${appt.id}`, {
      token: docToken,
    });
    assert.equal(detailRes.status, 200);
    assert.ok(Array.isArray(detailRes.json.data.appointment.audit_history));
    assert.ok(detailRes.json.data.appointment.audit_history.length >= 2);

    // 6. Check-in creates linked visit atomically and sets appointment status = checked_in
    const checkInRes = await request(ctx.baseUrl, 'POST', `/api/appointments/${appt.id}/check-in`, {
      token: recepToken,
      body: {
        visit_type: 'OPD',
        payer_type: 'self_pay',
        initial_queue_status: 'waiting_triage',
        handoff_notes: 'Checked in from appointments desk',
      },
    });
    assert.equal(checkInRes.status, 201);
    assert.equal(checkInRes.json.data.appointment.status, 'checked_in');
    assert.equal(checkInRes.json.data.visit.appointment_id, appt.id);
    assert.equal(checkInRes.json.data.visit.visit_source, 'appointment');

    // 7. Re-checking in same checked_in appointment -> 409 CONFLICT
    const dupCheckIn = await request(ctx.baseUrl, 'POST', `/api/appointments/${appt.id}/check-in`, {
      token: recepToken,
      body: { visit_type: 'OPD' },
    });
    assert.equal(dupCheckIn.status, 409);
  });

  it('supports cancellation with reason, blocks mutations after cancel, and enforces strict RBAC', async () => {
    const slotDate = getFutureDate(4);

    // Doctor has appointments.view ONLY -> cannot book or cancel
    const docBookBlocked = await request(ctx.baseUrl, 'POST', '/api/appointments', {
      token: docToken,
      body: {
        patient_id: 1,
        department_id: 2,
        appointment_date: slotDate,
        appointment_time: '11:00',
      },
    });
    assert.equal(docBookBlocked.status, 403);

    // Admin creates appointment then cancels it with reason
    const bookRes = await request(ctx.baseUrl, 'POST', '/api/appointments', {
      token: adminToken,
      body: {
        patient_id: 1,
        department_id: 2,
        doctor_id: 4,
        appointment_date: slotDate,
        appointment_time: '11:00',
      },
    });
    assert.equal(bookRes.status, 201);
    const apptId = bookRes.json.data.appointment.id;

    // Missing cancellation reason -> 400
    const missingReason = await request(ctx.baseUrl, 'POST', `/api/appointments/${apptId}/cancel`, {
      token: recepToken,
      body: { cancellation_reason: 'no' },
    });
    assert.equal(missingReason.status, 400);

    const cancelRes = await request(ctx.baseUrl, 'POST', `/api/appointments/${apptId}/cancel`, {
      token: recepToken,
      body: { cancellation_reason: 'Patient requested postponement to next week' },
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.json.data.appointment.status, 'cancelled');
    assert.equal(
      cancelRes.json.data.appointment.cancellation_reason,
      'Patient requested postponement to next week'
    );

    // Cannot update cancelled appointment -> 409 INVALID_STATUS_TRANSITION
    const postCancelUpdate = await request(ctx.baseUrl, 'PATCH', `/api/appointments/${apptId}`, {
      token: recepToken,
      body: { status: 'confirmed' },
    });
    assert.equal(postCancelUpdate.status, 409);
  });
});
