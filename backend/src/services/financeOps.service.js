const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const { toCents, fromCents, generateCode, formatDateOnly } = require('../utils/money');
const { getInvoiceDetail, getReconciliationReport, syncOpenShiftTotalsTx, PAYMENT_METHODS } = require('./billing.service');
const { emitBillingEventTx } = require('./billingEngine.service');

const DEPOSIT_METHODS = PAYMENT_METHODS.filter((m) => m !== 'insurance');

/**
 * Records an advance deposit / pre-payment from a patient (linked to visit/admission & cashier shift).
 */
async function recordPatientDeposit({
  patientId,
  visitId = null,
  admissionId = null,
  amount,
  method = 'cash',
  paymentReference = null,
  notes = null,
  actorId,
  requestMeta = {},
}) {
  const amtCents = toCents(amount);
  if (amtCents <= 0) {
    throw new AppError(400, 'Deposit amount must be greater than 0.', 'VALIDATION_ERROR');
  }
  if (!DEPOSIT_METHODS.includes(method)) {
    throw new AppError(400, `Deposit method must be one of: ${DEPOSIT_METHODS.join(', ')}`, 'VALIDATION_ERROR');
  }

  const depositId = await withTransaction(async (conn) => {
    const [pRows] = await conn.execute(`SELECT id, full_name FROM patients WHERE id = ? LIMIT 1`, [patientId]);
    if (pRows.length === 0) throw new AppError(404, 'Patient not found.', 'PATIENT_NOT_FOUND');

    if (visitId) {
      const [vRows] = await conn.execute(`SELECT id, patient_id FROM visits WHERE id = ? LIMIT 1`, [visitId]);
      if (vRows.length === 0) throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');
      if (Number(vRows[0].patient_id) !== Number(patientId)) {
        throw new AppError(403, 'Visit does not belong to this patient.', 'PATIENT_VISIT_MISMATCH');
      }
    }

    const shiftId = await syncOpenShiftTotalsTx(conn, {
      cashierId: actorId,
      direction: 'inflow',
      method,
      transactionKind: 'payment',
      amountCents: amtCents,
    });

    const depositNo = generateCode('DEP');
    const [ins] = await conn.execute(
      `INSERT INTO patient_deposits
         (deposit_no, patient_id, visit_id, admission_id, amount, allocated_amount, refunded_amount,
          method, payment_reference, shift_id, status, notes, received_by, received_at)
       VALUES (?, ?, ?, ?, ?, 0.00, 0.00, ?, ?, ?, 'active', ?, ?, NOW())`,
      [depositNo, patientId, visitId || null, admissionId || null, fromCents(amtCents), method, paymentReference, shiftId, notes, actorId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'patient_deposits',
        recordId: ins.insertId,
        newValue: {
          deposit_no: depositNo,
          patient_id: patientId,
          visit_id: visitId || null,
          amount: fromCents(amtCents),
          method,
          shift_id: shiftId,
          ...requestMeta,
        },
        reason: `Recorded advance patient deposit ${depositNo} (${fromCents(amtCents)} RWF)`,
      },
      conn
    );

    return ins.insertId;
  });

  const { deposits } = await listPatientDeposits({ patientId });
  return deposits.find((d) => d.id === Number(depositId)) || deposits[0] || null;
}

async function listPatientDeposits({ patientId = null, visitId = null, status = null } = {}) {
  const cond = [];
  const params = [];
  if (patientId) {
    cond.push('pd.patient_id = ?');
    params.push(patientId);
  }
  if (visitId) {
    cond.push('pd.visit_id = ?');
    params.push(visitId);
  }
  if (status) {
    cond.push('pd.status = ?');
    params.push(status);
  }
  const whereClause = cond.length > 0 ? `WHERE ${cond.join(' AND ')}` : '';
  const [rows] = await pool.execute(
    `SELECT
       pd.*,
       p.patient_no,
       p.full_name AS patient_name,
       u.full_name AS received_by_name
     FROM patient_deposits pd
     INNER JOIN patients p ON p.id = pd.patient_id
     LEFT JOIN users u ON u.id = pd.received_by
     ${whereClause}
     ORDER BY pd.received_at DESC, pd.id DESC`,
    params
  );

  return {
    deposits: rows.map((d) => {
      const amtCents = toCents(d.amount);
      const allocCents = toCents(d.allocated_amount);
      const refCents = toCents(d.refunded_amount);
      return {
        id: Number(d.id),
        deposit_no: d.deposit_no,
        patient_id: Number(d.patient_id),
        patient_no: d.patient_no || null,
        patient_name: d.patient_name || null,
        visit_id: d.visit_id ? Number(d.visit_id) : null,
        admission_id: d.admission_id ? Number(d.admission_id) : null,
        amount: fromCents(amtCents),
        allocated_amount: fromCents(allocCents),
        refunded_amount: fromCents(refCents),
        available_balance: fromCents(Math.max(0, amtCents - allocCents - refCents)),
        method: d.method,
        payment_reference: d.payment_reference || null,
        shift_id: d.shift_id ? Number(d.shift_id) : null,
        status: d.status,
        notes: d.notes || null,
        received_by: Number(d.received_by),
        received_by_name: d.received_by_name || null,
        received_at: d.received_at || null,
      };
    }),
  };
}

/**
 * Allocates part or all of an active patient deposit onto an issued/partial invoice
 * without double-counting physical cash in cashier shifts.
 */
