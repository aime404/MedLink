const test = require('node:test');
const assert = require('node:assert/strict');
require('dotenv').config();

const { pool } = require('../src/config/db');
const managementFinanceService = require('../src/services/managementFinance.service');

test('MEDLINK Stage 4A — Financial Integrity, KPIs, Full-Dataset Aggregates, Claim Rules & GL Reconciliation (medlink_test)', async (t) => {
  const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
  assert.equal(dbRow.db, 'medlink_test', 'Tests MUST run exclusively against medlink_test');

  const suffix = Date.now();
  const createdFacilityIds = [];
  const createdDepartmentIds = [];
  const createdUserIds = [];
  const createdPatientIds = [];
  const createdVisitIds = [];
  const createdInvoiceIds = [];
  const createdInvoiceItemIds = [];
  const createdPaymentIds = [];
  const createdClaimIds = [];
  const createdShiftIds = [];
  const createdDepositIds = [];
  const createdArrangementIds = [];
  const createdBillingEventIds = [];

  try {
    // 1. Seed 2 facilities, 2 departments, 2 cashiers, 1 patient, 1 insurer, 1 service
    const [fA] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, default_tariff_level, is_active) VALUES (?, ?, 'hospital', 2, 1)`,
      [`[TEMP 4A] Fac A ${suffix}`, `4AA-${String(suffix).slice(-6)}`]
    );
    const facA = fA.insertId;
    createdFacilityIds.push(facA);

    const [fB] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, default_tariff_level, is_active) VALUES (?, ?, 'hospital', 2, 1)`,
      [`[TEMP 4A] Fac B ${suffix}`, `4AB-${String(suffix).slice(-6)}`]
    );
    const facB = fB.insertId;
    createdFacilityIds.push(facB);

    const [d1] = await pool.execute(`INSERT INTO departments (name, is_active) VALUES (?, 1)`, [`[TEMP 4A] Dept 1 ${suffix}`]);
    const dept1 = d1.insertId;
    createdDepartmentIds.push(dept1);

    const [u1] = await pool.execute(
      `INSERT INTO users (email, password_hash, full_name, is_active, account_status) VALUES (?, 'hash', '4A Cashier A', 1, 'active')`,
      [`4a_cashier_a_${suffix}@medlink.test`]
    );
    const cashierA = u1.insertId;
    createdUserIds.push(cashierA);

    const [pIns] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth, phone, nationality_group) VALUES (?, 'Stage4A Patient', 'M', '1988-03-15', '0788004411', 'RWANDAN')`,
      [`4A-${suffix}`]
    );
    const patientId = pIns.insertId;
    createdPatientIds.push(patientId);

    const [[svcRow]] = await pool.execute(`SELECT id FROM services LIMIT 1`);
    const [[insRow]] = await pool.execute(`SELECT id FROM insurers WHERE is_active = 1 LIMIT 1`);
    assert.ok(svcRow && insRow, 'Service and insurer must exist in medlink_test');

    const [vA] = await pool.execute(
      `INSERT INTO visits (visit_no, patient_id, facility_id, visit_type, status, payer_type, payment_gate_enforced, created_by)
       VALUES (?, ?, ?, 'OPD', 'in_progress', 'shared_payment', 1, ?)`,
      [`V4AA-${String(suffix).slice(-8)}`, patientId, facA, cashierA]
    );
    const visitA = vA.insertId;
    createdVisitIds.push(visitA);

    const [vB] = await pool.execute(
      `INSERT INTO visits (visit_no, patient_id, facility_id, visit_type, status, payer_type, payment_gate_enforced, created_by)
       VALUES (?, ?, ?, 'OPD', 'in_progress', 'self_pay', 1, ?)`,
      [`V4AB-${String(suffix).slice(-8)}`, patientId, facB, cashierA]
    );
    const visitB = vB.insertId;
    createdVisitIds.push(visitB);

    // Invoice created LAST MONTH, paid TODAY (tests paid_at vs invoice created_at for service/dept collections!)
    const [invOldRes] = await pool.execute(
      `INSERT INTO invoices (invoice_no, patient_id, visit_id, facility_id, insurer_id, payer_type, status, subtotal_amount, total_amount, insurance_amount, patient_amount, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, 'shared_payment', 'partial', 10000, 10000, 6000, 4000, ?, DATE_SUB(NOW(), INTERVAL 35 DAY))`,
      [`INV4AO-${suffix}`, patientId, visitA, facA, insRow.id, cashierA]
    );
    const invOld = invOldRes.insertId;
    createdInvoiceIds.push(invOld);

    const [iiOld] = await pool.execute(
      `INSERT INTO invoice_items (invoice_id, service_id, department_id, item_type, description, quantity, unit_price, line_total, eligible_amount, insurance_share, patient_share)
       VALUES (?, ?, ?, 'lab', '4A Lab Item', 1, 10000, 10000, 10000, 6000, 4000)`,
      [invOld, svcRow.id, dept1]
    );
    createdInvoiceItemIds.push(iiOld.insertId);

    // Shift with non-zero opening_balance = 25000 + post-closure adjustment + exceptional signoff
    const [shA] = await pool.execute(
      `INSERT INTO cashier_shifts (shift_no, cashier_id, facility_id, opening_balance, total_cash_in, total_other_in, total_refunds, total_reversals, total_pending_approval, total_approved, total_rejected, total_rejected_held, total_rejected_returned, post_closure_adjustment_count, post_closure_adjustment_amount, exceptional_signoff, exceptional_outstanding_amount, expected_cash_closing, status, opened_at)
       VALUES (?, ?, ?, 25000, 4000, 0, 500, 1000, 2000, 4000, 3000, 1500, 1500, 1, 500, 1, 1500, 28500, 'closed', NOW())`,
      [`SH4A-${String(suffix).slice(-8)}`, cashierA, facA]
    );
    const shiftA = shA.insertId;
    createdShiftIds.push(shiftA);

    // Payments on invOld (paid TODAY):
    // 1. Approved cash inflow: 4000
    const [p1] = await pool.execute(
      `INSERT INTO payments (receipt_no, invoice_id, facility_id, shift_id, amount, method, payment_type, payment_direction, status, approval_status, received_by, paid_at)
       VALUES (?, ?, ?, ?, 4000, 'cash', 'patient', 'inflow', 'recorded', 'approved', ?, NOW())`,
      [`RCP4A1-${suffix}`, invOld, facA, shiftA, cashierA]
    );
    createdPaymentIds.push(p1.insertId);

    // 2. Approved refund outflow: 500
    const [p2] = await pool.execute(
      `INSERT INTO payments (receipt_no, invoice_id, facility_id, shift_id, amount, method, payment_type, payment_direction, status, approval_status, received_by, paid_at)
       VALUES (?, ?, ?, ?, 500, 'cash', 'patient', 'outflow', 'recorded', 'approved', ?, NOW())`,
      [`RCP4A2-${suffix}`, invOld, facA, shiftA, cashierA]
    );
    createdPaymentIds.push(p2.insertId);

    // 3. Reversed payment: 1000 (excluded from collections, shown separately)
    const [p3] = await pool.execute(
      `INSERT INTO payments (receipt_no, invoice_id, facility_id, shift_id, amount, method, payment_type, payment_direction, status, approval_status, received_by, paid_at)
       VALUES (?, ?, ?, ?, 1000, 'cash', 'patient', 'inflow', 'reversed', 'approved', ?, NOW())`,
      [`RCP4A3-${suffix}`, invOld, facA, shiftA, cashierA]
    );
    createdPaymentIds.push(p3.insertId);

    // 4. Pending approval payment: 2000 (must NOT inflate collections!)
    const [p4] = await pool.execute(
      `INSERT INTO payments (receipt_no, invoice_id, facility_id, shift_id, amount, method, payment_type, payment_direction, status, approval_status, received_by, paid_at)
       VALUES (?, ?, ?, ?, 2000, 'momo', 'patient', 'inflow', 'recorded', 'pending_approval', ?, NOW())`,
      [`RCP4A4-${suffix}`, invOld, facA, shiftA, cashierA]
    );
    createdPaymentIds.push(p4.insertId);

    // 5. Rejected held cash: 1500 & Rejected returned cash: 1500
    const [p5] = await pool.execute(
      `INSERT INTO payments (receipt_no, invoice_id, facility_id, shift_id, amount, method, payment_type, payment_direction, status, approval_status, cash_resolution_status, received_by, paid_at)
       VALUES (?, ?, ?, ?, 1500, 'cash', 'patient', 'inflow', 'recorded', 'rejected', 'held_in_drawer', ?, NOW())`,
      [`RCP4A5-${suffix}`, invOld, facA, shiftA, cashierA]
    );
    createdPaymentIds.push(p5.insertId);

    const [p6] = await pool.execute(
      `INSERT INTO payments (receipt_no, invoice_id, facility_id, shift_id, amount, method, payment_type, payment_direction, status, approval_status, cash_resolution_status, received_by, paid_at)
       VALUES (?, ?, ?, ?, 1500, 'cash', 'patient', 'inflow', 'recorded', 'rejected', 'returned_to_patient', ?, NOW())`,
      [`RCP4A6-${suffix}`, invOld, facA, shiftA, cashierA]
    );
    createdPaymentIds.push(p6.insertId);

    // Unbilled billing event in Fac B (must NOT leak into Fac A!)
    const [beB] = await pool.execute(
      `INSERT INTO billing_events (event_no, visit_id, patient_id, facility_id, service_id, source_type, source_id, description, quantity, unit_price, gross_amount, status, created_by)
       VALUES (?, ?, ?, ?, ?, 'service_order', ?, '4A Fac B unbilled', 1, 9000, 9000, 'pending_invoice', ?)`,
      [`BE4AB-${String(suffix).slice(-6)}`, visitB, patientId, facB, svcRow.id, suffix, cashierA]
    );
    createdBillingEventIds.push(beB.insertId);

    // Active deposit & approved arrangement in Fac A
    const [depRes] = await pool.execute(
      `INSERT INTO patient_deposits (deposit_no, patient_id, visit_id, amount, allocated_amount, refunded_amount, method, status, approval_status, received_by)
       VALUES (?, ?, ?, 12000, 2000, 1000, 'cash', 'active', 'approved', ?)`,
      [`DEP4A-${String(suffix).slice(-6)}`, patientId, visitA, cashierA]
    );
    createdDepositIds.push(depRes.insertId);

    const [arrRes] = await pool.execute(
      `INSERT INTO hospital_payment_arrangements (arrangement_no, patient_id, visit_id, invoice_id, arrangement_type, scope_type, max_arrangement_amount, utilized_amount, reason, status, requested_by)
       VALUES (?, ?, ?, ?, 'approved_installment', 'invoice', 50000, 15000, 'Stage 4A Test', 'approved', ?)`,
      [`ARR4A-${String(suffix).slice(-6)}`, patientId, visitA, invOld, cashierA]
    );
    createdArrangementIds.push(arrRes.insertId);

    // Insurance claims in EVERY status for Fac A
    const claimSpecs = [
      ['draft', 1000, 0, 0],
      ['submitted', 2000, 0, 0],
      ['under_review', 3000, 0, 0],
      ['approved', 4000, 4000, 0],
      ['partially_approved', 5000, 3500, 0],
      ['partially_settled', 6000, 6000, 2000],
      ['settled', 7000, 7000, 7000],
      ['rejected', 8000, 0, 0],
      ['cancelled', 9000, 0, 0],
    ];
    for (let idx = 0; idx < claimSpecs.length; idx++) {
      const [st, clAmt, apAmt, pdAmt] = claimSpecs[idx];
      const [cRes] = await pool.execute(
        `INSERT INTO insurance_claims (claim_no, invoice_id, visit_id, patient_id, insurer_id, facility_id, claimed_amount, approved_amount, paid_amount, status, submitted_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)`,
        [`CLM4A-${idx}-${String(suffix).slice(-5)}`, invOld, visitA, patientId, insRow.id, facA, clAmt, apAmt, pdAmt, st, cashierA]
      );
      createdClaimIds.push(cRes.insertId);
    }

    // 260 unpaid patient invoices in Fac A to verify NO LIMIT 250 truncation!
    for (let i = 0; i < 260; i++) {
      const [bulkInv] = await pool.execute(
        `INSERT INTO invoices (invoice_no, patient_id, visit_id, facility_id, payer_type, status, subtotal_amount, total_amount, patient_amount, created_by)
         VALUES (?, ?, ?, ?, 'self_pay', 'issued', 100, 100, 100, ?)`,
        [`INV4ABULK-${suffix}-${i}`, patientId, visitA, facA, cashierA]
      );
      createdInvoiceIds.push(bulkInv.insertId);
    }

    // --- ASSERTIONS ---
    await t.test('1. Collections overview: today/week/month, paid_at dept/cat, pending/rejected, refunds/reversals, and facility filter', async () => {
      const todayStr = new Date().toISOString().slice(0, 10);
      const ov = await managementFinanceService.getManagementOverview({ from: todayStr, to: todayStr, facilityId: facA });

      assert.equal(ov.kpis.patient_collections, 4000);
      assert.equal(ov.kpis.refunds_total, 500);
      assert.equal(ov.kpis.total_collections, 3500);
      assert.equal(ov.kpis.today_collections, 3500);
      assert.equal(ov.kpis.week_collections, 3500);
      assert.equal(ov.kpis.month_collections, 3500);
      assert.equal(ov.kpis.reversals_total, 1000);
      assert.equal(ov.kpis.pending_approval_count, 1);
      assert.equal(ov.kpis.pending_approval_amount, 2000);
      assert.equal(ov.kpis.rejected_count, 2);
      assert.equal(ov.kpis.rejected_amount, 3000);
      assert.equal(ov.kpis.rejected_cash_held_amount, 1500);
      assert.equal(ov.kpis.rejected_cash_returned_amount, 1500);
      // Fac B unbilled event must NOT appear in Fac A
      assert.equal(ov.kpis.unbilled_events_count, 0);
      // Invoice created 35 days ago, paid TODAY -> must appear in today's collections_by_department & service_category!
      const dept = ov.collections_by_department.find((d) => d.department_name === `[TEMP 4A] Dept 1 ${suffix}`);
      assert.ok(dept, 'Department collection must be attributed by payment paid_at');
      assert.equal(dept.collected_amount, 3500);
      const cat = ov.collections_by_service_category.find((c) => c.service_category === 'lab');
      assert.ok(cat && cat.collected_amount === 3500);
      assert.equal(ov.collections_by_cashier.length, 1);
      assert.equal(ov.collections_by_cashier[0].net_collected, 3500);

      // Empty reporting period
      const emptyOv = await managementFinanceService.getManagementOverview({ from: '2099-01-01', to: '2099-01-31', facilityId: facA });
      assert.equal(emptyOv.kpis.total_collections, 0);
      assert.equal(emptyOv.kpis.invoice_count, 0);
    });

    await t.test('2. Patient AR: removes LIMIT 250 from totals/aging, paginates detail, includes deposits, arrangements & GL 1100', async () => {
      const ar = await managementFinanceService.getPatientOutstandingBalances({ facilityId: facA, page: 1, limit: 50 });
      // 260 bulk invoices * 100 = 26,000 (invOld had 4000 patient_amount and 3500 net paid -> 500 remaining! Total = 26,500 across 261 invoices)
      assert.equal(ar.summary.invoice_count, 261);
      assert.equal(ar.summary.total_remaining_patient_balance, 26500);
      assert.equal(ar.items.length, 50);
      assert.equal(ar.pagination.total, 261);
      assert.equal(ar.pagination.total_pages, 6);
      assert.equal(ar.summary.pending_approval_count, 1);
      assert.equal(ar.summary.pending_approval_amount, 2000);
      assert.equal(ar.summary.deposits_summary.total_unallocated_balance, 9000);
      assert.equal(ar.summary.arrangements_summary.total_approved_limit, 50000);
      assert.equal(ar.summary.arrangements_summary.total_utilized_amount, 15000);
      assert.equal(ar.summary.arrangements_summary.total_remaining_balance, 35000);
      assert.equal(ar.summary.gl_reconciliation.account_code, '1100');
      assert.equal(ar.summary.gl_reconciliation.subledger_balance, 26500);
    });

    await t.test('3. Insurance receivables: excludes draft/submitted/under_review from collectible receivables, includes aging, provider/status & GL 1120', async () => {
      const ins = await managementFinanceService.getInsuranceReceivables({ facilityId: facA });
      // Collectible approved = 4000 (approved) + 3500 (partially_approved) + 6000 (partially_settled) + 7000 (settled) = 20,500
      // Paid = 0 + 0 + 2000 + 7000 = 9,000
      // Remaining collectible = 20,500 - 9,000 = 11,500 (draft 1000 + submitted 2000 + under_review 3000 = 6,000 pending_review, NOT receivable!)
      assert.equal(ins.summary.claim_count, 9);
      assert.equal(ins.summary.total_approved, 20500);
      assert.equal(ins.summary.total_pending_review, 6000);
      assert.equal(ins.summary.total_received, 9000);
      assert.equal(ins.summary.total_remaining_receivable, 11500);
      assert.equal(ins.claims_by_status.length, 9);
      assert.equal(ins.claims_by_provider.length, 1);
      assert.equal(ins.summary.gl_reconciliation.account_code, '1120');
      assert.equal(ins.summary.gl_reconciliation.subledger_balance, 11500);
    });

    await t.test('4. Cashier performance: uses opening_balance, tracks held/returned/adjustments/signoffs, and reconciles GL 1010/1020', async () => {
      const cp = await managementFinanceService.getCashierPerformance({ facilityId: facA });
      assert.equal(cp.shifts.length, 1);
      assert.equal(cp.shifts[0].opening_balance, 25000);
      assert.equal(cp.summary.opening_balance_total, 25000);
      assert.equal(cp.summary.post_closure_adjustment_count, 1);
      assert.equal(cp.summary.post_closure_adjustment_amount, 500);
      assert.equal(cp.summary.exceptional_signoff_count, 1);
      assert.equal(cp.cashiers[0].cash_received, 4000);
      assert.equal(cp.cashiers[0].pending_approvals_amount, 2000);
      assert.equal(cp.cashiers[0].rejected_cash_held_amount, 1500);
      assert.equal(cp.cashiers[0].rejected_cash_returned_amount, 1500);
      assert.equal(cp.summary.gl_reconciliation.cash_collections_subledger, 4000);
    });
  } finally {
    if (createdBillingEventIds.length) {
      await pool.execute(`DELETE FROM billing_events WHERE id IN (${createdBillingEventIds.map(() => '?').join(',')})`, createdBillingEventIds).catch(() => {});
    }
    if (createdArrangementIds.length) {
      await pool.execute(`DELETE FROM hospital_payment_arrangements WHERE id IN (${createdArrangementIds.map(() => '?').join(',')})`, createdArrangementIds).catch(() => {});
    }
    if (createdDepositIds.length) {
      await pool.execute(`DELETE FROM patient_deposits WHERE id IN (${createdDepositIds.map(() => '?').join(',')})`, createdDepositIds).catch(() => {});
    }
    if (createdClaimIds.length) {
      await pool.execute(`DELETE FROM insurance_claims WHERE id IN (${createdClaimIds.map(() => '?').join(',')})`, createdClaimIds).catch(() => {});
    }
    if (createdPaymentIds.length) {
      await pool.execute(`DELETE FROM payments WHERE id IN (${createdPaymentIds.map(() => '?').join(',')})`, createdPaymentIds).catch(() => {});
    }
    if (createdShiftIds.length) {
      await pool.execute(`DELETE FROM cashier_shifts WHERE id IN (${createdShiftIds.map(() => '?').join(',')})`, createdShiftIds).catch(() => {});
    }
    if (createdInvoiceItemIds.length) {
      await pool.execute(`DELETE FROM invoice_items WHERE id IN (${createdInvoiceItemIds.map(() => '?').join(',')})`, createdInvoiceItemIds).catch(() => {});
    }
    if (createdInvoiceIds.length) {
      await pool.execute(`DELETE FROM invoices WHERE id IN (${createdInvoiceIds.map(() => '?').join(',')})`, createdInvoiceIds).catch(() => {});
    }
    if (createdVisitIds.length) {
      await pool.execute(`DELETE FROM visits WHERE id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds).catch(() => {});
    }
    if (createdPatientIds.length) {
      await pool.execute(`DELETE FROM patients WHERE id IN (${createdPatientIds.map(() => '?').join(',')})`, createdPatientIds).catch(() => {});
    }
    if (createdUserIds.length) {
      await pool.execute(`DELETE FROM users WHERE id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds).catch(() => {});
    }
    if (createdDepartmentIds.length) {
      await pool.execute(`DELETE FROM departments WHERE id IN (${createdDepartmentIds.map(() => '?').join(',')})`, createdDepartmentIds).catch(() => {});
    }
    if (createdFacilityIds.length) {
      await pool.execute(`DELETE FROM facilities WHERE id IN (${createdFacilityIds.map(() => '?').join(',')})`, createdFacilityIds).catch(() => {});
    }
    await pool.end();
  }
});
