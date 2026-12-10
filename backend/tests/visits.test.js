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

describe('MEDLINK Milestone 6C Phase B — Visits, Reception Queues & Nursing Triage Tests', () => {
  let ctx;
  let adminToken;
  let recepToken;

  beforeEach(async () => {
    ctx = await setupIsolatedApp();
    const adminLogin = await loginAs(ctx.baseUrl, 'admin@stmichel.rw', 'AdminTest123');
    adminToken = adminLogin.token;
    const recepLogin = await loginAs(ctx.baseUrl, 'hr@stmichel.rw', 'StaffTest123');
    recepToken = recepLogin.token;
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('opens a walk-in visit, prevents duplicate active visits, manages queue transitions, and records chronological triage history', async () => {
    // 1. Open walk-in visit for patient 1 -> 201 Created
    const openRes = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: adminToken,
      body: {
        patient_id: 1,
        department_id: 2,
        visit_type: 'OPD',
        visit_source: 'walk_in',
        initial_queue_status: 'waiting_triage',
      },
    });
    assert.equal(openRes.status, 201);
    const visit = openRes.json.data.visit;
    assert.match(visit.visit_no, /^VST-\d{4}-[0-9A-F]{6}$/);
    assert.equal(visit.queue_status, 'waiting_triage');
    assert.equal(visit.status, 'pending');
    assert.equal(visit.department_name, 'OPD_50%');

    // 2. Opening a second active visit for same patient -> 409 ACTIVE_VISIT_EXISTS
    const dupVisitRes = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: adminToken,
      body: {
        patient_id: 1,
        department_id: 2,
        visit_type: 'EMERGENCY',
      },
    });
    assert.equal(dupVisitRes.status, 409);
    assert.equal(dupVisitRes.json.error.code, 'ACTIVE_VISIT_EXISTS');

    // 3. Invalid queue transition waiting_triage -> completed (skipping care/doc) -> 409 INVALID_STATUS_TRANSITION
    const badTransition = await request(ctx.baseUrl, 'PATCH', `/api/visits/${visit.id}/queue`, {
      token: adminToken,
      body: { queue_status: 'completed' },
    });
    assert.equal(badTransition.status, 409);
    assert.equal(badTransition.json.error.code, 'INVALID_STATUS_TRANSITION');

    // 4. Valid transition waiting_triage -> in_triage
    const toTriage = await request(ctx.baseUrl, 'PATCH', `/api/visits/${visit.id}/queue`, {
      token: adminToken,
      body: { queue_status: 'in_triage' },
    });
    assert.equal(toTriage.status, 200);
    assert.equal(toTriage.json.data.visit.queue_status, 'in_triage');
    assert.equal(toTriage.json.data.visit.status, 'in_progress');

    // 5. Record two sequential nursing triage assessments and confirm BOTH are preserved in chronological history
    const tri1 = await request(ctx.baseUrl, 'POST', `/api/visits/${visit.id}/triage`, {
      token: adminToken,
      body: {
        bp_systolic: 138,
        bp_diastolic: 88,
        heart_rate: 84,
        temperature: 37.9,
        spo2: 97,
        notes: 'Initial intake headache and mild fever',
        urgent: false,
      },
    });
    assert.equal(tri1.status, 201);
    assert.equal(tri1.json.data.visit.queue_status, 'awaiting_doctor');

    const tri2 = await request(ctx.baseUrl, 'POST', `/api/visits/${visit.id}/triage`, {
      token: adminToken,
      body: {
        bp_systolic: 150,
        bp_diastolic: 95,
        heart_rate: 96,
        temperature: 38.4,
        spo2: 95,
        notes: 'Repeat reading showing rising BP and fever',
        urgent: true,
        sent_to_doctor_id: 4,
      },
    });
    assert.equal(tri2.status, 201);
    assert.equal(tri2.json.data.visit.triage_count, 2);
    assert.equal(tri2.json.data.visit.triage_history.length, 2);
    assert.equal(tri2.json.data.visit.assigned_doctor_id, 4);

    // 6. Triage records also reflect on Patient Profile history
    const patHist = await request(ctx.baseUrl, 'GET', '/api/patients/1/history', {
      token: adminToken,
    });
    assert.equal(patHist.status, 200);
    assert.equal(patHist.json.data.history.triage_restricted, false);
    assert.equal(patHist.json.data.history.triage_records.length, 2);
  });

  it('supports appointment-based visit check-in and rejects invalid or duplicate appointment intake', async () => {
    // Appointment #2 in mockDb is 'scheduled' (not yet checked in) for doctor 4 / dept 2
    const state = ctx.mockDb.getState();
    state.appointments[1].patient_id = 1;

    const eligRes = await request(ctx.baseUrl, 'GET', '/api/visits/eligible-appointments?patient_id=1', {
      token: adminToken,
    });
    assert.equal(eligRes.status, 200);
    assert.equal(eligRes.json.data.appointments.length, 1);

    const openAppt = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: adminToken,
      body: {
        patient_id: 1,
        visit_source: 'appointment',
        appointment_id: 2,
      },
    });
    assert.equal(openAppt.status, 201);
    assert.equal(openAppt.json.data.visit.visit_source, 'appointment');
    assert.equal(openAppt.json.data.visit.department_id, 2);
    assert.equal(openAppt.json.data.visit.assigned_doctor_id, 4);
    assert.equal(state.appointments[1].status, 'checked_in');

    // Complete that visit, then attempt to open ANOTHER visit referencing already-checked-in appointment #2
    await request(ctx.baseUrl, 'PATCH', `/api/visits/${openAppt.json.data.visit.id}/queue`, {
      token: adminToken,
      body: { queue_status: 'awaiting_doctor' },
    });
    const completeRes = await request(ctx.baseUrl, 'PATCH', `/api/visits/${openAppt.json.data.visit.id}/queue`, {
      token: adminToken,
      body: { queue_status: 'completed' },
    });
    assert.equal(completeRes.status, 200);

    const dupApptVisit = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: adminToken,
      body: {
        patient_id: 1,
        visit_source: 'appointment',
        appointment_id: 2,
      },
    });
    assert.equal(dupApptVisit.status, 409);
  });

  it('enforces granular reception vs nursing triage permissions cleanly', async () => {
    const state = ctx.mockDb.getState();
    // Grant receptionist (role 2) visits.view (15), visits.create (16), visits.manage_queue (17) ONLY (no triage.*)
    state.role_permissions.push(
      { role_id: 2, permission_id: 15 },
      { role_id: 2, permission_id: 16 },
      { role_id: 2, permission_id: 17 }
    );

    const recepOpen = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: recepToken,
      body: { patient_id: 1, department_id: 2, visit_type: 'OPD' },
    });
    assert.equal(recepOpen.status, 201);
    const vid = recepOpen.json.data.visit.id;

    // Receptionist CANNOT view or record nursing triage vitals -> 403 / triage_restricted
    const recepTriageGet = await request(ctx.baseUrl, 'GET', `/api/visits/${vid}/triage`, {
      token: recepToken,
    });
    assert.equal(recepTriageGet.status, 403);

    const recepTriagePost = await request(ctx.baseUrl, 'POST', `/api/visits/${vid}/triage`, {
      token: recepToken,
      body: { bp_systolic: 120, bp_diastolic: 80 },
    });
    assert.equal(recepTriagePost.status, 403);

    const visitDetailForRecep = await request(ctx.baseUrl, 'GET', `/api/visits/${vid}`, {
      token: recepToken,
    });
    assert.equal(visitDetailForRecep.status, 200);
    assert.equal(visitDetailForRecep.json.data.visit.triage_restricted, true);

    // Grant Nurse (role 3 -> doctor@stmichel uses role 4, reassign or grant role 4 triage.* ONLY)
    state.role_permissions.push({ role_id: 4, permission_id: 18 }, { role_id: 4, permission_id: 19 });
    const nurseLogin = await loginAs(ctx.baseUrl, 'doctor@stmichel.rw', 'StaffTest123');

    // Nurse with triage.view + triage.record CAN capture vitals, CANNOT open visits or mutate reception queue without visits.*
    const nurseTriagePost = await request(ctx.baseUrl, 'POST', `/api/visits/${vid}/triage`, {
      token: nurseLogin.token,
      body: { temperature: 36.7, spo2: 99, notes: 'Routine vitals stable' },
    });
    assert.equal(nurseTriagePost.status, 201);

    const nurseOpenBlocked = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: nurseLogin.token,
      body: { patient_id: 1, department_id: 2 },
    });
    assert.equal(nurseOpenBlocked.status, 403);
  });

  it('captures Milestone 6E visit payer/service/handoff fields, emergency urgency triage, and preserves doctor note boundaries', async () => {
    const state = ctx.mockDb.getState();
    // Grant Nurse (role 3) standard nursing permissions: patients.view(12), visits.view(15), triage.view(18), triage.record(19), consultations.view(20)
    // Add temporary nurse account (user id 99)
    const bcrypt = require('bcryptjs');
    state.users.push({
      id: 99,
      full_name: 'Triage Nurse',
      email: 'nurse6e@stmichel.rw',
      password_hash: bcrypt.hashSync('StaffTest123', 4),
      department_id: 2,
      is_active: 1,
    });
    state.user_roles.push({
      id: 999,
      user_id: 99,
      role_id: 3,
      scope_type: 'unassigned',
      facility_id: null,
      department_id: null,
      is_active: 1,
    });
    state.role_permissions.push(
      { role_id: 3, permission_id: 12 },
      { role_id: 3, permission_id: 15 },
      { role_id: 3, permission_id: 18 },
      { role_id: 3, permission_id: 19 },
      { role_id: 3, permission_id: 20 }
    );
    const nurseToken = (await loginAs(ctx.baseUrl, 'nurse6e@stmichel.rw', 'StaffTest123')).token;

    const openRes = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: adminToken,
      body: {
        patient_id: 1,
        department_id: 2,
        visit_type: 'EMERGENCY',
        service_id: 1,
        payer_type: 'insurance',
        handoff_notes: 'Immediate triage priority from front desk',
        initial_queue_status: 'waiting_triage',
      },
    });
    assert.equal(openRes.status, 201);
    const visit = openRes.json.data.visit;
    assert.equal(visit.visit_type, 'EMERGENCY');
    assert.equal(visit.payer_type, 'insurance');
    assert.equal(visit.handoff_notes, 'Immediate triage priority from front desk');
    assert.equal(visit.assigned_by_name, 'Primary Admin');

    // Invalid pain_score (> 10) -> 400 VALIDATION_ERROR
    const badPain = await request(ctx.baseUrl, 'POST', `/api/visits/${visit.id}/triage`, {
      token: nurseToken,
      body: { pain_score: 14, presenting_symptoms: 'Severe chest pain' },
    });
    assert.equal(badPain.status, 400);

    // Valid emergency triage with pain_score, presenting_symptoms, referred_department_id
    const goodTriage = await request(ctx.baseUrl, 'POST', `/api/visits/${visit.id}/triage`, {
      token: nurseToken,
      body: {
        bp_systolic: 155,
        bp_diastolic: 96,
        heart_rate: 108,
        spo2: 93,
        pain_score: 8,
        presenting_symptoms: 'Acute shortness of breath and chest tightness',
        notes: 'Escalated immediately to clinician bay 1',
        urgency_category: 'emergency',
        referred_department_id: 2,
        sent_to_doctor_id: 4,
      },
    });
    assert.equal(goodTriage.status, 201);
    const tri = goodTriage.json.data.triage;
    assert.equal(tri.pain_score, 8);
    assert.equal(tri.urgency_category, 'emergency');
    assert.equal(tri.urgent, true);
    assert.equal(tri.referred_department_id, 2);

    // Nurse CANNOT edit or create doctor consultation notes -> 403 FORBIDDEN
    const nurseCreateConsult = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visit.id}/consultations`, {
      token: nurseToken,
      body: { chief_complaint: 'Unauthorized note attempt' },
    });
    assert.equal(nurseCreateConsult.status, 403);
  });
});