async function allocateDepositToInvoice({
  depositId,
  invoiceId,
  amount = null,
  notes = null,
  actorId,
  requestMeta = {},
}) {
  const payId = await withTransaction(async (conn) => {
    const [dRows] = await conn.execute(`SELECT * FROM patient_deposits WHERE id = ? FOR UPDATE`, [depositId]);
    if (dRows.length === 0) throw new AppError(404, 'Patient deposit not found.', 'DEPOSIT_NOT_FOUND');
    const dep = dRows[0];
    if (dep.status !== 'active') {
      throw new AppError(409, `Deposit in status "${dep.status}" cannot be allocated.`, 'DEPOSIT_NOT_ACTIVE');
    }

    const depAvailCents = Math.max(0, toCents(dep.amount) - toCents(dep.allocated_amount) - toCents(dep.refunded_amount));
    if (depAvailCents <= 0) {
      throw new AppError(409, 'Patient deposit has no remaining unallocated balance.', 'DEPOSIT_EXHAUSTED');
    }

    const [invRows] = await conn.execute(`SELECT * FROM invoices WHERE id = ? FOR UPDATE`, [invoiceId]);
    if (invRows.length === 0) throw new AppError(404, 'Invoice not found.', 'INVOICE_NOT_FOUND');
    const inv = invRows[0];
    if (Number(inv.patient_id) !== Number(dep.patient_id)) {
      throw new AppError(403, 'Deposit belongs to another patient.', 'PATIENT_DEPOSIT_MISMATCH');
    }
    if (['draft', 'cancelled'].includes(inv.status)) {
      throw new AppError(409, `Cannot allocate deposit to a "${inv.status}" invoice.`, 'INVALID_STATUS_TRANSITION');
    }

    const [[paidAgg]] = await conn.execute(
      `SELECT
         COALESCE(SUM(CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END), 0) AS paid_total,
         COALESCE(SUM(CASE WHEN method <> 'insurance' AND payment_type <> 'insurance'
           THEN (CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END) ELSE 0 END), 0) AS paid_patient
       FROM payments
       WHERE invoice_id = ? AND status = 'recorded'
       FOR UPDATE`,
      [invoiceId]
    );

    const patPayableCents =
      toCents(inv.insurance_amount) > 0 && ['insurance', 'shared_payment'].includes(inv.payer_type)
        ? Math.max(0, toCents(inv.patient_amount) - toCents(paidAgg.paid_patient))
        : Math.max(0, toCents(inv.total_amount) - toCents(paidAgg.paid_total));

    if (patPayableCents <= 0) {
      throw new AppError(409, 'Invoice patient balance is already settled.', 'INVOICE_ALREADY_PAID');
    }

    const reqCents =
      amount !== null && amount !== undefined && amount !== ''
        ? toCents(amount)
        : Math.min(depAvailCents, patPayableCents);

    if (reqCents <= 0 || reqCents > depAvailCents) {
      throw new AppError(
        409,
        `Requested allocation (${fromCents(reqCents)}) exceeds deposit available balance (${fromCents(depAvailCents)}).`,
        'EXCESS_DEPOSIT_ALLOCATION'
      );
    }
    if (reqCents > patPayableCents) {
      throw new AppError(
        409,
        `Requested allocation (${fromCents(reqCents)}) exceeds payable patient balance (${fromCents(patPayableCents)}).`,
        'EXCESS_PAYMENT'
      );
    }

    const receiptNo = generateCode('ALP');
    const [insPay] = await conn.execute(
      `INSERT INTO payments
         (invoice_id, payment_type, transaction_kind, payment_direction, deposit_id, payer_name,
          amount, method, payment_reference, notes, received_by, receipt_no, status, paid_at, facility_id)
       VALUES (?, 'patient', 'advance_allocation', 'inflow', ?, ?, ?, ?, ?, ?, ?, ?, 'recorded', NOW(), NULL)`,
      [
        invoiceId,
        depositId,
        `Deposit ${dep.deposit_no}`,
        fromCents(reqCents),
        dep.method || 'cash',
        dep.deposit_no,
        notes || `Allocated from advance deposit ${dep.deposit_no}`,
        actorId,
        receiptNo,
      ]
    );

    const nextAllocatedCents = toCents(dep.allocated_amount) + reqCents;
    const remAfterCents = toCents(dep.amount) - nextAllocatedCents - toCents(dep.refunded_amount);
    const nextDepStatus = remAfterCents <= 0 ? 'exhausted' : 'active';
    await conn.execute(
      `UPDATE patient_deposits SET allocated_amount = ?, status = ? WHERE id = ?`,
      [fromCents(nextAllocatedCents), nextDepStatus, depositId]
    );

    const nextInvPaidCents = toCents(paidAgg.paid_total) + reqCents;
    const nextInvStatus = nextInvPaidCents >= toCents(inv.total_amount) ? 'paid' : 'partial';
    const nextDepositAppliedCents = toCents(inv.deposit_applied || 0) + reqCents;
    await conn.execute(
      `UPDATE invoices SET status = ?, deposit_applied = ? WHERE id = ?`,
      [nextInvStatus, fromCents(nextDepositAppliedCents), invoiceId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'patient_deposits',
        recordId: depositId,
        oldValue: { allocated_amount: Number(dep.allocated_amount), status: dep.status },
        newValue: {
          allocated_amount: fromCents(nextAllocatedCents),
          status: nextDepStatus,
          invoice_id: invoiceId,
          payment_id: insPay.insertId,
          ...requestMeta,
        },
        reason: `Allocated ${fromCents(reqCents)} RWF from deposit ${dep.deposit_no} to invoice ${inv.invoice_no}`,
      },
      conn
    );

    return insPay.insertId;
  });

  const detail = await getInvoiceDetail(invoiceId);
  return {
    ...detail,
    payment: detail.payments.find((p) => p.id === Number(payId)) || null,
  };
}

/**
 * Authorized payment refund (creates compensating outflow row; never deletes payment history).
 */
