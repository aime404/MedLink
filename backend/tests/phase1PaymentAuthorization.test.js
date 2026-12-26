const test = require('node:test');
const assert = require('node:assert/strict');
require('dotenv').config();

const { pool, withTransaction } = require('../src/config/db');
const billingService = require('../src/services/billing.service');
const financeOpsService = require('../src/services/financeOps.service');
const paymentGateService = require('../src/services/paymentGate.service');

test('MEDLINK Phase 1 — Universal Payment Authorization, GL Idempotency, Shift Controls & Independent Service Gates (medlink_test)', async (t) => {
  const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
  assert.equal(dbRow.db, 'medlink_test', 'Tests MUST run exclusively against medlink_test');

  // Create isolated test users (cashier, director_of_finance, officer_with_limit), patient, visit, services, and invoices
  const suffix = Date.now();
  let cashierId, dofId, officerId, patientId, visitId, svcConsultId, svcLabId, svcXrayId, svcPharmId;
  let shiftId = null;
  const createdInvoiceIds = [];
  const createdPaymentIds = [];
  const createdDepositIds = [];
  const createdArrangementIds = [];

  const todayStr = new Date().toISOString().slice(0, 10);
  const managementFinanceService = require('../src/services/managementFinance.service');
  const dashboardService = require('../src/services/dashboard.service');
  const baselineMgmt = await managementFinanceService.getManagementOverview({ from: todayStr, to: todayStr });
  const baselineDash = await dashboardService.getRevenueAnalytics({ from: todayStr, to: todayStr });
  const baselinePatientCollections = Number(baselineMgmt.kpis.patient_collections || 0);
  const baselineDashCollected = Number(baselineDash.period_collections.total_collected || 0);

  try {
    // 1. Setup test actors
    const [u1] = await pool.execute(
      `INSERT INTO users (email, password_hash, full_name, is_active, account_status) VALUES (?, 'hash', 'Phase1 Cashier', 1, 'active')`,
      [`p1_cashier_${suffix}@medlink.test`]
    );
    cashierId = u1.insertId;

    const [u2] = await pool.execute(
      `INSERT INTO users (email, password_hash, full_name, is_active, account_status) VALUES (?, 'hash', 'Phase1 DOF', 1, 'active')`,
      [`p1_dof_${suffix}@medlink.test`]
    );
    dofId = u2.insertId;

    const [u3] = await pool.execute(
      `INSERT INTO users (email, password_hash, full_name, is_active, account_status) VALUES (?, 'hash', 'Phase1 Officer', 1, 'active')`,
      [`p1_officer_${suffix}@medlink.test`]
    );
    officerId = u3.insertId;

    // Assign director_of_finance role to dofId & cashier role to cashierId
    const [[dofRole]] = await pool.execute(`SELECT id FROM roles WHERE LOWER(name) = 'director_of_finance' LIMIT 1`);
    const [[cashierRole]] = await pool.execute(`SELECT id FROM roles WHERE LOWER(name) = 'cashier' LIMIT 1`);
    await pool.execute(`INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)`, [dofId, dofRole.id]);
    await pool.execute(`INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)`, [cashierId, cashierRole.id]);

    // Configure capped approval limit (10,000 RWF) for officerId
    await billingService.upsertPaymentApprovalLimit({
      scopeType: 'user',
      userId: officerId,
      maxApprovalAmount: 10000,
      isUnlimited: false,
      isActive: true,
      notes: 'Phase 1 test cap',
      actorId: dofId,
    });

    // 2. Setup patient, visit, and 4 billable services (Consultation 5000, Lab 8000, X-Ray 12000, Pharmacy 4000)
    const [pIns] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth, phone, nationality_group) VALUES (?, 'Phase1 Test Patient', 'M', '1990-01-01', '0780000000', 'RWANDAN')`,
      [`P1-${suffix}`]
    );
    patientId = pIns.insertId;

    const [[dept]] = await pool.execute(`SELECT id FROM departments LIMIT 1`);
    const [[srvRow]] = await pool.execute(`SELECT id FROM services LIMIT 1`);
    svcConsultId = srvRow.id;
    svcLabId = srvRow.id;
    svcXrayId = srvRow.id;
    svcPharmId = srvRow.id;

    const [vIns] = await pool.execute(
      `INSERT INTO visits (visit_no, patient_id, service_id, payer_type, tariff_level, payment_gate_enforced, visit_type, status, created_by)
       VALUES (?, ?, ?, 'self_pay', 1, 1, 'OPD', 'in_progress', ?)`,
      [`V-P1-${suffix}`, patientId, svcConsultId, cashierId]
    );
    visitId = vIns.insertId;

    // Create open cashier shift
    const shift = await financeOpsService.openCashierShift({ openingBalance: 0, actorId: cashierId });
    shiftId = shift.id;

    // Helper to create an issued self_pay invoice
    async function makeInvoice(items) {
      const total = items.reduce((s, it) => s + Number(it.amount), 0);
      const [invIns] = await pool.execute(
        `INSERT INTO invoices (invoice_no, visit_id, patient_id, payer_type, subtotal_amount, discount_amount, total_amount, patient_amount, insurance_amount, status, issued_by, issued_at, created_by)
         VALUES (?, ?, ?, 'self_pay', ?, 0, ?, ?, 0, 'issued', ?, NOW(), ?)`,
        [`INV-P1-${suffix}-${createdInvoiceIds.length + 1}`, visitId, patientId, total, total, total, cashierId, cashierId]
      );
      const invId = invIns.insertId;
      createdInvoiceIds.push(invId);
      const itemIds = [];
      for (const it of items) {
        const [iiIns] = await pool.execute(
          `INSERT INTO invoice_items (invoice_id, item_type, service_id, description, quantity, unit_price, line_total, insurance_share, patient_share, created_by)
           VALUES (?, ?, ?, ?, 1, ?, ?, 0, ?, ?)`,
          [invId, it.itemType || 'service', svcConsultId, it.desc, it.amount, it.amount, it.amount, cashierId]
        );
        itemIds.push(iiIns.insertId);
      }
      return { invId, itemIds };
    }

    await t.test('1. Cash patient partial payment is blocked without approved arrangement', async () => {
      const { invId } = await makeInvoice([{ desc: 'Consultation', amount: 5000 }]);
      await assert.rejects(
        () =>
          billingService.recordPayment({
            invoiceId: invId,
            amount: 2000,
            method: 'cash',
            clientRequestId: `req-partial-cash-${suffix}`,
            actorId: cashierId,
          }),
        (err) => err.code === 'CASH_PARTIAL_PAYMENT_FORBIDDEN'
      );
    });

    await t.test('2. Cash full payment -> pending_approval (no GL, gate locked) -> SoD blocks self-approval -> DOF approves (1x GL, gate unlocked)', async () => {
      const { invId, itemIds } = await makeInvoice([{ desc: 'Consultation Full', amount: 5000 }]);
      const rec = await billingService.recordPayment({
        invoiceId: invId,
        amount: 5000,
        method: 'cash',
        clientRequestId: `req-full-cash-${suffix}`,
        actorId: cashierId,
      });
      const payId = rec.payment.id;
      createdPaymentIds.push(payId);

      assert.equal(rec.payment.approval_status, 'pending_approval');
      assert.equal(rec.payment.gl_journal_entry_id, null);
      assert.equal(rec.invoice.status, 'issued'); // Not paid yet!

      // Gate must still be locked while pending_approval
      const gateBefore = await withTransaction((conn) =>
        paymentGateService.checkInvoiceLinesClearanceTx(conn, {
          visit: { id: visitId },
          whereSql: 'ii.id = ?',
          whereParams: [itemIds[0]],
        })
      );
      assert.equal(gateBefore.allInvoicesCleared, false);

      // Cashier cannot approve own payment
      await assert.rejects(
        () => billingService.approvePayment({ paymentId: payId, actorId: cashierId, actorRoles: ['cashier'] }),
        (err) => err.code === 'SELF_APPROVAL_FORBIDDEN'
      );

      // DOF approves
      const approved = await billingService.approvePayment({ paymentId: payId, actorId: dofId, actorRoles: ['director_of_finance'] });
      assert.equal(approved.payment.approval_status, 'approved');
      assert.ok(approved.payment.gl_journal_entry_id > 0);
      assert.equal(approved.invoice.status, 'paid');

      // Gate is now cleared
      const gateAfter = await withTransaction((conn) =>
        paymentGateService.checkInvoiceLinesClearanceTx(conn, {
          visit: { id: visitId },
          whereSql: 'ii.id = ?',
          whereParams: [itemIds[0]],
        })
      );
      assert.equal(gateAfter.allInvoicesCleared, true);

      // Duplicate approval attempt blocked
      await assert.rejects(
        () => billingService.approvePayment({ paymentId: payId, actorId: dofId, actorRoles: ['director_of_finance'] }),
        (err) => err.code === 'ALREADY_APPROVED'
      );
    });

    await t.test('3. Configurable approval limit blocks officer above cap (15,000 > 10,000) and allows DOF escalation', async () => {
      const { invId } = await makeInvoice([{ desc: 'CT Scan', amount: 15000 }]);
      const rec = await billingService.recordPayment({
        invoiceId: invId,
        amount: 15000,
        method: 'momo',
        paymentReference: `MOMO-${suffix}`,
        clientRequestId: `req-cap-${suffix}`,
        actorId: cashierId,
      });
      createdPaymentIds.push(rec.payment.id);

      await assert.rejects(
        () => billingService.approvePayment({ paymentId: rec.payment.id, actorId: officerId, actorRoles: [] }),
        (err) => err.code === 'APPROVAL_LIMIT_EXCEEDED'
      );

      const app = await billingService.approvePayment({ paymentId: rec.payment.id, actorId: dofId, actorRoles: ['director_of_finance'] });
      assert.equal(app.payment.approval_status, 'approved');
    });

    await t.test('4. Rejected cash payment stays held_in_drawer in shift until returned_to_patient', async () => {
      const { invId } = await makeInvoice([{ desc: 'Rejected Cash Test', amount: 4000 }]);
      const rec = await billingService.recordPayment({
        invoiceId: invId,
        amount: 4000,
        method: 'cash',
        clientRequestId: `req-rej-${suffix}`,
        actorId: cashierId,
      });
      createdPaymentIds.push(rec.payment.id);

      const rej = await billingService.rejectPayment({
        paymentId: rec.payment.id,
        reason: 'Receipt number mismatch',
        actorId: dofId,
      });
      assert.equal(rej.payment.approval_status, 'rejected');
      assert.equal(rej.payment.cash_resolution_status, 'held_in_drawer');
      assert.equal(rej.payment.gl_journal_entry_id, null);

      const [[shiftRow]] = await pool.execute(`SELECT total_rejected_held, expected_cash_closing FROM cashier_shifts WHERE id = ?`, [shiftId]);
      assert.equal(Number(shiftRow.total_rejected_held), 4000);
      // Physical cash is still in drawer (5000 + 4000 = 9000)
      assert.equal(Number(shiftRow.expected_cash_closing), 9000);

      // Return cash to patient
      const resolved = await billingService.resolveRejectedPaymentCash({
        paymentId: rec.payment.id,
        resolution: 'returned_to_patient',
        notes: 'Returned RWF 4,000 cash to patient at counter',
        actorId: dofId,
      });
      assert.equal(resolved.payment.cash_resolution_status, 'returned_to_patient');
      const [[shiftAfter]] = await pool.execute(`SELECT total_rejected_held, total_rejected_returned, expected_cash_closing FROM cashier_shifts WHERE id = ?`, [shiftId]);
      assert.equal(Number(shiftAfter.total_rejected_held), 0);
      assert.equal(Number(shiftAfter.total_rejected_returned), 4000);
      assert.equal(Number(shiftAfter.expected_cash_closing), 5000);
    });

    await t.test('5. Independent service-level payment gates (Consultation & X-Ray cleared, Lab unpaid, Pharmacy pending)', async () => {
      const { invId, itemIds } = await makeInvoice([
        { desc: 'Consultation', amount: 5000 },
        { desc: 'Laboratory', amount: 8000 },
        { desc: 'X-Ray', amount: 12000 },
        { desc: 'Pharmacy', amount: 4000 },
      ]);

      // Pay Consultation + X-Ray (17,000) and approve
      const p1 = await billingService.recordPayment({
        invoiceId: invId,
        amount: 17000,
        method: 'cash',
        itemAllocations: [
          { invoice_item_id: itemIds[0], amount: 5000 },
          { invoice_item_id: itemIds[2], amount: 12000 },
        ],
        clientRequestId: `req-indep-1-${suffix}`,
        actorId: cashierId,
      });
      createdPaymentIds.push(p1.payment.id);
      await billingService.approvePayment({ paymentId: p1.payment.id, actorId: dofId, actorRoles: ['director_of_finance'] });

      // Pay Pharmacy (4,000) but leave pending_approval
      const p2 = await billingService.recordPayment({
        invoiceId: invId,
        amount: 4000,
        method: 'cash',
        itemAllocations: [{ invoice_item_id: itemIds[3], amount: 4000 }],
        clientRequestId: `req-indep-2-${suffix}`,
        actorId: cashierId,
      });
      createdPaymentIds.push(p2.payment.id);

      const checkItem = (iiId) =>
        withTransaction((conn) =>
          paymentGateService.checkInvoiceLinesClearanceTx(conn, {
            visit: { id: visitId },
            whereSql: 'ii.id = ?',
            whereParams: [iiId],
          })
        );

      assert.equal((await checkItem(itemIds[0])).allInvoicesCleared, true, 'Consultation must be cleared');
      assert.equal((await checkItem(itemIds[1])).allInvoicesCleared, false, 'Lab must stay blocked');
      assert.equal((await checkItem(itemIds[2])).allInvoicesCleared, true, 'X-Ray must be cleared');
      assert.equal((await checkItem(itemIds[3])).allInvoicesCleared, false, 'Pending Pharmacy must stay blocked');
    });

    await t.test('6. Approved hospital payment arrangement permits authorized partial payment', async () => {
      const { invId } = await makeInvoice([{ desc: 'Surgery Package', amount: 20000 }]);
      const arr = await billingService.requestPaymentArrangement({
        patientId,
        visitId,
        invoiceId: invId,
        arrangementType: 'approved_installment',
        maxArrangementAmount: 15000,
        minimumUpfrontPercent: 25,
        minimumUpfrontAmount: 5000,
        reason: 'Approved 2-installment plan',
        actorId: cashierId,
      });
      createdArrangementIds.push(arr.id);

      await billingService.approvePaymentArrangement({ arrangementId: arr.id, actorId: dofId });

      // Below minimum upfront (2000 < 5000) -> blocked
      await assert.rejects(
        () =>
          billingService.recordPayment({
            invoiceId: invId,
            amount: 2000,
            method: 'cash',
            clientRequestId: `req-arr-low-${suffix}`,
            actorId: cashierId,
          }),
        (err) => err.code === 'ARRANGEMENT_MINIMUM_NOT_MET'
      );

      // Meets minimum upfront (5000) and deferred (15000 <= 15000) -> allowed
      const ok = await billingService.recordPayment({
        invoiceId: invId,
        amount: 5000,
        method: 'cash',
        clientRequestId: `req-arr-ok-${suffix}`,
        actorId: cashierId,
      });
      createdPaymentIds.push(ok.payment.id);
      assert.equal(ok.payment.approval_status, 'pending_approval');
    });

    await t.test('7. Patient deposit requires finance approval before allocation', async () => {
      const dep = await financeOpsService.recordPatientDeposit({
        patientId,
        visitId,
        amount: 6000,
        method: 'cash',
        actorId: cashierId,
      });
      createdDepositIds.push(dep.id);

      const { invId } = await makeInvoice([{ desc: 'Deposit Target', amount: 6000 }]);
      await assert.rejects(
        () => financeOpsService.allocateDepositToInvoice({ depositId: dep.id, invoiceId: invId, actorId: cashierId }),
        (err) => err.code === 'DEPOSIT_NOT_APPROVED'
      );

      await financeOpsService.approvePatientDeposit({ depositId: dep.id, actorId: dofId, actorRoles: ['director_of_finance'] });
      const allocRes = await financeOpsService.allocateDepositToInvoice({ depositId: dep.id, invoiceId: invId, actorId: cashierId });
      assert.equal(allocRes.invoice.status, 'paid');
    });

    await t.test('8. Shift closing allowed with pending/rejected items; exceptional signoff requires dedicated permission', async () => {
      const closed = await financeOpsService.closeCashierShift({ shiftId, actualCashClosing: 0, actorId: cashierId });
      assert.equal(closed.status, 'closed');

      // Shift has pending_approval payments -> ordinary review without allow_pending_documentation fails
      await assert.rejects(
        () => financeOpsService.reviewCashierShift({ shiftId, actorId: dofId, actorPermissions: ['finance.approve'] }),
        (err) => err.code === 'SHIFT_HAS_PENDING_PAYMENTS'
      );

      // With pending documentation, review succeeds cleanly
      const reviewed = await financeOpsService.reviewCashierShift({
        shiftId,
        allowPendingDocumentation: true,
        pendingAcknowledgementNotes: 'Pending items verified for next shift',
        actorId: dofId,
        actorPermissions: ['finance.cashier_shifts.exceptional_signoff'],
      });
      assert.equal(reviewed.status, 'reviewed');
    });

    await t.test('9. Refund eligibility blocks pending/rejected payments and reporting excludes unapproved payments', async () => {
      const { invId } = await makeInvoice([{ desc: 'Reporting Isolation', amount: 7000 }]);
      const rec = await billingService.recordPayment({
        invoiceId: invId,
        amount: 7000,
        method: 'cash',
        clientRequestId: `req-rep-iso-${suffix}`,
        actorId: cashierId,
      });
      createdPaymentIds.push(rec.payment.id);

      // Pending payment cannot be refunded
      await assert.rejects(
        () =>
          financeOpsService.createRefundRequest({
            paymentId: rec.payment.id,
            amount: 7000,
            refundMethod: 'cash',
            reason: 'Should fail while pending',
            actorId: cashierId,
          }),
        (err) => err.code === 'PAYMENT_NOT_APPROVED'
      );

      // Rejected & legacy_unverified payments cannot be refunded; NULL (backward-compatible) and approved ARE eligible
      const [[payCols]] = await pool.execute(`SELECT id FROM payments WHERE id = ?`, [rec.payment.id]);
      await pool.execute(`UPDATE payments SET approval_status = 'rejected' WHERE id = ?`, [payCols.id]);
      await assert.rejects(
        () =>
          financeOpsService.createRefundRequest({
            paymentId: payCols.id,
            amount: 7000,
            refundMethod: 'cash',
            reason: 'Should fail while rejected',
            actorId: cashierId,
          }),
        (err) => err.code === 'PAYMENT_NOT_APPROVED'
      );

      await pool.execute(`UPDATE payments SET approval_status = 'legacy_unverified' WHERE id = ?`, [payCols.id]);
      await assert.rejects(
        () =>
          financeOpsService.createRefundRequest({
            paymentId: payCols.id,
            amount: 7000,
            refundMethod: 'cash',
            reason: 'Should fail while legacy_unverified',
            actorId: cashierId,
          }),
        (err) => err.code === 'PAYMENT_NOT_APPROVED'
      );

      // Restore to pending_approval for reporting isolation check
      await pool.execute(`UPDATE payments SET approval_status = 'pending_approval' WHERE id = ?`, [payCols.id]);

      // Backward-compatible NULL approval_status check via assertPaymentRefundEligibleTx (mocked conn row)
      const nullCompat = await financeOpsService.assertPaymentRefundEligibleTx(
        {
          execute: async (sql) => {
            if (sql.includes('FROM payments WHERE id = ?')) {
              return [[{ id: 999999, invoice_id: invId, status: 'recorded', approval_status: null, payment_direction: 'inflow', transaction_kind: 'payment', payment_type: 'patient', method: 'cash', amount: 1000 }]];
            }
            return [[{ already_refunded: 0, reserved: 0, total_amount: 1000 }]];
          },
        },
        999999,
        500
      );
      assert.equal(nullCompat.orig.id, 999999);

      // Management finance & accounting & dashboard must NOT count pending payment (7000) as collected
      const today = new Date().toISOString().slice(0, 10);
      const mgmt = await managementFinanceService.getManagementOverview({ from: today, to: today });
      const dash = await dashboardService.getRevenueAnalytics({ from: today, to: today });
      // Approved collections from earlier tests in this suite: 5000 + 15000 + 17000 + 6000 (deposit) = 43000
      // Pending 7000 + arranged 5000 + pending pharmacy 4000 = 16000 MUST NOT be in patient_collections
      assert.equal(mgmt.kpis.patient_collections, baselinePatientCollections + 43000);
      assert.equal(dash.period_collections.total_collected, baselineDashCollected + 43000);
    });
  } finally {
    // Cleanup test records in reverse FK order on medlink_test
    const todayStr = new Date().toISOString().slice(0, 10);
  const managementFinanceService = require('../src/services/managementFinance.service');
  const dashboardService = require('../src/services/dashboard.service');
  const baselineMgmt = await managementFinanceService.getManagementOverview({ from: todayStr, to: todayStr });
  const baselineDash = await dashboardService.getRevenueAnalytics({ from: todayStr, to: todayStr });
  const baselinePatientCollections = Number(baselineMgmt.kpis.patient_collections || 0);
  const baselineDashCollected = Number(baselineDash.period_collections.total_collected || 0);

  try {
      if (createdPaymentIds.length > 0) {
      const ph = createdPaymentIds.map(() => '?').join(', ');
      await pool.execute(`UPDATE payments SET gl_journal_entry_id = NULL WHERE id IN (${ph})`, createdPaymentIds);
      await pool.execute(`DELETE FROM invoice_item_payment_allocations WHERE payment_id IN (${ph})`, createdPaymentIds);
      const [jeRows] = await pool.execute(
        `SELECT id FROM journal_entries WHERE source_type IN ('payment_received','payment_reversed','deposit_allocation') AND source_id IN (${ph})`,
        createdPaymentIds
      );
      if (jeRows.length > 0) {
        const jph = jeRows.map(() => '?').join(', ');
        const jIds = jeRows.map((r) => r.id);
        await pool.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (${jph})`, jIds);
        await pool.execute(`DELETE FROM journal_entries WHERE id IN (${jph})`, jIds);
      }
    }
    if (createdDepositIds.length > 0) {
      const dph = createdDepositIds.map(() => '?').join(', ');
      const [djeRows] = await pool.execute(
        `SELECT id FROM journal_entries WHERE source_type = 'patient_deposit' AND source_id IN (${dph})`,
        createdDepositIds
      );
      await pool.execute(`UPDATE patient_deposits SET gl_journal_entry_id = NULL WHERE id IN (${dph})`, createdDepositIds);
      if (djeRows.length > 0) {
        const jph = djeRows.map(() => '?').join(', ');
        const jIds = djeRows.map((r) => r.id);
        await pool.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (${jph})`, jIds);
        await pool.execute(`DELETE FROM journal_entries WHERE id IN (${jph})`, jIds);
      }
    }
    if (createdInvoiceIds.length > 0) {
      const iph = createdInvoiceIds.map(() => '?').join(', ');
      await pool.execute(`DELETE FROM invoice_item_payment_allocations WHERE invoice_id IN (${iph})`, createdInvoiceIds);
      await pool.execute(`DELETE FROM payments WHERE invoice_id IN (${iph})`, createdInvoiceIds);
      await pool.execute(`DELETE FROM invoice_items WHERE invoice_id IN (${iph})`, createdInvoiceIds);
      await pool.execute(`UPDATE invoices SET payment_arrangement_id = NULL WHERE id IN (${iph})`, createdInvoiceIds);
    }
    if (createdArrangementIds.length > 0) {
      const aph = createdArrangementIds.map(() => '?').join(', ');
      await pool.execute(`DELETE FROM hospital_payment_arrangements WHERE id IN (${aph})`, createdArrangementIds);
    }
    if (createdInvoiceIds.length > 0) {
      const iph = createdInvoiceIds.map(() => '?').join(', ');
      await pool.execute(`DELETE FROM invoices WHERE id IN (${iph})`, createdInvoiceIds);
    }
    if (createdDepositIds.length > 0) {
      const dph = createdDepositIds.map(() => '?').join(', ');
      await pool.execute(`DELETE FROM patient_deposits WHERE id IN (${dph})`, createdDepositIds);
    }
    if (shiftId) await pool.execute(`DELETE FROM cashier_shifts WHERE id = ?`, [shiftId]);
    if (visitId) await pool.execute(`DELETE FROM visits WHERE id = ?`, [visitId]);
    if (patientId) await pool.execute(`DELETE FROM patients WHERE id = ?`, [patientId]);
    const userIds = [cashierId, dofId, officerId].filter(Boolean);
    if (userIds.length > 0) {
      const uph = userIds.map(() => '?').join(', ');
      const [uJeRows] = await pool.execute(`SELECT id FROM journal_entries WHERE posted_by IN (${uph})`, userIds);
      if (uJeRows.length > 0) {
        const jph = uJeRows.map(() => '?').join(', ');
        const jIds = uJeRows.map((r) => r.id);
        await pool.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (${jph})`, jIds);
        await pool.execute(`DELETE FROM journal_entries WHERE id IN (${jph})`, jIds);
      }
      await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${uph})`, userIds);
    }
    if (officerId) {
      await pool.execute(`DELETE FROM payment_approval_limits WHERE user_id = ?`, [officerId]);
      await pool.execute(`DELETE FROM users WHERE id = ?`, [officerId]);
    }
    if (dofId) {
      await pool.execute(`DELETE FROM user_roles WHERE user_id = ?`, [dofId]);
      await pool.execute(`DELETE FROM users WHERE id = ?`, [dofId]);
    }
    if (cashierId) {
      await pool.execute(`DELETE FROM user_roles WHERE user_id = ?`, [cashierId]);
      await pool.execute(`DELETE FROM users WHERE id = ?`, [cashierId]);
    }
    } catch (cleanupErr) {
      console.error('Cleanup error:', cleanupErr);
      throw cleanupErr;
    } finally {
      await pool.end();
    }
  }
});
