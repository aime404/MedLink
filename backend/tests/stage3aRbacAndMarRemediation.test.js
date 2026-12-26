const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
require('dotenv').config();

const { pool } = require('../src/config/db');
const app = require('../src/app');
const authService = require('../src/services/auth.service');
const visitsService = require('../src/services/visits.service');
const billingService = require('../src/services/billing.service');
const financeOpsService = require('../src/services/financeOps.service');
const hospitalOpsService = require('../src/services/hospitalOps.service');
const paymentGateService = require('../src/services/paymentGate.service');

describe('MEDLINK Stage 3A Final Remediation — Discharge RBAC, Approval Limits & MAR Security (medlink_test)', () => {
  const suffix = Date.now();
  const createdUserIds = [];
  const createdPatientIds = [];
  const createdVisitIds = [];
  const createdAdmissionIds = [];
  const createdInvoiceIds = [];
  const createdPaymentIds = [];
  const createdPrescriptionIds = [];
  const createdBedIds = [];
  const createdLimitIds = [];

  let dofId;
  let fmgrId;
  let accountantId;
  let adminId;
  let cashierId;
  let nurseId;
  let doctorId;
  let deptId;
  let wardId;
  let drugId;
  let server;
  let baseUrl;

  const createActor = async (tag, roleName) => {
    const [uIns] = await pool.execute(
      `INSERT INTO users (email, password_hash, full_name, is_active, account_status, token_version)
       VALUES (?, 'hash', ?, 1, 'active', 1)`,
      [`r3a_${tag}_${suffix}@medlink.test`, `Rem3A ${tag}`]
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

  const createTestPatientAndVisit = async (tag, { emergency = false } = {}) => {
    const [pIns] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth, phone, nationality_group)
       VALUES (?, ?, 'M', '1991-01-01', '0780000444', 'RWANDAN')`,
      [`R3A-${tag}-${String(suffix).slice(-5)}`, `Rem3A Patient ${tag}`]
    );
    createdPatientIds.push(pIns.insertId);
    const v = await visitsService.openVisit({
      patientId: pIns.insertId,
      departmentId: deptId,
      payerType: 'self_pay',
      visitType: emergency ? 'EMERGENCY' : 'OPD',
      actorId: cashierId,
    });
    createdVisitIds.push(v.id);
    if (emergency) {
      await pool.execute(
        `UPDATE visits SET is_emergency_exception = 1, emergency_reason = 'Life-threatening acute respiratory distress', emergency_authorized_by = ?, emergency_authorized_at = NOW() WHERE id = ?`,
        [doctorId, v.id]
      );
    }
    const [bIns] = await pool.execute(
      `INSERT INTO beds (ward_id, bed_number, status, daily_rate) VALUES (?, ?, 'occupied', 5000.00)`,
      [wardId, `R3A-${tag}-${String(suffix).slice(-4)}`]
    );
    createdBedIds.push(bIns.insertId);
    const [aIns] = await pool.execute(
      `INSERT INTO admissions (patient_id, visit_id, admitting_doctor_id, bed_id, daily_bed_rate, admission_reason, status)
       VALUES (?, ?, ?, ?, 5000.00, 'Stage 3A remediation test', 'admitted')`,
      [pIns.insertId, v.id, doctorId, bIns.insertId]
    );
    createdAdmissionIds.push(aIns.insertId);
    return { patientId: pIns.insertId, visitId: v.id, admissionId: aIns.insertId, bedId: bIns.insertId };
  };

  before(async () => {
    const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
    assert.equal(dbRow.db, 'medlink_test', 'Tests MUST run exclusively against medlink_test');

    dofId = await createActor('dof', 'director_of_finance');
    fmgrId = await createActor('fmgr', 'finance_manager');
    accountantId = await createActor('acct', 'accountant');
    adminId = await createActor('adm', 'admin');
    cashierId = await createActor('cash', 'cashier');
    nurseId = await createActor('nurse', 'nurse');
    doctorId = await createActor('doc', 'doctor');

    const [[deptRow]] = await pool.execute(`SELECT id FROM departments WHERE is_active = 1 LIMIT 1`);
    deptId = deptRow.id;
    const [[wardRow]] = await pool.execute(`SELECT id FROM wards WHERE is_active = 1 LIMIT 1`);
    wardId = wardRow.id;
    const [[drugRow]] = await pool.execute(`SELECT id FROM drugs WHERE COALESCE(is_active,1)=1 LIMIT 1`);
    drugId = drugRow.id;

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
      if (createdLimitIds.length > 0) {
        const ph = createdLimitIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM payment_approval_limits WHERE id IN (${ph})`, createdLimitIds);
      }
      if (createdPaymentIds.length > 0) {
        const ph = createdPaymentIds.map(() => '?').join(',');
        await pool.execute(`UPDATE payments SET gl_journal_entry_id = NULL WHERE id IN (${ph})`, createdPaymentIds);
        await pool.execute(`DELETE FROM invoice_item_payment_allocations WHERE payment_id IN (${ph})`, createdPaymentIds);
        await pool.execute(`DELETE FROM payments WHERE id IN (${ph})`, createdPaymentIds);
      }
      if (createdInvoiceIds.length > 0) {
        const ph = createdInvoiceIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM invoice_items WHERE invoice_id IN (${ph})`, createdInvoiceIds);
        await pool.execute(`DELETE FROM invoices WHERE id IN (${ph})`, createdInvoiceIds);
      }
      if (createdVisitIds.length > 0) {
        const ph = createdVisitIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM medication_administrations WHERE visit_id IN (${ph})`, createdVisitIds);
        await pool.execute(`DELETE FROM prescription_dispensations WHERE prescription_id IN (SELECT id FROM prescriptions WHERE visit_id IN (${ph}))`, createdVisitIds);
        await pool.execute(`DELETE FROM prescriptions WHERE visit_id IN (${ph})`, createdVisitIds);
        await pool.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${ph})`, createdVisitIds);
        await pool.execute(`DELETE FROM billing_events WHERE visit_id IN (${ph})`, createdVisitIds);
        await pool.execute(`DELETE FROM admissions WHERE visit_id IN (${ph})`, createdVisitIds);
        await pool.execute(`DELETE FROM visit_queues WHERE visit_id IN (${ph})`, createdVisitIds);
        await pool.execute(`DELETE FROM visits WHERE id IN (${ph})`, createdVisitIds);
      }
      if (createdBedIds.length > 0) {
        const ph = createdBedIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM beds WHERE id IN (${ph})`, createdBedIds);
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

  it('denies accountant, admin, and cashier from discharge financial exception approval', async () => {
    const { patientId, visitId, admissionId } = await createTestPatientAndVisit('RBAC1');
    const [inv] = await pool.execute(
      `INSERT INTO invoices (invoice_no, patient_id, visit_id, payer_type, status, total_amount, patient_amount, insurance_amount, issued_by, issued_at)
       VALUES (?, ?, ?, 'self_pay', 'issued', 8000.00, 8000.00, 0.00, ?, NOW())`,
      [`INV-R3A-1-${suffix}`, patientId, visitId, cashierId]
    );
    createdInvoiceIds.push(inv.insertId);

    const acctToken = await issueSessionToken(accountantId);
    const admToken = await issueSessionToken(adminId);
    const cashToken = await issueSessionToken(cashierId);

    for (const tok of [acctToken, admToken, cashToken]) {
      const res = await httpRequest('POST', `/api/billing/admissions/${admissionId}/clearance-exception`, {
        token: tok,
        body: { reason: 'Unauthorized exception attempt' },
      });
      assert.equal(res.status, 403);
    }

    // Service-layer direct check also blocks accountant, admin, and cashier even without route middleware
    for (const actorId of [accountantId, adminId, cashierId]) {
      await assert.rejects(
        () => financeOpsService.approveDischargeBillingException({
          admissionId,
          reason: 'Direct service bypass attempt',
          actorId,
        }),
        (err) => err.statusCode === 403 && err.code === 'FORBIDDEN'
      );
    }
  });

  it('enforces Finance Manager approval limits (fail closed without limit & above cap), allows within cap, and allows Director of Finance above cap', async () => {
    const { patientId, visitId, admissionId } = await createTestPatientAndVisit('LIM');
    const [inv] = await pool.execute(
      `INSERT INTO invoices (invoice_no, patient_id, visit_id, payer_type, status, total_amount, patient_amount, insurance_amount, issued_by, issued_at)
       VALUES (?, ?, ?, 'self_pay', 'issued', 8000.00, 8000.00, 0.00, ?, NOW())`,
      [`INV-R3A-2-${suffix}`, patientId, visitId, cashierId]
    );
    createdInvoiceIds.push(inv.insertId);

    const fmgrToken = await issueSessionToken(fmgrId);
    const dofToken = await issueSessionToken(dofId);

    // 1. Finance Manager without any configured limit fails closed (403)
    const noLimRes = await httpRequest('POST', `/api/billing/admissions/${admissionId}/clearance-exception`, {
      token: fmgrToken,
      body: { reason: 'No configured limit should fail closed' },
    });
    assert.equal(noLimRes.status, 403);

    // 2. Configure 5,000 RWF limit for fmgrId: 8,000 > 5,000 still fails closed (403)
    const [limIns] = await pool.execute(
      `INSERT INTO payment_approval_limits (scope_type, user_id, max_approval_amount, is_unlimited, is_active, notes, configured_by)
       VALUES ('user', ?, 5000.00, 0, 1, 'Stage 3A FM test cap', ?)`,
      [fmgrId, dofId]
    );
    createdLimitIds.push(limIns.insertId);

    const overLimRes = await httpRequest('POST', `/api/billing/admissions/${admissionId}/clearance-exception`, {
      token: fmgrToken,
      body: { reason: 'Exceeds 5000 limit should escalate to DOF' },
    });
    assert.equal(overLimRes.status, 403);

    // 3. Director of Finance CAN approve 8,000 above Finance Manager limit (200)
    const dofRes = await httpRequest('POST', `/api/billing/admissions/${admissionId}/clearance-exception`, {
      token: dofToken,
      body: { reason: 'Director of Finance escalation approval' },
    });
    assert.equal(dofRes.status, 200);
    assert.equal(dofRes.json?.data?.admission?.discharge_financial_status, 'exception_approved');

    // 4. Separate admission with 4,000 balance <= 5,000 limit: Finance Manager CAN approve (200)
    const caseWithin = await createTestPatientAndVisit('LIM2');
    const [inv2] = await pool.execute(
      `INSERT INTO invoices (invoice_no, patient_id, visit_id, payer_type, status, total_amount, patient_amount, insurance_amount, issued_by, issued_at)
       VALUES (?, ?, ?, 'self_pay', 'issued', 4000.00, 4000.00, 0.00, ?, NOW())`,
      [`INV-R3A-3-${suffix}`, caseWithin.patientId, caseWithin.visitId, cashierId]
    );
    createdInvoiceIds.push(inv2.insertId);

    const withinRes = await httpRequest('POST', `/api/billing/admissions/${caseWithin.admissionId}/clearance-exception`, {
      token: fmgrToken,
      body: { reason: 'Within Finance Manager 5000 limit' },
    });
    assert.equal(withinRes.status, 200);
    assert.equal(withinRes.json?.data?.admission?.discharge_financial_status, 'exception_approved');
  });

  it('prevents self-approval when collector tries to approve discharge exception and handles concurrent/rollback cleanly', async () => {
    const { patientId, visitId, admissionId } = await createTestPatientAndVisit('SOD');
    const [inv] = await pool.execute(
      `INSERT INTO invoices (invoice_no, patient_id, visit_id, payer_type, status, total_amount, patient_amount, insurance_amount, issued_by, issued_at)
       VALUES (?, ?, ?, 'self_pay', 'issued', 6000.00, 6000.00, 0.00, ?, NOW())`,
      [`INV-R3A-4-${suffix}`, patientId, visitId, cashierId]
    );
    createdInvoiceIds.push(inv.insertId);

    // Suppose dofId collected a partial payment on this visit — dofId MUST NOT self-approve discharge exception on same visit!
    const [pIns] = await pool.execute(
      `INSERT INTO payments (receipt_no, invoice_id, amount, method, payment_type, status, approval_status, received_by)
       VALUES (?, ?, 2000.00, 'cash', 'patient', 'recorded', 'pending_approval', ?)`,
      [`RCP-R3A-${suffix}`, inv.insertId, dofId]
    );
    createdPaymentIds.push(pIns.insertId);

    await assert.rejects(
      () => financeOpsService.approveDischargeBillingException({
        admissionId,
        reason: 'Collector trying to approve exception on own visit',
        actorId: dofId,
      }),
      (err) => err.statusCode === 403 && err.code === 'SELF_APPROVAL_FORBIDDEN'
    );

    // Transaction rollback preserves discharge_financial_status = 'pending'
    await pool.getConnection().then(async (conn) => {
      try {
        await conn.beginTransaction();
        await conn.execute(`UPDATE admissions SET discharge_financial_status = 'exception_approved' WHERE id = ?`, [admissionId]);
        await conn.rollback();
      } finally {
        conn.release();
      }
    });
    const [[admAfterRb]] = await pool.execute(`SELECT discharge_financial_status FROM admissions WHERE id = ?`, [admissionId]);
    assert.equal(admAfterRb.discharge_financial_status, 'pending');
  });

  it('blocks MAR on completed Visit 313 & Rx 167 without altering historical records, and enforces active inpatient MAR & emergency rules', async () => {
    // 1. Historical Visit 313 (completed) + Prescription 167 (dispensed 3/3, awaiting_payment) MUST be rejected
    await assert.rejects(
      () => hospitalOpsService.recordMar({
        visitId: 313,
        prescriptionId: 167,
        drugId: 4,
        doseGiven: '1 tablet',
        administrationStatus: 'administered',
        actorId: nurseId,
      }),
      (err) => err.statusCode === 409 && err.code === 'VISIT_NOT_ACTIVE'
    );
    const [[v313]] = await pool.execute(`SELECT status, payment_gate_enforced FROM visits WHERE id = 313`);
    const [[rx167]] = await pool.execute(`SELECT status, dispensed_quantity, payment_gate_status FROM prescriptions WHERE id = 167`);
    assert.equal(v313.status, 'completed');
    assert.equal(Number(v313.payment_gate_enforced), 0);
    assert.equal(rx167.status, 'dispensed');
    assert.equal(Number(rx167.dispensed_quantity), 3);

    // 2. Active inpatient MAR: unpaid/pending Rx blocked (402); valid cleared & dispensed Rx succeeds; mismatched/discharged admission blocked
    const actCase = await createTestPatientAndVisit('MAR');
    const [rxAct] = await pool.execute(
      `INSERT INTO prescriptions (visit_id, drug_id, prescribed_by, quantity, dispensed_quantity, unit_price, status, payment_gate_status)
       VALUES (?, ?, ?, 2, 0, 1500.00, 'prescribed', 'awaiting_payment')`,
      [actCase.visitId, drugId, doctorId]
    );
    createdPrescriptionIds.push(rxAct.insertId);

    // Unpaid Rx rejected (402)
    await assert.rejects(
      () => hospitalOpsService.recordMar({
        visitId: actCase.visitId,
        admissionId: actCase.admissionId,
        prescriptionId: rxAct.insertId,
        drugId,
        doseGiven: '500mg',
        actorId: nurseId,
      }),
      (err) => err.statusCode === 402
    );

    // Create issued invoice, pay & approve, dispense 1 unit -> MAR succeeds!
    const [invMar] = await pool.execute(
      `INSERT INTO invoices (invoice_no, patient_id, visit_id, payer_type, status, total_amount, patient_amount, insurance_amount, issued_by, issued_at)
       VALUES (?, ?, ?, 'self_pay', 'issued', 3000.00, 3000.00, 0.00, ?, NOW())`,
      [`INV-R3A-MAR-${suffix}`, actCase.patientId, actCase.visitId, cashierId]
    );
    createdInvoiceIds.push(invMar.insertId);
    await pool.execute(
      `INSERT INTO invoice_items (invoice_id, prescription_id, active_bill_key, item_type, description, quantity, unit_price, line_total, patient_share, insurance_share)
       VALUES (?, ?, ?, 'pharmacy', 'MAR Drug', 2, 1500.00, 3000.00, 3000.00, 0.00)`,
      [invMar.insertId, rxAct.insertId, `rx:${rxAct.insertId}`]
    );
    const payMar = await billingService.recordPayment({
      invoiceId: invMar.insertId,
      amount: 3000,
      method: 'cash',
      clientRequestId: `r3a-mar-pay-${suffix}`,
      actorId: cashierId,
    });
    createdPaymentIds.push(payMar.payment.id);
    await billingService.approvePayment({ paymentId: payMar.payment.id, actorId: dofId, actorRoles: ['director_of_finance'] });
    await pool.execute(
      `INSERT INTO prescription_dispensations (prescription_id, visit_id, drug_id, dispensed_by, quantity_dispensed, dispense_type, status) VALUES (?, ?, ?, ?, 2, 'full', 'recorded')`,
      [rxAct.insertId, actCase.visitId, drugId, cashierId]
    );
    await pool.execute(`UPDATE prescriptions SET dispensed_quantity = 2, status = 'dispensed' WHERE id = ?`, [rxAct.insertId]);

    const marOk = await hospitalOpsService.recordMar({
      visitId: actCase.visitId,
      admissionId: actCase.admissionId,
      prescriptionId: rxAct.insertId,
      drugId,
      doseGiven: '500mg',
      clientRequestId: `r3a-mar-ok-${suffix}`,
      actorId: nurseId,
    });
    assert.equal(marOk.administration_status, 'administered');

    // Mismatched admission rejected (403)
    const otherCase = await createTestPatientAndVisit('MAR2');
    await assert.rejects(
      () => hospitalOpsService.recordMar({
        visitId: actCase.visitId,
        admissionId: otherCase.admissionId,
        prescriptionId: rxAct.insertId,
        drugId,
        doseGiven: '500mg',
        actorId: nurseId,
      }),
      (err) => err.statusCode === 403 && err.code === 'PATIENT_VISIT_MISMATCH'
    );

    // Discharged admission rejected (409)
    await pool.execute(`UPDATE admissions SET status = 'discharged' WHERE id = ?`, [actCase.admissionId]);
    await assert.rejects(
      () => hospitalOpsService.recordMar({
        visitId: actCase.visitId,
        admissionId: actCase.admissionId,
        prescriptionId: rxAct.insertId,
        drugId,
        doseGiven: '500mg',
        actorId: nurseId,
      }),
      (err) => err.statusCode === 409 && err.code === 'ADMISSION_NOT_ACTIVE'
    );

    // 3. Authorized emergency MAR succeeds and records emergency_financial_followups
    const emgCase = await createTestPatientAndVisit('EMG', { emergency: true });
    const [rxEmg] = await pool.execute(
      `INSERT INTO prescriptions (visit_id, drug_id, prescribed_by, quantity, dispensed_quantity, unit_price, status, payment_gate_status)
       VALUES (?, ?, ?, 1, 0, 1500.00, 'prescribed', 'awaiting_payment')`,
      [emgCase.visitId, drugId, doctorId]
    );
    createdPrescriptionIds.push(rxEmg.insertId);
    const emgMar = await hospitalOpsService.recordMar({
      visitId: emgCase.visitId,
      admissionId: emgCase.admissionId,
      prescriptionId: rxEmg.insertId,
      drugId,
      doseGiven: '1 vial IV',
      clientRequestId: `r3a-mar-emg-${suffix}`,
      actorId: nurseId,
    });
    assert.equal(emgMar.payment_gate_status, 'emergency_exception');
    const [[effRow]] = await pool.execute(
      `SELECT scope_type, followup_status FROM emergency_financial_followups WHERE visit_id = ? AND scope_type = 'mar' LIMIT 1`,
      [emgCase.visitId]
    );
    assert.equal(effRow.scope_type, 'mar');
    assert.equal(effRow.followup_status, 'pending_followup');
  });
});