async function refundPatientPayment({
  paymentId,
  amount = null,
  method = null,
  reason,
  actorId,
  requestMeta = {},
}) {
  if (!reason || String(reason).trim().length < 3) {
    throw new AppError(400, 'A mandatory refund reason (3+ characters) is required.', 'VALIDATION_ERROR');
  }

  const { invoiceId, refundPaymentId } = await withTransaction(async (conn) => {
    const [pRows] = await conn.execute(`SELECT * FROM payments WHERE id = ? FOR UPDATE`, [paymentId]);
    if (pRows.length === 0) throw new AppError(404, 'Original payment record not found.', 'PAYMENT_NOT_FOUND');
    const orig = pRows[0];
    if (orig.status !== 'recorded') {
      throw new AppError(409, `Cannot refund a "${orig.status}" payment.`, 'INVALID_STATUS_TRANSITION');
    }
    if ((orig.payment_direction || 'inflow') === 'outflow' || orig.transaction_kind === 'refund') {
      throw new AppError(409, 'Cannot refund a refund outflow record.', 'INVALID_REFUND_TARGET');
    }
    if (orig.payment_type === 'insurance' || orig.method === 'insurance') {
      throw new AppError(409, 'Insurance claim settlements must use authorized reversal/adjustment workflows.', 'INSURANCE_REFUND_UNSUPPORTED');
    }

    const [[alreadyRow]] = await conn.execute(
      `SELECT COALESCE(SUM(amount), 0) AS already_refunded
       FROM payments
       WHERE refunded_payment_id = ? AND status = 'recorded' AND transaction_kind = 'refund'
       FOR UPDATE`,
      [paymentId]
    );
    const remainingRefundableCents = Math.max(0, toCents(orig.amount) - toCents(alreadyRow?.already_refunded || 0));
    const reqRefundCents =
      amount !== null && amount !== undefined && amount !== ''
        ? toCents(amount)
        : remainingRefundableCents;

    if (reqRefundCents <= 0 || reqRefundCents > remainingRefundableCents) {
      throw new AppError(
        409,
        `Refund (${fromCents(reqRefundCents)}) exceeds remaining refundable payment balance (${fromCents(remainingRefundableCents)}).`,
        'EXCESS_REFUND'
      );
    }

    const refundMethod = method && DEPOSIT_METHODS.includes(method) ? method : (orig.method || 'cash');
    const [invRows] = await conn.execute(`SELECT * FROM invoices WHERE id = ? FOR UPDATE`, [orig.invoice_id]);
    const inv = invRows[0];

    const shiftId = await syncOpenShiftTotalsTx(conn, {
      cashierId: actorId,
      direction: 'outflow',
      method: refundMethod,
      transactionKind: 'refund',
      amountCents: reqRefundCents,
    });

    const refundReceiptNo = generateCode('RFD');
    const [insRef] = await conn.execute(
      `INSERT INTO payments
         (invoice_id, payment_type, transaction_kind, payment_direction, shift_id, refunded_payment_id,
          payer_name, amount, method, payment_reference, notes, received_by, receipt_no, status,
          paid_at, reversal_reason, facility_id)
       VALUES (?, ?, 'refund', 'outflow', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'recorded', NOW(), ?, NULL)`,
      [
        orig.invoice_id,
        orig.payment_type || 'patient',
        shiftId,
        paymentId,
        orig.payer_name || 'Patient Refund',
        fromCents(reqRefundCents),
        refundMethod,
        orig.receipt_no || null,
        String(reason).trim().slice(0, 255),
        actorId,
        refundReceiptNo,
        String(reason).trim().slice(0, 255),
      ]
    );

    const [[netRow]] = await conn.execute(
      `SELECT COALESCE(SUM(CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END), 0) AS net_paid
       FROM payments WHERE invoice_id = ? AND status = 'recorded'`,
      [orig.invoice_id]
    );
    const netPaidCents = toCents(netRow?.net_paid || 0);
    const invTotalCents = toCents(inv.total_amount);
    const nextInvStatus =
      netPaidCents <= 0
        ? 'refunded'
        : netPaidCents < invTotalCents
          ? 'partial'
          : 'paid';
    await conn.execute(`UPDATE invoices SET status = ? WHERE id = ?`, [nextInvStatus, orig.invoice_id]);

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'payments',
        recordId: insRef.insertId,
        oldValue: { original_payment_id: paymentId, original_amount: Number(orig.amount), invoice_status: inv.status },
        newValue: {
          refund_receipt: refundReceiptNo,
          refund_amount: fromCents(reqRefundCents),
          method: refundMethod,
          reason: String(reason).trim(),
          invoice_status: nextInvStatus,
          ...requestMeta,
        },
        reason: `Issued authorized refund ${refundReceiptNo} against ${orig.receipt_no || `#${paymentId}`}: ${String(reason).trim()}`,
      },
      conn
    );

    return { invoiceId: Number(orig.invoice_id), refundPaymentId: insRef.insertId };
  });

  const detail = await getInvoiceDetail(invoiceId);
  return {
    ...detail,
    refund_payment: detail.payments.find((p) => p.id === Number(refundPaymentId)) || null,
  };
}

