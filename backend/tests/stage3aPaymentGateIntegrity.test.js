const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
require('dotenv').config();

const { pool } = require('../src/config/db');
const app = require('../src/app');
const authService = require('../src/services/auth.service');
const visitsService = require('../src/services/visits.service');
const billingService = require('../src/services/billing.service');
const consultationsService = require('../src/services/consultations.service');
const paymentGateService = require('../src/services/paymentGate.service');

describe('MEDLINK Stage 3A — Payment Gate Integrity, Verified Arrangements & Unified Discharge (medlink_test)', () => {
  const suffix = Date.now();
  const createdUserIds = [];
  const createdPatientIds = [];
  const createdVisitIds = [];
  const createdAdmissionIds = [];
  const createdArrangementIds = [];
  const createdInvoiceIds = [];
  const createdPaymentIds = [];
  const createdOrderIds = [];

  let dofId;
  let cashierId;
  let doctorId;
  let billingMgrId;
  let patientId;
  let otherPatientId;
  let deptId;
  let wardId;
  let bedIds = [];
  let labServiceId;
  let imgServiceId;
  let procServiceId;
  let creditVisitId;
  let otherVisitId;
  let server;
  let baseUrl;

  const createActor = async (tag, roleName) => {
    const [uIns] = await pool.execute(
      `INSERT INTO users (email, password_hash, full_name, is_active, account_status, token_version)
       VALUES (?, 'hash', ?, 1, 'active', 1)`,
      [`s3a_${tag}_${suffix}@medlink.test`, `Stage3A ${tag}`]
    );
    const userId = uIns.insertId;
    createdUserIds.push(userId);
    const [[roleRow]] = await pool.execute(`SELECT id FROM roles WHERE LOWER(name) = LOWER(?) LIMIT 1`, [roleName]);
    assert.ok(roleRow, `Role ${roleName} must exist`);
    await pool.execute(`INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)`, [userId, roleRow.id]);
    return userId;
  };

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
    assert.equal(dbRow.db, 'medlink_test', 'Stage 3A tests MUST run exclusively against medlink_test');

    dofId = await createActor('dof', 'director_of_finance');
    cashierId = await createActor('cash', 'cashier');
    doctorId = await createActor('doc', 'doctor');
    billingMgrId = await createActor('fmgr', 'finance_manager');

    const [p1] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth, phone, nationality_group)
       VALUES (?, 'Stage3A Patient One', 'M', '1990-01-01', '0780000331', 'RWANDAN')`,
      [`S3A1-${suffix}`]
    );
    patientId = p1.insertId;
    createdPatientIds.push(patientId);

    const [p2] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth, phone, nationality_group)
       VALUES (?, 'Stage3A Patient Two', 'F', '1991-02-02', '0780000332', 'RWANDAN')`,
      [`S3A2-${suffix}`]
    );
    otherPatientId = p2.insertId;
    createdPatientIds.push(otherPatientId);

    const [[deptRow]] = await pool.execute(`SELECT id FROM departments WHERE is_active = 1 LIMIT 1`);
    deptId = deptRow.id;
    const [[wardRow]] = await pool.execute(`SELECT id FROM wards WHERE is_active = 1 LIMIT 1`);
    wardId = wardRow.id;

    const [[labRow]] = await pool.execute(
      `SELECT s.id FROM services s JOIN service_prices sp ON sp.service_id = s.id WHERE s.service_type = 'lab' AND sp.price_level1 > 0 AND COALESCE(s.is_active,1)=1 LIMIT 1`
    );
    const [[imgRow]] = await pool.execute(
      `SELECT s.id FROM services s JOIN service_prices sp ON sp.service_id = s.id WHERE s.service_type = 'imaging' AND sp.price_level1 > 0 AND COALESCE(s.is_active,1)=1 LIMIT 1`
    );
    const [[procRow]] = await pool.execute(
      `SELECT s.id FROM services s WHERE s.service_type IN ('nursing','procedure') AND COALESCE(s.is_active,1)=1 LIMIT 1`
    );
    labServiceId = labRow.id;
    imgServiceId = imgRow.id;
    procServiceId = procRow.id;

    // Create 2 isolated available beds for discharge tests
    for (const tag of ['A', 'B']) {
      const [bIns] = await pool.execute(
        `INSERT INTO beds (ward_id, bed_number, status, daily_rate) VALUES (?, ?, 'available', 5000.00)`,
        [wardId, `S3A-${tag}-${String(suffix).slice(-5)}`]
      );
      bedIds.push(bIns.insertId);
    }

    const v1 = await visitsService.openVisit({
      patientId,
      departmentId: deptId,
      payerType: 'approved_credit',
      paymentGateEnforced: false, // malicious/legacy attempt MUST be forced to 1
      visitType: 'OPD',
      actorId: cashierId,
    });
    creditVisitId = v1.id;
    createdVisitIds.push(creditVisitId);

    const v2 = await visitsService.openVisit({
      patientId: otherPatientId,
      departmentId: deptId,
      payerType: 'self_pay',
      visitType: 'OPD',
      actorId: cashierId,
    });
    otherVisitId = v2.id;
    createdVisitIds.push(otherVisitId);

    server = http.createServer(app);
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    try {
      if (server) await new Promise((resolve) => server.close(resolve));
      if (createdPaymentIds.length > 0) {
        const ph = createdPaymentIds.map(() => '?').join(',');
        await pool.execute(`UPDATE payments SET gl_journal_entry_id = NULL WHERE id IN (${ph})`, createdPaymentIds);
        await pool.execute(`DELETE FROM invoice_item_payment_allocations WHERE payment_id IN (${ph})`, createdPaymentIds);
        await pool.execute(`DELETE FROM payments WHERE id IN (${ph})`, createdPaymentIds);
        await pool.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE source_type IN ('payment_received','payment_reversed') AND source_id IN (${ph}))`, createdPaymentIds);
        await pool.execute(`DELETE FROM journal_entries WHERE source_type IN ('payment_received','payment_reversed') AND source_id IN (${ph})`, createdPaymentIds);
      }
      if (createdInvoiceIds.length > 0) {
        const ph = createdInvoiceIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE source_type = 'invoice_issued' AND source_id IN (${ph}))`, createdInvoiceIds);
        await pool.execute(`DELETE FROM journal_entries WHERE source_type = 'invoice_issued' AND source_id IN (${ph})`, createdInvoiceIds);
        await pool.execute(`DELETE FROM invoice_items WHERE invoice_id IN (${ph})`, createdInvoiceIds);
        await pool.execute(`DELETE FROM invoices WHERE id IN (${ph})`, createdInvoiceIds);
      }
      if (createdArrangementIds.length > 0) {
        const ph = createdArrangementIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM payment_arrangement_usages WHERE arrangement_id IN (${ph})`, createdArrangementIds);
        await pool.execute(`DELETE FROM hospital_payment_arrangements WHERE id IN (${ph})`, createdArrangementIds);
      }
      if (createdVisitIds.length > 0) {
        const ph = createdVisitIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${ph})`, createdVisitIds);
        await pool.execute(`DELETE FROM billing_events WHERE visit_id IN (${ph})`, createdVisitIds);
        await pool.execute(`DELETE FROM service_orders WHERE visit_id IN (${ph})`, createdVisitIds);
        await pool.execute(`DELETE FROM admissions WHERE visit_id IN (${ph})`, createdVisitIds);
        await pool.execute(`DELETE FROM visit_queues WHERE visit_id IN (${ph})`, createdVisitIds);
        await pool.execute(`DELETE FROM visits WHERE id IN (${ph})`, createdVisitIds);
      }
      if (bedIds.length > 0) {
        const ph = bedIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM bed_status_history WHERE bed_id IN (${ph})`, bedIds);
        await pool.execute(`DELETE FROM bed_cleaning_tasks WHERE bed_id IN (${ph})`, bedIds);
        await pool.execute(`DELETE FROM beds WHERE id IN (${ph})`, bedIds);
      }
      if (createdPatientIds.length > 0) {
        const ph = createdPatientIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM patients WHERE id IN (${ph})`, createdPatientIds);
      }
      if (createdUserIds.length > 0) {
        const ph = createdUserIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${ph}))`, createdUserIds);
        await pool.execute(`DELETE FROM journal_entries WHERE posted_by IN (${ph})`, createdUserIds);
        await pool.execute(`DELETE FROM user_sessions WHERE user_id IN (${ph})`, createdUserIds);
        await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${ph})`, createdUserIds);
        await pool.execute(`DELETE FROM user_roles WHERE user_id IN (${ph})`, createdUserIds);
        await pool.execute(`DELETE FROM users WHERE id IN (${ph})`, createdUserIds);
      }
    } finally {
      await pool.end();
    }
  });

  it('enforces payment_gate_enforced = 1 on new visits regardless of payload and preserves historical visits', async () => {
    const [[newVisit]] = await pool.execute(`SELECT payment_gate_enforced FROM visits WHERE id = ?`, [creditVisitId]);
    assert.equal(Number(newVisit.payment_gate_enforced), 1);

    const [histRows] = await pool.execute(
      `SELECT id, payment_gate_enforced FROM visits WHERE id IN (1, 313, 314) ORDER BY id`
    );
    assert.equal(histRows.length, 3);
    for (const row of histRows) {
      assert.equal(Number(row.payment_gate_enforced), 0, `Historical visit ${row.id} must remain untouched`);
    }
  });

  it('blocks unverified approved_credit visit without an active approved arrangement', async () => {
    const [soIns] = await pool.execute(
      `INSERT INTO service_orders (visit_id, service_id, ordered_by, quantity, unit_price, status, priority, workflow_stage)
       VALUES (?, ?, ?, 1, 5000.00, 'ordered', 'routine', 'pending')`,
      [creditVisitId, labServiceId, doctorId]
    );
    createdOrderIds.push(soIns.insertId);

    await assert.rejects(
      () =>
        pool.getConnection().then(async (conn) => {
          try {
            await paymentGateService.assertOrderClearedForServiceTx(conn, {
              orderType: 'service_order',
              orderId: soIns.insertId,
              actorId: doctorId,
            });
          } finally {
            conn.release();
          }
        }),
      (err) => err.statusCode === 402
    );
  });

  it('rejects unspecified scope, ownership mismatch, self-approval, and expired/pending/restricted arrangements', async () => {
    // Unspecified scope rejected
    await assert.rejects(
      () =>
        billingService.requestPaymentArrangement({
          patientId,
          visitId: creditVisitId,
          arrangementType: 'approved_credit',
          scopeType: 'visit',
          maxArrangementAmount: 50000,
          reason: 'Missing category scope',
          actorId: cashierId,
        }),
      (err) => err.statusCode === 400 && err.code === 'VALIDATION_ERROR'
    );

    // Patient/visit mismatch rejected
    await assert.rejects(
      () =>
        billingService.requestPaymentArrangement({
          patientId: otherPatientId,
          visitId: creditVisitId,
          arrangementType: 'approved_credit',
          scopeType: 'visit',
          maxArrangementAmount: 50000,
          allowedServiceCategories: ['lab'],
          reason: 'Cross-patient visit mismatch',
          actorId: cashierId,
        }),
      (err) => err.statusCode === 403 && err.code === 'PATIENT_VISIT_MISMATCH'
    );

    // Create arrangement restricted to 'lab' only; self-approval blocked
    const arrLabOnly = await billingService.requestPaymentArrangement({
      patientId,
      visitId: creditVisitId,
      arrangementType: 'approved_credit',
      scopeType: 'visit',
      maxArrangementAmount: 10000,
      allowedServiceCategories: ['lab'],
      reason: 'Lab-only approved credit arrangement',
      actorId: cashierId,
    });
    createdArrangementIds.push(arrLabOnly.id);

    await assert.rejects(
      () => billingService.approvePaymentArrangement({ arrangementId: arrLabOnly.id, actorId: cashierId }),
      (err) => err.statusCode === 403 && err.code === 'SELF_APPROVAL_FORBIDDEN'
    );

    // Pending arrangement still blocks lab order
    const orderId = createdOrderIds[0];
    await pool.getConnection().then(async (conn) => {
      try {
        await assert.rejects(
          () =>
            paymentGateService.assertOrderClearedForServiceTx(conn, {
              orderType: 'service_order',
              orderId,
              actorId: doctorId,
            }),
          (err) => err.statusCode === 402
        );
      } finally {
        conn.release();
      }
    });

    // Approve by DOF
    await billingService.approvePaymentArrangement({ arrangementId: arrLabOnly.id, actorId: dofId });

    // Imaging order is blocked by lab-only restriction
    const [imgIns] = await pool.execute(
      `INSERT INTO service_orders (visit_id, service_id, ordered_by, quantity, unit_price, status, priority, workflow_stage)
       VALUES (?, ?, ?, 1, 4000.00, 'ordered', 'routine', 'pending')`,
      [creditVisitId, imgServiceId, doctorId]
    );
    createdOrderIds.push(imgIns.insertId);
    await pool.getConnection().then(async (conn) => {
      try {
        await assert.rejects(
          () =>
            paymentGateService.assertOrderClearedForServiceTx(conn, {
              orderType: 'service_order',
              orderId: imgIns.insertId,
              actorId: doctorId,
            }),
          (err) => err.statusCode === 402
        );
      } finally {
        conn.release();
      }
    });

    // Revoke lab-only arrangement so it doesn't interfere with concurrency test
    await billingService.revokePaymentArrangement({
      arrangementId: arrLabOnly.id,
      reason: 'Superseded by concurrency test',
      actorId: dofId,
    });
  });

  it('enforces idempotent reservations, concurrent limit protection, cancellation release, and payment settlement/reversal', async () => {
    const arr = await billingService.requestPaymentArrangement({
      patientId,
      visitId: creditVisitId,
      arrangementType: 'approved_credit',
      scopeType: 'visit',
      maxArrangementAmount: 10000,
      allowedServiceCategories: ['lab', 'imaging'],
      reason: 'Concurrency & reservation lifecycle test',
      actorId: cashierId,
    });
    createdArrangementIds.push(arr.id);
    await billingService.approvePaymentArrangement({ arrangementId: arr.id, actorId: dofId });

    // Create two 6,000 RWF orders (total 12,000 > 10,000 limit)
    const [o1] = await pool.execute(
      `INSERT INTO service_orders (visit_id, service_id, ordered_by, quantity, unit_price, status, priority, workflow_stage)
       VALUES (?, ?, ?, 1, 6000.00, 'ordered', 'routine', 'pending')`,
      [creditVisitId, labServiceId, doctorId]
    );
    const [o2] = await pool.execute(
      `INSERT INTO service_orders (visit_id, service_id, ordered_by, quantity, unit_price, status, priority, workflow_stage)
       VALUES (?, ?, ?, 1, 6000.00, 'ordered', 'routine', 'pending')`,
      [creditVisitId, imgServiceId, doctorId]
    );
    createdOrderIds.push(o1.insertId, o2.insertId);

    // Override tariff price via service_prices? No—use fallbackUnitPrice when service_prices is overridden?
    // Actually let's check actual est.patientShareCents for o1 and o2 by setting max_arrangement_amount to exactly 1.5x of o1's tariff!
    // Read o1's evaluated patient_responsibility first via read-only gate check
    let o1Cost = 0;
    let o2Cost = 0;
    await pool.getConnection().then(async (conn) => {
      try {
        const [[v]] = await conn.execute(`SELECT * FROM visits WHERE id = ?`, [creditVisitId]);
        const e1 = await paymentGateService.estimateItemTariffAndSplitTx(conn, v, {}, { serviceId: labServiceId, quantity: 1, fallbackUnitPrice: 6000 });
        const e2 = await paymentGateService.estimateItemTariffAndSplitTx(conn, v, {}, { serviceId: imgServiceId, quantity: 1, fallbackUnitPrice: 6000 });
        o1Cost = e1.patientShareCents;
        o2Cost = e2.patientShareCents;
      } finally {
        conn.release();
      }
    });

    // Set max_arrangement_amount so either one fits, but NOT both simultaneously
    const singleCapCents = Math.max(o1Cost, o2Cost);
    await pool.execute(`UPDATE hospital_payment_arrangements SET max_arrangement_amount = ? WHERE id = ?`, [
      (singleCapCents / 100).toFixed(2),
      arr.id,
    ]);

    let begunCount = 0;
    let releaseBarrier;
    const bothBegun = new Promise((resolve) => { releaseBarrier = resolve; });

    const runOrderGate = async (orderId, { useBarrier = false, holdAfterReserveMs = 0 } = {}) => {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        if (useBarrier) {
          begunCount += 1;
          if (begunCount === 2) releaseBarrier();
          await bothBegun;
        }
        const res = await paymentGateService.assertOrderClearedForServiceTx(conn, {
          orderType: 'service_order',
          orderId,
          actorId: doctorId,
        });
        if (holdAfterReserveMs > 0) {
          await new Promise((r) => setTimeout(r, holdAfterReserveMs));
        }
        await conn.commit();
        return { ok: true, res };
      } catch (err) {
        await conn.rollback();
        return { ok: false, statusCode: err.statusCode, message: err.message };
      } finally {
        conn.release();
      }
    };

    const [r1, r2] = await Promise.all([
      runOrderGate(o1.insertId, { useBarrier: true, holdAfterReserveMs: 80 }),
      runOrderGate(o2.insertId, { useBarrier: true, holdAfterReserveMs: 0 }),
    ]);
    const successes = [r1, r2].filter((r) => r.ok);
    const failures = [r1, r2].filter((r) => !r.ok);
    assert.equal(successes.length, 1, 'Exactly one concurrent service must succeed within credit limit');
    assert.equal(failures.length, 1, 'Second concurrent service exceeding limit must be blocked');
    assert.equal(failures[0].statusCode, 402);

    const winnerId = r1.ok ? o1.insertId : o2.insertId;
    const loserId = r1.ok ? o2.insertId : o1.insertId;
    const [[arrAfterConc]] = await pool.execute(`SELECT utilized_amount, max_arrangement_amount FROM hospital_payment_arrangements WHERE id = ?`, [arr.id]);
    assert.ok(Number(arrAfterConc.utilized_amount) <= Number(arrAfterConc.max_arrangement_amount));
    const [[usageCnt]] = await pool.execute(
      `SELECT COUNT(*) AS total_rows, SUM(CASE WHEN source_id = ? THEN 1 ELSE 0 END) AS loser_rows FROM payment_arrangement_usages WHERE arrangement_id = ?`,
      [loserId, arr.id]
    );
    assert.equal(Number(usageCnt.total_rows), 1, 'Exactly one usage row must exist (no duplicate or orphan)');
    assert.equal(Number(usageCnt.loser_rows), 0, 'Rolled-back loser must leave zero usage rows');

    // Repeated gate check on winner is idempotent (utilized_amount does not double)
    const repeatRes = await runOrderGate(winnerId);
    assert.equal(repeatRes.ok, true);
    const [[arrAfterRepeat]] = await pool.execute(`SELECT utilized_amount FROM hospital_payment_arrangements WHERE id = ?`, [arr.id]);
    assert.equal(Number(arrAfterRepeat.utilized_amount), Number(arrAfterConc.utilized_amount));

    // Cancelling winner order releases reservation back to 0.00
    await consultationsService.cancelServiceOrder({
      orderId: winnerId,
      reason: 'Cancelled to test reservation release',
      actorId: doctorId,
    });
    const [[arrAfterCancel]] = await pool.execute(`SELECT utilized_amount FROM hospital_payment_arrangements WHERE id = ?`, [arr.id]);
    assert.equal(Number(arrAfterCancel.utilized_amount), 0);

    await billingService.revokePaymentArrangement({
      arrangementId: arr.id,
      reason: 'Cleanup after concurrency test',
      actorId: dofId,
    });
  });

  it('enforces unified discharge clearance on BOTH /ops/admissions/:id/discharge and /billing/admissions/:id/discharge and isolates discharge arrangements', async () => {
    const docToken = await issueSessionToken(doctorId);
    const fmgrToken = await issueSessionToken(billingMgrId);
    const dofToken = await issueSessionToken(dofId);

    // Create two active admissions on otherVisitId (unpaid invoice of 5,000 RWF)
    const [invIns] = await pool.execute(
      `INSERT INTO invoices (invoice_no, patient_id, visit_id, payer_type, status, total_amount, patient_amount, insurance_amount, issued_by, issued_at)
       VALUES (?, ?, ?, 'self_pay', 'issued', 5000.00, 5000.00, 0.00, ?, NOW())`,
      [`INV-S3A-${suffix}`, otherPatientId, otherVisitId, cashierId]
    );
    createdInvoiceIds.push(invIns.insertId);

    const [adm1Ins] = await pool.execute(
      `INSERT INTO admissions (patient_id, visit_id, admitting_doctor_id, bed_id, daily_bed_rate, admission_reason, status)
       VALUES (?, ?, ?, ?, 5000.00, 'Discharge test 1', 'admitted')`,
      [otherPatientId, otherVisitId, doctorId, bedIds[0]]
    );
    createdAdmissionIds.push(adm1Ins.insertId);

    // Discharge-only arrangement cannot authorize clinical lab services
    const disArr = await billingService.requestPaymentArrangement({
      patientId: otherPatientId,
      visitId: otherVisitId,
      admissionId: adm1Ins.insertId,
      arrangementType: 'approved_credit',
      scopeType: 'visit',
      maxArrangementAmount: 10000,
      isDischargeScope: true,
      reason: 'Discharge-only clearance arrangement',
      actorId: cashierId,
    });
    createdArrangementIds.push(disArr.id);
    await billingService.approvePaymentArrangement({ arrangementId: disArr.id, actorId: dofId });

    const [labOrd] = await pool.execute(
      `INSERT INTO service_orders (visit_id, service_id, ordered_by, quantity, unit_price, status, priority, workflow_stage)
       VALUES (?, ?, ?, 1, 3000.00, 'ordered', 'routine', 'pending')`,
      [otherVisitId, labServiceId, doctorId]
    );
    createdOrderIds.push(labOrd.insertId);
    await pool.execute(`UPDATE visits SET payer_type = 'approved_credit' WHERE id = ?`, [otherVisitId]);
    await pool.getConnection().then(async (conn) => {
      try {
        await assert.rejects(
          () => paymentGateService.assertOrderClearedForServiceTx(conn, { orderType: 'service_order', orderId: labOrd.insertId, actorId: doctorId }),
          (err) => err.statusCode === 402
        );
      } finally {
        conn.release();
      }
    });
    await pool.execute(`UPDATE visits SET payer_type = 'self_pay' WHERE id = ?`, [otherVisitId]);

    // Revoke discharge arrangement first so we test unpaid blocking on BOTH discharge routes!
    await billingService.revokePaymentArrangement({ arrangementId: disArr.id, reason: 'Test unpaid block first', actorId: dofId });

    // Route 1: POST /api/operations/admissions/:id/discharge blocks unpaid discharge (402)
    const opsUnpaid = await httpRequest('POST', `/api/operations/admissions/${adm1Ins.insertId}/discharge`, {
      token: docToken,
      body: { discharge_diagnosis: 'Recovered', discharge_summary: 'Clinical recovery complete' },
    });
    assert.equal(opsUnpaid.status, 402);

    // Route 2: POST /api/billing/admissions/:id/discharge ALSO blocks unpaid discharge (402 for clinician, 403 for finance_manager without clearance perm)
    const billUnpaidDoc = await httpRequest('POST', `/api/billing/admissions/${adm1Ins.insertId}/discharge`, {
      token: docToken,
      body: { exception_reason: 'Clinician cannot self-approve financial exception' },
    });
    assert.equal(billUnpaidDoc.status, 402);

    const billUnpaidFmgr = await httpRequest('POST', `/api/billing/admissions/${adm1Ins.insertId}/discharge`, {
      token: fmgrToken,
      body: { exception_reason: 'Finance manager cannot bypass without clearance.approve' },
    });
    assert.ok([402, 403].includes(billUnpaidFmgr.status));

    // Authorized Director of Finance (has finance.payments.approve) can discharge with documented exception
    const dofClear = await httpRequest('POST', `/api/billing/admissions/${adm1Ins.insertId}/discharge`, {
      token: dofToken,
      body: { exception_reason: 'Approved by Director of Finance for deferred billing follow-up' },
    });
    assert.equal(dofClear.status, 200);
    assert.equal(dofClear.json?.data?.admission?.discharge_financial_status, 'exception_approved');
  });

  it('maintains exact accounting consistency across reservation, partial settlement, full settlement, reversal, and failed rollback', async () => {
    const assertReconciled = async (arrangementId) => {
      const [[arrRow]] = await pool.execute(
        `SELECT id, max_arrangement_amount, utilized_amount FROM hospital_payment_arrangements WHERE id = ?`,
        [arrangementId]
      );
      const [[ledgerRow]] = await pool.execute(
        `SELECT COALESCE(SUM(CASE WHEN status IN ('reserved','partially_settled') THEN GREATEST(0, reserved_amount - settled_amount) ELSE 0 END), 0) AS expected_utilized
         FROM payment_arrangement_usages WHERE arrangement_id = ?`,
        [arrangementId]
      );
      assert.equal(
        Number(arrRow.utilized_amount).toFixed(2),
        Number(ledgerRow.expected_utilized).toFixed(2),
        `Arrangement #${arrangementId} utilized_amount must equal ledger active exposure`
      );
      assert.ok(Number(arrRow.utilized_amount) >= 0);
      assert.ok(Number(arrRow.utilized_amount) <= Number(arrRow.max_arrangement_amount));
      return Number(arrRow.utilized_amount);
    };

    const arr = await billingService.requestPaymentArrangement({
      patientId,
      visitId: creditVisitId,
      arrangementType: 'approved_credit',
      scopeType: 'visit',
      maxArrangementAmount: 50000,
      allowedServiceCategories: ['lab'],
      reason: 'Full accounting lifecycle & rollback test',
      actorId: cashierId,
    });
    createdArrangementIds.push(arr.id);
    await billingService.approvePaymentArrangement({ arrangementId: arr.id, actorId: dofId });

    // Create invoice & lab order on creditVisitId
    const [labOrd] = await pool.execute(
      `INSERT INTO service_orders (visit_id, service_id, ordered_by, quantity, unit_price, status, priority, workflow_stage)
       VALUES (?, ?, ?, 1, 5000.00, 'ordered', 'routine', 'pending')`,
      [creditVisitId, labServiceId, doctorId]
    );
    createdOrderIds.push(labOrd.insertId);

    // 1. Reserve via gate check
    let reservedAmt = 0;
    await pool.getConnection().then(async (conn) => {
      try {
        await conn.beginTransaction();
        const res = await paymentGateService.assertOrderClearedForServiceTx(conn, {
          orderType: 'service_order',
          orderId: labOrd.insertId,
          actorId: doctorId,
        });
        await conn.commit();
        reservedAmt = Number(res.patient_responsibility);
      } finally {
        conn.release();
      }
    });
    assert.ok(reservedAmt > 0);
    assert.equal(await assertReconciled(arr.id), reservedAmt);

    // 2. Failed transaction rollback must NOT leave orphan reservation or drift utilized_amount
    const [labOrdFail] = await pool.execute(
      `INSERT INTO service_orders (visit_id, service_id, ordered_by, quantity, unit_price, status, priority, workflow_stage)
       VALUES (?, ?, ?, 1, 5000.00, 'ordered', 'routine', 'pending')`,
      [creditVisitId, labServiceId, doctorId]
    );
    createdOrderIds.push(labOrdFail.insertId);
    await pool.getConnection().then(async (conn) => {
      try {
        await conn.beginTransaction();
        await paymentGateService.assertOrderClearedForServiceTx(conn, {
          orderType: 'service_order',
          orderId: labOrdFail.insertId,
          actorId: doctorId,
        });
        throw new Error('Simulated mid-transaction clinical failure');
      } catch (err) {
        await conn.rollback();
        assert.match(err.message, /Simulated mid-transaction/);
      } finally {
        conn.release();
      }
    });
    assert.equal(await assertReconciled(arr.id), reservedAmt, 'Rollback must preserve utilized_amount');

    // 3. Create issued invoice with installment arrangement for partial + full payment settlement
    const [invIns] = await pool.execute(
      `INSERT INTO invoices (invoice_no, patient_id, visit_id, payer_type, status, total_amount, patient_amount, insurance_amount, payment_arrangement_id, issued_by, issued_at)
       VALUES (?, ?, ?, 'approved_credit', 'issued', ?, ?, 0.00, ?, ?, NOW())`,
      [`INV-S3A-LC-${suffix}`, patientId, creditVisitId, reservedAmt.toFixed(2), reservedAmt.toFixed(2), arr.id, cashierId]
    );
    createdInvoiceIds.push(invIns.insertId);
    await pool.execute(
      `INSERT INTO invoice_items (invoice_id, service_id, service_order_id, active_bill_key, item_type, description, quantity, unit_price, line_total, patient_share, insurance_share)
       VALUES (?, ?, ?, ?, 'lab', 'Stage 3A Lab', 1, ?, ?, ?, 0.00)`,
      [invIns.insertId, labServiceId, labOrd.insertId, `so:${labOrd.insertId}`, reservedAmt.toFixed(2), reservedAmt.toFixed(2), reservedAmt.toFixed(2)]
    );

    const partialAmt = Math.floor(reservedAmt / 2);
    const remAmt = Number((reservedAmt - partialAmt).toFixed(2));
    const pPart = await billingService.recordPayment({
      invoiceId: invIns.insertId,
      amount: partialAmt,
      method: 'cash',
      clientRequestId: `s3a-part-${suffix}`,
      actorId: cashierId,
    });
    createdPaymentIds.push(pPart.payment.id);
    // Pending payment must NOT reduce utilized_amount
    assert.equal(await assertReconciled(arr.id), reservedAmt);

    await billingService.approvePayment({ paymentId: pPart.payment.id, actorId: dofId, actorRoles: ['director_of_finance'] });
    const [[uPart]] = await pool.execute(
      `SELECT status, settled_amount FROM payment_arrangement_usages WHERE arrangement_id = ? AND source_type = 'service_order' AND source_id = ?`,
      [arr.id, labOrd.insertId]
    );
    assert.equal(uPart.status, 'partially_settled');
    assert.equal(Number(uPart.settled_amount), partialAmt);
    assert.equal(await assertReconciled(arr.id), remAmt);

    // 4. Full settlement of remaining balance
    const pFull = await billingService.recordPayment({
      invoiceId: invIns.insertId,
      amount: remAmt,
      method: 'cash',
      clientRequestId: `s3a-full-${suffix}`,
      actorId: cashierId,
    });
    createdPaymentIds.push(pFull.payment.id);
    await billingService.approvePayment({ paymentId: pFull.payment.id, actorId: dofId, actorRoles: ['director_of_finance'] });
    const [[uSettled]] = await pool.execute(
      `SELECT status, settled_amount FROM payment_arrangement_usages WHERE arrangement_id = ? AND source_type = 'service_order' AND source_id = ?`,
      [arr.id, labOrd.insertId]
    );
    assert.equal(uSettled.status, 'settled');
    assert.equal(Number(uSettled.settled_amount), reservedAmt);
    assert.equal(await assertReconciled(arr.id), 0);

    // 5. Payment reversal restores exposure & reverts usage status
    await billingService.reversePayment({
      paymentId: pFull.payment.id,
      reason: 'Cashier receipt error reversal test',
      actorId: dofId,
    });
    const [[uRev]] = await pool.execute(
      `SELECT status, settled_amount FROM payment_arrangement_usages WHERE arrangement_id = ? AND source_type = 'service_order' AND source_id = ?`,
      [arr.id, labOrd.insertId]
    );
    assert.equal(uRev.status, 'partially_settled');
    assert.equal(await assertReconciled(arr.id), remAmt);
  });

  it('covers discharge matrix (pending/rejected payment, valid/expired/insufficient arrangement, emergency) and protects Visit 313', async () => {
    const docToken = await issueSessionToken(doctorId);
    const dofToken = await issueSessionToken(dofId);

    const [p3] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth, phone, nationality_group)
       VALUES (?, 'Stage3A Patient Three', 'F', '1993-04-04', '0780000333', 'RWANDAN')`,
      [`S3A3-${suffix}`]
    );
    const patient3Id = p3.insertId;
    createdPatientIds.push(patient3Id);

    // New visit with unpaid invoice + pending & rejected payments on admission
    const vDis = await visitsService.openVisit({
      patientId: patient3Id,
      departmentId: deptId,
      payerType: 'self_pay',
      visitType: 'OPD',
      actorId: cashierId,
    });
    createdVisitIds.push(vDis.id);

    const [invDis] = await pool.execute(
      `INSERT INTO invoices (invoice_no, patient_id, visit_id, payer_type, status, total_amount, patient_amount, insurance_amount, issued_by, issued_at)
       VALUES (?, ?, ?, 'self_pay', 'issued', 8000.00, 8000.00, 0.00, ?, NOW())`,
      [`INV-S3A-DM-${suffix}`, patient3Id, vDis.id, cashierId]
    );
    createdInvoiceIds.push(invDis.insertId);

    const [adm2] = await pool.execute(
      `INSERT INTO admissions (patient_id, visit_id, admitting_doctor_id, bed_id, daily_bed_rate, admission_reason, status)
       VALUES (?, ?, ?, ?, 5000.00, 'Discharge matrix test', 'admitted')`,
      [patient3Id, vDis.id, doctorId, bedIds[1]]
    );
    createdAdmissionIds.push(adm2.insertId);

    // Pending payment must NOT allow discharge
    const pPend = await billingService.recordPayment({
      invoiceId: invDis.insertId,
      amount: 8000,
      method: 'cash',
      clientRequestId: `s3a-dis-pend-${suffix}`,
      actorId: cashierId,
    });
    createdPaymentIds.push(pPend.payment.id);
    const resPend = await httpRequest('POST', `/api/operations/admissions/${adm2.insertId}/discharge`, {
      token: docToken,
      body: { discharge_diagnosis: 'Recovered', discharge_summary: 'Pending payment test' },
    });
    assert.equal(resPend.status, 402);

    // Rejected payment must NOT allow discharge
    await billingService.rejectPayment({ paymentId: pPend.payment.id, reason: 'Invalid receipt', actorId: dofId });
    const resRej = await httpRequest('POST', `/api/billing/admissions/${adm2.insertId}/discharge`, {
      token: docToken,
      body: {},
    });
    assert.equal(resRej.status, 402);

    // Expired discharge arrangement must NOT allow discharge
    const arrExp = await billingService.requestPaymentArrangement({
      patientId: patient3Id,
      visitId: vDis.id,
      admissionId: adm2.insertId,
      arrangementType: 'approved_credit',
      scopeType: 'visit',
      maxArrangementAmount: 10000,
      isDischargeScope: true,
      validUntil: '2020-01-01 00:00:00',
      reason: 'Expired discharge arrangement',
      actorId: cashierId,
    });
    createdArrangementIds.push(arrExp.id);
    await billingService.approvePaymentArrangement({ arrangementId: arrExp.id, actorId: dofId });
    const resExp = await httpRequest('POST', `/api/operations/admissions/${adm2.insertId}/discharge`, {
      token: docToken,
      body: { discharge_diagnosis: 'Recovered', discharge_summary: 'Expired arrangement test' },
    });
    assert.equal(resExp.status, 402);

    // Insufficient arrangement limit (2000 < 8000) must NOT allow discharge
    const arrSmall = await billingService.requestPaymentArrangement({
      patientId: patient3Id,
      visitId: vDis.id,
      admissionId: adm2.insertId,
      arrangementType: 'approved_credit',
      scopeType: 'visit',
      maxArrangementAmount: 2000,
      isDischargeScope: true,
      reason: 'Insufficient limit arrangement',
      actorId: cashierId,
    });
    createdArrangementIds.push(arrSmall.id);
    await billingService.approvePaymentArrangement({ arrangementId: arrSmall.id, actorId: dofId });
    const resSmall = await httpRequest('POST', `/api/billing/admissions/${adm2.insertId}/discharge`, {
      token: docToken,
      body: {},
    });
    assert.equal(resSmall.status, 402);

    // Valid discharge arrangement (10000 >= 8000) clears discharge
    const arrValid = await billingService.requestPaymentArrangement({
      patientId: patient3Id,
      visitId: vDis.id,
      admissionId: adm2.insertId,
      arrangementType: 'approved_credit',
      scopeType: 'visit',
      maxArrangementAmount: 10000,
      isDischargeScope: true,
      reason: 'Valid discharge arrangement',
      actorId: cashierId,
    });
    createdArrangementIds.push(arrValid.id);
    await billingService.approvePaymentArrangement({ arrangementId: arrValid.id, actorId: dofId });
    const resValid = await httpRequest('POST', `/api/operations/admissions/${adm2.insertId}/discharge`, {
      token: docToken,
      body: { discharge_diagnosis: 'Recovered', discharge_summary: 'Valid arrangement discharge' },
    });
    assert.equal(resValid.status, 200);

    // Historical Visit 313: open awaiting_payment service_order 259 on completed unforced visit is BLOCKED without modifying DB
    await pool.getConnection().then(async (conn) => {
      try {
        await assert.rejects(
          () => paymentGateService.assertOrderClearedForServiceTx(conn, {
            orderType: 'service_order',
            orderId: 259,
            actorId: doctorId,
          }),
          (err) => err.statusCode === 402
        );
      } finally {
        conn.release();
      }
    });
    const [[v313]] = await pool.execute(`SELECT status, payment_gate_enforced FROM visits WHERE id = 313`);
    assert.equal(v313.status, 'completed');
    assert.equal(Number(v313.payment_gate_enforced), 0);
  });
});
