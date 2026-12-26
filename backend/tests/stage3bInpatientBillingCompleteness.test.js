const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
require('dotenv').config();

const { pool, withTransaction } = require('../src/config/db');
const visitsService = require('../src/services/visits.service');
const billingService = require('../src/services/billing.service');
const paymentGateService = require('../src/services/paymentGate.service');
const inpatientBillingService = require('../src/services/inpatientBilling.service');

describe('MEDLINK Stage 3B — Inpatient Billing Completeness: Consumables, Daily Bed Accrual & Visibility (medlink_test)', () => {
  const suffix = Date.now();
  const createdUserIds = [];
  const createdPatientIds = [];
  const createdVisitIds = [];
  const createdAdmissionIds = [];
  const createdBedIds = [];
  const createdServiceIds = [];
  const createdConsumableIds = [];
  const createdInvoiceIds = [];
  const createdPaymentIds = [];

  let dofId;
  let cashierId;
  let doctorId;
  let nurseId;
  let deptId;
  let wardId;
  let tariffGroupId;
  let consServiceId;
  let hospService1Id;
  let hospService2Id;
  let consumableId;

  const createActor = async (tag, roleName) => {
    const [uIns] = await pool.execute(
      `INSERT INTO users (email, password_hash, full_name, is_active, account_status, token_version)
       VALUES (?, 'hash', ?, 1, 'active', 1)`,
      [`s3b_${tag}_${suffix}@medlink.test`, `Stage3B ${tag}`]
    );
    createdUserIds.push(uIns.insertId);
    const [[roleRow]] = await pool.execute(`SELECT id FROM roles WHERE LOWER(name) = LOWER(?) LIMIT 1`, [roleName]);
    assert.ok(roleRow, `Role ${roleName} must exist`);
    await pool.execute(`INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)`, [uIns.insertId, roleRow.id]);
    return uIns.insertId;
  };

  const createAdmittedPatient = async (tag, bedId, { emergency = false, admittedDaysAgo = 0 } = {}) => {
    const [pIns] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth, phone, nationality_group)
       VALUES (?, ?, 'F', '1992-01-01', '0780000555', 'RWANDAN')`,
      [`S3B-${tag}-${String(suffix).slice(-5)}`, `Stage3B ${tag}`]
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
        `UPDATE visits SET is_emergency_exception = 1, emergency_reason = 'Acute inpatient trauma emergency', emergency_authorized_by = ?, emergency_authorized_at = NOW() WHERE id = ?`,
        [doctorId, v.id]
      );
    }

    const [aIns] = await pool.execute(
      `INSERT INTO admissions (patient_id, visit_id, admitting_doctor_id, bed_id, daily_bed_rate, admission_reason, status, admitted_at)
       VALUES (?, ?, ?, ?, 0.00, 'Stage 3B test admission', 'admitted', DATE_SUB(NOW(), INTERVAL ? DAY))`,
      [pIns.insertId, v.id, doctorId, bedId, admittedDaysAgo]
    );
    createdAdmissionIds.push(aIns.insertId);
    return { patientId: pIns.insertId, visitId: v.id, admissionId: aIns.insertId };
  };

  before(async () => {
    const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
    assert.equal(dbRow.db, 'medlink_test', 'Stage 3B tests MUST run exclusively against medlink_test');

    dofId = await createActor('dof', 'director_of_finance');
    cashierId = await createActor('cash', 'cashier');
    doctorId = await createActor('doc', 'doctor');
    nurseId = await createActor('nurse', 'nurse');

    const [[deptRow]] = await pool.execute(`SELECT id FROM departments WHERE is_active = 1 LIMIT 1`);
    deptId = deptRow.id;
    const [[wardRow]] = await pool.execute(`SELECT id FROM wards WHERE is_active = 1 LIMIT 1`);
    wardId = wardRow.id;
    const [[tgRow]] = await pool.execute(`SELECT id FROM tariff_groups ORDER BY id ASC LIMIT 1`);
    tariffGroupId = tgRow.id;

    // Create test services & prices (never modifying official services)
    const [csIns] = await pool.execute(
      `INSERT INTO services (rhic_code, name, service_type, department_id, is_active)
       VALUES (?, 'Stage3B Sterile Dressing Kit', 'consumable', ?, 1)`,
      [`S3B-CONS-${String(suffix).slice(-5)}`, deptId]
    );
    consServiceId = csIns.insertId;
    createdServiceIds.push(consServiceId);
    await pool.execute(
      `INSERT INTO service_prices (service_id, tariff_group_id, price_level1, price_level2, price_level3, is_active)
       VALUES (?, ?, 2000.00, 2500.00, 3000.00, 1)`,
      [consServiceId, tariffGroupId]
    );

    const [hs1Ins] = await pool.execute(
      `INSERT INTO services (rhic_code, name, service_type, department_id, is_active)
       VALUES (?, 'Stage3B Standard Ward Bed Day', 'hospitalization', ?, 1)`,
      [`S3B-BED1-${String(suffix).slice(-5)}`, deptId]
    );
    hospService1Id = hs1Ins.insertId;
    createdServiceIds.push(hospService1Id);
    await pool.execute(
      `INSERT INTO service_prices (service_id, tariff_group_id, price_level1, price_level2, price_level3, is_active)
       VALUES (?, ?, 12000.00, 18000.00, 24000.00, 1)`,
      [hospService1Id, tariffGroupId]
    );

    const [hs2Ins] = await pool.execute(
      `INSERT INTO services (rhic_code, name, service_type, department_id, is_active)
       VALUES (?, 'Stage3B ICU Bed Day', 'hospitalization', ?, 1)`,
      [`S3B-BED2-${String(suffix).slice(-5)}`, deptId]
    );
    hospService2Id = hs2Ins.insertId;
    createdServiceIds.push(hospService2Id);
    await pool.execute(
      `INSERT INTO service_prices (service_id, tariff_group_id, price_level1, price_level2, price_level3, is_active)
       VALUES (?, ?, 35000.00, 45000.00, 55000.00, 1)`,
      [hospService2Id, tariffGroupId]
    );

    // Create isolated consumable item (initial stock = 10)
    const [ciIns] = await pool.execute(
      `INSERT INTO consumable_items (service_id, item_code, name, unit_of_measure, stock_qty, reserved_qty, is_active)
       VALUES (?, ?, 'Sterile IV Cannula Pack', 'pack', 10, 0, 1)`,
      [consServiceId, `S3B-CI-${String(suffix).slice(-6)}`]
    );
    consumableId = ciIns.insertId;
    createdConsumableIds.push(consumableId);

    // Create 3 isolated beds: Bed 0 (unmapped), Bed 1 (Standard), Bed 2 (ICU)
    const [b0] = await pool.execute(
      `INSERT INTO beds (ward_id, bed_number, status, daily_rate, hospitalization_service_id)
       VALUES (?, ?, 'available', 99999.00, NULL)`,
      [wardId, `S3B-B0-${String(suffix).slice(-4)}`]
    );
    const [b1] = await pool.execute(
      `INSERT INTO beds (ward_id, bed_number, status, daily_rate, hospitalization_service_id)
       VALUES (?, ?, 'available', 0.00, ?)`,
      [wardId, `S3B-B1-${String(suffix).slice(-4)}`, hospService1Id]
    );
    const [b2] = await pool.execute(
      `INSERT INTO beds (ward_id, bed_number, status, daily_rate, hospitalization_service_id)
       VALUES (?, ?, 'available', 0.00, ?)`,
      [wardId, `S3B-B2-${String(suffix).slice(-4)}`, hospService2Id]
    );
    createdBedIds.push(b0.insertId, b1.insertId, b2.insertId);
  });

  after(async () => {
    try {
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
      if (createdConsumableIds.length > 0) {
        const ph = createdConsumableIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM consumable_stock_movements WHERE consumable_item_id IN (${ph})`, createdConsumableIds);
      }
      if (createdVisitIds.length > 0) {
        const ph = createdVisitIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM emergency_financial_followups WHERE visit_id IN (${ph})`, createdVisitIds);
        await pool.execute(`DELETE FROM billing_events WHERE visit_id IN (${ph})`, createdVisitIds);
        await pool.execute(`DELETE FROM service_orders WHERE visit_id IN (${ph})`, createdVisitIds);
        await pool.execute(`DELETE FROM bed_transfers WHERE visit_id IN (${ph})`, createdVisitIds);
        await pool.execute(`DELETE FROM admissions WHERE visit_id IN (${ph})`, createdVisitIds);
        await pool.execute(`DELETE FROM visit_queues WHERE visit_id IN (${ph})`, createdVisitIds);
        await pool.execute(`DELETE FROM visits WHERE id IN (${ph})`, createdVisitIds);
      }
      if (createdConsumableIds.length > 0) {
        const ph = createdConsumableIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM consumable_items WHERE id IN (${ph})`, createdConsumableIds);
      }
      if (createdBedIds.length > 0) {
        const ph = createdBedIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM beds WHERE id IN (${ph})`, createdBedIds);
      }
      if (createdServiceIds.length > 0) {
        const ph = createdServiceIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM service_prices WHERE service_id IN (${ph})`, createdServiceIds);
        await pool.execute(`DELETE FROM services WHERE id IN (${ph})`, createdServiceIds);
      }
      if (createdPatientIds.length > 0) {
        const ph = createdPatientIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM patients WHERE id IN (${ph})`, createdPatientIds);
      }
      if (createdUserIds.length > 0) {
        const ph = createdUserIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE posted_by IN (${ph}))`, createdUserIds);
        await pool.execute(`DELETE FROM journal_entries WHERE posted_by IN (${ph})`, createdUserIds);
        await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${ph})`, createdUserIds);
        await pool.execute(`DELETE FROM user_roles WHERE user_id IN (${ph})`, createdUserIds);
        await pool.execute(`DELETE FROM users WHERE id IN (${ph})`, createdUserIds);
      }
    } finally {
      await pool.end();
    }
  });

  it('enforces consumable payment gates, partial fulfillment, stock reservation, retry idempotency, concurrency, cancellation, and emergency delivery', async () => {
    const admCase = await createAdmittedPatient('CONS1', createdBedIds[1]);

    // 1. Request 4 packs with retry idempotency key (reserved_qty becomes 4)
    const idemKey = `cons-idem-${suffix}`;
    const ord1 = await inpatientBillingService.requestInpatientConsumable({
      admissionId: admCase.admissionId,
      consumableItemId: consumableId,
      quantity: 4,
      clientRequestId: idemKey,
      actorId: nurseId,
    });
    const ord1Retry = await inpatientBillingService.requestInpatientConsumable({
      admissionId: admCase.admissionId,
      consumableItemId: consumableId,
      quantity: 4,
      clientRequestId: idemKey,
      actorId: nurseId,
    });
    assert.equal(ord1.id, ord1Retry.id, 'Retry with same client_request_id must return existing order');

    const [[ciAfterReq]] = await pool.execute(`SELECT stock_qty, reserved_qty FROM consumable_items WHERE id = ?`, [consumableId]);
    assert.equal(Number(ciAfterReq.stock_qty), 10);
    assert.equal(Number(ciAfterReq.reserved_qty), 4);

    // 2. Unpaid consumable blocked from issue (402)
    await assert.rejects(
      () => inpatientBillingService.issueInpatientConsumable({ orderId: ord1.id, quantityToIssue: 2, actorId: nurseId }),
      (err) => err.statusCode === 402
    );

    // 3. Create invoice + pending payment -> STILL blocked (402); rejected -> STILL blocked (402)
    const totalCons = 4 * 2000;
    const [invCons] = await pool.execute(
      `INSERT INTO invoices (invoice_no, patient_id, visit_id, payer_type, status, total_amount, patient_amount, insurance_amount, issued_by, issued_at)
       VALUES (?, ?, ?, 'self_pay', 'issued', ?, ?, 0.00, ?, NOW())`,
      [`INV-3B-C-${suffix}`, admCase.patientId, admCase.visitId, totalCons.toFixed(2), totalCons.toFixed(2), cashierId]
    );
    createdInvoiceIds.push(invCons.insertId);
    const [iiCons] = await pool.execute(
      `INSERT INTO invoice_items (invoice_id, service_id, service_order_id, active_bill_key, item_type, description, quantity, unit_price, line_total, patient_share, insurance_share)
       VALUES (?, ?, ?, ?, 'service', 'Dressing Kit', 4, 2000.00, ?, ?, 0.00)`,
      [invCons.insertId, consServiceId, ord1.id, `so:${ord1.id}`, totalCons.toFixed(2), totalCons.toFixed(2)]
    );

    const payPend = await billingService.recordPayment({
      invoiceId: invCons.insertId,
      amount: totalCons,
      method: 'cash',
      allocations: [{ invoice_item_id: iiCons.insertId, amount: totalCons }],
      clientRequestId: `s3b-cons-pay-${suffix}`,
      actorId: cashierId,
    });
    createdPaymentIds.push(payPend.payment.id);

    await assert.rejects(
      () => inpatientBillingService.issueInpatientConsumable({ orderId: ord1.id, quantityToIssue: 2, actorId: nurseId }),
      (err) => err.statusCode === 402
    );

    // Approve payment -> partial fulfillment 2/4, then 2/4!
    await billingService.approvePayment({ paymentId: payPend.payment.id, actorId: dofId, actorRoles: ['director_of_finance'] });
    const partialIss = await inpatientBillingService.issueInpatientConsumable({ orderId: ord1.id, quantityToIssue: 2, actorId: nurseId });
    assert.equal(Number(partialIss.fulfilled_quantity), 2);
    assert.equal(partialIss.status, 'ordered');

    const fullIss = await inpatientBillingService.issueInpatientConsumable({ orderId: ord1.id, quantityToIssue: 2, actorId: nurseId });
    assert.equal(Number(fullIss.fulfilled_quantity), 4);
    assert.equal(fullIss.status, 'done');

    const [[ciAfterIssue]] = await pool.execute(`SELECT stock_qty, reserved_qty FROM consumable_items WHERE id = ?`, [consumableId]);
    assert.equal(Number(ciAfterIssue.stock_qty), 6);
    assert.equal(Number(ciAfterIssue.reserved_qty), 0);

    // 4. Concurrent stock reservation race for remaining 6 units (two requests of 4 units each -> 1 succeeds, 1 fails 409)
    const [rConc1, rConc2] = await Promise.allSettled([
      inpatientBillingService.requestInpatientConsumable({
        admissionId: admCase.admissionId,
        consumableItemId: consumableId,
        quantity: 4,
        clientRequestId: `cons-c1-${suffix}`,
        actorId: nurseId,
      }),
      inpatientBillingService.requestInpatientConsumable({
        admissionId: admCase.admissionId,
        consumableItemId: consumableId,
        quantity: 4,
        clientRequestId: `cons-c2-${suffix}`,
        actorId: nurseId,
      }),
    ]);
    const okConc = [rConc1, rConc2].filter((r) => r.status === 'fulfilled');
    const errConc = [rConc1, rConc2].filter((r) => r.status === 'rejected');
    assert.equal(okConc.length, 1);
    assert.equal(errConc.length, 1);
    assert.equal(errConc[0].reason.statusCode, 409);

    // 5. Cancellation releases reserved_qty back to 0 and voids billing_event
    await inpatientBillingService.cancelInpatientConsumableOrder({
      orderId: okConc[0].value.id,
      reason: 'Cancelled unused supply request',
      actorId: nurseId,
    });
    const [[ciAfterCancel]] = await pool.execute(`SELECT stock_qty, reserved_qty FROM consumable_items WHERE id = ?`, [consumableId]);
    assert.equal(Number(ciAfterCancel.stock_qty), 6);
    assert.equal(Number(ciAfterCancel.reserved_qty), 0);

    // 6. Emergency admission allows immediate supply delivery and records emergency_financial_followups
    const emgCase = await createAdmittedPatient('EMGC', createdBedIds[1], { emergency: true });
    const emgOrd = await inpatientBillingService.requestInpatientConsumable({
      admissionId: emgCase.admissionId,
      consumableItemId: consumableId,
      quantity: 1,
      clientRequestId: `cons-emg-${suffix}`,
      actorId: nurseId,
    });
    const emgIssued = await inpatientBillingService.issueInpatientConsumable({ orderId: emgOrd.id, actorId: nurseId });
    assert.equal(emgIssued.status, 'done');
    assert.equal(emgIssued.payment_gate_status, 'emergency_exception');
  });

  it('enforces calendar-day bed accrual, strict tariff mapping (no fallback), single-charge-per-date, transfers, and financial summary reconciliation', async () => {
    // 1. Unmapped Bed 0 (daily_rate=99999, hospitalization_service_id=NULL) MUST fail closed (no fallback to beds.daily_rate!)
    const unmappedCase = await createAdmittedPatient('UNMAP', createdBedIds[0]);
    const [[todayRow]] = await pool.execute(`SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS d`);
    const todayStr = todayRow.d;

    await assert.rejects(
      () => withTransaction((conn) =>
        inpatientBillingService.accrueDailyBedChargeForDateTx(conn, {
          admissionId: unmappedCase.admissionId,
          dateStr: todayStr,
          actorId: dofId,
        })
      ),
      (err) => err.statusCode === 402 && err.code === 'BED_TARIFF_NOT_CONFIGURED'
    );

    // 2. Multi-day stay (admitted 2 days ago -> 3 calendar days inclusive: D-2, D-1, Today) with transfer from Bed 1 -> Bed 2 on D-1 at 14:00 Kigali
    const stayCase = await createAdmittedPatient('STAY', createdBedIds[2], { admittedDaysAgo: 2 });
    const [[datesRow]] = await pool.execute(
      `SELECT DATE_FORMAT(DATE_SUB(DATE(CONVERT_TZ(NOW(), @@session.time_zone, '+02:00')), INTERVAL 2 DAY), '%Y-%m-%d') AS d2,
              DATE_FORMAT(DATE_SUB(DATE(CONVERT_TZ(NOW(), @@session.time_zone, '+02:00')), INTERVAL 1 DAY), '%Y-%m-%d') AS d1,
              DATE_FORMAT(DATE(CONVERT_TZ(NOW(), @@session.time_zone, '+02:00')), '%Y-%m-%d') AS d0`
    );
    await pool.execute(
      `INSERT INTO bed_transfers (admission_id, patient_id, visit_id, from_bed_id, to_bed_id, transfer_reason, transferred_by, transferred_at)
       VALUES (?, ?, ?, ?, ?, 'Escalated to ICU', ?, CONVERT_TZ(CONCAT(?, ' 14:00:00'), '+02:00', @@session.time_zone))`,
      [stayCase.admissionId, stayCase.patientId, stayCase.visitId, createdBedIds[1], createdBedIds[2], doctorId, datesRow.d1]
    );

    // Accrue D-2 (admission date -> Bed 1 = 12,000); concurrent calls on D-2 deduplicate cleanly
    const [concBed1, concBed2] = await Promise.all([
      withTransaction((conn) => inpatientBillingService.accrueDailyBedChargeForDateTx(conn, { admissionId: stayCase.admissionId, dateStr: datesRow.d2, actorId: dofId })),
      withTransaction((conn) => inpatientBillingService.accrueDailyBedChargeForDateTx(conn, { admissionId: stayCase.admissionId, dateStr: datesRow.d2, actorId: dofId })),
    ]);
    assert.equal([concBed1, concBed2].filter((r) => r.created).length, 1);
    assert.equal([concBed1, concBed2].filter((r) => r.deduplicated).length, 1);
    const d2Order = [concBed1, concBed2].find((r) => r.created);
    assert.equal(Number(d2Order.billing_event.unit_price), 12000);

    // D-1 (ordinary date -> occupied at 00:00 Africa/Kigali was Bed 1 = 12,000, since transfer happened at 14:00)
    const d1Res = await withTransaction((conn) =>
      inpatientBillingService.accrueDailyBedChargeForDateTx(conn, { admissionId: stayCase.admissionId, dateStr: datesRow.d1, actorId: dofId })
    );
    assert.equal(d1Res.created, true);
    assert.equal(Number(d1Res.billing_event.unit_price), 12000);

    // D-0 (ordinary date -> occupied at 00:00 Africa/Kigali is Bed 2 = 35,000)
    const d0Res = await withTransaction((conn) =>
      inpatientBillingService.accrueDailyBedChargeForDateTx(conn, { admissionId: stayCase.admissionId, dateStr: datesRow.d0, actorId: dofId })
    );
    assert.equal(d0Res.created, true);
    assert.equal(Number(d0Res.billing_event.unit_price), 35000);

    // Payment gate isolation between separate bed-days: pay & approve ONLY D-2; D-2 unlocks while D-1 and D-0 stay 402 blocked
    const [invBed] = await pool.execute(
      `INSERT INTO invoices (invoice_no, patient_id, visit_id, payer_type, status, total_amount, patient_amount, insurance_amount, issued_by, issued_at)
       VALUES (?, ?, ?, 'self_pay', 'issued', 12000.00, 12000.00, 0.00, ?, NOW())`,
      [`INV-3B-BED-${suffix}`, stayCase.patientId, stayCase.visitId, cashierId]
    );
    createdInvoiceIds.push(invBed.insertId);
    const [iiBed] = await pool.execute(
      `INSERT INTO invoice_items (invoice_id, service_id, service_order_id, active_bill_key, item_type, description, quantity, unit_price, line_total, patient_share, insurance_share)
       VALUES (?, ?, ?, ?, 'service', 'Bed D-2', 1, 12000.00, 12000.00, 12000.00, 0.00)`,
      [invBed.insertId, hospService1Id, d2Order.service_order_id, `so:${d2Order.service_order_id}`]
    );
    const payBed = await billingService.recordPayment({
      invoiceId: invBed.insertId,
      amount: 12000,
      method: 'cash',
      allocations: [{ invoice_item_id: iiBed.insertId, amount: 12000 }],
      clientRequestId: `s3b-bed-d2-${suffix}`,
      actorId: cashierId,
    });
    createdPaymentIds.push(payBed.payment.id);
    await billingService.approvePayment({ paymentId: payBed.payment.id, actorId: dofId, actorRoles: ['director_of_finance'] });

    await pool.getConnection().then(async (conn) => {
      try {
        const clearedD2 = await paymentGateService.assertOrderClearedForServiceTx(conn, {
          orderType: 'service_order',
          orderId: d2Order.service_order_id,
          actorId: dofId,
        });
        assert.equal(clearedD2.cleared, true);

        await assert.rejects(
          () => paymentGateService.assertOrderClearedForServiceTx(conn, {
            orderType: 'service_order',
            orderId: d1Res.service_order_id,
            actorId: dofId,
          }),
          (err) => err.statusCode === 402
        );
        await assert.rejects(
          () => paymentGateService.assertOrderClearedForServiceTx(conn, {
            orderType: 'service_order',
            orderId: d0Res.service_order_id,
            actorId: dofId,
          }),
          (err) => err.statusCode === 402
        );
      } finally {
        conn.release();
      }
    });

    // 3. Verify Inpatient Financial Summary reconciles accrued bed charges (12,000 + 12,000 + 35,000 = 59,000 RWF, 3 bed days, 12,000 paid)
    const summary = await inpatientBillingService.getAdmissionFinancialSummary(stayCase.admissionId);
    assert.equal(summary.admission_linked.bed_days_count, 3);
    assert.equal(summary.admission_linked.accrued_bed_charges, 59000);
    assert.equal(summary.totals.approved_payments_net, 12000);
    assert.equal(summary.individual_gates.length, 3);
  });

  it('enforces admission-date, discharge-date, same-day admission/discharge ambiguity, and scheduler catch-up/concurrency', async () => {
    const [[datesRow]] = await pool.execute(
      `SELECT DATE_FORMAT(DATE_SUB(DATE(CONVERT_TZ(NOW(), @@session.time_zone, '+02:00')), INTERVAL 2 DAY), '%Y-%m-%d') AS d2,
              DATE_FORMAT(DATE_SUB(DATE(CONVERT_TZ(NOW(), @@session.time_zone, '+02:00')), INTERVAL 1 DAY), '%Y-%m-%d') AS d1,
              DATE_FORMAT(DATE(CONVERT_TZ(NOW(), @@session.time_zone, '+02:00')), '%Y-%m-%d') AS d0`
    );

    // A. Admission-date transfer (D-2 09:00 Bed 1 -> D-2 15:00 Bed 2) + Discharge-date transfer (D-0 10:00 Bed 2 -> D-0 14:00 Bed 1, discharged D-0 16:00)
    //    Expected: D-2 = Bed 1 (12,000), D-1 (midnight) = Bed 2 (35,000), D-0 (immediately before discharge) = Bed 1 (12,000)
    const policyCase = await createAdmittedPatient('POL', createdBedIds[1], { admittedDaysAgo: 2 });
    await pool.execute(
      `UPDATE admissions
       SET status = 'discharged',
           admitted_at = CONVERT_TZ(CONCAT(?, ' 09:00:00'), '+02:00', @@session.time_zone),
           discharged_at = CONVERT_TZ(CONCAT(?, ' 16:00:00'), '+02:00', @@session.time_zone)
       WHERE id = ?`,
      [datesRow.d2, datesRow.d0, policyCase.admissionId]
    );
    await pool.execute(
      `INSERT INTO bed_transfers (admission_id, patient_id, visit_id, from_bed_id, to_bed_id, transfer_reason, transferred_by, transferred_at)
       VALUES (?, ?, ?, ?, ?, 'Admission-day ICU escalation', ?, CONVERT_TZ(CONCAT(?, ' 15:00:00'), '+02:00', @@session.time_zone)),
              (?, ?, ?, ?, ?, 'Discharge-day step-down', ?, CONVERT_TZ(CONCAT(?, ' 10:00:00'), '+02:00', @@session.time_zone))`,
      [
        policyCase.admissionId, policyCase.patientId, policyCase.visitId, createdBedIds[1], createdBedIds[2], doctorId, datesRow.d2,
        policyCase.admissionId, policyCase.patientId, policyCase.visitId, createdBedIds[2], createdBedIds[1], doctorId, datesRow.d0,
      ]
    );

    // Run two concurrent scheduler catch-up batches -> must accrue D-2, D-1, D-0 exactly once each
    const [batchA, batchB] = await Promise.all([
      inpatientBillingService.accrueOverdueBedChargesBatch({ asOfDate: datesRow.d0, actorId: dofId }),
      inpatientBillingService.accrueOverdueBedChargesBatch({ asOfDate: datesRow.d0, actorId: dofId }),
    ]);
    assert.ok(batchA.accrued_count + batchB.accrued_count >= 3);

    const [polEvents] = await pool.execute(
      `SELECT active_source_key, service_id, unit_price
       FROM billing_events
       WHERE admission_id = ? AND source_type = 'admission_bed'
       ORDER BY active_source_key ASC`,
      [policyCase.admissionId]
    );
    assert.equal(polEvents.length, 3);
    assert.equal(polEvents[0].active_source_key, `bed:${policyCase.admissionId}:${datesRow.d2}`);
    assert.equal(Number(polEvents[0].service_id), hospService1Id);
    assert.equal(Number(polEvents[0].unit_price), 12000);
    assert.equal(polEvents[1].active_source_key, `bed:${policyCase.admissionId}:${datesRow.d1}`);
    assert.equal(Number(polEvents[1].service_id), hospService2Id);
    assert.equal(Number(polEvents[1].unit_price), 35000);
    assert.equal(polEvents[2].active_source_key, `bed:${policyCase.admissionId}:${datesRow.d0}`);
    assert.equal(Number(polEvents[2].service_id), hospService1Id);
    assert.equal(Number(polEvents[2].unit_price), 12000);

    // B. Same-day admission and discharge involving different beds -> MUST fail closed and flag for manual review
    const sameDayMulti = await createAdmittedPatient('SDM', createdBedIds[2]);
    await pool.execute(
      `UPDATE admissions
       SET status = 'discharged',
           admitted_at = CONVERT_TZ(CONCAT(?, ' 08:00:00'), '+02:00', @@session.time_zone),
           discharged_at = CONVERT_TZ(CONCAT(?, ' 17:00:00'), '+02:00', @@session.time_zone)
       WHERE id = ?`,
      [datesRow.d0, datesRow.d0, sameDayMulti.admissionId]
    );
    await pool.execute(
      `INSERT INTO bed_transfers (admission_id, patient_id, visit_id, from_bed_id, to_bed_id, transfer_reason, transferred_by, transferred_at)
       VALUES (?, ?, ?, ?, ?, 'Same-day transfer', ?, CONVERT_TZ(CONCAT(?, ' 12:00:00'), '+02:00', @@session.time_zone))`,
      [sameDayMulti.admissionId, sameDayMulti.patientId, sameDayMulti.visitId, createdBedIds[1], createdBedIds[2], doctorId, datesRow.d0]
    );

    const sdmRes = await withTransaction((conn) =>
      inpatientBillingService.accrueDailyBedChargeForDateTx(conn, {
        admissionId: sameDayMulti.admissionId,
        dateStr: datesRow.d0,
        actorId: dofId,
      })
    );
    assert.equal(sdmRes.created, false);
    assert.equal(sdmRes.skipped, true);
    assert.equal(sdmRes.manual_review_required, true);
    assert.equal(sdmRes.reason, 'SAME_DAY_ADMISSION_DISCHARGE_MULTI_BED_REVIEW_REQUIRED');

    // C. Consumables stock & movement ledger reconciliation
    const [[movRecon]] = await pool.execute(
      `SELECT ci.stock_qty, ci.reserved_qty,
              COALESCE(SUM(m.quantity_delta), 0) AS sum_qty_delta,
              COALESCE(SUM(m.reserved_delta), 0) AS sum_res_delta
       FROM consumable_items ci
       LEFT JOIN consumable_stock_movements m ON m.consumable_item_id = ci.id
       WHERE ci.id = ?
       GROUP BY ci.id`,
      [consumableId]
    );
    // Initial stock_qty was 10; 4 issued -> stock_qty=6, sum_qty_delta=-4; reserved_qty=0, sum_res_delta=0
    assert.equal(Number(movRecon.stock_qty), 10 + Number(movRecon.sum_qty_delta));
    assert.equal(Number(movRecon.reserved_qty), Number(movRecon.sum_res_delta));
  });
});