// ============================================================================
// 6H-D. Cashier Shifts, Closing Variance & Supervisor Reconciliation
// ============================================================================
async function openCashierShift({ openingBalance = 0, actorId, requestMeta = {} }) {
  const openCents = toCents(openingBalance);
  if (openCents < 0) {
    throw new AppError(400, 'Opening balance cannot be negative.', 'VALIDATION_ERROR');
  }

  const shiftId = await withTransaction(async (conn) => {
    const [existing] = await conn.execute(
      `SELECT id, shift_no FROM cashier_shifts WHERE cashier_id = ? AND status = 'open' LIMIT 1 FOR UPDATE`,
      [actorId]
    );
    if (existing.length > 0) {
      throw new AppError(
        409,
        `You already have open shift ${existing[0].shift_no}. Close it before opening another.`,
        'SHIFT_ALREADY_OPEN'
      );
    }

    const shiftNo = generateCode('SHF');
    const bal = fromCents(openCents);
    const [ins] = await conn.execute(
      `INSERT INTO cashier_shifts
         (shift_no, cashier_id, facility_id, opening_balance, total_cash_in, total_other_in,
          total_refunds, total_reversals, expected_cash_closing, status, opened_at)
       VALUES (?, ?, NULL, ?, 0.00, 0.00, 0.00, 0.00, ?, 'open', NOW())`,
      [shiftNo, actorId, bal, bal]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'cashier_shifts',
        recordId: ins.insertId,
        newValue: { shift_no: shiftNo, opening_balance: bal, ...requestMeta },
        reason: `Opened cashier shift ${shiftNo} with ${bal} RWF float`,
      },
      conn
    );

    return ins.insertId;
  });

  const { shifts } = await listCashierShifts({});
  return shifts.find((s) => s.id === Number(shiftId)) || shifts[0] || null;
}

async function listCashierShifts({ cashierId = null, status = null } = {}) {
  const cond = [];
  const params = [];
  if (cashierId) {
    cond.push('cs.cashier_id = ?');
    params.push(cashierId);
  }
  if (status) {
    cond.push('cs.status = ?');
    params.push(status);
  }
  const whereClause = cond.length > 0 ? `WHERE ${cond.join(' AND ')}` : '';
  const [rows] = await pool.execute(
    `SELECT
       cs.*,
       uc.full_name AS cashier_name,
       ucl.full_name AS closed_by_name,
       ur.full_name AS reviewed_by_name
     FROM cashier_shifts cs
     LEFT JOIN users uc ON uc.id = cs.cashier_id
     LEFT JOIN users ucl ON ucl.id = cs.closed_by
     LEFT JOIN users ur ON ur.id = cs.reviewed_by
     ${whereClause}
     ORDER BY cs.opened_at DESC, cs.id DESC`,
    params
  );

  return {
    shifts: rows.map((s) => ({
      id: Number(s.id),
      shift_no: s.shift_no,
      cashier_id: Number(s.cashier_id),
      cashier_name: s.cashier_name || null,
      opening_balance: Number(s.opening_balance || 0),
      total_cash_in: Number(s.total_cash_in || 0),
      total_other_in: Number(s.total_other_in || 0),
      total_refunds: Number(s.total_refunds || 0),
      total_reversals: Number(s.total_reversals || 0),
      expected_cash_closing: Number(s.expected_cash_closing || 0),
      actual_cash_closing: s.actual_cash_closing !== null && s.actual_cash_closing !== undefined ? Number(s.actual_cash_closing) : null,
      variance_amount: s.variance_amount !== null && s.variance_amount !== undefined ? Number(s.variance_amount) : null,
      status: s.status,
      opened_at: s.opened_at || null,
      closed_at: s.closed_at || null,
      closed_by: s.closed_by ? Number(s.closed_by) : null,
      closed_by_name: s.closed_by_name || null,
      reviewed_by: s.reviewed_by ? Number(s.reviewed_by) : null,
      reviewed_by_name: s.reviewed_by_name || null,
      reviewed_at: s.reviewed_at || null,
      review_notes: s.review_notes || null,
    })),
  };
}

async function closeCashierShift({ shiftId, actualCashClosing, reviewNotes = null, actorId, requestMeta = {} }) {
  const actualCents = toCents(actualCashClosing);
  if (actualCents < 0) {
    throw new AppError(400, 'actual_cash_closing must be >= 0.', 'VALIDATION_ERROR');
  }

  await withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM cashier_shifts WHERE id = ? FOR UPDATE`, [shiftId]);
    if (rows.length === 0) throw new AppError(404, 'Cashier shift not found.', 'SHIFT_NOT_FOUND');
    const shift = rows[0];
    if (shift.status !== 'open') {
      throw new AppError(409, `Shift "${shift.shift_no}" is already "${shift.status}".`, 'INVALID_STATUS_TRANSITION');
    }

    const expectedCents = toCents(shift.expected_cash_closing);
    const varianceCents = actualCents - expectedCents;

    await conn.execute(
      `UPDATE cashier_shifts
       SET status = 'closed',
           actual_cash_closing = ?,
           variance_amount = ?,
           closed_at = NOW(),
           closed_by = ?,
           review_notes = COALESCE(?, review_notes)
       WHERE id = ?`,
      [fromCents(actualCents), fromCents(varianceCents), actorId, reviewNotes, shiftId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'cashier_shifts',
        recordId: shiftId,
        oldValue: { status: 'open', expected_cash_closing: fromCents(expectedCents) },
        newValue: {
          status: 'closed',
          actual_cash_closing: fromCents(actualCents),
          variance_amount: fromCents(varianceCents),
          ...requestMeta,
        },
        reason: `Closed shift ${shift.shift_no} (expected ${fromCents(expectedCents)}, actual ${fromCents(actualCents)}, variance ${fromCents(varianceCents)})`,
      },
      conn
    );
  });

  const { shifts } = await listCashierShifts({});
  return shifts.find((s) => s.id === Number(shiftId)) || null;
}

async function reviewCashierShift({ shiftId, reviewNotes = null, actorId, requestMeta = {} }) {
  await withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM cashier_shifts WHERE id = ? FOR UPDATE`, [shiftId]);
    if (rows.length === 0) throw new AppError(404, 'Cashier shift not found.', 'SHIFT_NOT_FOUND');
    const shift = rows[0];
    if (shift.status !== 'closed') {
      throw new AppError(409, `Shift must be closed before supervisor review (current status: "${shift.status}").`, 'INVALID_STATUS_TRANSITION');
    }
    if (Number(shift.cashier_id) === Number(actorId)) {
      throw new AppError(
        403,
        'Separation of duties: cashiers cannot review or sign off on their own shift.',
        'SELF_REVIEW_FORBIDDEN'
      );
    }

    await conn.execute(
      `UPDATE cashier_shifts
       SET status = 'reviewed',
           reviewed_by = ?,
           reviewed_at = NOW(),
           review_notes = COALESCE(?, review_notes)
       WHERE id = ?`,
      [actorId, reviewNotes, shiftId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'cashier_shifts',
        recordId: shiftId,
        oldValue: { status: 'closed' },
        newValue: { status: 'reviewed', review_notes: reviewNotes, ...requestMeta },
        reason: `Supervisor reviewed shift ${shift.shift_no} (variance ${Number(shift.variance_amount || 0)})`,
      },
      conn
    );
  });

  const { shifts } = await listCashierShifts({});
  return shifts.find((s) => s.id === Number(shiftId)) || null;
}

