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
  const res = await request(baseUrl, 'POST', '/api/auth/login', {
    body: { email, password },
  });
  return { token: res.json.data.token };
}

describe('MEDLINK — Laboratory & Imaging Management Tests', () => {
  let ctx;
  let adminToken;
  let recepToken;
  let doctorToken;
  let labTechToken;
  let directorToken;
  let imagingToken;

  beforeEach(async () => {
    ctx = await setupIsolatedApp();
    const state = ctx.mockDb.getState();
    const pwHash = bcrypt.hashSync('StaffTest123', 10);

    state.users.push(
      {
        id: 6,
        full_name: 'Lab Tech User',
        email: 'lab@stmichel.rw',
        password_hash: pwHash,
        department_id: 2,
        is_active: 1,
        created_at: '2026-12-01T08:25:00.000Z',
      },
      {
        id: 7,
        full_name: 'Clinical Director',
        email: 'director@stmichel.rw',
        password_hash: pwHash,
        department_id: 2,
        is_active: 1,
        created_at: '2026-12-01T08:30:00.000Z',
      },
      {
        id: 8,
        full_name: 'Imaging Tech User',
        email: 'imaging@stmichel.rw',
        password_hash: pwHash,
        department_id: 2,
        is_active: 1,
        created_at: '2026-12-01T08:35:00.000Z',
      }
    );

    state.user_roles.push(
      { user_id: 6, role_id: 5 },   // lab
      { user_id: 7, role_id: 50 },  // clinical_director
      { user_id: 8, role_id: 6 }    // imaging
    );

    // Apply strict Migration 008 + 011 least-privilege permissions
    // Role 2 (receptionist): 12..17
    // Role 4 (doctor): 12,15,18,20,21,22,23,24
    // Role 5 (lab): 12,15,27 (lab.view),28 (lab.specimen),29 (lab.result)
    // Role 6 (imaging): 12,15,32 (imaging.view),33 (imaging.report),34 (imaging.verify)
    // Role 50 (clinical_director): 12,15,18,20,27,30 (lab.verify),31 (lab.release),32,34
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
      { role_id: 4, permission_id: 24 },
      { role_id: 5, permission_id: 12 },
      { role_id: 5, permission_id: 15 },
      { role_id: 5, permission_id: 27 },
      { role_id: 5, permission_id: 28 },
      { role_id: 5, permission_id: 29 },
      { role_id: 5, permission_id: 41 },
      { role_id: 6, permission_id: 12 },
      { role_id: 6, permission_id: 15 },
      { role_id: 6, permission_id: 32 },
      { role_id: 6, permission_id: 33 },
      { role_id: 6, permission_id: 34 },
      { role_id: 50, permission_id: 12 },
      { role_id: 50, permission_id: 15 },
      { role_id: 50, permission_id: 18 },
      { role_id: 50, permission_id: 20 },
      { role_id: 50, permission_id: 27 },
      { role_id: 50, permission_id: 30 },
      { role_id: 50, permission_id: 31 },
      { role_id: 50, permission_id: 32 },
      { role_id: 50, permission_id: 34 }
    );

    adminToken = (await loginAs(ctx.baseUrl, 'admin@stmichel.rw', 'AdminTest123')).token;
    recepToken = (await loginAs(ctx.baseUrl, 'hr@stmichel.rw', 'StaffTest123')).token;
    doctorToken = (await loginAs(ctx.baseUrl, 'doctor@stmichel.rw', 'StaffTest123')).token;
    labTechToken = (await loginAs(ctx.baseUrl, 'lab@stmichel.rw', 'StaffTest123')).token;
    directorToken = (await loginAs(ctx.baseUrl, 'director@stmichel.rw', 'StaffTest123')).token;
    imagingToken = (await loginAs(ctx.baseUrl, 'imaging@stmichel.rw', 'StaffTest123')).token;
  });

  afterEach(async () => {
    await ctx.close();
  });

  it('executes full laboratory lifecycle: order retrieval -> specimen reject/recollect -> draft -> verify -> release -> doctor/patient visibility -> immutability & audit', async () => {
    // 1. Receptionist opens visit, Doctor places urgent Lab order (service_id = 1)
    const vRes = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: recepToken,
      body: { patient_id: 1, department_id: 2, visit_type: 'OPD', initial_queue_status: 'waiting_triage' },
    });
    assert.equal(vRes.status, 201);
    const visitId = vRes.json.data.visit.id;

    const ordRes = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
      token: doctorToken,
      body: { service_id: 1, quantity: 1, priority: 'urgent' },
    });
    assert.equal(ordRes.status, 201);
    const orderId = ordRes.json.data.service_order.id;
    assert.equal(ordRes.json.data.service_order.priority, 'urgent');
    assert.equal(ordRes.json.data.service_order.workflow_stage, 'pending');

    // 2. Lab Technician retrieves queue & cannot enter results before specimen -> 409 SPECIMEN_REQUIRED
    const queueRes = await request(ctx.baseUrl, 'GET', '/api/diagnostics/lab/orders?priority=urgent', {
      token: labTechToken,
    });
    assert.equal(queueRes.status, 200);
    assert.equal(queueRes.json.data.orders.length, 1);

    const earlyRes = await request(ctx.baseUrl, 'PUT', `/api/diagnostics/lab/orders/${orderId}/result`, {
      token: labTechToken,
      body: { numeric_value: 11.2, unit: 'g/dL', result_text: 'Hemoglobin 11.2 g/dL' },
    });
    assert.equal(earlyRes.status, 409);
    assert.equal(earlyRes.json.error.code, 'SPECIMEN_REQUIRED');

    // 3. Collect specimen -> reject specimen -> recollect replacement specimen
    const sp1Res = await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${orderId}/specimens`, {
      token: labTechToken,
      body: { specimen_type: 'Whole Blood (EDTA)', container_code: 'EDTA-1' },
    });
    assert.equal(sp1Res.status, 201);
    assert.equal(sp1Res.json.data.order.workflow_stage, 'specimen_collected');
    const sp1Id = sp1Res.json.data.specimens[0].id;

    // Duplicate active specimen prevented -> 409 SPECIMEN_ALREADY_COLLECTED
    const dupSpec = await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${orderId}/specimens`, {
      token: labTechToken,
      body: { specimen_type: 'Whole Blood (EDTA)' },
    });
    assert.equal(dupSpec.status, 409);
    assert.equal(dupSpec.json.error.code, 'SPECIMEN_ALREADY_COLLECTED');

    // Doctor can no longer cancel order once specimen is collected -> 409
    const docCancelBlocked = await request(ctx.baseUrl, 'POST', `/api/clinical/service-orders/${orderId}/cancel`, {
      token: doctorToken,
    });
    assert.equal(docCancelBlocked.status, 409);

    // Reject first specimen -> order moves to specimen_rejected, then collect fresh replacement
    const rejRes = await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/specimens/${sp1Id}/reject`, {
      token: labTechToken,
      body: { rejection_reason: 'Hemolyzed tube received from ward' },
    });
    assert.equal(rejRes.status, 200);
    assert.equal(rejRes.json.data.order.workflow_stage, 'specimen_rejected');

    const sp2Res = await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${orderId}/specimens`, {
      token: labTechToken,
      body: { specimen_type: 'Whole Blood (EDTA)', container_code: 'EDTA-2' },
    });
    assert.equal(sp2Res.status, 201);
    assert.equal(sp2Res.json.data.specimens.length, 2);

    // 4. Invalid result rejection -> 400 VALIDATION_ERROR
    const badRes = await request(ctx.baseUrl, 'PUT', `/api/diagnostics/lab/orders/${orderId}/result`, {
      token: labTechToken,
      body: { numeric_value: 'not-a-number' },
    });
    assert.equal(badRes.status, 400);

    // Lab tech enters valid draft result
    const draftRes = await request(ctx.baseUrl, 'PUT', `/api/diagnostics/lab/orders/${orderId}/result`, {
      token: labTechToken,
      body: {
        numeric_value: 9.8,
        unit: 'g/dL',
        reference_range: '12.0 - 16.0 g/dL',
        abnormal_flag: 'low',
        result_text: 'Mild normocytic anemia noted',
        result_notes: 'Repeated assay confirmed',
      },
    });
    assert.equal(draftRes.status, 200);
    assert.equal(draftRes.json.data.report.result_status, 'draft');
    assert.equal(draftRes.json.data.order.workflow_stage, 'draft_result');

    // Draft result is NOT exposed yet in Doctor Consultation or Patient History!
    const docWsBefore = await request(ctx.baseUrl, 'GET', `/api/clinical/visits/${visitId}/workspace`, {
      token: doctorToken,
    });
    assert.equal(docWsBefore.status, 200);
    assert.equal(docWsBefore.json.data.service_orders[0].result_text, null);

    const patHistBefore = await request(ctx.baseUrl, 'GET', '/api/patients/1/history', {
      token: doctorToken,
    });
    assert.equal(patHistBefore.status, 200);
    assert.equal(patHistBefore.json.data.history.service_orders[0].result_text, null);

    // 5. Unauthorized verify/release for Lab Tech -> 403 FORBIDDEN (Admin holds full lab.* permissions)
    const techVerifyBlocked = await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${orderId}/verify`, {
      token: labTechToken,
    });
    assert.equal(techVerifyBlocked.status, 403);

    const adminDetail = await request(ctx.baseUrl, 'GET', `/api/diagnostics/lab/orders/${orderId}`, {
      token: adminToken,
    });
    assert.equal(adminDetail.status, 200);

    // Clinical Director cannot release before verifying -> 409 INVALID_STATUS_TRANSITION
    const earlyRelease = await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${orderId}/release`, {
      token: directorToken,
    });
    assert.equal(earlyRelease.status, 409);

    // 6. Clinical Director verifies draft -> locks against Lab Tech edits -> releases to doctors & patient history
    const verifyRes = await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${orderId}/verify`, {
      token: directorToken,
      body: { verification_notes: 'QC within tolerance' },
    });
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.json.data.report.result_status, 'verified');

    const editVerifiedBlocked = await request(ctx.baseUrl, 'PUT', `/api/diagnostics/lab/orders/${orderId}/result`, {
      token: labTechToken,
      body: { numeric_value: 14.0, unit: 'g/dL', result_text: 'Tampered after verify' },
    });
    assert.equal(editVerifiedBlocked.status, 409);
    assert.equal(editVerifiedBlocked.json.error.code, 'RESULT_LOCKED');

    const relRes = await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${orderId}/release`, {
      token: directorToken,
    });
    assert.equal(relRes.status, 200);
    assert.equal(relRes.json.data.report.result_status, 'released');
    assert.equal(relRes.json.data.order.status, 'done');
    assert.equal(relRes.json.data.order.workflow_stage, 'released');

    // Released result now appears in Doctor Consultation workspace & Patient History + Audit Logs!
    const docWsAfter = await request(ctx.baseUrl, 'GET', `/api/clinical/visits/${visitId}/workspace`, {
      token: doctorToken,
    });
    assert.equal(docWsAfter.status, 200);
    assert.ok(docWsAfter.json.data.service_orders[0].result_text.includes('Mild normocytic anemia noted'));
    assert.equal(docWsAfter.json.data.service_orders[0].abnormal_flag, 'low');

    const patHistAfter = await request(ctx.baseUrl, 'GET', '/api/patients/1/history', {
      token: doctorToken,
    });
    assert.equal(patHistAfter.status, 200);
    assert.ok(patHistAfter.json.data.history.service_orders[0].result_text.includes('9.8 g/dL'));

    const auditReports = await request(ctx.baseUrl, 'GET', '/api/admin/audit-logs?table_name=diagnostic_reports', {
      token: adminToken,
    });
    assert.equal(auditReports.status, 200);
    assert.equal(auditReports.json.data.items.length, 3); // draft + verify + release
  });

  it('supports Imaging scheduling, draft findings, authorized verification/release, and transaction rollback safety', async () => {
    const vRes = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: recepToken,
      body: { patient_id: 1, department_id: 2, visit_type: 'OPD', initial_queue_status: 'waiting_triage' },
    });
    const visitId = vRes.json.data.visit.id;

    // Doctor orders Chest X-Ray (service_id = 2, type = 'imaging')
    const ordRes = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
      token: doctorToken,
      body: { service_id: 2, quantity: 1, priority: 'stat' },
    });
    const imgOrderId = ordRes.json.data.service_order.id;

    // Schedule imaging exam
    const schedRes = await request(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrderId}/schedule`, {
      token: imagingToken,
      body: { scheduled_for: '2026-12-10T10:30:00', notes: 'PA Chest upright' },
    });
    assert.equal(schedRes.status, 200);
    assert.equal(schedRes.json.data.order.workflow_stage, 'scheduled');

    // Lab Tech blocked from entering imaging reports -> 403
    const labImgBlocked = await request(ctx.baseUrl, 'PUT', `/api/diagnostics/imaging/orders/${imgOrderId}/report`, {
      token: labTechToken,
      body: { findings: 'Unauthorized imaging report' },
    });
    assert.equal(labImgBlocked.status, 403);

    // Simulated transaction failure during report save rolls back cleanly
    ctx.mockDb.setNextTransactionHook(async () => {
      throw new Error('Simulated diagnostic DB failure');
    });
    const txFail = await request(ctx.baseUrl, 'PUT', `/api/diagnostics/imaging/orders/${imgOrderId}/report`, {
      token: imagingToken,
      body: { findings: 'Should roll back' },
    });
    assert.equal(txFail.status, 500);
    assert.equal(
      ctx.mockDb.getState().service_orders.find((o) => o.id === imgOrderId).workflow_stage,
      'scheduled'
    );

    // Enter draft findings & verify/release report
    const repRes = await request(ctx.baseUrl, 'PUT', `/api/diagnostics/imaging/orders/${imgOrderId}/report`, {
      token: imagingToken,
      body: {
        findings: 'Bilateral lung fields clear, cardiothoracic ratio normal.',
        impression: 'Normal chest radiograph',
        abnormal_flag: 'normal',
      },
    });
    assert.equal(repRes.status, 200);
    assert.equal(repRes.json.data.order.workflow_stage, 'draft_result');

    const verRel = await request(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${imgOrderId}/verify-release`, {
      token: imagingToken,
      body: { verification_notes: 'Reviewed PA film', release_now: true },
    });
    assert.equal(verRel.status, 200);
    assert.equal(verRel.json.data.order.status, 'done');
    assert.equal(verRel.json.data.order.workflow_stage, 'released');

    // Admin has full diagnostic access (GET and operational mutations succeed); Doctor/Receptionist remain blocked (403)
    const adminGet = await request(ctx.baseUrl, 'GET', `/api/diagnostics/imaging/orders/${imgOrderId}`, {
      token: adminToken,
    });
    assert.equal(adminGet.status, 200);

    const adminResOrder = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
      token: doctorToken,
      body: { service_id: 2, quantity: 1, priority: 'routine' },
    });
    assert.equal(adminResOrder.status, 201);
    const adminImgOrderId = adminResOrder.json.data.service_order.id;

    const adminRepRes = await request(ctx.baseUrl, 'PUT', `/api/diagnostics/imaging/orders/${adminImgOrderId}/report`, {
      token: adminToken,
      body: { findings: 'Admin imaging report check', impression: 'Normal study', abnormal_flag: 'normal' },
    });
    assert.equal(adminRepRes.status, 200);

    const adminVerRel = await request(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${adminImgOrderId}/verify-release`, {
      token: adminToken,
      body: { verification_notes: 'Admin verified & released', release_now: true },
    });
    assert.equal(adminVerRel.status, 200);
    assert.equal(adminVerRel.json.data.order.workflow_stage, 'released');

    const docBlocked = await request(ctx.baseUrl, 'GET', '/api/diagnostics/lab/orders', { token: doctorToken });
    assert.equal(docBlocked.status, 403);
    const recepBlocked = await request(ctx.baseUrl, 'GET', '/api/diagnostics/dashboard', { token: recepToken });
    assert.equal(recepBlocked.status, 403);
  });

  it('supports Milestone 6G imaging start exam (in_progress), lab/imaging order cancellation with reason, clinical_notes & consultation_id visibility, and audit history', async () => {
    const vRes = await request(ctx.baseUrl, 'POST', '/api/visits', {
      token: recepToken,
      body: { patient_id: 1, department_id: 2, visit_type: 'OPD', initial_queue_status: 'waiting_triage' },
    });
    const visitId = vRes.json.data.visit.id;

    const conRes = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, {
      token: doctorToken,
      body: { complaints: 'Productive cough & fever' },
    });
    const conId = conRes.json.data.consultation.id;

    const labOrdRes = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
      token: doctorToken,
      body: { consultation_id: conId, service_id: 1, priority: 'urgent', clinical_notes: 'Rule out anemia' },
    });
    const labOrderId = labOrdRes.json.data.service_order.id;

    const img1Res = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
      token: doctorToken,
      body: { consultation_id: conId, service_id: 2, priority: 'routine', clinical_notes: 'Lower lobe infiltrate check' },
    });
    const img1Id = img1Res.json.data.service_order.id;

    const img2Res = await request(ctx.baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
      token: doctorToken,
      body: { consultation_id: conId, service_id: 2, priority: 'routine', clinical_notes: 'Duplicate lateral view' },
    });
    const img2Id = img2Res.json.data.service_order.id;

    // 1. Diagnostic order details expose consultation_id and clinical_notes
    const labDetail = await request(ctx.baseUrl, 'GET', `/api/diagnostics/lab/orders/${labOrderId}`, { token: labTechToken });
    assert.equal(labDetail.status, 200);
    assert.equal(labDetail.json.data.order.consultation_id, conId);
    assert.equal(labDetail.json.data.order.clinical_notes, 'Rule out anemia');

    // 2. Lab Tech cancels lab order as not_performed with mandatory reason
    const badLabCancel = await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/cancel`, {
      token: labTechToken,
      body: { mode: 'not_performed', reason: 'x' },
    });
    assert.equal(badLabCancel.status, 400);

    const labCancel = await request(ctx.baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/cancel`, {
      token: labTechToken,
      body: { mode: 'not_performed', reason: 'Patient declined venous blood draw' },
    });
    assert.equal(labCancel.status, 200);
    assert.equal(labCancel.json.data.order.status, 'not_performed');
    assert.equal(labCancel.json.data.order.workflow_stage, 'not_performed');
    assert.equal(labCancel.json.data.order.not_performed_reason, 'Patient declined venous blood draw');
    assert.ok(labCancel.json.data.order.cancelled_by_name);
    assert.ok(labCancel.json.data.audit_history.length >= 2);

    // 3. Imaging schedule -> explicit start exam (in_progress) -> draft -> verify/release
    await request(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${img1Id}/schedule`, {
      token: imagingToken,
      body: { scheduled_for: '2026-12-10T14:00:00', notes: 'Room 2 X-ray' },
    });
    const startRes = await request(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${img1Id}/start`, {
      token: imagingToken,
      body: { notes: 'Patient positioned upright PA' },
    });
    assert.equal(startRes.status, 200);
    assert.equal(startRes.json.data.order.workflow_stage, 'in_progress');
    assert.equal(startRes.json.data.report.result_status, 'draft');

    await request(ctx.baseUrl, 'PUT', `/api/diagnostics/imaging/orders/${img1Id}/report`, {
      token: imagingToken,
      body: { findings: 'No consolidation', impression: 'Normal radiograph', abnormal_flag: 'normal' },
    });
    const relImg = await request(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${img1Id}/verify-release`, {
      token: imagingToken,
      body: { release_now: true },
    });
    assert.equal(relImg.status, 200);
    assert.ok(relImg.json.data.audit_history.length >= 4);

    // Released imaging order cannot be cancelled (409)
    const cancelReleased = await request(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${img1Id}/cancel`, {
      token: imagingToken,
      body: { reason: 'Too late to cancel' },
    });
    assert.equal(cancelReleased.status, 409);

    // Unreleased second imaging order can be cancelled cleanly by Imaging staff
    const cancelImg2 = await request(ctx.baseUrl, 'POST', `/api/diagnostics/imaging/orders/${img2Id}/cancel`, {
      token: imagingToken,
      body: { mode: 'cancelled', reason: 'Duplicate study covered in PA view' },
    });
    assert.equal(cancelImg2.status, 200);
    assert.equal(cancelImg2.json.data.order.status, 'cancelled');
    assert.equal(cancelImg2.json.data.order.workflow_stage, 'cancelled');
  });
});
