const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
require('dotenv').config();

const { pool } = require('../src/config/db');
const app = require('../src/app');
const authService = require('../src/services/auth.service');
const consultationsService = require('../src/services/consultations.service');
const expirationService = require('../src/services/consultationExpiration.service');

describe('MEDLINK Phase 2 — Automatic 24-Hour Consultation Expiration & Reopening (medlink_test)', () => {
  const suffix = Date.now();
  const createdUserIds = [];
  const createdPatientIds = [];
  const createdVisitIds = [];
  const createdConsultationIds = [];

  let authorDoctorId;
  let peerDoctorId;
  let clinicalDirectorId;
  let adminId;
  let nurseId;
  let patientId;
  let otherPatientId;
  let srvRow;
  let diagRow;
  let drugRow;
  let activeVisitId;
  let cancelledVisitId;
  let completedVisitId;

  let cEditableId;
  let cDowntimeId;

  let server;
  let baseUrl;

  const createActor = async (tag, roleName) => {
    const [uIns] = await pool.execute(
      `INSERT INTO users (email, password_hash, full_name, is_active, account_status, token_version)
       VALUES (?, 'hash', ?, 1, 'active', 1)`,
      [`p2_${tag}_${suffix}@medlink.test`, `Phase2 ${tag}`]
    );
    const userId = uIns.insertId;
    createdUserIds.push(userId);
    const [[roleRow]] = await pool.execute(
      `SELECT id FROM roles WHERE LOWER(name) = LOWER(?) LIMIT 1`,
      [roleName]
    );
    assert.ok(roleRow, `Role ${roleName} must exist`);
    await pool.execute(`INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)`, [userId, roleRow.id]);
    return userId;
  };

  const createVisitWithQueue = async (tag, status = 'in_progress', targetPatientId = patientId) => {
    const [vIns] = await pool.execute(
      `INSERT INTO visits (visit_no, patient_id, service_id, payer_type, tariff_level, payment_gate_enforced, visit_type, status, created_by)
       VALUES (?, ?, ?, 'self_pay', 1, 0, 'OPD', ?, ?)`,
      [`VP2-${tag.slice(0, 3)}-${String(suffix).slice(-6)}`, targetPatientId, srvRow.id, status, authorDoctorId]
    );
    const visitId = vIns.insertId;
    createdVisitIds.push(visitId);

    await pool.execute(
      `INSERT INTO visit_queues (visit_id, patient_id, queue_number, queue_status, assigned_doctor_id)
       VALUES (?, ?, ?, 'in_consultation', ?)`,
      [visitId, targetPatientId, `QP2-${tag.slice(0, 3)}-${visitId}`, authorDoctorId]
    );
    return visitId;
  };

  const httpRequest = async (method, urlPath, { token = null, body = undefined } = {}) => {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json() };
  };

  before(async () => {
    const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
    assert.equal(dbRow.db, 'medlink_test', 'Phase 2 tests MUST run exclusively against medlink_test');

    authorDoctorId = await createActor('author_doc', 'doctor');
    peerDoctorId = await createActor('peer_doc', 'doctor');
    clinicalDirectorId = await createActor('cd', 'clinical_director');
    adminId = await createActor('admin', 'admin');
    nurseId = await createActor('nurse', 'nurse');

    const [p1] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth, phone, nationality_group)
       VALUES (?, 'Phase2 Test Patient', 'F', '1992-05-10', '0780000222', 'RWANDAN')`,
      [`P2-${suffix}`]
    );
    patientId = p1.insertId;
    createdPatientIds.push(patientId);

    const [p2] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth, phone, nationality_group)
       VALUES (?, 'Phase2 Other Patient', 'M', '1988-03-15', '0780000223', 'RWANDAN')`,
      [`P2B-${suffix}`]
    );
    otherPatientId = p2.insertId;
    createdPatientIds.push(otherPatientId);

    [[srvRow]] = await pool.execute(`SELECT id FROM services LIMIT 1`);
    assert.ok(srvRow, 'At least one service must exist');
    [[diagRow]] = await pool.execute(`SELECT id FROM diagnoses LIMIT 1`);
    assert.ok(diagRow, 'At least one diagnosis must exist');
    [[drugRow]] = await pool.execute(`SELECT id FROM drugs LIMIT 1`);
    assert.ok(drugRow, 'At least one drug must exist');

    activeVisitId = await createVisitWithQueue('ACT', 'in_progress');
    cancelledVisitId = await createVisitWithQueue('CAN', 'cancelled');
    completedVisitId = await createVisitWithQueue('CMP', 'completed');

    server = http.createServer(app);
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  after(async () => {
    try {
      if (server) {
        await new Promise((resolve) => server.close(resolve));
      }
      if (createdVisitIds.length > 0) {
        const ph = createdVisitIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM billing_events WHERE visit_id IN (${ph})`, createdVisitIds);
      }
      if (createdConsultationIds.length > 0) {
        const ph = createdConsultationIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM consultation_lifecycle_events WHERE consultation_id IN (${ph})`, createdConsultationIds);
        await pool.execute(`DELETE FROM consultation_diagnoses WHERE consultation_id IN (${ph})`, createdConsultationIds);
        await pool.execute(`DELETE FROM prescriptions WHERE consultation_id IN (${ph})`, createdConsultationIds);
        await pool.execute(`DELETE FROM service_orders WHERE consultation_id IN (${ph})`, createdConsultationIds);
        await pool.execute(`DELETE FROM audit_logs WHERE table_name = 'consultations' AND record_id IN (${ph})`, createdConsultationIds);
        await pool.execute(`DELETE FROM consultations WHERE id IN (${ph})`, createdConsultationIds);
      }
      if (createdVisitIds.length > 0) {
        const ph = createdVisitIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM visit_queues WHERE visit_id IN (${ph})`, createdVisitIds);
        await pool.execute(`DELETE FROM visits WHERE id IN (${ph})`, createdVisitIds);
      }
      if (createdPatientIds.length > 0) {
        const ph = createdPatientIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM patients WHERE id IN (${ph})`, createdPatientIds);
      }
      if (createdUserIds.length > 0) {
        const ph = createdUserIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM user_sessions WHERE user_id IN (${ph})`, createdUserIds);
        await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${ph})`, createdUserIds);
        await pool.execute(`DELETE FROM user_roles WHERE user_id IN (${ph})`, createdUserIds);
        await pool.execute(`DELETE FROM users WHERE id IN (${ph})`, createdUserIds);
      }
    } finally {
      await pool.end();
    }
  });

  it('grants consultations.reopen exclusively to doctor and clinical_director', async () => {
    const [reopenRoleRows] = await pool.execute(
      `SELECT LOWER(r.name) AS role_name
       FROM role_permissions rp
       INNER JOIN roles r ON r.id = rp.role_id
       INNER JOIN permissions p ON p.id = rp.permission_id
       WHERE p.permission_code = 'consultations.reopen'
       ORDER BY role_name ASC`
    );
    assert.deepEqual(reopenRoleRows.map((r) => r.role_name), ['clinical_director', 'doctor']);
  });

  it('keeps a 23h 59m draft editable and preserves original expires_at across edits', async () => {
    const cEditable = await consultationsService.createConsultation({
      visitId: activeVisitId,
      complaints: 'Initial fever',
      clinicalNotes: 'Hour 0 draft note',
      status: 'draft',
      diagnoses: [{ diagnosis_id: diagRow.id, diagnosis_type: 'provisional', is_primary: true }],
      actorId: authorDoctorId,
    });
    cEditableId = cEditable.id;
    createdConsultationIds.push(cEditableId);
    assert.equal(cEditable.status, 'draft');
    assert.ok(cEditable.expires_at, 'New draft must have expires_at set');

    await pool.execute(
      `UPDATE consultations
       SET created_at = DATE_SUB(NOW(), INTERVAL 1439 MINUTE),
           expires_at = DATE_ADD(NOW(), INTERVAL 1 MINUTE)
       WHERE id = ?`,
      [cEditableId]
    );
    const [[beforeSave]] = await pool.execute(`SELECT expires_at FROM consultations WHERE id = ?`, [cEditableId]);

    const updatedEditable = await consultationsService.updateConsultation({
      consultationId: cEditableId,
      complaints: 'Initial fever + cough',
      clinicalNotes: 'Saved at hour 23:59',
      actorId: authorDoctorId,
      actorRoles: ['doctor'],
    });
    assert.equal(updatedEditable.status, 'draft');
    assert.equal(updatedEditable.clinical_notes, 'Saved at hour 23:59');

    const [[afterSave]] = await pool.execute(`SELECT expires_at FROM consultations WHERE id = ?`, [cEditableId]);
    assert.equal(
      new Date(afterSave.expires_at).getTime(),
      new Date(beforeSave.expires_at).getTime(),
      'Saving edits must NOT reset original expires_at deadline'
    );
  });

  it('expires draft lazily at exact 24h boundary while preserving clinical records, open visit, and open queue', async () => {
    await pool.execute(
      `INSERT INTO prescriptions (visit_id, consultation_id, prescribed_by, drug_id, dose, frequency, duration_days, quantity, unit_price, status)
       VALUES (?, ?, ?, ?, '500mg', 'TID', 5, 15, 100.00, 'prescribed')`,
      [activeVisitId, cEditableId, authorDoctorId, drugRow.id]
    );
    await pool.execute(
      `INSERT INTO service_orders (visit_id, consultation_id, service_id, ordered_by, quantity, unit_price, priority, status)
       VALUES (?, ?, ?, ?, 1, 5000.00, 'routine', 'ordered')`,
      [activeVisitId, cEditableId, srvRow.id, authorDoctorId]
    );

    await pool.execute(
      `UPDATE consultations
       SET created_at = DATE_SUB(NOW(), INTERVAL 24 HOUR),
           expires_at = NOW()
       WHERE id = ?`,
      [cEditableId]
    );

    await assert.rejects(
      () =>
        consultationsService.updateConsultation({
          consultationId: cEditableId,
          clinicalNotes: 'Attempted edit after 24h',
          actorId: authorDoctorId,
          actorRoles: ['doctor'],
        }),
      (err) => err.statusCode === 409 && err.code === 'CONSULTATION_EXPIRED'
    );

    const [[expiredRow]] = await pool.execute(
      `SELECT status, expired_at, expiration_reason, clinical_notes FROM consultations WHERE id = ?`,
      [cEditableId]
    );
    assert.equal(expiredRow.status, 'expired');
    assert.ok(expiredRow.expired_at);
    assert.equal(expiredRow.clinical_notes, 'Saved at hour 23:59');

    const [[visitAfterExpire]] = await pool.execute(`SELECT status FROM visits WHERE id = ?`, [activeVisitId]);
    assert.equal(visitAfterExpire.status, 'in_progress');

    const [[queueAfterExpire]] = await pool.execute(
      `SELECT queue_status, requires_clinical_followup, clinical_followup_flagged_at FROM visit_queues WHERE visit_id = ?`,
      [activeVisitId]
    );
    assert.equal(queueAfterExpire.queue_status, 'in_consultation');
    assert.equal(Number(queueAfterExpire.requires_clinical_followup), 1);
    assert.ok(queueAfterExpire.clinical_followup_flagged_at);

    const [[diagCount]] = await pool.execute(
      `SELECT COUNT(*) AS cnt FROM consultation_diagnoses WHERE consultation_id = ?`,
      [cEditableId]
    );
    const [[rxCount]] = await pool.execute(
      `SELECT COUNT(*) AS cnt FROM prescriptions WHERE consultation_id = ? AND status = 'prescribed'`,
      [cEditableId]
    );
    const [[ordCount]] = await pool.execute(
      `SELECT COUNT(*) AS cnt FROM service_orders WHERE consultation_id = ? AND status = 'ordered'`,
      [cEditableId]
    );
    assert.equal(Number(diagCount.cnt), 1);
    assert.equal(Number(rxCount.cnt), 1);
    assert.equal(Number(ordCount.cnt), 1);

    await assert.rejects(
      () =>
        consultationsService.finalizeConsultation({
          consultationId: cEditableId,
          actorId: authorDoctorId,
          actorRoles: ['doctor'],
        }),
      (err) => err.statusCode === 409 && err.code === 'CONSULTATION_EXPIRED'
    );
  });

  it('triggers lazy expiration on addDiagnosisToConsultation, updateConsultationDiagnosis, and removeConsultationDiagnosis', async () => {
    const createOverdueDraftWithDiag = async (tag) => {
      const c = await consultationsService.createConsultation({
        visitId: activeVisitId,
        complaints: `Diag lazy expire ${tag}`,
        status: 'draft',
        diagnoses: [{ diagnosis_id: diagRow.id, diagnosis_type: 'provisional', is_primary: true }],
        actorId: authorDoctorId,
      });
      createdConsultationIds.push(c.id);
      await pool.execute(
        `UPDATE consultations
         SET created_at = DATE_SUB(NOW(), INTERVAL 25 HOUR),
             expires_at = DATE_SUB(NOW(), INTERVAL 1 HOUR)
         WHERE id = ?`,
        [c.id]
      );
      return c.id;
    };

    const cAddId = await createOverdueDraftWithDiag('add');
    const cUpdId = await createOverdueDraftWithDiag('upd');
    const cRemId = await createOverdueDraftWithDiag('rem');

    await assert.rejects(
      () =>
        consultationsService.addDiagnosisToConsultation({
          consultationId: cAddId,
          diagnosisId: diagRow.id,
          diagnosisType: 'final',
          actorId: authorDoctorId,
          actorRoles: ['doctor'],
        }),
      (err) => err.statusCode === 409 && err.code === 'CONSULTATION_EXPIRED'
    );
    await assert.rejects(
      () =>
        consultationsService.updateConsultationDiagnosis({
          consultationId: cUpdId,
          diagnosisId: diagRow.id,
          diagnosisType: 'final',
          actorId: authorDoctorId,
          actorRoles: ['doctor'],
        }),
      (err) => err.statusCode === 409 && err.code === 'CONSULTATION_EXPIRED'
    );
    await assert.rejects(
      () =>
        consultationsService.removeDiagnosisFromConsultation({
          consultationId: cRemId,
          diagnosisId: diagRow.id,
          actorId: authorDoctorId,
          actorRoles: ['doctor'],
        }),
      (err) => err.statusCode === 409 && err.code === 'CONSULTATION_EXPIRED'
    );

    const [statuses] = await pool.execute(
      `SELECT id, status FROM consultations WHERE id IN (?, ?, ?)`,
      [cAddId, cUpdId, cRemId]
    );
    assert.equal(statuses.length, 3);
    for (const row of statuses) {
      assert.equal(row.status, 'expired');
    }

    // Reopen these 3 test drafts cleanly so they do not interfere with follow-up count assertions below
    for (const id of [cAddId, cUpdId, cRemId]) {
      await consultationsService.reopenExpiredConsultation({
        consultationId: id,
        reason: 'Cleanup diagnostic lazy-expire test consultation',
        actorId: authorDoctorId,
        actorRoles: ['doctor'],
      });
      await consultationsService.finalizeConsultation({
        consultationId: id,
        actorId: authorDoctorId,
        actorRoles: ['doctor'],
      });
    }
  });

  it('never expires finalized, amended, cancelled-visit, or completed-visit consultations and recovers downtime drafts idempotently', async () => {
    const cFinalized = await consultationsService.createConsultation({
      visitId: activeVisitId,
      complaints: 'Finalized consult',
      status: 'finalized',
      actorId: authorDoctorId,
    });
    createdConsultationIds.push(cFinalized.id);
    await pool.execute(
      `UPDATE consultations SET created_at = DATE_SUB(NOW(), INTERVAL 48 HOUR) WHERE id = ?`,
      [cFinalized.id]
    );

    const cAmended = await consultationsService.createConsultation({
      visitId: activeVisitId,
      complaints: 'Amended consult',
      status: 'finalized',
      actorId: authorDoctorId,
    });
    createdConsultationIds.push(cAmended.id);
    await pool.execute(
      `UPDATE consultations SET status = 'amended', created_at = DATE_SUB(NOW(), INTERVAL 48 HOUR) WHERE id = ?`,
      [cAmended.id]
    );

    const cDowntime = await consultationsService.createConsultation({
      visitId: activeVisitId,
      complaints: 'Downtime overdue draft',
      status: 'draft',
      actorId: authorDoctorId,
    });
    cDowntimeId = cDowntime.id;
    createdConsultationIds.push(cDowntimeId);
    await pool.execute(
      `UPDATE consultations
       SET created_at = DATE_SUB(NOW(), INTERVAL 48 HOUR),
           expires_at = DATE_SUB(NOW(), INTERVAL 24 HOUR)
       WHERE id = ?`,
      [cDowntimeId]
    );

    const [cCancelledIns] = await pool.execute(
      `INSERT INTO consultations (visit_id, doctor_id, complaints, status, created_at, expires_at)
       VALUES (?, ?, 'Cancelled visit draft', 'draft', DATE_SUB(NOW(), INTERVAL 48 HOUR), DATE_SUB(NOW(), INTERVAL 24 HOUR))`,
      [cancelledVisitId, authorDoctorId]
    );
    createdConsultationIds.push(cCancelledIns.insertId);

    const [cCompletedIns] = await pool.execute(
      `INSERT INTO consultations (visit_id, doctor_id, complaints, status, created_at, expires_at)
       VALUES (?, ?, 'Completed visit draft', 'draft', DATE_SUB(NOW(), INTERVAL 48 HOUR), DATE_SUB(NOW(), INTERVAL 24 HOUR))`,
      [completedVisitId, authorDoctorId]
    );
    createdConsultationIds.push(cCompletedIns.insertId);

    const [batch1, batch2] = await Promise.all([
      expirationService.expireOverdueConsultationsBatch({ batchSize: 50 }),
      expirationService.expireOverdueConsultationsBatch({ batchSize: 50 }),
    ]);
    assert.equal(batch1.expired_count + batch2.expired_count >= 1, true);

    const [[downtimeAfter]] = await pool.execute(`SELECT status FROM consultations WHERE id = ?`, [cDowntimeId]);
    assert.equal(downtimeAfter.status, 'expired');

    const [downtimeEvents] = await pool.execute(
      `SELECT id, event_type FROM consultation_lifecycle_events WHERE consultation_id = ?`,
      [cDowntimeId]
    );
    assert.equal(downtimeEvents.length, 1);

    const [[finalizedAfter]] = await pool.execute(`SELECT status FROM consultations WHERE id = ?`, [cFinalized.id]);
    const [[amendedAfter]] = await pool.execute(`SELECT status FROM consultations WHERE id = ?`, [cAmended.id]);
    const [[cancelledDraftAfter]] = await pool.execute(`SELECT status FROM consultations WHERE id = ?`, [cCancelledIns.insertId]);
    const [[completedDraftAfter]] = await pool.execute(`SELECT status FROM consultations WHERE id = ?`, [cCompletedIns.insertId]);
    assert.equal(finalizedAfter.status, 'finalized');
    assert.equal(amendedAfter.status, 'amended');
    assert.equal(cancelledDraftAfter.status, 'draft');
    assert.equal(completedDraftAfter.status, 'draft');
  });

  it('enforces reopen RBAC, mandatory reason, follow-up flag retention across multiple expired consultations, and multi-cycle lifecycle history', async () => {
    await assert.rejects(
      () =>
        consultationsService.reopenExpiredConsultation({
          consultationId: cEditableId,
          reason: 'Peer doctor trying to reopen',
          actorId: peerDoctorId,
          actorRoles: ['doctor'],
        }),
      (err) => err.statusCode === 403 && err.code === 'FORBIDDEN'
    );

    await assert.rejects(
      () =>
        consultationsService.reopenExpiredConsultation({
          consultationId: cEditableId,
          reason: 'no',
          actorId: authorDoctorId,
          actorRoles: ['doctor'],
        }),
      (err) => err.statusCode === 400 && err.code === 'VALIDATION_ERROR'
    );

    const reopenedEditable = await consultationsService.reopenExpiredConsultation({
      consultationId: cEditableId,
      reason: 'Patient returned with lab report for completion',
      actorId: authorDoctorId,
      actorRoles: ['doctor'],
    });
    assert.equal(reopenedEditable.status, 'draft');
    assert.equal(Number(reopenedEditable.reopen_count), 1);

    const [[queueWhileOneStillExpired]] = await pool.execute(
      `SELECT requires_clinical_followup FROM visit_queues WHERE visit_id = ?`,
      [activeVisitId]
    );
    assert.equal(Number(queueWhileOneStillExpired.requires_clinical_followup), 1);

    const reopenedDowntime = await consultationsService.reopenExpiredConsultation({
      consultationId: cDowntimeId,
      reason: 'Clinical Director authorized reopening after downtime',
      actorId: clinicalDirectorId,
      actorRoles: ['clinical_director'],
    });
    assert.equal(reopenedDowntime.status, 'draft');

    const [[queueAfterAllReopened]] = await pool.execute(
      `SELECT requires_clinical_followup FROM visit_queues WHERE visit_id = ?`,
      [activeVisitId]
    );
    assert.equal(Number(queueAfterAllReopened.requires_clinical_followup), 0);

    await pool.execute(
      `UPDATE consultations SET expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE id = ?`,
      [cEditableId]
    );
    await expirationService.expireOverdueConsultationsBatch({ batchSize: 50 });

    const lifecycle = await consultationsService.getConsultationLifecycle({
      consultationId: cEditableId,
      expectedVisitId: activeVisitId,
      expectedPatientId: patientId,
    });
    assert.deepEqual(lifecycle.map((e) => e.event_type), ['expired', 'reopened', 'expired']);

    await assert.rejects(
      () =>
        consultationsService.reopenExpiredConsultation({
          consultationId: cEditableId,
          reason: 'Admin attempting clinical reopen',
          actorId: adminId,
          actorRoles: ['admin'],
        }),
      (err) => err.statusCode === 403 && err.code === 'FORBIDDEN'
    );
  });

  it('exercises scheduler startup catch-up, recurring tick, error logging/recovery, and stop()', async (t) => {
    const cSched = await consultationsService.createConsultation({
      visitId: activeVisitId,
      complaints: 'Scheduler startup & tick test',
      status: 'draft',
      actorId: authorDoctorId,
    });
    createdConsultationIds.push(cSched.id);
    await pool.execute(
      `UPDATE consultations
       SET created_at = DATE_SUB(NOW(), INTERVAL 30 HOUR),
           expires_at = DATE_SUB(NOW(), INTERVAL 6 HOUR)
       WHERE id = ?`,
      [cSched.id]
    );

    let capturedTick = null;
    const fakeTimer = { unrefCalled: false, unref() { this.unrefCalled = true; } };
    let clearedTimer = null;

    t.mock.method(global, 'setInterval', (fn) => {
      capturedTick = fn;
      return fakeTimer;
    });
    t.mock.method(global, 'clearInterval', (timer) => {
      clearedTimer = timer;
    });

    const handle = expirationService.startConsultationExpirationScheduler({ intervalMs: 60000 });
    assert.equal(fakeTimer.unrefCalled, true);
    assert.equal(typeof capturedTick, 'function');

    // Allow startup catch-up runTick() to complete
    await new Promise((r) => setTimeout(r, 100));
    const [[afterStartup]] = await pool.execute(`SELECT status FROM consultations WHERE id = ?`, [cSched.id]);
    assert.equal(afterStartup.status, 'expired', 'Startup catch-up must expire overdue draft');

    // Simulate transient DB error on recurring tick, verify error logging and recovery on subsequent tick
    const loggedErrors = [];
    t.mock.method(console, 'error', (...args) => loggedErrors.push(args.join(' ')));
    const origExecute = pool.execute.bind(pool);
    let failOnce = true;
    t.mock.method(pool, 'execute', (...args) => {
      if (failOnce) {
        failOnce = false;
        return Promise.reject(new Error('Simulated transient MariaDB error'));
      }
      return origExecute(...args);
    });

    await capturedTick();
    assert.ok(
      loggedErrors.some((msg) => msg.includes('Consultation expiration tick failed')),
      'Scheduler error must be visibly logged'
    );

    // Reopen and expire again via next recurring tick to prove recovery after error
    await consultationsService.reopenExpiredConsultation({
      consultationId: cSched.id,
      reason: 'Verify recurring tick recovery after transient error',
      actorId: authorDoctorId,
      actorRoles: ['doctor'],
    });
    await pool.execute(
      `UPDATE consultations SET expires_at = DATE_SUB(NOW(), INTERVAL 1 MINUTE) WHERE id = ?`,
      [cSched.id]
    );

    await capturedTick();
    const [[afterRecoveryTick]] = await pool.execute(`SELECT status FROM consultations WHERE id = ?`, [cSched.id]);
    assert.equal(afterRecoveryTick.status, 'expired', 'Subsequent tick must recover cleanly after error');

    handle.stop();
    assert.equal(clearedTimer, fakeTimer, 'stop() must clear the scheduled interval timer');
  });

  it('enforces HTTP-level RBAC and visibility on POST /reopen and GET /lifecycle', async () => {
    const issueSessionToken = async (userId) => {
      const token = authService.signAccessToken(userId, 1);
      const { payload } = authService.verifyAccessToken(token);
      await pool.execute(
        `INSERT INTO user_sessions (jti, user_id, status, last_activity_at, idle_expires_at, absolute_expires_at)
         VALUES (?, ?, 'active', NOW(), DATE_ADD(NOW(), INTERVAL 1 HOUR), DATE_ADD(NOW(), INTERVAL 8 HOUR))`,
        [payload.jti, userId]
      );
      return token;
    };

    const authorToken = await issueSessionToken(authorDoctorId);
    const peerToken = await issueSessionToken(peerDoctorId);
    const cdToken = await issueSessionToken(clinicalDirectorId);
    const adminToken = await issueSessionToken(adminId);
    const nurseToken = await issueSessionToken(nurseId);

    // Unauthenticated blocked
    const unauth = await httpRequest('GET', `/api/clinical/consultations/${cEditableId}/lifecycle`);
    assert.equal(unauth.status, 401);

    // Nurse lacks consultations.reopen
    const nurseReopen = await httpRequest('POST', `/api/clinical/consultations/${cEditableId}/reopen`, {
      token: nurseToken,
      body: { reason: 'Nurse attempting reopen' },
    });
    assert.equal(nurseReopen.status, 403);

    // Admin lacks consultations.reopen
    const adminReopen = await httpRequest('POST', `/api/clinical/consultations/${cEditableId}/reopen`, {
      token: adminToken,
      body: { reason: 'Admin attempting reopen' },
    });
    assert.equal(adminReopen.status, 403);

    // Peer doctor has consultations.reopen permission but is not authoring doctor or clinical_director
    const peerReopen = await httpRequest('POST', `/api/clinical/consultations/${cEditableId}/reopen`, {
      token: peerToken,
      body: { reason: 'Peer doctor attempting reopen' },
    });
    assert.equal(peerReopen.status, 403);

    // Lifecycle GET: patient/visit mismatch isolation enforced via HTTP query guard
    const wrongPatientLifecycle = await httpRequest(
      'GET',
      `/api/clinical/consultations/${cEditableId}/lifecycle?patient_id=${otherPatientId}`,
      { token: authorToken }
    );
    assert.equal(wrongPatientLifecycle.status, 403);

    const wrongVisitLifecycle = await httpRequest(
      'GET',
      `/api/clinical/consultations/${cEditableId}/lifecycle?visit_id=${cancelledVisitId}`,
      { token: authorToken }
    );
    assert.equal(wrongVisitLifecycle.status, 403);

    // Authorized lifecycle GET returns append-only events
    const okLifecycle = await httpRequest(
      'GET',
      `/api/clinical/consultations/${cEditableId}/lifecycle?patient_id=${patientId}&visit_id=${activeVisitId}`,
      { token: authorToken }
    );
    assert.equal(okLifecycle.status, 200);
    assert.equal(Array.isArray(okLifecycle.json?.data?.events), true);
    assert.ok(okLifecycle.json.data.events.length >= 3);

    // Clinical Director can reopen via HTTP
    const cdReopen = await httpRequest('POST', `/api/clinical/consultations/${cEditableId}/reopen`, {
      token: cdToken,
      body: {
        reason: 'Clinical Director HTTP reopen verification',
        patient_id: patientId,
        visit_id: activeVisitId,
      },
    });
    assert.equal(cdReopen.status, 200);
    assert.equal(cdReopen.json?.data?.consultation?.status, 'draft');
  });
});