// ============================================================================
// 6H-D. Inpatient Beds, Daily Bed Billing & Non-Blocking Discharge Clearance
// ============================================================================
async function listWardsAndBeds() {
  const [wards] = await pool.execute(
    `SELECT w.*, d.name AS department_name
     FROM wards w
     LEFT JOIN departments d ON d.id = w.department_id
     ORDER BY w.ward_name ASC`
  );
  const [beds] = await pool.execute(
    `SELECT b.*, a.id AS active_admission_id, a.patient_id, p.full_name AS patient_name
     FROM beds b
     LEFT JOIN admissions a ON a.bed_id = b.id AND a.status = 'admitted'
     LEFT JOIN patients p ON p.id = a.patient_id
     ORDER BY b.ward_id ASC, b.bed_number ASC`
  );

  const bedMap = new Map();
  for (const b of beds) {
    const wid = Number(b.ward_id);
    if (!bedMap.has(wid)) bedMap.set(wid, []);
    bedMap.get(wid).push({
      id: Number(b.id),
      ward_id: wid,
      bed_number: b.bed_number,
      status: b.status,
      active_admission_id: b.active_admission_id ? Number(b.active_admission_id) : null,
      patient_id: b.patient_id ? Number(b.patient_id) : null,
      patient_name: b.patient_name || null,
    });
  }

  return {
    wards: wards.map((w) => ({
      id: Number(w.id),
      ward_name: w.ward_name,
      ward_type: w.ward_type || null,
      department_id: w.department_id ? Number(w.department_id) : null,
      department_name: w.department_name || null,
      is_active: Boolean(Number(w.is_active) === 1),
      beds: bedMap.get(Number(w.id)) || [],
    })),
  };
}

async function createWard({ wardName, wardType = null, departmentId = null, actorId, requestMeta = {} }) {
  const id = await withTransaction(async (conn) => {
    const [ins] = await conn.execute(
      `INSERT INTO wards (ward_name, ward_type, department_id, is_active, facility_id) VALUES (?, ?, ?, 1, NULL)`,
      [wardName, wardType, departmentId]
    );
    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'wards', recordId: ins.insertId, newValue: { ward_name: wardName, ward_type: wardType, ...requestMeta }, reason: `Configured ward ${wardName}` },
      conn
    );
    return ins.insertId;
  });
  const { wards } = await listWardsAndBeds();
  return wards.find((w) => w.id === Number(id)) || null;
}

async function createBed({ wardId, bedNumber, actorId, requestMeta = {} }) {
  const id = await withTransaction(async (conn) => {
    const [wRows] = await conn.execute(`SELECT id, ward_name FROM wards WHERE id = ? LIMIT 1`, [wardId]);
    if (wRows.length === 0) throw new AppError(404, 'Ward not found.', 'WARD_NOT_FOUND');
    const [dup] = await conn.execute(`SELECT id FROM beds WHERE ward_id = ? AND bed_number = ? LIMIT 1`, [wardId, bedNumber]);
    if (dup.length > 0) throw new AppError(409, `Bed "${bedNumber}" already exists in this ward.`, 'DUPLICATE_BED');

    const [ins] = await conn.execute(
      `INSERT INTO beds (ward_id, bed_number, status, facility_id) VALUES (?, ?, 'available', NULL)`,
      [wardId, bedNumber]
    );
    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'beds', recordId: ins.insertId, newValue: { ward_id: wardId, bed_number: bedNumber, ...requestMeta }, reason: `Added bed ${bedNumber} to ward ${wRows[0].ward_name}` },
      conn
    );
    return ins.insertId;
  });
  const { wards } = await listWardsAndBeds();
  for (const w of wards) {
    const b = w.beds.find((x) => x.id === Number(id));
    if (b) return b;
  }
  return null;
}

