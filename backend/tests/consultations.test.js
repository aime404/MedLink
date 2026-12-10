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

describe('MEDLINK Milestone 6C Phase C — Doctor Consultation, Diagnosis, Prescriptions & Orders Tests', () => {
  let ctx;
  let adminToken;
  let recepToken;
  let doctorToken;

  beforeEach(async () => {
    ctx = await setupIsolatedApp();
    const state = ctx.mockDb.getState();
    // Apply Phase B/C least-privilege permission matrix explicitly for RBAC verification:
    // Role 2 (receptionist): patients.* (12,13,14) + visits.* (15,16,17)
    // Role 4 (doctor): patients.view (12), visits.view (15), triage.view (18), consultations.* (20,21,22), prescriptions.create (23), orders.create (24)
    state.role_permissions.push(
      { role_id: 2, permission_id: 12 },
      { role_id: 2, permission_id: 13 },
      { role_id: 2, permission_id: 14 },
      { role_id: 2, permission_id: 15 },
      { role_id: 2, permission_id: 16 },
      { role_id: 2, permission_id: 17 },
      { role_id: 4, permission_id: 12 },
      { role_id: 4, permission_id: 15 },
      { role_id: 4, permission_id: 18 },
      { role_id: 4, permission_id: 20 },
      { role_id: 4, permission_id: 21 },
      { role_id: 4, permission_id: 22 },
      { role_id: 4, permission_id: 23 },
      { role_id: 4, permission_id: 24 }
    );

    adminToken = (await loginAs(ctx.baseUrl, 'admin@stmichel.rw', 'AdminTest123')).token;
    recepToken = (await loginAs(ctx.baseUrl, 'hr@stmichel.rw', 'StaffTest123')).token;
    doctorToken = (await loginAs(ctx.baseUrl, 'doctor@stmichel.rw', 'StaffTest123')).token;
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('executes complete doctor consultation lifecycle: queue -> notes -> diagnoses -> prescriptions -> service orders -> completion', async () => {
    // 1. Receptionist opens visit & checks patient into queue
    const visitRes = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: recepToken,
      body: { patient_id: 1, department_id: 2, visit_type: 'OPD', initial_queue_status: 'waiting_triage' },
    });
    assert.equal(visitRes.status, 201);
    const visitId = visitRes.json.data.visit.id;

    // 2. Nurse/Admin records nursing triage moving visit to awaiting_doctor
    const triRes = await request(ctx.baseUrl, 'POST', `/api/visits/${visitId}/triage`, {
      token: adminToken,
      body: { bp_systolic: 126, bp_diastolic: 82, temperature: 38.2, notes: 'Fever 2 days', urgent: false },
    });
    assert.equal(triRes.status, 201);
    assert.equal(triRes.json.data.visit.queue_status, 'awaiting_doctor');

    // 3. Cannot complete consultation before recording consultation note -> 409 CONSULTATION_REQUIRED
    const earlyComplete = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/complete`, {
      token: doctorToken,
      body: { discharge_status: 'recovered' },
    });
    assert.equal(earlyComplete.status, 409);
    assert.equal(earlyComplete.json.error.code, 'CONSULTATION_REQUIRED');

    // 4. Doctor sees visit in /api/clinical/doctor-queue and loads clinical workspace
    const queueRes = await request(ctx.baseUrl, 'GET', '/api/clinical/doctor-queue', {
      token: doctorToken,
    });
    assert.equal(queueRes.status, 200);
    assert.equal(queueRes.json.data.visits[0].id, visitId);

    const wsRes = await request(ctx.baseUrl, 'GET', `/api/clinical/visits/${visitId}/workspace`, {
      token: doctorToken,
    });
    assert.equal(wsRes.status, 200);
    assert.equal(wsRes.json.data.visit.triage_history.length, 1);

    // 5. Doctor creates consultation with initial primary diagnosis -> transitions queue to in_consultation
    const createCon = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, {
      token: doctorToken,
      body: {
        complaints: 'Intermittent fever and malaise for 48 hours',
        physical_exam: 'Alert, febrile 38.2C, chest clear',
        clinical_notes: 'Suspected uncomplicated malaria; confirm via lab smear',
        treatment_plan: 'Order malaria lab test + antipyretic',
        diagnoses: [{ diagnosis_id: 1, is_primary: true }],
      },
    });
    assert.equal(createCon.status, 201);
    const consultation = createCon.json.data.consultation;
    assert.equal(consultation.diagnoses.length, 1);
    assert.equal(consultation.diagnoses[0].is_primary, true);
    assert.deepEqual(consultation.physical_exam, { findings: 'Alert, febrile 38.2C, chest clear' });

    // 6. Doctor adds secondary diagnosis and edits own consultation notes
    const addDiag = await request(ctx.baseUrl, 'POST', `/api/clinical/consultations/${consultation.id}/diagnoses`, {
      token: doctorToken,
      body: { diagnosis_id: 2, is_primary: false },
    });
    assert.equal(addDiag.status, 201);
    assert.equal(addDiag.json.data.consultation.diagnoses.length, 2);

    // Duplicate diagnosis prevented -> 409 DUPLICATE_DIAGNOSIS
    const dupDiag = await request(ctx.baseUrl, 'POST', `/api/clinical/consultations/${consultation.id}/diagnoses`, {
      token: doctorToken,
      body: { diagnosis_id: 1 },
    });
    assert.equal(dupDiag.status, 409);
    assert.equal(dupDiag.json.error.code, 'DUPLICATE_DIAGNOSIS');

    // Non-author peer doctor cannot overwrite author doctor's note -> 403 FORBIDDEN; Admin CAN edit active consultations
    const peerDocState = ctx.mockDb.getState();
    peerDocState.user_roles.push({ user_id: 2, role_id: 4 }); // temporarily only check pure peer doctor without admin via user 5 active
    const user5 = peerDocState.users.find((u) => u.id === 5);
    user5.is_active = 1;
    const peerDoctorToken = (await loginAs(ctx.baseUrl, 'inactive@stmichel.rw', 'StaffTest123')).token;
    const peerEditBlocked = await request(ctx.baseUrl, 'PATCH', `/api/clinical/consultations/${consultation.id}`, {
      token: peerDoctorToken,
      body: { clinical_notes: 'Unauthorized peer doctor overwrite' },
    });
    assert.equal(peerEditBlocked.status, 403);
    user5.is_active = 0;

    // Admin has full operational access across consultations -> 200 OK
    const adminEditOk = await request(ctx.baseUrl, 'PATCH', `/api/clinical/consultations/${consultation.id}`, {
      token: adminToken,
      body: { clinical_notes: 'Administrator oversight correction' },
    });
    assert.equal(adminEditOk.status, 200);
    assert.equal(adminEditOk.json.data.consultation.clinical_notes, 'Administrator oversight correction');

    // Author doctor updates own note cleanly
    const authorEditOk = await request(ctx.baseUrl, 'PATCH', `/api/clinical/consultations/${consultation.id}`, {
      token: doctorToken,
      body: { clinical_notes: 'Updated assessment pending lab smear results' },
    });
    assert.equal(authorEditOk.status, 200);
    assert.equal(authorEditOk.json.data.consultation.clinical_notes, 'Updated assessment pending lab smear results');

    // 7. Doctor prescribes medication and places lab + imaging service orders
    const rxRes = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, {
      token: doctorToken,
      body: { drug_id: 1, dose: '500mg', frequency: 'TID', duration_days: 3, quantity: 9 },
    });
    assert.equal(rxRes.status, 201);
    assert.equal(rxRes.json.data.prescription.unit_price, 100);
    assert.equal(rxRes.json.data.prescription.status, 'prescribed');

    const labOrder = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
      token: doctorToken,
      body: { service_id: 1, quantity: 1 },
    });
    assert.equal(labOrder.status, 201);
    assert.equal(labOrder.json.data.service_order.service_type, 'lab');

    const imgOrder = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
      token: doctorToken,
      body: { service_id: 2, quantity: 1 },
    });
    assert.equal(imgOrder.status, 201);
    assert.equal(imgOrder.json.data.service_order.service_type, 'imaging');

    // 8. Complete consultation & verify patient history + post-closure lock
    const completeRes = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/complete`, {
      token: doctorToken,
      body: { discharge_status: 'recovered' },
    });
    assert.equal(completeRes.status, 200);
    assert.equal(completeRes.json.data.visit.status, 'completed');
    assert.equal(completeRes.json.data.visit.queue_status, 'completed');

    // Post-completion clinical mutation blocked -> 409 VISIT_NOT_ACTIVE
    const postCloseRx = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, {
      token: doctorToken,
      body: { drug_id: 2, dose: '500mg', frequency: 'BID', quantity: 10 },
    });
    assert.equal(postCloseRx.status, 409);
    assert.equal(postCloseRx.json.error.code, 'VISIT_NOT_ACTIVE');

    // Patient profile history integrates consultation, diagnoses, prescriptions, and orders
    const patHist = await request(ctx.baseUrl, 'GET', '/api/patients/1/history', {
      token: doctorToken,
    });
    assert.equal(patHist.status, 200);
    assert.equal(patHist.json.data.history.consultations.length, 1);
    assert.equal(patHist.json.data.history.prescriptions.length, 1);
    assert.equal(patHist.json.data.history.service_orders.length, 2);
  });

  it('enforces strict role-based separation between Receptionist, Nurse, and Doctor', async () => {
    const state = ctx.mockDb.getState();
    // Create visit cleanly as receptionist
    const vRes = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: recepToken,
      body: { patient_id: 1, department_id: 2, visit_type: 'OPD' },
    });
    const vid = vRes.json.data.visit.id;

    // 1. Receptionist blocked from doctor queue, consultations, prescriptions, service orders -> 403
    for (const [method, endpoint, body] of [
      ['GET', '/api/clinical/doctor-queue'],
      ['POST', `/api/clinical/visits/${vid}/consultations`, { complaints: 'test' }],
      ['POST', `/api/clinical/visits/${vid}/prescriptions`, { drug_id: 1, dose: '1', frequency: 'QD', quantity: 1 }],
      ['POST', `/api/clinical/visits/${vid}/service-orders`, { service_id: 1 }],
    ]) {
      const r = await request(ctx.baseUrl, method, endpoint, { token: recepToken, body });
      assert.equal(r.status, 403, `Expected 403 for receptionist ${method} ${endpoint}`);
    }

    // 2. Doctor blocked from creating/managing reception visits or recording nursing triage -> 403
    const docOpenVisit = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: doctorToken,
      body: { patient_id: 1, department_id: 2 },
    });
    assert.equal(docOpenVisit.status, 403);

    const docTriage = await request(ctx.baseUrl, 'POST', `/api/visits/${vid}/triage`, {
      token: doctorToken,
      body: { temperature: 37.0 },
    });
    assert.equal(docTriage.status, 403);

    // 3. Nurse (give inactive=0->1 check user #3 nurse perms: patients.view, visits.view, triage.view, triage.record, consultations.view)
    // Temporarily give user #3 nurse role (role 3) ONLY
    state.user_roles = state.user_roles.filter((ur) => ur.user_id !== 3);
    state.user_roles.push({ user_id: 3, role_id: 3 });
    state.role_permissions.push(
      { role_id: 3, permission_id: 12 },
      { role_id: 3, permission_id: 15 },
      { role_id: 3, permission_id: 18 },
      { role_id: 3, permission_id: 19 },
      { role_id: 3, permission_id: 20 }
    );
    const nurseToken = (await loginAs(ctx.baseUrl, 'hr@stmichel.rw', 'StaffTest123')).token;

    // Nurse CAN read clinical workspace and record triage, CANNOT create consultations/prescriptions/orders -> 403
    const nurseTri = await request(ctx.baseUrl, 'POST', `/api/visits/${vid}/triage`, {
      token: nurseToken,
      body: { spo2: 99, temperature: 36.8 },
    });
    assert.equal(nurseTri.status, 201);

    const nurseWs = await request(ctx.baseUrl, 'GET', `/api/clinical/visits/${vid}/workspace`, {
      token: nurseToken,
    });
    assert.equal(nurseWs.status, 200);

    const nurseConBlocked = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${vid}/consultations`, {
      token: nurseToken,
      body: { clinical_notes: 'Nurse trying to author doctor consult' },
    });
    assert.equal(nurseConBlocked.status, 403);

    const nurseRxBlocked = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${vid}/prescriptions`, {
      token: nurseToken,
      body: { drug_id: 1, dose: '500mg', frequency: 'TID', quantity: 5 },
    });
    assert.equal(nurseRxBlocked.status, 403);
  });

  it('supports Milestone 6F structured documentation, provisional/differential/final diagnoses, finalization lock, formal amendments, cross-patient isolation & rollback', async () => {
    const state = ctx.mockDb.getState();
    const bcrypt = require('bcryptjs');
    // Seed a second doctor (user 88) & second patient (patient 2, visit 3) to test peer-doctor & cross-patient isolation
    state.users.push({
      id: 88,
      full_name: 'Peer Doctor Two',
      email: 'doctor2@stmichel.rw',
      password_hash: bcrypt.hashSync('StaffTest123', 4),
      department_id: 2,
      is_active: 1,
    });
    state.user_roles.push({
      id: 888,
      user_id: 88,
      role_id: 4,
      scope_type: 'unassigned',
      facility_id: null,
      department_id: null,
      is_active: 1,
    });
    state.patients.push({
      id: 2,
      patient_no: 'PAT-DEMO-0002',
      full_name: 'Jean Bosco',
      sex: 'M',
      date_of_birth: '1985-06-12',
    });

    const doctor2Token = (await loginAs(ctx.baseUrl, 'doctor2@stmichel.rw', 'StaffTest123')).token;

    const v1Res = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: recepToken,
      body: { patient_id: 1, department_id: 2, visit_type: 'OPD' },
    });
    assert.equal(v1Res.status, 201);
    const v1Id = v1Res.json.data.visit.id;

    const v2Res = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: recepToken,
      body: { patient_id: 2, department_id: 2, visit_type: 'OPD' },
    });
    assert.equal(v2Res.status, 201);
    const v2Id = v2Res.json.data.visit.id;

    // 1. Searchable diagnosis catalog (ICD-11 readiness)
    const searchCat = await request(ctx.baseUrl, 'GET', '/api/clinical/catalogs?diag_search=Malaria', {
      token: doctorToken,
    });
    assert.equal(searchCat.status, 200);
    assert.equal(searchCat.json.data.diagnoses.length, 1);

    // 2. Cross-patient workspace guard (?patient_id=2 on visit for patient 1 -> 403 PATIENT_VISIT_MISMATCH)
    const crossPatWs = await request(
      ctx.baseUrl,
      'GET',
      `/api/clinical/visits/${v1Id}/workspace?patient_id=2`,
      { token: doctorToken }
    );
    assert.equal(crossPatWs.status, 403);
    assert.equal(crossPatWs.json.error.code, 'PATIENT_VISIT_MISMATCH');

    // 3. Create structured Draft consultation with provisional diagnosis
    const draftRes = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${v1Id}/consultations`, {
      token: doctorToken,
      body: {
        patient_id: 1,
        complaints: 'Fever and headache for 3 days',
        history_of_present_illness: 'Started with evening chills and fatigue',
        medical_history: 'Mild intermittent asthma',
        surgical_history: 'None',
        family_history: 'Father with hypertension',
        current_medications: 'Salbutamol PRN',
        physical_exam: 'Chest clear, no splenomegaly',
        clinical_findings: 'Temp 38.5C, mucous membranes pink',
        assessment: 'Suspected uncomplicated malaria vs viral syndrome',
        clinical_notes: 'Await rapid malaria smear before definitive treatment',
        treatment_plan: 'Antipyretic therapy and RDT confirmation',
        followup_instructions: 'Return immediately if persistent vomiting or confusion',
        status: 'draft',
        diagnoses: [
          {
            diagnosis_id: 1,
            diagnosis_type: 'provisional',
            is_primary: true,
            notes: 'Awaiting malaria RDT',
          },
        ],
      },
    });
    assert.equal(draftRes.status, 201);
    const con = draftRes.json.data.consultation;
    assert.equal(con.status, 'draft');
    assert.equal(con.history_of_present_illness, 'Started with evening chills and fatigue');
    assert.equal(con.followup_instructions, 'Return immediately if persistent vomiting or confusion');
    assert.equal(con.diagnoses[0].diagnosis_type, 'provisional');

    // 4. Add differential diagnosis and promote primary diagnosis to 'final' while draft
    const diffRes = await request(ctx.baseUrl, 'POST', `/api/clinical/consultations/${con.id}/diagnoses`, {
      token: doctorToken,
      body: { diagnosis_id: 2, diagnosis_type: 'differential', is_primary: false, notes: 'Rule out HTN' },
    });
    assert.equal(diffRes.status, 201);
    assert.equal(diffRes.json.data.consultation.diagnoses.length, 2);

    const promoteRes = await request(ctx.baseUrl, 'PATCH', `/api/clinical/consultations/${con.id}/diagnoses/1`, {
      token: doctorToken,
      body: { diagnosis_type: 'final', is_primary: true, notes: 'Confirmed by positive RDT' },
    });
    assert.equal(promoteRes.status, 200);
    assert.equal(
      promoteRes.json.data.consultation.diagnoses.find((d) => d.diagnosis_id === 1).diagnosis_type,
      'final'
    );

    // 5. Prescriptions & service orders: cross-visit consultation_id blocked; valid link preserves stock_qty
    const stockBefore = state.drugs.find((d) => d.id === 1).stock_qty;
    const crossConRx = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${v2Id}/prescriptions`, {
      token: doctorToken,
      body: { consultation_id: con.id, drug_id: 1, dose: '500mg', frequency: 'TID', quantity: 6 },
    });
    assert.equal(crossConRx.status, 403);
    assert.equal(crossConRx.json.error.code, 'VISIT_CONSULTATION_MISMATCH');

    const rxOk = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${v1Id}/prescriptions`, {
      token: doctorToken,
      body: {
        consultation_id: con.id,
        drug_id: 1,
        dose: '500mg',
        frequency: 'TID',
        duration_days: 5,
        instructions: 'Take after meals',
        quantity: 15,
      },
    });
    assert.equal(rxOk.status, 201);
    assert.equal(rxOk.json.data.prescription.instructions, 'Take after meals');
    assert.equal(rxOk.json.data.prescription.consultation_id, con.id);
    assert.equal(state.drugs.find((d) => d.id === 1).stock_qty, stockBefore, 'Doctor Rx must not deduct pharmacy stock');

    const ordOk = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${v1Id}/service-orders`, {
      token: doctorToken,
      body: {
        consultation_id: con.id,
        service_id: 1,
        priority: 'urgent',
        clinical_notes: 'Check hemoglobin & parasite density',
      },
    });
    assert.equal(ordOk.status, 201);
    assert.equal(ordOk.json.data.service_order.clinical_notes, 'Check hemoglobin & parasite density');
    assert.equal(ordOk.json.data.service_order.workflow_stage, 'pending');

    // 6. Finalize consultation -> locks against silent PATCH / diagnosis deletion -> Peer doctor cannot amend (403)
    const finRes = await request(ctx.baseUrl, 'POST', `/api/clinical/consultations/${con.id}/finalize`, {
      token: doctorToken,
      body: { visit_id: v1Id, patient_id: 1 },
    });
    assert.equal(finRes.status, 200);
    assert.equal(finRes.json.data.consultation.status, 'finalized');
    assert.ok(finRes.json.data.consultation.finalized_at);

    const silentOverwrite = await request(ctx.baseUrl, 'PATCH', `/api/clinical/consultations/${con.id}`, {
      token: doctorToken,
      body: { clinical_notes: 'Silent overwrite attempt' },
    });
    assert.equal(silentOverwrite.status, 409);
    assert.equal(silentOverwrite.json.error.code, 'CONSULTATION_FINALIZED');

    const silentDiagDel = await request(ctx.baseUrl, 'DELETE', `/api/clinical/consultations/${con.id}/diagnoses/2`, {
      token: doctorToken,
    });
    assert.equal(silentDiagDel.status, 409);

    const peerAmendBlocked = await request(ctx.baseUrl, 'POST', `/api/clinical/consultations/${con.id}/amend`, {
      token: doctor2Token,
      body: { reason: 'Peer doctor trying to overwrite finalized note', assessment: 'Altered by peer' },
    });
    assert.equal(peerAmendBlocked.status, 403);

    // 7. Author submits formal amendment with reason -> preserves previous_snapshot + records audit trail
    const amendOk = await request(ctx.baseUrl, 'POST', `/api/clinical/consultations/${con.id}/amend`, {
      token: doctorToken,
      body: {
        reason: 'Updated treatment plan after positive rapid malaria test confirmation',
        assessment: 'Confirmed uncomplicated falciparum malaria',
        treatment_plan: 'Initiate artemether-lumefantrine per facility protocol and paracetamol PRN',
      },
    });
    assert.equal(amendOk.status, 200);
    const amended = amendOk.json.data.consultation;
    assert.equal(amended.status, 'amended');
    assert.equal(amended.amendment_count, 1);
    assert.equal(amended.amendments.length, 1);
    assert.equal(amended.amendments[0].previous_snapshot.assessment, 'Suspected uncomplicated malaria vs viral syndrome');
    assert.equal(amended.amendments[0].amended_fields.assessment.after, 'Confirmed uncomplicated falciparum malaria');

    // 8. Transaction rollback safety when amending fails mid-transaction
    ctx.mockDb.setNextTransactionHook(() => {
      throw new Error('Simulated clinical transaction failure');
    });
    const rollbackRes = await request(ctx.baseUrl, 'POST', `/api/clinical/consultations/${con.id}/amend`, {
      token: doctorToken,
      body: { reason: 'Should roll back cleanly', followup_instructions: 'Modified instructions' },
    });
    assert.equal(rollbackRes.status, 500);
    const afterRollback = await request(ctx.baseUrl, 'GET', `/api/clinical/consultations/${con.id}`, {
      token: doctorToken,
    });
    assert.equal(afterRollback.status, 200);
    assert.equal(afterRollback.json.data.consultation.amendment_count, 1);
  });

  it('tracks live pharmacy dispensing progress and restricts doctor report access strictly to released lab & imaging findings', async () => {
    const state = ctx.mockDb.getState();
    // Add lab, clinical_director, imaging, pharmacist permissions cleanly inside state for this E2E unit check
    state.role_permissions.push(
      { role_id: 1, permission_id: 25 },
      { role_id: 1, permission_id: 26 },
      { role_id: 1, permission_id: 27 },
      { role_id: 1, permission_id: 28 },
      { role_id: 1, permission_id: 29 },
      { role_id: 1, permission_id: 30 },
      { role_id: 1, permission_id: 31 },
      { role_id: 1, permission_id: 32 },
      { role_id: 1, permission_id: 33 },
      { role_id: 1, permission_id: 34 }
    );

    const vRes = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: recepToken,
      body: { patient_id: 1, department_id: 2, visit_type: 'OPD', initial_queue_status: 'waiting_triage' },
    });
    const visitId = vRes.json.data.visit.id;

    const conRes = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, {
      token: doctorToken,
      body: { complaints: 'Fever and productive cough' },
    });
    const conId = conRes.json.data.consultation.id;

    const rxRes = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, {
      token: doctorToken,
      body: { consultation_id: conId, drug_id: 1, dose: '500mg', frequency: 'TID', duration_days: 5, quantity: 6 },
    });
    const rxId = rxRes.json.data.prescription.id;

    const labRes = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
      token: doctorToken,
      body: { consultation_id: conId, service_id: 1, priority: 'stat', clinical_notes: 'Baseline Hb check' },
    });
    const labOrderId = labRes.json.data.service_order.id;

    const imgRes = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
      token: doctorToken,
      body: { consultation_id: conId, service_id: 2, priority: 'routine', clinical_notes: 'Chest film' },
    });
    const imgOrderId = imgRes.json.data.service_order.id;

    // 1. Collect specimen + save DRAFT lab result + VERIFY (not released yet!)
    await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/specimens`, {
      token: adminToken,
      body: { specimen_type: 'Whole Blood EDTA' },
    });
    await request(ctx.baseUrl, 'PUT', `/api/diagnostics/lab/orders/${labOrderId}/result`, {
      token: adminToken,
      body: { numeric_value: 10.2, unit: 'g/dL', reference_range: '12.0-16.0', abnormal_flag: 'low', result_text: 'Draft mild anemia' },
    });
    await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/verify`, {
      token: adminToken,
      body: { verification_notes: 'QC checked' },
    });

    // Doctor must NOT see draft/verified unreleased lab result in workspace OR report endpoint (409 RESULT_NOT_RELEASED)
    const wsBeforeRelease = await request(ctx.baseUrl, 'GET', `/api/clinical/visits/${visitId}/workspace`, {
      token: doctorToken,
    });
    assert.equal(wsBeforeRelease.status, 200);
    const labRowBefore = wsBeforeRelease.json.data.service_orders.find((o) => o.id === labOrderId);
    assert.equal(labRowBefore.workflow_stage, 'verified');
    assert.equal(labRowBefore.result_status, 'verified');
    assert.equal(labRowBefore.result_text, null, 'Unreleased lab result must remain hidden from Doctor workspace');

    const reportBlocked = await request(
      ctx.baseUrl,
      'GET',
      `/api/clinical/visits/${visitId}/service-orders/${labOrderId}/report?patient_id=1`,
      { token: doctorToken }
    );
    assert.equal(reportBlocked.status, 409);
    assert.equal(reportBlocked.json.error.code, 'RESULT_NOT_RELEASED');

    // 2. Partial dispense updates Doctor workspace progress
    await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
      token: adminToken,
      body: { quantity_dispensed: 2, notes: 'Partial dispense for day 1' },
    });

    // 3. Release lab result + schedule/start/report/release imaging
    await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/release`, { token: adminToken });
    await request(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrderId}/start`, {
      token: adminToken,
      body: { notes: 'Radiology suite 1' },
    });
    await request(ctx.baseUrl, 'PUT', `/api/diagnostics/imaging/orders/${imgOrderId}/report`, {
      token: adminToken,
      body: { findings: 'Mild peribronchial thickening', impression: 'Acute bronchitis pattern', abnormal_flag: 'abnormal' },
    });
    await request(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrderId}/verify-release`, {
      token: adminToken,
      body: { release_now: true },
    });

    const wsAfter = await request(ctx.baseUrl, 'GET', `/api/clinical/visits/${visitId}/workspace`, { token: doctorToken });
    assert.equal(wsAfter.status, 200);
    const rxView = wsAfter.json.data.prescriptions.find((p) => p.id === rxId);
    assert.equal(rxView.status, 'partially_dispensed');
    assert.equal(rxView.dispensed_quantity, 2);
    assert.equal(rxView.remaining_quantity, 4);
    assert.equal(rxView.dispensing_count, 1);
    assert.ok(rxView.dispensed_by_name);

    // 4. Doctor reads released Lab & Imaging reports and respects patient_id/visit_id isolation (403)
    const labReleased = await request(
      ctx.baseUrl,
      'GET',
      `/api/clinical/visits/${visitId}/service-orders/${labOrderId}/report?patient_id=1`,
      { token: doctorToken }
    );
    assert.equal(labReleased.status, 200);
    assert.equal(labReleased.json.data.report.result_status, 'released');
    assert.equal(labReleased.json.data.report.numeric_value, 10.2);
    assert.ok(labReleased.json.data.specimens.length >= 1);

    const imgReleased = await request(
      ctx.baseUrl,
      'GET',
      `/api/clinical/visits/${visitId}/service-orders/${imgOrderId}/report?patient_id=1`,
      { token: doctorToken }
    );
    assert.equal(imgReleased.status, 200);
    assert.equal(imgReleased.json.data.report.impression, 'Acute bronchitis pattern');

    const wrongPatientReport = await request(
      ctx.baseUrl,
      'GET',
      `/api/clinical/visits/${visitId}/service-orders/${labOrderId}/report?patient_id=99999`,
      { token: doctorToken }
    );
    assert.equal(wrongPatientReport.status, 403);

    const wrongVisitReport = await request(
      ctx.baseUrl,
      'GET',
      `/api/clinical/visits/1/service-orders/${labOrderId}/report`,
      { token: doctorToken }
    );
    assert.equal(wrongVisitReport.status, 403);
  });
});
