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
    id: 2000 + id,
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
    let perm = state.permissions.find((p) => p.permission_code === permCode || p.permission_name === permCode);
    if (!perm) {
      const newPermId = Math.max(200, ...state.permissions.map((p) => Number(p.id))) + 1;
      perm = { id: newPermId, permission_code: permCode, permission_name: permCode, module_name: 'Operations' };
      state.permissions.push(perm);
    }
    if (!state.role_permissions.some((rp) => rp.role_id === role.id && rp.permission_id === perm.id)) {
      state.role_permissions.push({ role_id: role.id, permission_id: perm.id });
    }
  }
}

describe('MEDLINK Stage 9 — Hospital Operations, Clinical Lifecycle, Diagnostics Amendments & Pharmacy Safety', () => {
  let ctx;
  let adminToken;
  let receptionistToken;
  let nurseToken;
  let doctorToken;
  let labTechToken;
  let clinicalDirectorToken;
  let imagingToken;
  let pharmacistToken;
  let wardStaffToken;

  beforeEach(async () => {
    ctx = await setupIsolatedApp();
    const state = ctx.mockDb.getState();

    seedRoleUser(state, {
      id: 40,
      email: 'rec.s9@stmichel.rw',
      fullName: 'Receptionist Stage9',
      roleName: 'receptionist',
      extraPermNames: ['patients.create', 'patients.view', 'visits.create', 'visits.view', 'visits.update'],
    });
    seedRoleUser(state, {
      id: 41,
      email: 'nurse.s9@stmichel.rw',
      fullName: 'Nurse Stage9',
      roleName: 'nurse',
      extraPermNames: ['triage.view', 'triage.record', 'nursing.procedures.record', 'admissions.view', 'admissions.update', 'clinical.mar.record', 'incidents.report', 'consents.manage'],
    });
    seedRoleUser(state, {
      id: 42,
      email: 'doctor.s9@stmichel.rw',
      fullName: 'Doctor Stage9',
      roleName: 'doctor',
      extraPermNames: ['consultations.view', 'consultations.create', 'consultations.update', 'orders.create', 'prescriptions.create', 'admissions.create', 'admissions.view', 'referrals.manage', 'consents.manage'],
    });
    seedRoleUser(state, {
      id: 43,
      email: 'lab.s9@stmichel.rw',
      fullName: 'Lab Tech Stage9',
      roleName: 'lab',
      extraPermNames: ['lab.view', 'lab.specimen', 'lab.result'],
    });
    seedRoleUser(state, {
      id: 44,
      email: 'clindir.s9@stmichel.rw',
      fullName: 'Clinical Director Stage9',
      roleName: 'clinical_director',
      extraPermNames: ['lab.view', 'lab.verify', 'lab.release', 'incidents.investigate'],
    });
    seedRoleUser(state, {
      id: 45,
      email: 'imaging.s9@stmichel.rw',
      fullName: 'Radiologist Stage9',
      roleName: 'imaging',
      extraPermNames: ['imaging.view', 'imaging.report', 'imaging.verify'],
    });
    seedRoleUser(state, {
      id: 46,
      email: 'pharm.s9@stmichel.rw',
      fullName: 'Pharmacist Stage9',
      roleName: 'pharmacist',
      extraPermNames: ['pharmacy.view', 'pharmacy.dispense', 'pharmacy.stock.manage'],
    });
    seedRoleUser(state, {
      id: 47,
      email: 'ward.s9@stmichel.rw',
      fullName: 'Ward Staff Stage9',
      roleName: 'ward_staff',
      extraPermNames: ['admissions.view', 'admissions.create', 'admissions.manage', 'admissions.update'],
    });

    // Ensure nurse role strictly lacks admissions.create, admissions.manage, consultations.update, lab.verify, lab.release, incidents.investigate
    const nurseRole = state.roles.find((r) => r.name === 'nurse');
    const forbiddenForNurse = new Set(
      state.permissions
        .filter((p) => ['admissions.create', 'admissions.manage', 'consultations.update', 'lab.verify', 'lab.release', 'incidents.investigate'].includes(p.permission_code))
        .map((p) => p.id)
    );
    state.role_permissions = state.role_permissions.filter(
      (rp) => !(rp.role_id === nurseRole.id && forbiddenForNurse.has(rp.permission_id))
    );

    // Ensure lab role strictly lacks lab.verify and lab.release
    const labRole = state.roles.find((r) => r.name === 'lab');
    const forbiddenForLab = new Set(
      state.permissions
        .filter((p) => ['lab.verify', 'lab.release', 'imaging.verify'].includes(p.permission_code))
        .map((p) => p.id)
    );
    state.role_permissions = state.role_permissions.filter(
      (rp) => !(rp.role_id === labRole.id && forbiddenForLab.has(rp.permission_id))
    );

    state.wards.push({ id: 1, ward_name: 'General Medical Ward', ward_type: 'general', department_id: 2, is_active: 1 });
    state.beds.push(
      { id: 101, ward_id: 1, bed_number: 'GM-01', status: 'available' },
      { id: 102, ward_id: 1, bed_number: 'GM-02', status: 'available' }
    );

    adminToken = await loginAs(ctx.baseUrl, 'admin@stmichel.rw', 'AdminTest123');
    receptionistToken = await loginAs(ctx.baseUrl, 'rec.s9@stmichel.rw', 'StaffTest123');
    nurseToken = await loginAs(ctx.baseUrl, 'nurse.s9@stmichel.rw', 'StaffTest123');
    doctorToken = await loginAs(ctx.baseUrl, 'doctor.s9@stmichel.rw', 'StaffTest123');
    labTechToken = await loginAs(ctx.baseUrl, 'lab.s9@stmichel.rw', 'StaffTest123');
    clinicalDirectorToken = await loginAs(ctx.baseUrl, 'clindir.s9@stmichel.rw', 'StaffTest123');
    imagingToken = await loginAs(ctx.baseUrl, 'imaging.s9@stmichel.rw', 'StaffTest123');
    pharmacistToken = await loginAs(ctx.baseUrl, 'pharm.s9@stmichel.rw', 'StaffTest123');
    wardStaffToken = await loginAs(ctx.baseUrl, 'ward.s9@stmichel.rw', 'StaffTest123');
  });

  afterEach(async () => {
    if (ctx) await ctx.close();
  });

  it('1. Inpatient lifecycle: Doctor requests admission -> Ward Staff assigns bed -> Nurse records care plan/MAR/transfer -> Nurse blocked from discharging (403) -> Doctor discharges', async () => {
    const vRes = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: receptionistToken,
      body: { patient_id: 1, department_id: 2, visit_type: 'OPD', payer_type: 'self_pay' },
    });
    assert.equal(vRes.status, 201);
    const visitId = vRes.json.data.visit.id;

    // Doctor creates admission request
    const reqRes = await request(ctx.baseUrl, 'POST', '/api/operations/admission-requests', {
      token: doctorToken,
      body: {
        visit_id: visitId,
        preferred_ward_id: 1,
        urgency: 'urgent',
        admission_reason: 'Severe dehydration requiring IV therapy',
        provisional_diagnosis: 'Acute Gastroenteritis',
      },
    });
    assert.equal(reqRes.status, 201);
    const reqId = reqRes.json.data.id;

    // Duplicate pending admission request on same visit is blocked (409)
    const dupReq = await request(ctx.baseUrl, 'POST', '/api/operations/admission-requests', {
      token: doctorToken,
      body: { visit_id: visitId, admission_reason: 'Duplicate admission request' },
    });
    assert.equal(dupReq.status, 409);

    // Ward Staff reviews & approves admission request, assigning Bed 101
    const revRes = await request(ctx.baseUrl, 'POST', `/api/operations/admission-requests/${reqId}/review`, {
      token: wardStaffToken,
      body: { decision: 'admitted', bed_id: 101, daily_bed_rate: 15000 },
    });
    assert.equal(revRes.status, 200);
    const admissionId = revRes.json.data.admission_detail.admission.id;

    // Nurse records Nursing Care Plan & Shift Handover
    const cpRes = await request(ctx.baseUrl, 'POST', `/api/operations/visits/${visitId}/nursing-assessments`, {
      token: nurseToken,
      body: {
        admission_id: admissionId,
        assessment_type: 'care_plan',
        findings: 'Skin turgor reduced; IV cannula patent in left forearm',
        care_plan: 'Strict I/O chart q2h; 1L Ringer Lactate over 4h',
        escalation_required: true,
        escalated_to_doctor_id: 42,
      },
    });
    assert.equal(cpRes.status, 201);

    // Create prescription for MAR validation
    const rxRes = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, {
      token: doctorToken,
      body: { drug_id: 1, dose: '500mg', frequency: 'BID', duration_days: 3, quantity: 6 },
    });
    assert.equal(rxRes.status, 201);
    const rxId = rxRes.json.data.prescription.id;

    // MAR without prescription_id is rejected (400)
    const missingRxMar = await request(ctx.baseUrl, 'POST', `/api/operations/visits/${visitId}/mar`, {
      token: nurseToken,
      body: { admission_id: admissionId, drug_id: 1, dose_given: '500mg' },
    });
    assert.equal(missingRxMar.status, 400);

    // MAR patient-visit mismatch is rejected (403)
    const badMar = await request(ctx.baseUrl, 'POST', `/api/operations/visits/${visitId}/mar`, {
      token: nurseToken,
      body: { patient_id: 999, prescription_id: rxId, drug_id: 1, dose_given: '500mg' },
    });
    assert.equal(badMar.status, 403);

    // Unpaid/undispensed MAR is blocked (402) even on legacy unforced mock visit
    const blockedMar = await request(ctx.baseUrl, 'POST', `/api/operations/visits/${visitId}/mar`, {
      token: nurseToken,
      body: { admission_id: admissionId, prescription_id: rxId, drug_id: 1, dose_given: '500mg', route: 'oral', administration_status: 'administered' },
    });
    assert.equal(blockedMar.status, 402);

    // Clear payment gate and record pharmacy dispensation in mock state, then valid MAR succeeds (201)
    const stMar = ctx.mockDb.getState();
    const rxMock = stMar.prescriptions.find((r) => Number(r.id) === Number(rxId));
    if (rxMock) {
      rxMock.payment_gate_status = 'payment_confirmed';
      rxMock.dispensed_quantity = 6;
      rxMock.status = 'dispensed';
    }
    stMar.prescription_dispensations = stMar.prescription_dispensations || [];
    stMar.prescription_dispensations.push({ id: 9001, prescription_id: rxId, quantity_dispensed: 6, status: 'recorded' });

    const okMar = await request(ctx.baseUrl, 'POST', `/api/operations/visits/${visitId}/mar`, {
      token: nurseToken,
      body: { admission_id: admissionId, prescription_id: rxId, drug_id: 1, dose_given: '500mg', route: 'oral', administration_status: 'administered' },
    });
    assert.equal(okMar.status, 201);

    // Bed transfer from 101 -> 102 releases 101 and occupies 102
    const trRes = await request(ctx.baseUrl, 'POST', `/api/operations/admissions/${admissionId}/transfer-bed`, {
      token: nurseToken,
      body: { to_bed_id: 102, transfer_reason: 'Closer to nursing station monitoring', zero_charge_reason: 'Clinical observation proximity' },
    });
    assert.equal(trRes.status, 200);
    assert.equal(ctx.mockDb.getState().beds.find((b) => b.id === 101).status, 'available');
    assert.equal(ctx.mockDb.getState().beds.find((b) => b.id === 102).status, 'occupied');

    // Nurse CANNOT discharge inpatient directly (403 FORBIDDEN)
    const nurseDischarge = await request(ctx.baseUrl, 'POST', `/api/operations/admissions/${admissionId}/discharge`, {
      token: nurseToken,
      body: { discharge_diagnosis: 'Resolved dehydration', discharge_summary: 'Attempted by nurse' },
    });
    assert.equal(nurseDischarge.status, 403);

    // Nurse can log discharge readiness request, then Doctor discharges & releases Bed 102
    const reqDis = await request(ctx.baseUrl, 'POST', `/api/operations/admissions/${admissionId}/request-discharge`, {
      token: nurseToken,
      body: { discharge_request_notes: 'Vitals stable 24h, oral intake tolerated' },
    });
    assert.equal(reqDis.status, 200);

    const docDischarge = await request(ctx.baseUrl, 'POST', `/api/operations/admissions/${admissionId}/discharge`, {
      token: doctorToken,
      body: {
        discharge_diagnosis: 'Resolved Acute Gastroenteritis',
        discharge_summary: 'Rehydrated, electrolytes normalized.',
        discharge_instructions: 'ORS after loose stools, review in 3 days.',
      },
    });
    assert.equal(docDischarge.status, 200);
    assert.equal(ctx.mockDb.getState().beds.find((b) => b.id === 102).status, 'available');
  });

  it('2. Diagnostics: Lab Tech blocked from verify/release (403), Imaging safety prep -> start -> complete-exam -> release, Critical Result Ack & Formal Post-Release Amendments', async () => {
    const vRes = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: receptionistToken,
      body: { patient_id: 1, department_id: 2, visit_type: 'OPD', payer_type: 'self_pay' },
    });
    const visitId = vRes.json.data.visit.id;

    const labOrd = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
      token: doctorToken,
      body: { service_id: 1, priority: 'stat', clinical_notes: 'Check hemoglobin' },
    });
    const labOrderId = labOrd.json.data.service_order.id;

    const imgOrd = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
      token: doctorToken,
      body: { service_id: 2, priority: 'urgent', clinical_notes: 'Evaluate chest infiltrate' },
    });
    const imgOrderId = imgOrd.json.data.service_order.id;

    // Lab Tech collects specimen & enters critical draft result
    assert.equal(
      (await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/specimens`, {
        token: labTechToken,
        body: { specimen_type: 'Whole Blood (EDTA)', container_code: 'EDTA-09' },
      })).status,
      201
    );
    assert.equal(
      (await request(ctx.baseUrl, 'PUT', `/api/diagnostics/lab/orders/${labOrderId}/result`, {
        token: labTechToken,
        body: { numeric_value: 5.2, unit: 'g/dL', reference_range: '12-16 g/dL', abnormal_flag: 'critical', result_text: 'Severe anemia' },
      })).status,
      200
    );

    // Lab Tech CANNOT verify or release lab results (403)
    assert.equal(
      (await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/verify`, {
        token: labTechToken,
        body: {},
      })).status,
      403
    );
    assert.equal(
      (await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/release`, {
        token: labTechToken,
        body: {},
      })).status,
      403
    );

    // Clinical Director verifies & releases Lab result
    assert.equal(
      (await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/verify`, {
        token: clinicalDirectorToken,
        body: { verification_notes: 'QC verified' },
      })).status,
      200
    );
    const relLab = await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/release`, {
      token: clinicalDirectorToken,
      body: {},
    });
    assert.equal(relLab.status, 200);
    const labReportId = relLab.json.data.report.id;

    // Doctor acknowledges critical finding
    const ackRes = await request(ctx.baseUrl, 'POST', `/api/diagnostics/reports/${labReportId}/acknowledge-critical`, {
      token: doctorToken,
      body: { escalation_notes: 'Cross-match ordered immediately' },
    });
    assert.equal(ackRes.status, 200);

    // Imaging workflow: cannot complete-exam from pending (409) -> start with ID & safety prep -> complete-exam -> report -> verify-release -> formal amendment
    assert.equal(
      (await request(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrderId}/complete-exam`, {
        token: imagingToken,
        body: {},
      })).status,
      409
    );

    const startImg = await request(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrderId}/start`, {
      token: imagingToken,
      body: {
        patient_identity_verified: true,
        prep_safety_checklist: 'ID wristband checked; lead apron applied; pregnancy screen negative',
      },
    });
    assert.equal(startImg.status, 200);
    assert.equal(startImg.json.data.order.workflow_stage, 'in_progress');
    assert.equal(startImg.json.data.report.patient_identity_verified, true);

    const compImg = await request(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrderId}/complete-exam`, {
      token: imagingToken,
      body: { notes: 'PA and lateral chest views acquired' },
    });
    assert.equal(compImg.status, 200);
    assert.equal(compImg.json.data.order.workflow_stage, 'exam_completed');

    assert.equal(
      (await request(ctx.baseUrl, 'PUT', `/api/diagnostics/imaging/orders/${imgOrderId}/report`, {
        token: imagingToken,
        body: { findings: 'Right lower lobe consolidation', impression: 'Lobar pneumonia', abnormal_flag: 'abnormal' },
      })).status,
      200
    );

    const relImg = await request(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrderId}/verify-release`, {
      token: imagingToken,
      body: { release_now: true },
    });
    assert.equal(relImg.status, 200);
    const imgReportId = relImg.json.data.report.id;

    // Clinical Director (lab.verify only, lacks imaging.verify) CANNOT amend an imaging report (403)
    assert.equal(
      (await request(ctx.baseUrl, 'POST', `/api/diagnostics/reports/${imgReportId}/amend`, {
        token: clinicalDirectorToken,
        body: { findings: 'Unauthorized cross-modality amendment', amendment_reason: 'Cross-modality check' },
      })).status,
      403
    );

    // Authorized Radiologist formally amends released Imaging report while preserving original text
    const amdImg = await request(ctx.baseUrl, 'POST', `/api/diagnostics/reports/${imgReportId}/amend`, {
      token: imagingToken,
      body: {
        findings: 'Right lower lobe consolidation with trace parapneumonic effusion on lateral projection',
        impression: 'Lobar pneumonia with small parapneumonic effusion',
        amendment_reason: 'Addendum after reviewing lateral chest projection',
      },
    });
    assert.equal(amdImg.status, 200);
    assert.equal(amdImg.json.data.report.amendment_count, 1);
    assert.equal(amdImg.json.data.amendments.length, 1);
    assert.equal(amdImg.json.data.amendments[0].previous_result_text, 'Right lower lobe consolidation');
  });

  it('3. Pharmacy safety: blocks expired/inactive dispensing & substitution, records therapeutic substitution, and logs stock movements', async () => {
    const state = ctx.mockDb.getState();
    state.drugs.push(
      { id: 91, code: 'EXP-DRG', name: 'Expired Drug 250mg', unit: 'Tab', unit_price: 200, stock_qty: 50, is_active: 1, expiry_date: '2024-01-01' },
      { id: 92, code: 'INACT-DRG', name: 'Inactive Drug 250mg', unit: 'Tab', unit_price: 200, stock_qty: 50, is_active: 0, expiry_date: '2028-01-01' }
    );

    const vRes = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: receptionistToken,
      body: { patient_id: 1, department_id: 2, visit_type: 'OPD', payer_type: 'self_pay' },
    });
    const visitId = vRes.json.data.visit.id;

    const rxExp = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/prescriptions`, {
      token: doctorToken,
      body: { drug_id: 91, dose: '250mg', frequency: 'BID', quantity: 4 },
    });
    const rxId = rxExp.json.data.prescription.id;

    // Dispensing expired drug is blocked (409 DRUG_EXPIRED)
    const dispBlocked = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
      token: pharmacistToken,
      body: { quantity_dispensed: 4 },
    });
    assert.equal(dispBlocked.status, 409);
    assert.equal(dispBlocked.json.error.code, 'DRUG_EXPIRED');

    // Substituting to an inactive drug is blocked (409 DRUG_INACTIVE)
    const subInactive = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/substitute`, {
      token: pharmacistToken,
      body: { substitute_drug_id: 92, reason: 'Try inactive substitute' },
    });
    assert.equal(subInactive.status, 409);
    assert.equal(subInactive.json.error.code, 'DRUG_INACTIVE');

    // Substituting to active non-expired Drug #2 succeeds
    const subOk = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/substitute`, {
      token: pharmacistToken,
      body: { substitute_drug_id: 2, reason: 'Original lot expired; therapeutic equivalent dispensed per protocol' },
    });
    assert.equal(subOk.status, 200);
    assert.equal(subOk.json.data.prescription.drug_id, 2);
    assert.equal(subOk.json.data.substitutions.length, 1);

    // Dispensing now succeeds and writes drug_stock_movements
    const dispOk = await request(ctx.baseUrl, 'POST', `/api/pharmacy/prescriptions/${rxId}/dispense`, {
      token: pharmacistToken,
      body: { quantity_dispensed: 4, batch_number: 'LOT-2026-OK' },
    });
    assert.equal(dispOk.status, 201);
    assert.ok(ctx.mockDb.getState().drug_stock_movements.some((m) => m.drug_id === 2 && m.movement_type === 'dispense' && m.quantity_delta === -4));
  });

  it('4. Clinical governance: blocks accidental duplicate pending orders, enforces inactive service/dept rules with emergency override, and protects closed incidents & redaction', async () => {
    const state = ctx.mockDb.getState();
    state.services.push({
      id: 77,
      rhic_code: 'INACT-SRV',
      speciality: 'General',
      name: 'Decommissioned Assay',
      service_type: 'lab',
      is_active: 0,
    });

    const vRes = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: receptionistToken,
      body: { patient_id: 1, department_id: 2, visit_type: 'OPD', payer_type: 'self_pay' },
    });
    const visitId = vRes.json.data.visit.id;

    // Inactive service blocked on ordinary visit (409 SERVICE_INACTIVE)
    const inactBlocked = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
      token: doctorToken,
      body: { service_id: 77 },
    });
    assert.equal(inactBlocked.status, 409);
    assert.equal(inactBlocked.json.error.code, 'SERVICE_INACTIVE');

    // Accidental identical duplicate pending order blocked (409 DUPLICATE_ACTIVE_ORDER) unless allow_duplicate=true
    const ord1 = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
      token: doctorToken,
      body: { service_id: 1, priority: 'routine', quantity: 1, clinical_notes: 'Baseline FBC' },
    });
    assert.equal(ord1.status, 201);

    const ordDupBlocked = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
      token: doctorToken,
      body: { service_id: 1, priority: 'routine', quantity: 1, clinical_notes: 'Baseline FBC' },
    });
    assert.equal(ordDupBlocked.status, 409);
    assert.equal(ordDupBlocked.json.error.code, 'DUPLICATE_ACTIVE_ORDER');

    const ordDupAllowed = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
      token: doctorToken,
      body: { service_id: 1, priority: 'routine', quantity: 1, clinical_notes: 'Baseline FBC', allow_duplicate: true },
    });
    assert.equal(ordDupAllowed.status, 201);

    // Consent cross-patient mismatch blocked (403)
    const pat2Res = await request(ctx.baseUrl, 'POST', '/api/patients', {
      token: receptionistToken,
      body: { full_name: 'Other Patient', sex: 'F', date_of_birth: '1992-01-01', phone: '+250788001122' },
    });
    const pat2Id = pat2Res.json.data.patient.id;
    const badConsent = await request(ctx.baseUrl, 'POST', '/api/operations/consents', {
      token: doctorToken,
      body: { patient_id: pat2Id, visit_id: visitId, procedure_name: 'Lumbar Puncture', consent_status: 'consented', patient_or_guardian_name: 'Test' },
    });
    assert.equal(badConsent.status, 403);

    // Incident reporting, confidential investigation redaction for Nurse, and immutability once Closed (409)
    const incRes = await request(ctx.baseUrl, 'POST', '/api/operations/incidents', {
      token: nurseToken,
      body: { patient_id: 1, visit_id: visitId, incident_type: 'Near-miss medication label', severity: 'moderate', description: 'Look-alike vial caught prior to draw' },
    });
    assert.equal(incRes.status, 201);
    const incId = incRes.json.data.id;

    const invClose = await request(ctx.baseUrl, 'POST', `/api/operations/incidents/${incId}/investigate`, {
      token: clinicalDirectorToken,
      body: {
        investigation_status: 'closed',
        investigation_findings: 'Root cause: adjacent bin placement in satellite trolley',
        corrective_action: 'Separated tall-man lettered bins',
      },
    });
    assert.equal(invClose.status, 200);

    // Nurse listing incidents receives redacted investigation findings
    const nurseIncList = await request(ctx.baseUrl, 'GET', '/api/operations/incidents', { token: nurseToken });
    assert.equal(nurseIncList.status, 200);
    const nurseView = nurseIncList.json.data.find((i) => i.id === incId);
    assert.equal(nurseView.investigation_restricted, true);
    assert.equal(nurseView.investigation_findings, null);

    // Clinical Director sees full findings, but cannot overwrite a closed incident (409 INCIDENT_CLOSED)
    const dirIncList = await request(ctx.baseUrl, 'GET', '/api/operations/incidents', { token: clinicalDirectorToken });
    const dirView = dirIncList.json.data.find((i) => i.id === incId);
    assert.equal(Boolean(dirView.investigation_restricted), false);
    assert.ok(dirView.investigation_findings.includes('Root cause'));

    const reopenAttempt = await request(ctx.baseUrl, 'POST', `/api/operations/incidents/${incId}/investigate`, {
      token: clinicalDirectorToken,
      body: { investigation_status: 'resolved', investigation_findings: 'Attempted overwrite after close' },
    });
    assert.equal(reopenAttempt.status, 409);
    assert.equal(reopenAttempt.json.error.code, 'INCIDENT_CLOSED');
  });
});