async function listAdmissions({ visitId = null, patientId = null, status = null } = {}) {
  const cond = [];
  const params = [];
  if (visitId) {
    cond.push('a.visit_id = ?');
    params.push(visitId);
  }
  if (patientId) {
    cond.push('a.patient_id = ?');
    params.push(patientId);
  }
  if (status) {
    cond.push('a.status = ?');
    params.push(status);
  }
  const whereClause = cond.length > 0 ? `WHERE ${cond.join(' AND ')}` : '';
  const [rows] = await pool.execute(
    `SELECT
       a.*,
       v.visit_no,
       p.patient_no,
       p.full_name AS patient_name,
       b.bed_number,
       w.ward_name,
       w.department_id
     FROM admissions a
     LEFT JOIN visits v ON v.id = a.visit_id
     LEFT JOIN patients p ON p.id = a.patient_id
     LEFT JOIN beds b ON b.id = a.bed_id
     LEFT JOIN wards w ON w.id = b.ward_id
     ${whereClause}
     ORDER BY a.admitted_at DESC, a.id DESC`,
    params
  );

  return {
    admissions: rows.map((a) => ({
      id: Number(a.id),
      patient_id: Number(a.patient_id),
      patient_no: a.patient_no || null,
      patient_name: a.patient_name || null,
      visit_id: Number(a.visit_id),
      visit_no: a.visit_no || null,
      bed_id: a.bed_id ? Number(a.bed_id) : null,
      bed_number: a.bed_number || null,
      ward_name: a.ward_name || null,
      department_id: a.department_id ? Number(a.department_id) : null,
      daily_bed_rate: a.daily_bed_rate !== null && a.daily_bed_rate !== undefined ? Number(a.daily_bed_rate) : 0,
      status: a.status,
      admitted_at: a.admitted_at || null,
      discharged_at: a.discharged_at || null,
      discharge_financial_status: a.discharge_financial_status || 'pending',
    })),
  };
}

async function admitVisitPatient({ visitId, bedId, dailyBedRate = 0, actorId, requestMeta = {} }) {
  const rateCents = toCents(dailyBedRate);
  if (rateCents < 0) throw new AppError(400, 'daily_bed_rate cannot be negative.', 'VALIDATION_ERROR');

  const admId = await withTransaction(async (conn) => {
    const [vRows] = await conn.execute(`SELECT id, patient_id, status FROM visits WHERE id = ? FOR UPDATE`, [visitId]);
    if (vRows.length === 0) throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');
    const v = vRows[0];
    if (v.status === 'cancelled') throw new AppError(409, 'Cannot admit a cancelled visit.', 'VISIT_CANCELLED');

    const [activeAdm] = await conn.execute(
      `SELECT id FROM admissions WHERE visit_id = ? AND status = 'admitted' LIMIT 1 FOR UPDATE`,
      [visitId]
    );
    if (activeAdm.length > 0) {
      throw new AppError(409, 'Patient is already admitted on this visit.', 'ALREADY_ADMITTED');
    }

    const [bRows] = await conn.execute(`SELECT * FROM beds WHERE id = ? FOR UPDATE`, [bedId]);
    if (bRows.length === 0) throw new AppError(404, 'Bed not found.', 'BED_NOT_FOUND');
    if (bRows[0].status !== 'available') {
      throw new AppError(409, `Bed "${bRows[0].bed_number}" is currently "${bRows[0].status}".`, 'BED_UNAVAILABLE');
    }

    await conn.execute(`UPDATE beds SET status = 'occupied' WHERE id = ?`, [bedId]);

    const [ins] = await conn.execute(
      `INSERT INTO admissions
         (patient_id, visit_id, bed_id, daily_bed_rate, status, admitted_at, discharge_financial_status, facility_id)
       VALUES (?, ?, ?, ?, 'admitted', NOW(), 'pending', NULL)`,
      [v.patient_id, visitId, bedId, fromCents(rateCents)]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'admissions',
        recordId: ins.insertId,
        newValue: { visit_id: visitId, bed_id: bedId, daily_bed_rate: fromCents(rateCents), ...requestMeta },
        reason: `Admitted visit #${visitId} to bed ${bRows[0].bed_number}`,
      },
      conn
    );

    return ins.insertId;
  });

  const { admissions } = await listAdmissions({ visitId });
  return admissions.find((a) => a.id === Number(admId)) || null;
}

/**
 * Posts one daily inpatient bed charge per admission+calendar-date using idempotent active_source_key.
 */
async function postDailyBedCharge({
  admissionId,
  chargeDate = null,
  dailyRate = null,
  serviceId = null,
  actorId,
  requestMeta = {},
}) {
  const dateStr = chargeDate || new Date().toISOString().slice(0, 10);
  const sourceKey = `bed:${admissionId}:${dateStr}`;

  const billingEvent = await withTransaction(async (conn) => {
    const [aRows] = await conn.execute(
      `SELECT a.*, b.bed_number, w.ward_name, w.department_id
       FROM admissions a
       LEFT JOIN beds b ON b.id = a.bed_id
       LEFT JOIN wards w ON w.id = b.ward_id
       WHERE a.id = ? FOR UPDATE`,
      [admissionId]
    );
    if (aRows.length === 0) throw new AppError(404, 'Admission record not found.', 'ADMISSION_NOT_FOUND');
    const adm = aRows[0];
    if (adm.status !== 'admitted') {
      throw new AppError(409, `Cannot post daily bed charge for "${adm.status}" admission.`, 'INVALID_STATUS_TRANSITION');
    }

    const [dupRows] = await conn.execute(
      `SELECT id FROM billing_events WHERE active_source_key = ? LIMIT 1 FOR UPDATE`,
      [sourceKey]
    );
    if (dupRows.length > 0) {
      throw new AppError(
        409,
        `Daily bed charge for ${dateStr} has already been posted for admission #${admissionId}.`,
        'DUPLICATE_DAILY_BED_CHARGE'
      );
    }

    const effRate =
      dailyRate !== null && dailyRate !== undefined && Number(dailyRate) > 0
        ? Number(dailyRate)
        : Number(adm.daily_bed_rate || 0);

    const emitted = await emitBillingEventTx(conn, {
      patientId: Number(adm.patient_id),
      visitId: Number(adm.visit_id),
      departmentId: adm.department_id ? Number(adm.department_id) : null,
      sourceModule: 'inpatient',
      sourceType: 'admission_bed',
      sourceId: Number(admissionId),
      activeSourceKey: sourceKey,
      serviceId: serviceId || null,
      description: `Inpatient Bed Charge (${adm.ward_name || 'Ward'} · Bed ${adm.bed_number || admissionId} · ${dateStr})`,
      quantity: 1,
      fallbackUnitPrice: effRate,
      performedBy: actorId,
      actorId,
    });

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'billing_events',
        recordId: emitted?.id || admissionId,
        newValue: { admission_id: admissionId, charge_date: dateStr, daily_rate: effRate, ...requestMeta },
        reason: `Posted daily inpatient bed charge for ${dateStr}`,
      },
      conn
    );

    return emitted;
  });

  return { admission_id: Number(admissionId), charge_date: dateStr, billing_event: billingEvent };
}

/**
 * Clinically discharges an admitted patient WITHOUT blocking clinical care on unpaid balances.
 * Outstanding billing balances flag discharge_financial_status = 'pending' unless exception approved.
 */
async function dischargeAdmission({
  admissionId,
  exceptionReason = null,
  canApproveException = false,
  actorId,
  requestMeta = {},
}) {
  await withTransaction(async (conn) => {
    const [aRows] = await conn.execute(`SELECT * FROM admissions WHERE id = ? FOR UPDATE`, [admissionId]);
    if (aRows.length === 0) throw new AppError(404, 'Admission not found.', 'ADMISSION_NOT_FOUND');
    const adm = aRows[0];
    if (adm.status !== 'admitted') {
      throw new AppError(409, `Admission is already "${adm.status}".`, 'INVALID_STATUS_TRANSITION');
    }

    const [unbilledRows] = await conn.execute(
      `SELECT COUNT(*) AS cnt FROM billing_events WHERE visit_id = ? AND status IN ('pending_tariff', 'pending_invoice')`,
      [adm.visit_id]
    );
    const [unpaidRows] = await conn.execute(
      `SELECT COUNT(*) AS cnt FROM invoices WHERE visit_id = ? AND status IN ('issued', 'pending', 'partial', 'draft')`,
      [adm.visit_id]
    );
    const hasPendingFinancials = Number(unbilledRows[0]?.cnt || 0) > 0 || Number(unpaidRows[0]?.cnt || 0) > 0;

    let finStatus = 'cleared';
    if (hasPendingFinancials) {
      if (canApproveException && exceptionReason && String(exceptionReason).trim().length >= 5) {
        finStatus = 'exception_approved';
        await conn.execute(
          `UPDATE invoices
           SET billing_clearance_exception = 1,
               clearance_exception_reason = ?,
               clearance_approved_by = ?
           WHERE visit_id = ? AND status IN ('issued', 'pending', 'partial')`,
          [String(exceptionReason).trim().slice(0, 255), actorId, adm.visit_id]
        );
      } else {
        finStatus = 'pending';
      }
    }

    if (adm.bed_id) {
      await conn.execute(`UPDATE beds SET status = 'available' WHERE id = ?`, [adm.bed_id]);
    }
    await conn.execute(
      `UPDATE admissions
       SET status = 'discharged', discharged_at = NOW(), discharge_financial_status = ?
       WHERE id = ?`,
      [finStatus, admissionId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'admissions',
        recordId: admissionId,
        oldValue: { status: 'admitted' },
        newValue: { status: 'discharged', discharge_financial_status: finStatus, exception_reason: exceptionReason, ...requestMeta },
        reason: `Clinical discharge completed (financial clearance status: ${finStatus})`,
      },
      conn
    );
  });

  const { admissions } = await listAdmissions({});
  return admissions.find((a) => a.id === Number(admissionId)) || null;
}

async function approveDischargeBillingException({ admissionId, reason, actorId, requestMeta = {} }) {
  if (!reason || String(reason).trim().length < 5) {
    throw new AppError(400, 'An exception approval reason (5+ characters) is required.', 'VALIDATION_ERROR');
  }

  await withTransaction(async (conn) => {
    const [aRows] = await conn.execute(`SELECT * FROM admissions WHERE id = ? FOR UPDATE`, [admissionId]);
    if (aRows.length === 0) throw new AppError(404, 'Admission not found.', 'ADMISSION_NOT_FOUND');
    const adm = aRows[0];

    await conn.execute(
      `UPDATE admissions SET discharge_financial_status = 'exception_approved' WHERE id = ?`,
      [admissionId]
    );
    await conn.execute(
      `UPDATE invoices
       SET billing_clearance_exception = 1,
           clearance_exception_reason = ?,
           clearance_approved_by = ?
       WHERE visit_id = ? AND status IN ('issued', 'pending', 'partial')`,
      [String(reason).trim().slice(0, 255), actorId, adm.visit_id]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'admissions',
        recordId: admissionId,
        oldValue: { discharge_financial_status: adm.discharge_financial_status },
        newValue: { discharge_financial_status: 'exception_approved', reason: String(reason).trim(), ...requestMeta },
        reason: `Approved discharge billing clearance exception for admission #${admissionId}`,
      },
      conn
    );
  });

  const { admissions } = await listAdmissions({});
  return admissions.find((a) => a.id === Number(admissionId)) || null;
}

// ============================================================================
// 6H-D. Expanded Financial Dashboard & Reconciliation (Aging, Dept, Trends)
// ============================================================================
async function getExtendedReconciliationReport({ from = null, to = null, method = null } = {}) {
  const base = await getReconciliationReport({ from, to, method });

  const [agingRows] = await pool.execute(
    `SELECT
       ic.id, ic.claim_no, ic.status, ic.claimed_amount, ic.approved_amount, ic.paid_amount,
       ic.submitted_at, ic.created_at, ins.name AS insurer_name, ins.scheme_type,
       DATEDIFF(CURDATE(), COALESCE(DATE(ic.submitted_at), DATE(ic.created_at))) AS age_days
     FROM insurance_claims ic
     INNER JOIN insurers ins ON ins.id = ic.insurer_id
     WHERE ic.status NOT IN ('settled', 'cancelled')`
  );

  const buckets = {
    '0_30_days': { count: 0, claimed: 0, outstanding: 0 },
    '31_60_days': { count: 0, claimed: 0, outstanding: 0 },
    '61_90_days': { count: 0, claimed: 0, outstanding: 0 },
    '90_plus_days': { count: 0, claimed: 0, outstanding: 0 },
  };
  const insurerMap = new Map();

  for (const r of agingRows) {
    const days = Number(r.age_days || 0);
    const out = Math.max(0, fromCents(toCents(r.approved_amount || r.claimed_amount) - toCents(r.paid_amount)));
    const key = days <= 30 ? '0_30_days' : days <= 60 ? '31_60_days' : days <= 90 ? '61_90_days' : '90_plus_days';
    buckets[key].count += 1;
    buckets[key].claimed = fromCents(toCents(buckets[key].claimed) + toCents(r.claimed_amount));
    buckets[key].outstanding = fromCents(toCents(buckets[key].outstanding) + toCents(out));

    if (!insurerMap.has(r.insurer_name)) {
      insurerMap.set(r.insurer_name, { insurer_name: r.insurer_name, scheme_type: r.scheme_type || 'other', claim_count: 0, claimed_amount: 0, approved_amount: 0, paid_amount: 0, over_30_days_count: 0 });
    }
    const im = insurerMap.get(r.insurer_name);
    im.claim_count += 1;
    im.claimed_amount = fromCents(toCents(im.claimed_amount) + toCents(r.claimed_amount));
    im.approved_amount = fromCents(toCents(im.approved_amount) + toCents(r.approved_amount));
    im.paid_amount = fromCents(toCents(im.paid_amount) + toCents(r.paid_amount));
    if (days > 30) im.over_30_days_count += 1;
  }

  const [deptRows] = await pool.execute(
    `SELECT
       COALESCE(d.name, 'Unassigned / General') AS department_name,
       COUNT(*) AS event_count,
       COALESCE(SUM(be.gross_amount), 0) AS billed_gross
     FROM billing_events be
     LEFT JOIN departments d ON d.id = be.department_id
     WHERE be.status IN ('pending_invoice', 'invoiced')
     GROUP BY d.name
     ORDER BY billed_gross DESC`
  );

  const [shiftRows] = await pool.execute(
    `SELECT
       status,
       COUNT(*) AS shift_count,
       COALESCE(SUM(expected_cash_closing), 0) AS total_expected_cash,
       COALESCE(SUM(actual_cash_closing), 0) AS total_actual_cash,
       COALESCE(SUM(variance_amount), 0) AS total_variance
     FROM cashier_shifts
     GROUP BY status`
  );

  const [dailyTrends] = await pool.execute(
    `SELECT
       DATE(p.paid_at) AS period_date,
       COUNT(*) AS tx_count,
       COALESCE(SUM(CASE WHEN COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN -p.amount ELSE p.amount END), 0) AS net_collected
     FROM payments p
     WHERE p.status = 'recorded'
     GROUP BY DATE(p.paid_at)
     ORDER BY period_date DESC
     LIMIT 30`
  );

  const [clearanceQueue] = await pool.execute(
    `SELECT a.id AS admission_id, a.visit_id, a.discharge_financial_status, p.patient_no, p.full_name AS patient_name
     FROM admissions a
     LEFT JOIN patients p ON p.id = a.patient_id
     WHERE a.status = 'discharged' AND a.discharge_financial_status IN ('pending', 'exception_approved')
     ORDER BY a.discharged_at DESC
     LIMIT 25`
  );

  return {
    ...base,
    claims_aging: buckets,
    insurer_receivables: Array.from(insurerMap.values()),
    revenue_by_department: deptRows.map((d) => ({
      department_name: d.department_name,
      event_count: Number(d.event_count || 0),
      billed_gross: Number(d.billed_gross || 0),
    })),
    shift_reconciliation_summary: shiftRows.map((s) => ({
      status: s.status,
      shift_count: Number(s.shift_count || 0),
      total_expected_cash: Number(s.total_expected_cash || 0),
      total_actual_cash: Number(s.total_actual_cash || 0),
      total_variance: Number(s.total_variance || 0),
    })),
    daily_collection_trend: dailyTrends.map((t) => ({
      date: formatDateOnly(t.period_date),
      tx_count: Number(t.tx_count || 0),
      net_collected: Number(t.net_collected || 0),
    })),
    pending_discharge_clearance: clearanceQueue.map((c) => ({
      admission_id: Number(c.admission_id),
      visit_id: Number(c.visit_id),
      patient_no: c.patient_no || null,
      patient_name: c.patient_name || null,
      discharge_financial_status: c.discharge_financial_status,
    })),
  };
}

module.exports = {
  DEPOSIT_METHODS,
  recordPatientDeposit,
  listPatientDeposits,
  allocateDepositToInvoice,
  refundPatientPayment,
  openCashierShift,
  listCashierShifts,
  closeCashierShift,
  reviewCashierShift,
  listWardsAndBeds,
  createWard,
  createBed,
  listAdmissions,
  admitVisitPatient,
  postDailyBedCharge,
  dischargeAdmission,
  approveDischargeBillingException,
  getExtendedReconciliationReport,
};
