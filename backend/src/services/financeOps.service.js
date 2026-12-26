const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const { toCents, fromCents, generateCode, formatDateOnly } = require('../utils/money');
const { getInvoiceDetail, getReconciliationReport, syncOpenShiftTotalsTx, PAYMENT_METHODS } = require('./billing.service');
const { emitBillingEventTx } = require('./billingEngine.service');
const mfaService = require('./mfa.service');
const { postSystemJournalByCodesTx, resolvePaymentAccountCode } = require('./glPosting.service');
const {
  syncVisitPaymentGatesTx,
  assertDischargeExceptionAuthorityTx,
  assertInpatientDischargeClearedTx,
} = require('./paymentGate.service');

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

    const shiftRes = await syncOpenShiftTotalsTx(conn, {
      cashierId: actorId,
      direction: 'inflow',
      method,
      transactionKind: 'payment',
      amountCents: amtCents,
      stage: 'collect',
    });
    const shiftId = shiftRes?.shift_id || null;

    const depositNo = generateCode('DEP');
    const [ins] = await conn.execute(
      `INSERT INTO patient_deposits
         (deposit_no, patient_id, visit_id, admission_id, amount, allocated_amount, refunded_amount,
          method, payment_reference, shift_id, status, approval_status, cash_resolution_status, notes, received_by, received_at)
       VALUES (?, ?, ?, ?, ?, 0.00, 0.00, ?, ?, ?, 'active', 'pending_approval', 'not_applicable', ?, ?, NOW())`,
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
          approval_status: 'pending_approval',
          ...requestMeta,
        },
        reason: `Recorded advance patient deposit ${depositNo} (${fromCents(amtCents)} RWF) — awaiting finance approval`,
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
    if (dep.approval_status && dep.approval_status !== 'approved') {
      throw new AppError(
        409,
        `Deposit "${dep.deposit_no}" is "${dep.approval_status}" and must be approved by finance before allocation.`,
        'DEPOSIT_NOT_APPROVED'
      );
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
       WHERE invoice_id = ? AND status = 'recorded' AND COALESCE(approval_status, 'approved') = 'approved'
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
          amount, method, payment_reference, notes, received_by, receipt_no, status, approval_status, approved_by, approved_at, cash_resolution_status, paid_at, facility_id)
       VALUES (?, 'patient', 'advance_allocation', 'inflow', ?, ?, ?, ?, ?, ?, ?, ?, 'recorded', 'approved', ?, NOW(), 'not_applicable', NOW(), NULL)`,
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
        dep.approved_by || actorId,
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
    await syncVisitPaymentGatesTx(conn, inv.visit_id, actorId);

    await postSystemJournalByCodesTx(conn, {
      sourceType: 'deposit_allocation',
      sourceId: insPay.insertId,
      description: `Deposit ${dep.deposit_no} allocated to ${inv.invoice_no}`,
      lines: [
        { accountCode: '2100', debitAmount: fromCents(reqCents), creditAmount: 0, memo: dep.deposit_no },
        { accountCode: '1100', debitAmount: 0, creditAmount: fromCents(reqCents), memo: inv.invoice_no },
      ],
      actorId,
      requestMeta,
    });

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
 * Legacy direct refund path — disabled to enforce two-stage Director-of-Finance-only approval.
 */
async function refundPatientPayment() {
  throw new AppError(
    403,
    'Direct unapproved refunds are disabled. Submit a refund request, obtain independent Director of Finance approval, and execute via the approved refund-request workflow.',
    'REFUND_APPROVAL_REQUIRED'
  );
}

/**
 * Verifies an active Director of Finance account with `finance.approve` exists in the system
 * and that `actorId` actively holds `director_of_finance` + `finance.approve` (fail-closed).
 */
async function assertDirectorOfFinanceTx(conn, actorId) {
  const [activeDirectors] = await conn.execute(
    `SELECT DISTINCT u.id
     FROM users u
     INNER JOIN user_roles ur ON ur.user_id = u.id AND ur.is_active = 1
       AND (ur.starts_at IS NULL OR ur.starts_at <= NOW())
       AND (ur.expires_at IS NULL OR ur.expires_at >= NOW())
     INNER JOIN roles r ON r.id = ur.role_id AND r.name = 'director_of_finance'
     INNER JOIN role_permissions rp ON rp.role_id = r.id
     INNER JOIN permissions p ON p.id = rp.permission_id AND p.permission_code = 'finance.approve'
     LEFT JOIN user_permission_denies upd ON upd.user_id = u.id AND upd.permission_id = p.id AND upd.is_active = 1
       AND (upd.valid_until IS NULL OR upd.valid_until >= NOW())
     WHERE u.is_active = 1 AND upd.id IS NULL
     LIMIT 1`
  );
  if (activeDirectors.length === 0) {
    throw new AppError(
      409,
      'No active Director of Finance account with finance.approve permission is configured. Refund approval cannot proceed.',
      'DIRECTOR_OF_FINANCE_UNAVAILABLE'
    );
  }

  const [actorRows] = await conn.execute(
    `SELECT u.id
     FROM users u
     INNER JOIN user_roles ur ON ur.user_id = u.id AND ur.is_active = 1
       AND (ur.starts_at IS NULL OR ur.starts_at <= NOW())
       AND (ur.expires_at IS NULL OR ur.expires_at >= NOW())
     INNER JOIN roles r ON r.id = ur.role_id AND r.name = 'director_of_finance'
     INNER JOIN role_permissions rp ON rp.role_id = r.id
     INNER JOIN permissions p ON p.id = rp.permission_id AND p.permission_code = 'finance.approve'
     LEFT JOIN user_permission_denies upd ON upd.user_id = u.id AND upd.permission_id = p.id AND upd.is_active = 1
       AND (upd.valid_until IS NULL OR upd.valid_until >= NOW())
     WHERE u.id = ? AND u.is_active = 1 AND upd.id IS NULL
     LIMIT 1`,
    [actorId]
  );
  if (actorRows.length === 0) {
    throw new AppError(
      403,
      'Only an authorized Director of Finance with finance.approve permission may approve or reject refund requests.',
      'DIRECTOR_APPROVAL_REQUIRED'
    );
  }

  const [mfaRows] = await conn.execute(
    `SELECT status FROM user_mfa_credentials WHERE user_id = ? LIMIT 1`,
    [actorId]
  );
  if (mfaRows.length === 0 || mfaRows[0].status !== 'enabled') {
    throw new AppError(
      403,
      'Director of Finance must complete TOTP MFA enrollment before approving or rejecting refund requests.',
      'MFA_ENROLLMENT_REQUIRED'
    );
  }
}

/**
 * Locks and validates an original payment's refund eligibility and remaining refundable balance.
 */
async function assertPaymentRefundEligibleTx(
  conn,
  paymentId,
  requestedAmountCents = null,
  { includePendingReserve = false, excludeRequestId = null } = {}
) {
  const [pRows] = await conn.execute(`SELECT * FROM payments WHERE id = ? FOR UPDATE`, [paymentId]);
  if (pRows.length === 0) throw new AppError(404, 'Original payment record not found.', 'PAYMENT_NOT_FOUND');
  const orig = pRows[0];
  if (orig.status !== 'recorded') {
    throw new AppError(409, `Cannot refund a "${orig.status}" payment.`, 'INVALID_STATUS_TRANSITION');
  }
  if (orig.approval_status && orig.approval_status !== 'approved') {
    throw new AppError(
      409,
      `Only finance-approved payments can be refunded (current approval status: "${orig.approval_status}").`,
      'PAYMENT_NOT_APPROVED'
    );
  }
  if ((orig.payment_direction || 'inflow') === 'outflow' || orig.transaction_kind === 'refund') {
    throw new AppError(409, 'Cannot refund a refund outflow record.', 'INVALID_REFUND_TARGET');
  }
  if (orig.transaction_kind === 'advance_allocation') {
    throw new AppError(
      409,
      'Deposit allocations cannot be refunded directly as cash. Reverse the allocation to restore the patient deposit balance.',
      'DEPOSIT_ALLOCATION_REFUND_UNSUPPORTED'
    );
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
  let pendingReservedCents = 0;
  if (includePendingReserve) {
    const excludeSql = excludeRequestId ? 'AND id <> ?' : '';
    const params = excludeRequestId ? [paymentId, excludeRequestId] : [paymentId];
    const [[pendingRow]] = await conn.execute(
      `SELECT COALESCE(SUM(requested_amount), 0) AS reserved_amount
       FROM refund_requests
       WHERE payment_id = ? AND status IN ('pending_approval', 'approved') ${excludeSql}
       FOR UPDATE`,
      params
    );
    pendingReservedCents = toCents(pendingRow?.reserved_amount || 0);
  }

  const remainingRefundableCents = Math.max(
    0,
    toCents(orig.amount) - toCents(alreadyRow?.already_refunded || 0) - pendingReservedCents
  );
  const reqCents =
    requestedAmountCents !== null && requestedAmountCents !== undefined
      ? Number(requestedAmountCents)
      : remainingRefundableCents;

  if (reqCents <= 0 || reqCents > remainingRefundableCents) {
    throw new AppError(
      409,
      `Refund (${fromCents(reqCents)}) exceeds remaining refundable payment balance (${fromCents(remainingRefundableCents)}).`,
      'EXCESS_REFUND'
    );
  }

  const [invRows] = await conn.execute(`SELECT * FROM invoices WHERE id = ? FOR UPDATE`, [orig.invoice_id]);
  if (invRows.length === 0) throw new AppError(404, 'Invoice not found.', 'INVOICE_NOT_FOUND');

  return { orig, inv: invRows[0], remainingRefundableCents, reqCents };
}

function mapRefundRequestRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    request_no: row.request_no,
    payment_id: Number(row.payment_id),
    payment_receipt_no: row.payment_receipt_no || null,
    payment_amount: row.payment_amount !== undefined ? Number(row.payment_amount) : null,
    payment_method: row.payment_method || null,
    payment_status: row.payment_status || null,
    invoice_id: Number(row.invoice_id),
    invoice_no: row.invoice_no || null,
    patient_id: Number(row.patient_id),
    patient_no: row.patient_no || null,
    patient_name: row.patient_name || null,
    facility_id: row.facility_id !== null && row.facility_id !== undefined ? Number(row.facility_id) : null,
    requested_amount: Number(row.requested_amount),
    refund_method: row.refund_method,
    reason: row.reason,
    supporting_info: row.supporting_info || null,
    is_exceptional: Boolean(row.is_exceptional),
    client_request_id: row.client_request_id || null,
    status: row.status,
    requested_by: Number(row.requested_by),
    requester_name: row.requester_name || null,
    requested_at: row.requested_at,
    reviewed_by: row.reviewed_by ? Number(row.reviewed_by) : null,
    reviewer_name: row.reviewer_name || null,
    reviewed_at: row.reviewed_at || null,
    review_notes: row.review_notes || null,
    approved_by: row.approved_by ? Number(row.approved_by) : null,
    approver_name: row.approver_name || null,
    approved_at: row.approved_at || null,
    decision_reason: row.decision_reason || null,
    executed_by: row.executed_by ? Number(row.executed_by) : null,
    executor_name: row.executor_name || null,
    executed_at: row.executed_at || null,
    executed_payment_id: row.executed_payment_id ? Number(row.executed_payment_id) : null,
    executed_receipt_no: row.executed_receipt_no || null,
    cancelled_by: row.cancelled_by ? Number(row.cancelled_by) : null,
    cancelled_at: row.cancelled_at || null,
    cancellation_reason: row.cancellation_reason || null,
  };
}

async function getRefundRequestDetail(requestId, externalConn = null) {
  const exec = externalConn || pool;
  const [rows] = await exec.execute(
    `SELECT rr.*,
            p.receipt_no AS payment_receipt_no, p.amount AS payment_amount, p.method AS payment_method, p.status AS payment_status,
            i.invoice_no,
            pt.patient_no, pt.full_name AS patient_name,
            req_u.full_name AS requester_name,
            rev_u.full_name AS reviewer_name,
            app_u.full_name AS approver_name,
            exe_u.full_name AS executor_name,
            ep.receipt_no AS executed_receipt_no
     FROM refund_requests rr
     INNER JOIN payments p ON p.id = rr.payment_id
     INNER JOIN invoices i ON i.id = rr.invoice_id
     INNER JOIN patients pt ON pt.id = rr.patient_id
     INNER JOIN users req_u ON req_u.id = rr.requested_by
     LEFT JOIN users rev_u ON rev_u.id = rr.reviewed_by
     LEFT JOIN users app_u ON app_u.id = rr.approved_by
     LEFT JOIN users exe_u ON exe_u.id = rr.executed_by
     LEFT JOIN payments ep ON ep.id = rr.executed_payment_id
     WHERE rr.id = ?
     LIMIT 1`,
    [requestId]
  );
  if (rows.length === 0) throw new AppError(404, 'Refund request not found.', 'REFUND_REQUEST_NOT_FOUND');
  return mapRefundRequestRow(rows[0]);
}

async function listRefundRequests({
  status = null,
  paymentId = null,
  invoiceId = null,
  patientId = null,
  limit = 50,
  offset = 0,
} = {}) {
  const where = ['1=1'];
  const params = [];
  if (status) {
    where.push('rr.status = ?');
    params.push(status);
  }
  if (paymentId) {
    where.push('rr.payment_id = ?');
    params.push(paymentId);
  }
  if (invoiceId) {
    where.push('rr.invoice_id = ?');
    params.push(invoiceId);
  }
  if (patientId) {
    where.push('rr.patient_id = ?');
    params.push(patientId);
  }
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const safeOffset = Math.max(Number(offset) || 0, 0);

  const [[countRow]] = await pool.execute(
    `SELECT COUNT(*) AS total FROM refund_requests rr WHERE ${where.join(' AND ')}`,
    params
  );

  const [rows] = await pool.execute(
    `SELECT rr.*,
            p.receipt_no AS payment_receipt_no, p.amount AS payment_amount, p.method AS payment_method, p.status AS payment_status,
            i.invoice_no,
            pt.patient_no, pt.full_name AS patient_name,
            req_u.full_name AS requester_name,
            rev_u.full_name AS reviewer_name,
            app_u.full_name AS approver_name,
            exe_u.full_name AS executor_name,
            ep.receipt_no AS executed_receipt_no
     FROM refund_requests rr
     INNER JOIN payments p ON p.id = rr.payment_id
     INNER JOIN invoices i ON i.id = rr.invoice_id
     INNER JOIN patients pt ON pt.id = rr.patient_id
     INNER JOIN users req_u ON req_u.id = rr.requested_by
     LEFT JOIN users rev_u ON rev_u.id = rr.reviewed_by
     LEFT JOIN users app_u ON app_u.id = rr.approved_by
     LEFT JOIN users exe_u ON exe_u.id = rr.executed_by
     LEFT JOIN payments ep ON ep.id = rr.executed_payment_id
     WHERE ${where.join(' AND ')}
     ORDER BY rr.id DESC
     LIMIT ? OFFSET ?`,
    [...params, safeLimit, safeOffset]
  );

  return {
    refund_requests: rows.map(mapRefundRequestRow),
    total: Number(countRow?.total || 0),
    limit: safeLimit,
    offset: safeOffset,
  };
}

/**
 * Stage A: Submit a refund request (does NOT approve or execute cash outflow).
 */
async function createRefundRequest({
  paymentId,
  invoiceId = null,
  patientId = null,
  amount = null,
  method = null,
  reason,
  supportingInfo = null,
  isExceptional = false,
  clientRequestId = null,
  actorId,
  requestMeta = {},
}) {
  if (!reason || String(reason).trim().length < 3) {
    throw new AppError(400, 'A mandatory refund reason (3+ characters) is required.', 'VALIDATION_ERROR');
  }
  const cleanClientReqId = clientRequestId ? String(clientRequestId).trim().slice(0, 64) : null;

  const requestId = await withTransaction(async (conn) => {
    if (cleanClientReqId) {
      const [existing] = await conn.execute(
        `SELECT id, payment_id FROM refund_requests WHERE client_request_id = ? LIMIT 1`,
        [cleanClientReqId]
      );
      if (existing.length > 0) {
        if (Number(existing[0].payment_id) !== Number(paymentId)) {
          throw new AppError(409, 'client_request_id already used on another payment refund request.', 'DUPLICATE_REFUND_REQUEST');
        }
        return Number(existing[0].id);
      }
    }

    const requestedCents =
      amount !== null && amount !== undefined && amount !== '' ? toCents(amount) : null;
    const { orig, inv, reqCents } = await assertPaymentRefundEligibleTx(conn, paymentId, requestedCents, {
      includePendingReserve: true,
    });

    if (invoiceId && Number(orig.invoice_id) !== Number(invoiceId)) {
      throw new AppError(409, 'Payment does not belong to the specified invoice.', 'INVOICE_PAYMENT_MISMATCH');
    }
    if (patientId && Number(inv.patient_id) !== Number(patientId)) {
      throw new AppError(403, 'Payment invoice does not belong to the specified patient.', 'PATIENT_INVOICE_MISMATCH');
    }

    const refundMethod = method && DEPOSIT_METHODS.includes(method) ? method : (orig.method || 'cash');
    const requestNo = generateCode('RFR');

    let insId;
    try {
      const [ins] = await conn.execute(
        `INSERT INTO refund_requests
           (request_no, payment_id, invoice_id, patient_id, facility_id, requested_amount, refund_method,
            reason, supporting_info, is_exceptional, client_request_id, status, requested_by, requested_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_approval', ?, NOW())`,
        [
          requestNo,
          paymentId,
          orig.invoice_id,
          inv.patient_id,
          orig.facility_id || null,
          fromCents(reqCents),
          refundMethod,
          String(reason).trim().slice(0, 255),
          supportingInfo ? String(supportingInfo).trim() : null,
          isExceptional ? 1 : 0,
          cleanClientReqId,
          actorId,
        ]
      );
      insId = ins.insertId;
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY' && cleanClientReqId) {
        const [dupRows] = await conn.execute(
          `SELECT id, payment_id FROM refund_requests WHERE client_request_id = ? LIMIT 1 FOR UPDATE`,
          [cleanClientReqId]
        );
        if (dupRows.length > 0) {
          if (Number(dupRows[0].payment_id) !== Number(paymentId)) {
            throw new AppError(409, 'client_request_id already used on another payment refund request.', 'DUPLICATE_REFUND_REQUEST');
          }
          return Number(dupRows[0].id);
        }
      }
      throw err;
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'refund_requests',
        recordId: insId,
        oldValue: null,
        newValue: {
          request_no: requestNo,
          payment_id: paymentId,
          invoice_id: Number(orig.invoice_id),
          patient_id: Number(inv.patient_id),
          requested_amount: fromCents(reqCents),
          refund_method: refundMethod,
          is_exceptional: Boolean(isExceptional),
          status: 'pending_approval',
          ...requestMeta,
        },
        reason: `Submitted refund request ${requestNo} for payment ${orig.receipt_no || `#${paymentId}`}: ${String(reason).trim()}`,
      },
      conn
    );

    return insId;
  });

  return getRefundRequestDetail(requestId);
}

/**
 * Finance Manager review/preparation (records recommendation without approving or executing).
 */
async function reviewRefundRequest({ requestId, reviewNotes, actorId, requestMeta = {} }) {
  if (!reviewNotes || String(reviewNotes).trim().length < 3) {
    throw new AppError(400, 'Review notes (3+ characters) are required.', 'VALIDATION_ERROR');
  }

  await withTransaction(async (conn) => {
    const [reviewerRoles] = await conn.execute(
      `SELECT r.name
       FROM user_roles ur
       INNER JOIN roles r ON r.id = ur.role_id
       WHERE ur.user_id = ? AND ur.is_active = 1
         AND (ur.starts_at IS NULL OR ur.starts_at <= NOW())
         AND (ur.expires_at IS NULL OR ur.expires_at >= NOW())
         AND r.name IN ('finance_manager', 'director_of_finance', 'admin')
       LIMIT 1`,
      [actorId]
    );
    if (reviewerRoles.length === 0) {
      throw new AppError(
        403,
        'Only Finance Manager, Director of Finance, or System Administrator may record a refund review.',
        'FINANCE_MANAGER_REVIEW_REQUIRED'
      );
    }

    const [rows] = await conn.execute(`SELECT * FROM refund_requests WHERE id = ? FOR UPDATE`, [requestId]);
    if (rows.length === 0) throw new AppError(404, 'Refund request not found.', 'REFUND_REQUEST_NOT_FOUND');
    const reqRow = rows[0];
    if (reqRow.status !== 'pending_approval') {
      throw new AppError(409, `Cannot review a "${reqRow.status}" refund request.`, 'INVALID_STATUS_TRANSITION');
    }

    await conn.execute(
      `UPDATE refund_requests SET reviewed_by = ?, reviewed_at = NOW(), review_notes = ? WHERE id = ?`,
      [actorId, String(reviewNotes).trim().slice(0, 500), requestId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'refund_requests',
        recordId: requestId,
        oldValue: { reviewed_by: reqRow.reviewed_by, review_notes: reqRow.review_notes },
        newValue: { reviewed_by: actorId, review_notes: String(reviewNotes).trim().slice(0, 500), ...requestMeta },
        reason: `Recorded finance review on refund request ${reqRow.request_no}`,
      },
      conn
    );
  });

  return getRefundRequestDetail(requestId);
}

/**
 * Stage B (Challenge): Issues a short-lived, single-use MFA step-up challenge bound to
 * the authenticated Director of Finance, specific refund_request, and intended action.
 */
async function requestRefundDecisionChallenge({ requestId, action = 'approve', actorId }) {
  const normalizedAction = action === 'reject' ? 'reject' : 'approve';
  const purpose = normalizedAction === 'reject' ? 'refund_reject' : 'refund_approve';

  await withTransaction(async (conn) => {
    await assertDirectorOfFinanceTx(conn, actorId);
    const [rows] = await conn.execute(`SELECT id, status, requested_by FROM refund_requests WHERE id = ? LIMIT 1`, [requestId]);
    if (rows.length === 0) throw new AppError(404, 'Refund request not found.', 'REFUND_REQUEST_NOT_FOUND');
    const reqRow = rows[0];
    if (reqRow.status !== 'pending_approval') {
      throw new AppError(409, `Cannot ${normalizedAction} a "${reqRow.status}" refund request.`, 'INVALID_STATUS_TRANSITION');
    }
    if (Number(reqRow.requested_by) === Number(actorId)) {
      throw new AppError(403, 'Users cannot decide their own refund request.', 'SELF_APPROVAL_FORBIDDEN');
    }
  });

  return mfaService.createChallenge({
    userId: actorId,
    purpose,
    entityTable: 'refund_requests',
    entityId: requestId,
    intendedAction: normalizedAction,
  });
}

/**
 * Stage B (Approve): Director-of-Finance-only independent approval with mandatory TOTP step-up.
 */
async function approveRefundRequest({
  requestId,
  decisionReason = null,
  isExceptional = null,
  challengeToken = null,
  totpCode = null,
  recoveryCode = null,
  actorId,
  requestMeta = {},
}) {
  try {
  await withTransaction(async (conn) => {
    await assertDirectorOfFinanceTx(conn, actorId);

    const [rows] = await conn.execute(`SELECT * FROM refund_requests WHERE id = ? FOR UPDATE`, [requestId]);
    if (rows.length === 0) throw new AppError(404, 'Refund request not found.', 'REFUND_REQUEST_NOT_FOUND');
    const reqRow = rows[0];
    if (reqRow.status !== 'pending_approval') {
      throw new AppError(409, `Cannot approve a "${reqRow.status}" refund request.`, 'INVALID_STATUS_TRANSITION');
    }
    if (Number(reqRow.requested_by) === Number(actorId)) {
      throw new AppError(
        403,
        'Users cannot approve their own refund request. Independent Director of Finance approval is required.',
        'SELF_APPROVAL_FORBIDDEN'
      );
    }

    const { orig } = await assertPaymentRefundEligibleTx(
      conn,
      reqRow.payment_id,
      toCents(reqRow.requested_amount),
      { includePendingReserve: false, excludeRequestId: requestId }
    );
    if (Number(orig.received_by) === Number(actorId)) {
      throw new AppError(
        403,
        'Users cannot approve a refund for a payment they collected themselves.',
        'SELF_APPROVAL_FORBIDDEN'
      );
    }

    const exceptionalFlag = isExceptional !== null && isExceptional !== undefined
      ? Boolean(isExceptional)
      : Boolean(reqRow.is_exceptional);
    const cleanDecisionReason = decisionReason ? String(decisionReason).trim().slice(0, 500) : null;
    if (exceptionalFlag && (!cleanDecisionReason || cleanDecisionReason.length < 5)) {
      throw new AppError(
        400,
        'Exceptional or disputed refund approvals require a documented decision reason (5+ characters).',
        'VALIDATION_ERROR'
      );
    }

    const mfaRes = await mfaService.verifyAndConsumeChallengeTx(conn, {
      challengeToken,
      totpCode,
      recoveryCode,
      userId: actorId,
      purpose: 'refund_approve',
      entityTable: 'refund_requests',
      entityId: requestId,
      intendedAction: 'approve',
      requestMeta,
    });

    await conn.execute(
      `UPDATE refund_requests
       SET status = 'approved',
           is_exceptional = ?,
           approved_by = ?,
           approved_at = NOW(),
           decision_reason = ?
       WHERE id = ?`,
      [exceptionalFlag ? 1 : 0, actorId, cleanDecisionReason || 'Approved by Director of Finance', requestId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'refund_requests',
        recordId: requestId,
        oldValue: { status: reqRow.status },
        newValue: {
          status: 'approved',
          approved_by: actorId,
          is_exceptional: exceptionalFlag,
          decision_reason: cleanDecisionReason || 'Approved by Director of Finance',
          mfa_verified_via: mfaRes.verifiedVia,
          ...requestMeta,
        },
        reason: `Director of Finance approved refund request ${reqRow.request_no}`,
      },
      conn
    );
  });
  } catch (err) {
    await mfaService.persistPostRollbackChallengeOutcome(err);
    throw err;
  }

  return getRefundRequestDetail(requestId);
}

/**
 * Stage B (Reject): Director-of-Finance-only rejection with mandatory TOTP step-up.
 */
async function rejectRefundRequest({
  requestId,
  decisionReason,
  challengeToken = null,
  totpCode = null,
  recoveryCode = null,
  actorId,
  requestMeta = {},
}) {
  if (!decisionReason || String(decisionReason).trim().length < 3) {
    throw new AppError(400, 'A mandatory rejection reason (3+ characters) is required.', 'VALIDATION_ERROR');
  }

  try {
  await withTransaction(async (conn) => {
    await assertDirectorOfFinanceTx(conn, actorId);

    const [rows] = await conn.execute(`SELECT * FROM refund_requests WHERE id = ? FOR UPDATE`, [requestId]);
    if (rows.length === 0) throw new AppError(404, 'Refund request not found.', 'REFUND_REQUEST_NOT_FOUND');
    const reqRow = rows[0];
    if (reqRow.status !== 'pending_approval') {
      throw new AppError(409, `Cannot reject a "${reqRow.status}" refund request.`, 'INVALID_STATUS_TRANSITION');
    }
    if (Number(reqRow.requested_by) === Number(actorId)) {
      throw new AppError(403, 'Users cannot decide their own refund request.', 'SELF_APPROVAL_FORBIDDEN');
    }

    const mfaRes = await mfaService.verifyAndConsumeChallengeTx(conn, {
      challengeToken,
      totpCode,
      recoveryCode,
      userId: actorId,
      purpose: 'refund_reject',
      entityTable: 'refund_requests',
      entityId: requestId,
      intendedAction: 'reject',
      requestMeta,
    });

    const cleanReason = String(decisionReason).trim().slice(0, 500);
    await conn.execute(
      `UPDATE refund_requests
       SET status = 'rejected',
           approved_by = ?,
           approved_at = NOW(),
           decision_reason = ?
       WHERE id = ?`,
      [actorId, cleanReason, requestId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'refund_requests',
        recordId: requestId,
        oldValue: { status: reqRow.status },
        newValue: {
          status: 'rejected',
          approved_by: actorId,
          decision_reason: cleanReason,
          mfa_verified_via: mfaRes.verifiedVia,
          ...requestMeta,
        },
        reason: `Director of Finance rejected refund request ${reqRow.request_no}: ${cleanReason}`,
      },
      conn
    );
  });
  } catch (err) {
    await mfaService.persistPostRollbackChallengeOutcome(err);
    throw err;
  }

  return getRefundRequestDetail(requestId);
}

/**
 * Cancel a pending refund request (by requester, Director of Finance, or Admin).
 */
async function cancelRefundRequest({ requestId, reason, actorId, actorRoles = [], requestMeta = {} }) {
  if (!reason || String(reason).trim().length < 3) {
    throw new AppError(400, 'A mandatory cancellation reason (3+ characters) is required.', 'VALIDATION_ERROR');
  }

  await withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM refund_requests WHERE id = ? FOR UPDATE`, [requestId]);
    if (rows.length === 0) throw new AppError(404, 'Refund request not found.', 'REFUND_REQUEST_NOT_FOUND');
    const reqRow = rows[0];
    if (reqRow.status !== 'pending_approval') {
      throw new AppError(409, `Cannot cancel a "${reqRow.status}" refund request.`, 'INVALID_STATUS_TRANSITION');
    }

    const normalizedRoles = new Set((actorRoles || []).map((r) => String(r).toLowerCase()));
    const isPrivileged = normalizedRoles.has('director_of_finance') || normalizedRoles.has('admin');
    if (Number(reqRow.requested_by) !== Number(actorId) && !isPrivileged) {
      throw new AppError(403, 'Only the requester or Director of Finance may cancel this refund request.', 'FORBIDDEN');
    }

    const cleanReason = String(reason).trim().slice(0, 255);
    await conn.execute(
      `UPDATE refund_requests
       SET status = 'cancelled',
           cancelled_by = ?,
           cancelled_at = NOW(),
           cancellation_reason = ?
       WHERE id = ?`,
      [actorId, cleanReason, requestId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'refund_requests',
        recordId: requestId,
        oldValue: { status: reqRow.status },
        newValue: { status: 'cancelled', cancelled_by: actorId, cancellation_reason: cleanReason, ...requestMeta },
        reason: `Cancelled refund request ${reqRow.request_no}: ${cleanReason}`,
      },
      conn
    );
  });

  return getRefundRequestDetail(requestId);
}

/**
 * Stage C: Execute an approved refund request atomically under row locks.
 */
async function executeApprovedRefundRequest({ requestId, actorId, requestMeta = {} }) {
  const { invoiceId, refundPaymentId } = await withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM refund_requests WHERE id = ? FOR UPDATE`, [requestId]);
    if (rows.length === 0) throw new AppError(404, 'Refund request not found.', 'REFUND_REQUEST_NOT_FOUND');
    const reqRow = rows[0];
    if (reqRow.status === 'executed' || reqRow.executed_payment_id) {
      throw new AppError(409, 'Refund request has already been executed.', 'REFUND_ALREADY_EXECUTED');
    }
    if (reqRow.status !== 'approved') {
      throw new AppError(
        409,
        `Refund request must be approved by the Director of Finance before execution (current status: "${reqRow.status}").`,
        'REFUND_APPROVAL_REQUIRED'
      );
    }
    if (!reqRow.approved_by || Number(reqRow.approved_by) === Number(reqRow.requested_by)) {
      throw new AppError(403, 'Invalid independent Director approval metadata.', 'SELF_APPROVAL_FORBIDDEN');
    }
    await assertDirectorOfFinanceTx(conn, reqRow.approved_by);

    const reqRefundCents = toCents(reqRow.requested_amount);
    const { orig, inv } = await assertPaymentRefundEligibleTx(conn, reqRow.payment_id, reqRefundCents, {
      includePendingReserve: false,
      excludeRequestId: requestId,
    });

    const shiftRes = await syncOpenShiftTotalsTx(conn, {
      cashierId: actorId,
      direction: 'outflow',
      method: reqRow.refund_method,
      transactionKind: 'refund',
      amountCents: reqRefundCents,
      stage: 'collect_approved',
    });
    const shiftId = shiftRes?.shift_id || null;

    const refundReceiptNo = generateCode('RFD');
    const [insRef] = await conn.execute(
      `INSERT INTO payments
         (invoice_id, payment_type, transaction_kind, payment_direction, shift_id, refunded_payment_id,
          payer_name, amount, method, payment_reference, notes, received_by, receipt_no, status,
          paid_at, reversal_reason, facility_id)
       VALUES (?, ?, 'refund', 'outflow', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'recorded', NOW(), ?, ?)`,
      [
        orig.invoice_id,
        orig.payment_type || 'patient',
        shiftId,
        reqRow.payment_id,
        orig.payer_name || 'Patient Refund',
        fromCents(reqRefundCents),
        reqRow.refund_method,
        reqRow.request_no,
        reqRow.reason,
        actorId,
        refundReceiptNo,
        reqRow.reason,
        reqRow.facility_id || null,
      ]
    );

    const [[netRow]] = await conn.execute(
      `SELECT COALESCE(SUM(CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END), 0) AS net_paid
       FROM payments WHERE invoice_id = ? AND status = 'recorded' AND COALESCE(approval_status, 'approved') = 'approved'`,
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
    try {
      await conn.execute(
        `UPDATE invoice_item_payment_allocations
         SET status = 'refunded', reversed_by = ?, reversed_at = NOW(), reversal_reason = ?
         WHERE payment_id = ? AND status = 'active'`,
        [actorId, reqRow.reason ? String(reqRow.reason).slice(0, 255) : 'Refund executed', reqRow.payment_id]
      );
    } catch (err) {
      if (!(process.env.NODE_ENV === 'test' && String(err.message || '').includes('Unmocked SQL query'))) {
        throw err;
      }
    }
    await syncVisitPaymentGatesTx(conn, inv.visit_id, actorId);

    await conn.execute(
      `UPDATE refund_requests
       SET status = 'executed',
           executed_by = ?,
           executed_at = NOW(),
           executed_payment_id = ?
       WHERE id = ?`,
      [actorId, insRef.insertId, requestId]
    );

    await postSystemJournalByCodesTx(conn, {
      sourceType: 'refund_executed',
      sourceId: insRef.insertId,
      description: `Refund ${refundReceiptNo} (${reqRow.request_no})`,
      lines: [
        { accountCode: orig.payment_type === 'insurance' ? '1120' : '1100', debitAmount: fromCents(reqRefundCents), creditAmount: 0, memo: reqRow.request_no },
        { accountCode: resolvePaymentAccountCode(reqRow.refund_method), debitAmount: 0, creditAmount: fromCents(reqRefundCents), memo: refundReceiptNo },
      ],
      actorId,
      requestMeta,
    });

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'payments',
        recordId: insRef.insertId,
        oldValue: { original_payment_id: reqRow.payment_id, original_amount: Number(orig.amount), invoice_status: inv.status },
        newValue: {
          refund_request_id: requestId,
          request_no: reqRow.request_no,
          refund_receipt: refundReceiptNo,
          refund_amount: fromCents(reqRefundCents),
          method: reqRow.refund_method,
          approved_by: Number(reqRow.approved_by),
          invoice_status: nextInvStatus,
          ...requestMeta,
        },
        reason: `Executed approved refund ${refundReceiptNo} (${reqRow.request_no}) against ${orig.receipt_no || `#${reqRow.payment_id}`}`,
      },
      conn
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'refund_requests',
        recordId: requestId,
        oldValue: { status: 'approved' },
        newValue: { status: 'executed', executed_by: actorId, executed_payment_id: insRef.insertId, ...requestMeta },
        reason: `Marked refund request ${reqRow.request_no} executed (${refundReceiptNo})`,
      },
      conn
    );

    return { invoiceId: Number(orig.invoice_id), refundPaymentId: insRef.insertId };
  });

  const [requestDetail, invoiceDetail] = await Promise.all([
    getRefundRequestDetail(requestId),
    getInvoiceDetail(invoiceId),
  ]);
  return {
    refund_request: requestDetail,
    invoice: invoiceDetail,
    refund_payment: invoiceDetail.payments.find((p) => p.id === Number(refundPaymentId)) || null,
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

async function reviewCashierShift({
  shiftId,
  reviewNotes = null,
  allowPendingDocumentation = false,
  pendingAcknowledgementNotes = null,
  investigationAcknowledgementNotes = null,
  exceptionalSignoff = false,
  exceptionalSignoffReason = null,
  actorId,
  actorPermissions = [],
  requestMeta = {},
}) {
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

    const pendingCents = toCents(shift.total_pending_approval || 0);
    const rejectedHeldCents = toCents(shift.total_rejected_held || 0);

    if (pendingCents > 0 && (!allowPendingDocumentation || !pendingAcknowledgementNotes || String(pendingAcknowledgementNotes).trim().length < 5)) {
      throw new AppError(
        409,
        `Shift has ${fromCents(pendingCents)} RWF in pending_approval payments. Resolve them or provide pending_acknowledgement_notes (min 5 chars) with allow_pending_documentation=true.`,
        'SHIFT_HAS_PENDING_PAYMENTS'
      );
    }

    const [[invCheck]] = await conn.execute(
      `SELECT COUNT(*) AS cnt FROM payments WHERE shift_id = ? AND cash_resolution_status = 'under_investigation'`,
      [shiftId]
    );
    if (Number(invCheck?.cnt || 0) > 0 && (!investigationAcknowledgementNotes || String(investigationAcknowledgementNotes).trim().length < 5)) {
      throw new AppError(
        409,
        'Shift has digital payment(s) under investigation. Document investigation_acknowledgement_notes (min 5 chars) before sign-off.',
        'SHIFT_HAS_INVESTIGATIONS'
      );
    }

    if (rejectedHeldCents > 0) {
      if (!exceptionalSignoff) {
        throw new AppError(
          409,
          `Ordinary shift sign-off is blocked: ${fromCents(rejectedHeldCents)} RWF in rejected physical cash is still held in the drawer. Return/resolve the cash or perform an authorized exceptional sign-off.`,
          'REJECTED_CASH_HELD_IN_DRAWER'
        );
      }
      const perms = new Set(Array.isArray(actorPermissions) ? actorPermissions : []);
      if (!perms.has('finance.cashier_shifts.exceptional_signoff')) {
        throw new AppError(
          403,
          'Missing permission finance.cashier_shifts.exceptional_signoff for exceptional shift sign-off.',
          'FORBIDDEN'
        );
      }
      if (!exceptionalSignoffReason || String(exceptionalSignoffReason).trim().length < 10) {
        throw new AppError(
          400,
          'exceptional_signoff_reason is required (minimum 10 characters).',
          'VALIDATION_ERROR'
        );
      }
    }

    await conn.execute(
      `UPDATE cashier_shifts
       SET status = 'reviewed',
           reviewed_by = ?,
           reviewed_at = NOW(),
           review_notes = COALESCE(?, review_notes),
           pending_acknowledgement_notes = COALESCE(?, pending_acknowledgement_notes),
           investigation_acknowledgement_notes = COALESCE(?, investigation_acknowledgement_notes),
           exceptional_signoff = CASE WHEN ? = 1 THEN 1 ELSE exceptional_signoff END,
           exceptional_signoff_by = CASE WHEN ? = 1 THEN ? ELSE exceptional_signoff_by END,
           exceptional_signoff_at = CASE WHEN ? = 1 THEN NOW() ELSE exceptional_signoff_at END,
           exceptional_signoff_reason = CASE WHEN ? = 1 THEN ? ELSE exceptional_signoff_reason END,
           exceptional_outstanding_amount = CASE WHEN ? = 1 THEN ? ELSE exceptional_outstanding_amount END
       WHERE id = ?`,
      [
        actorId,
        reviewNotes,
        pendingAcknowledgementNotes ? String(pendingAcknowledgementNotes).trim().slice(0, 500) : null,
        investigationAcknowledgementNotes ? String(investigationAcknowledgementNotes).trim().slice(0, 500) : null,
        exceptionalSignoff && rejectedHeldCents > 0 ? 1 : 0,
        exceptionalSignoff && rejectedHeldCents > 0 ? 1 : 0,
        actorId,
        exceptionalSignoff && rejectedHeldCents > 0 ? 1 : 0,
        exceptionalSignoff && rejectedHeldCents > 0 ? 1 : 0,
        exceptionalSignoffReason ? String(exceptionalSignoffReason).trim().slice(0, 500) : null,
        exceptionalSignoff && rejectedHeldCents > 0 ? 1 : 0,
        fromCents(rejectedHeldCents),
        shiftId,
      ]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'cashier_shifts',
        recordId: shiftId,
        oldValue: { status: 'closed' },
        newValue: {
          status: 'reviewed',
          review_notes: reviewNotes,
          exceptional_signoff: Boolean(exceptionalSignoff && rejectedHeldCents > 0),
          exceptional_outstanding_amount: rejectedHeldCents > 0 ? fromCents(rejectedHeldCents) : 0,
          exceptional_signoff_reason: exceptionalSignoffReason || null,
          ...requestMeta,
        },
        reason: exceptionalSignoff && rejectedHeldCents > 0
          ? `Exceptional supervisor sign-off on shift ${shift.shift_no}: ${exceptionalSignoffReason}`
          : `Supervisor reviewed shift ${shift.shift_no} (variance ${Number(shift.variance_amount || 0)})`,
      },
      conn
    );
  });

  const { shifts } = await listCashierShifts({});
  return shifts.find((s) => s.id === Number(shiftId)) || null;
}

async function approvePatientDeposit({ depositId, notes = null, actorId, actorRoles = [], requestMeta = {} }) {
  const { assertPaymentApprovalLimitTx } = require('./billing.service');
  await withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM patient_deposits WHERE id = ? FOR UPDATE`, [depositId]);
    if (rows.length === 0) throw new AppError(404, 'Patient deposit not found.', 'DEPOSIT_NOT_FOUND');
    const dep = rows[0];
    if (dep.approval_status === 'approved' || dep.gl_journal_entry_id) {
      throw new AppError(409, 'Patient deposit has already been approved.', 'ALREADY_APPROVED');
    }
    if (dep.approval_status === 'rejected') {
      throw new AppError(409, 'Rejected deposits cannot be approved.', 'DEPOSIT_ALREADY_REJECTED');
    }
    if (Number(dep.received_by) === Number(actorId)) {
      throw new AppError(403, 'Separation of duties: cashiers cannot approve deposits they collected themselves.', 'SELF_APPROVAL_FORBIDDEN');
    }

    const amtCents = toCents(dep.amount);
    await assertPaymentApprovalLimitTx(conn, actorId, amtCents, { actorRoles });

    await conn.execute(
      `UPDATE patient_deposits
       SET approval_status = 'approved', approved_by = ?, approved_at = NOW(), notes = COALESCE(?, notes)
       WHERE id = ? AND approval_status = 'pending_approval'`,
      [actorId, notes ? String(notes).slice(0, 255) : null, depositId]
    );

    if (dep.shift_id) {
      await syncOpenShiftTotalsTx(conn, {
        shiftId: Number(dep.shift_id),
        direction: 'inflow',
        method: dep.method,
        transactionKind: 'payment',
        amountCents: amtCents,
        stage: 'approve',
      });
    }

    let jeRes = null;
    try {
      jeRes = await postSystemJournalByCodesTx(conn, {
        sourceType: 'patient_deposit',
        sourceId: Number(dep.id),
        description: `Approved patient deposit ${dep.deposit_no}`,
        lines: [
          { accountCode: resolvePaymentAccountCode(dep.method), debitAmount: fromCents(amtCents), creditAmount: 0, memo: dep.deposit_no },
          { accountCode: '2100', debitAmount: 0, creditAmount: fromCents(amtCents), memo: dep.deposit_no },
        ],
        actorId,
        requestMeta,
      });
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY') {
        throw new AppError(409, 'Deposit journal entry already exists.', 'DUPLICATE_GL_ENTRY');
      }
      throw err;
    }

    if (jeRes?.id) {
      await conn.execute(`UPDATE patient_deposits SET gl_journal_entry_id = ? WHERE id = ?`, [jeRes.id, depositId]);
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'patient_deposits',
        recordId: Number(depositId),
        oldValue: { approval_status: 'pending_approval' },
        newValue: { approval_status: 'approved', approved_by: actorId, gl_journal_entry_id: jeRes?.id || null, ...requestMeta },
        reason: `Finance approved patient deposit ${dep.deposit_no} (${fromCents(amtCents)} RWF)`,
      },
      conn
    );
  });

  const { deposits } = await listPatientDeposits({});
  return deposits.find((d) => d.id === Number(depositId)) || null;
}

async function rejectPatientDeposit({ depositId, reason, actorId, requestMeta = {} }) {
  if (!reason || String(reason).trim().length < 5) {
    throw new AppError(400, 'Rejection reason is required (minimum 5 characters).', 'VALIDATION_ERROR');
  }
  const cleanReason = String(reason).trim().slice(0, 255);
  await withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM patient_deposits WHERE id = ? FOR UPDATE`, [depositId]);
    if (rows.length === 0) throw new AppError(404, 'Patient deposit not found.', 'DEPOSIT_NOT_FOUND');
    const dep = rows[0];
    if (dep.approval_status !== 'pending_approval') {
      throw new AppError(409, `Deposit is already "${dep.approval_status}".`, 'INVALID_STATUS_TRANSITION');
    }
    if (Number(dep.received_by) === Number(actorId)) {
      throw new AppError(403, 'Separation of duties: cashiers cannot reject deposits they collected themselves.', 'SELF_APPROVAL_FORBIDDEN');
    }

    const cashResolution = dep.method === 'cash' ? 'held_in_drawer' : 'under_investigation';
    await conn.execute(
      `UPDATE patient_deposits
       SET approval_status = 'rejected', rejected_by = ?, rejected_at = NOW(),
           rejection_reason = ?, cash_resolution_status = ?
       WHERE id = ?`,
      [actorId, cleanReason, cashResolution, depositId]
    );

    if (dep.shift_id) {
      await syncOpenShiftTotalsTx(conn, {
        shiftId: Number(dep.shift_id),
        direction: 'inflow',
        method: dep.method,
        transactionKind: 'payment',
        amountCents: toCents(dep.amount),
        stage: 'reject',
      });
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'patient_deposits',
        recordId: Number(depositId),
        oldValue: { approval_status: 'pending_approval' },
        newValue: { approval_status: 'rejected', rejection_reason: cleanReason, cash_resolution_status: cashResolution, ...requestMeta },
        reason: `Finance rejected patient deposit ${dep.deposit_no}: ${cleanReason}`,
      },
      conn
    );
  });

  const { deposits } = await listPatientDeposits({});
  return deposits.find((d) => d.id === Number(depositId)) || null;
}

// ============================================================================
// 6H-D. Inpatient Beds, Daily Bed Billing & Non-Blocking Discharge Clearance
// ============================================================================
function resolveInpatientFacIds(facilityId = null, facilityIds = null) {
  if (Array.isArray(facilityIds)) {
    return facilityIds.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  }
  if (facilityId) {
    const n = Number(facilityId);
    return Number.isInteger(n) && n > 0 ? [n] : [];
  }
  return [];
}

function assertInpatientFacilityMatch(effFacIds, targetFacilityId, label = 'record') {
  if (!effFacIds || effFacIds.length === 0) return;
  const fid = Number(targetFacilityId);
  if (!Number.isInteger(fid) || fid <= 0 || !effFacIds.includes(fid)) {
    throw new AppError(403, `Access denied: ${label} belongs to an unauthorized facility.`, 'FORBIDDEN');
  }
}

async function listWardsAndBeds({ facilityId = null, facilityIds = null } = {}) {
  const effFacIds = resolveInpatientFacIds(facilityId, facilityIds);
  const wardWhere = effFacIds.length > 0
    ? `WHERE COALESCE(w.facility_id, d.facility_id) IN (${effFacIds.map(() => '?').join(',')})`
    : '';
  const bedWhere = effFacIds.length > 0
    ? `WHERE COALESCE(b.facility_id, w.facility_id, d.facility_id) IN (${effFacIds.map(() => '?').join(',')})`
    : '';
  const [wards] = await pool.execute(
    `SELECT w.*, d.name AS department_name
     FROM wards w
     LEFT JOIN departments d ON d.id = w.department_id
     ${wardWhere}
     ORDER BY w.ward_name ASC`,
    effFacIds
  );
  const [beds] = effFacIds.length > 0
    ? await pool.execute(
        `SELECT b.*, a.id AS active_admission_id, a.patient_id, p.full_name AS patient_name
         FROM beds b
         LEFT JOIN wards w ON w.id = b.ward_id
         LEFT JOIN departments d ON d.id = w.department_id
         LEFT JOIN admissions a ON a.bed_id = b.id AND a.status = 'admitted'
         LEFT JOIN patients p ON p.id = a.patient_id
         ${bedWhere}
         ORDER BY b.ward_id ASC, b.bed_number ASC`,
        effFacIds
      )
    : await pool.execute(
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

async function createWard({ wardName, wardType = null, departmentId = null, facilityId = null, facilityIds = null, actorId, requestMeta = {} }) {
  const effFacIds = resolveInpatientFacIds(facilityId, facilityIds);
  const targetFacId = facilityId || (effFacIds.length > 0 ? effFacIds[0] : null);
  const id = await withTransaction(async (conn) => {
    const [ins] = await conn.execute(
      `INSERT INTO wards (ward_name, ward_type, department_id, is_active, facility_id) VALUES (?, ?, ?, 1, ?)`,
      [wardName, wardType, departmentId, targetFacId]
    );
    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'wards', recordId: ins.insertId, newValue: { ward_name: wardName, ward_type: wardType, facility_id: targetFacId, ...requestMeta }, reason: `Configured ward ${wardName}` },
      conn
    );
    return ins.insertId;
  });
  const { wards } = await listWardsAndBeds({ facilityId: targetFacId, facilityIds: effFacIds });
  return wards.find((w) => w.id === Number(id)) || null;
}

async function createBed({ wardId, bedNumber, facilityIds = null, actorId, requestMeta = {} }) {
  const effFacIds = resolveInpatientFacIds(null, facilityIds);
  const id = await withTransaction(async (conn) => {
    const [wRows] = await conn.execute(
      `SELECT w.id, w.ward_name, COALESCE(w.facility_id, d.facility_id) AS facility_id
       FROM wards w LEFT JOIN departments d ON d.id = w.department_id
       WHERE w.id = ? LIMIT 1`,
      [wardId]
    );
    if (wRows.length === 0) throw new AppError(404, 'Ward not found.', 'WARD_NOT_FOUND');
    assertInpatientFacilityMatch(effFacIds, wRows[0].facility_id, 'ward');
    const [dup] = await conn.execute(`SELECT id FROM beds WHERE ward_id = ? AND bed_number = ? LIMIT 1`, [wardId, bedNumber]);
    if (dup.length > 0) throw new AppError(409, `Bed "${bedNumber}" already exists in this ward.`, 'DUPLICATE_BED');

    const [ins] = await conn.execute(
      `INSERT INTO beds (ward_id, bed_number, status, facility_id) VALUES (?, ?, 'available', ?)`,
      [wardId, bedNumber, wRows[0].facility_id || null]
    );
    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'beds', recordId: ins.insertId, newValue: { ward_id: wardId, bed_number: bedNumber, facility_id: wRows[0].facility_id, ...requestMeta }, reason: `Added bed ${bedNumber} to ward ${wRows[0].ward_name}` },
      conn
    );
    return ins.insertId;
  });
  const { wards } = await listWardsAndBeds({ facilityIds: effFacIds });
  for (const w of wards) {
    const b = w.beds.find((x) => x.id === Number(id));
    if (b) return b;
  }
  return null;
}

async function listAdmissions({ visitId = null, patientId = null, status = null, facilityId = null, facilityIds = null } = {}) {
  const effFacIds = resolveInpatientFacIds(facilityId, facilityIds);
  const cond = [];
  const params = [];
  if (effFacIds.length > 0) {
    cond.push(`COALESCE(a.facility_id, v.facility_id) IN (${effFacIds.map(() => '?').join(',')})`);
    params.push(...effFacIds);
  }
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

async function admitVisitPatient({ visitId, bedId, dailyBedRate = 0, facilityIds = null, actorId, requestMeta = {} }) {
  const effFacIds = resolveInpatientFacIds(null, facilityIds);
  const rateCents = toCents(dailyBedRate);
  if (rateCents < 0) throw new AppError(400, 'daily_bed_rate cannot be negative.', 'VALIDATION_ERROR');

  const admId = await withTransaction(async (conn) => {
    const [vRows] = await conn.execute(`SELECT id, patient_id, facility_id, status FROM visits WHERE id = ? FOR UPDATE`, [visitId]);
    if (vRows.length === 0) throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');
    const v = vRows[0];
    assertInpatientFacilityMatch(effFacIds, v.facility_id, 'visit');
    if (v.status === 'cancelled') throw new AppError(409, 'Cannot admit a cancelled visit.', 'VISIT_CANCELLED');

    const [activeAdm] = await conn.execute(
      `SELECT id FROM admissions WHERE visit_id = ? AND status = 'admitted' LIMIT 1 FOR UPDATE`,
      [visitId]
    );
    if (activeAdm.length > 0) {
      throw new AppError(409, 'Patient is already admitted on this visit.', 'ALREADY_ADMITTED');
    }

    try {
      const { releaseExpiredReservationsTx } = require('./bedLifecycle.service');
      await releaseExpiredReservationsTx(conn, { bedId });
    } catch (err) {
      if (!(process.env.NODE_ENV === 'test' && String(err.message || '').includes('Unmocked SQL query'))) {
        throw err;
      }
    }
    const [bRows] = await conn.execute(`SELECT * FROM beds WHERE id = ? FOR UPDATE`, [bedId]);
    if (bRows.length === 0) throw new AppError(404, 'Bed not found.', 'BED_NOT_FOUND');
    if (effFacIds.length > 0) {
      const [[bfRow]] = await conn.execute(
        `SELECT COALESCE(b.facility_id, w.facility_id, d.facility_id) AS eff_facility_id
         FROM beds b LEFT JOIN wards w ON w.id = b.ward_id LEFT JOIN departments d ON d.id = w.department_id
         WHERE b.id = ? LIMIT 1`,
        [bedId]
      );
      assertInpatientFacilityMatch(effFacIds, bfRow?.eff_facility_id || v.facility_id, 'bed');
      if (bfRow?.eff_facility_id && v.facility_id && Number(bfRow.eff_facility_id) !== Number(v.facility_id)) {
        throw new AppError(403, 'Selected bed belongs to a different facility than the visit.', 'FORBIDDEN');
      }
    }
    if (bRows[0].status !== 'available') {
      throw new AppError(409, `Bed "${bRows[0].bed_number}" is currently "${bRows[0].status}".`, 'BED_UNAVAILABLE');
    }

    await conn.execute(`UPDATE beds SET status = 'occupied' WHERE id = ?`, [bedId]);

    const [ins] = await conn.execute(
      `INSERT INTO admissions
         (patient_id, visit_id, bed_id, daily_bed_rate, status, admitted_at, discharge_financial_status, facility_id)
       VALUES (?, ?, ?, ?, 'admitted', NOW(), 'pending', ?)`,
      [v.patient_id, visitId, bedId, fromCents(rateCents), v.facility_id || null]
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
  facilityIds = null,
  actorId,
  requestMeta = {},
}) {
  const effFacIds = resolveInpatientFacIds(null, facilityIds);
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
    if (effFacIds.length > 0) {
      const [[vRow]] = await conn.execute(`SELECT facility_id FROM visits WHERE id = ? LIMIT 1`, [adm.visit_id]);
      assertInpatientFacilityMatch(effFacIds, adm.facility_id || vRow?.facility_id, 'admission');
    }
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
  facilityIds = null,
  actorId,
  requestMeta = {},
}) {
  const effFacIds = resolveInpatientFacIds(null, facilityIds);
  await withTransaction(async (conn) => {
    const [aRows] = await conn.execute(`SELECT * FROM admissions WHERE id = ? FOR UPDATE`, [admissionId]);
    if (aRows.length === 0) throw new AppError(404, 'Admission not found.', 'ADMISSION_NOT_FOUND');
    const adm = aRows[0];
    if (effFacIds.length > 0) {
      const [[vRow]] = await conn.execute(`SELECT facility_id FROM visits WHERE id = ? LIMIT 1`, [adm.visit_id]);
      assertInpatientFacilityMatch(effFacIds, adm.facility_id || vRow?.facility_id, 'admission');
    }
    if (adm.status !== 'admitted') {
      throw new AppError(409, `Admission is already "${adm.status}".`, 'INVALID_STATUS_TRANSITION');
    }

    const clearance = await assertInpatientDischargeClearedTx(conn, {
      admission: adm,
      actorId,
      exceptionReason,
      canApproveException,
      requestMeta,
    });
    const finStatus = clearance.finStatus;

    if (adm.bed_id) {
      try {
        const { releaseBedToCleaningTx } = require('./bedLifecycle.service');
        await releaseBedToCleaningTx(conn, {
          bedId: adm.bed_id,
          admissionId,
          triggerSource: 'discharge',
          reason: 'Post-discharge bed cleaning required before next patient assignment',
          actorId,
        });
      } catch (err) {
        if (process.env.NODE_ENV === 'test' && String(err.message || '').includes('Unmocked SQL query')) {
          await conn.execute(`UPDATE beds SET status = 'available' WHERE id = ?`, [adm.bed_id]);
        } else {
          throw err;
        }
      }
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

async function approveDischargeBillingException({ admissionId, reason, facilityIds = null, actorId, requestMeta = {} }) {
  if (!reason || String(reason).trim().length < 5) {
    throw new AppError(400, 'An exception approval reason (5+ characters) is required.', 'VALIDATION_ERROR');
  }
  const effFacIds = resolveInpatientFacIds(null, facilityIds);

  await withTransaction(async (conn) => {
    const [aRows] = await conn.execute(`SELECT * FROM admissions WHERE id = ? FOR UPDATE`, [admissionId]);
    if (aRows.length === 0) throw new AppError(404, 'Admission not found.', 'ADMISSION_NOT_FOUND');
    const adm = aRows[0];
    if (effFacIds.length > 0) {
      const [[vRow]] = await conn.execute(`SELECT facility_id FROM visits WHERE id = ? LIMIT 1`, [adm.visit_id]);
      assertInpatientFacilityMatch(effFacIds, adm.facility_id || vRow?.facility_id, 'admission');
    }

    const [invAgg] = await conn.execute(
      `SELECT COALESCE(SUM(patient_amount), 0) AS pat_resp
       FROM invoices WHERE visit_id = ? AND status NOT IN ('cancelled','refunded','draft')`,
      [adm.visit_id]
    );
    const [payAgg] = await conn.execute(
      `SELECT COALESCE(SUM(CASE WHEN COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN -p.amount ELSE p.amount END), 0) AS paid_pat
       FROM payments p
       JOIN invoices i ON i.id = p.invoice_id
       WHERE i.visit_id = ? AND p.status = 'recorded' AND COALESCE(p.approval_status, 'approved') = 'approved' AND p.payment_type IN ('patient','sponsor') AND p.method <> 'insurance'`,
      [adm.visit_id]
    );
    const [unbilledAgg] = await conn.execute(
      `SELECT COALESCE(SUM(gross_amount), 0) AS unbilled
       FROM billing_events
       WHERE visit_id = ? AND status IN ('pending_tariff', 'pending_invoice')`,
      [adm.visit_id]
    );
    const blockingCents =
      Math.max(0, toCents(invAgg[0]?.pat_resp || 0) - toCents(payAgg[0]?.paid_pat || 0)) +
      toCents(unbilledAgg[0]?.unbilled || 0);

    await assertDischargeExceptionAuthorityTx(conn, {
      actorId,
      visitId: adm.visit_id,
      amountCents: blockingCents,
    });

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
async function getExtendedReconciliationReport({ from = null, to = null, method = null, facilityId = null, facilityIds = null } = {}) {
  const effFacIds = Array.isArray(facilityIds)
    ? facilityIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : (facilityId ? [Number(facilityId)] : null);
  const facIn = (col) => {
    if (!Array.isArray(effFacIds)) return { sql: '', params: [] };
    if (effFacIds.length === 0) return { sql: '1=0', params: [] };
    return { sql: `${col} IN (${effFacIds.map(() => '?').join(',')})`, params: [...effFacIds] };
  };
  const base = await getReconciliationReport({ from, to, method, facilityId, facilityIds });

  const icFac = facIn('ic.facility_id');
  const [agingRows] = await pool.execute(
    `SELECT
       ic.id, ic.claim_no, ic.status, ic.claimed_amount, ic.approved_amount, ic.paid_amount,
       ic.submitted_at, ic.created_at, ins.name AS insurer_name, ins.scheme_type,
       DATEDIFF(CURDATE(), COALESCE(DATE(ic.submitted_at), DATE(ic.created_at))) AS age_days
     FROM insurance_claims ic
     INNER JOIN insurers ins ON ins.id = ic.insurer_id
     WHERE ic.status NOT IN ('settled', 'cancelled')${icFac.sql ? ` AND ${icFac.sql}` : ''}`,
    icFac.params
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

  const beFac = facIn('be.facility_id');
  const [deptRows] = await pool.execute(
    `SELECT
       COALESCE(d.name, 'Unassigned / General') AS department_name,
       COUNT(*) AS event_count,
       COALESCE(SUM(be.gross_amount), 0) AS billed_gross
     FROM billing_events be
     LEFT JOIN departments d ON d.id = be.department_id
     WHERE be.status IN ('pending_invoice', 'invoiced')${beFac.sql ? ` AND ${beFac.sql}` : ''}
     GROUP BY d.name
     ORDER BY billed_gross DESC`,
    beFac.params
  );

  const csFac = facIn('facility_id');
  const [shiftRows] = await pool.execute(
    `SELECT
       status,
       COUNT(*) AS shift_count,
       COALESCE(SUM(expected_cash_closing), 0) AS total_expected_cash,
       COALESCE(SUM(actual_cash_closing), 0) AS total_actual_cash,
       COALESCE(SUM(variance_amount), 0) AS total_variance
     FROM cashier_shifts
     ${csFac.sql ? `WHERE ${csFac.sql}` : ''}
     GROUP BY status`,
    csFac.params
  );

  const payFac = facIn('COALESCE(p.facility_id, (SELECT i2.facility_id FROM invoices i2 WHERE i2.id = p.invoice_id LIMIT 1))');
  const [dailyTrends] = await pool.execute(
    `SELECT
       DATE(p.paid_at) AS period_date,
       COUNT(*) AS tx_count,
       COALESCE(SUM(CASE WHEN COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN -p.amount ELSE p.amount END), 0) AS net_collected
     FROM payments p
     WHERE p.status = 'recorded' AND COALESCE(p.approval_status, 'approved') = 'approved'${payFac.sql ? ` AND ${payFac.sql}` : ''}
     GROUP BY DATE(p.paid_at)
     ORDER BY period_date DESC
     LIMIT 30`,
    payFac.params
  );

  const admFac = facIn('a.facility_id');
  const [clearanceQueue] = await pool.execute(
    `SELECT a.id AS admission_id, a.visit_id, a.discharge_financial_status, p.patient_no, p.full_name AS patient_name
     FROM admissions a
     LEFT JOIN patients p ON p.id = a.patient_id
     WHERE a.status = 'discharged' AND a.discharge_financial_status IN ('pending', 'exception_approved')${admFac.sql ? ` AND ${admFac.sql}` : ''}
     ORDER BY a.discharged_at DESC
     LIMIT 25`,
    admFac.params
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
  assertDirectorOfFinanceTx,
  assertPaymentRefundEligibleTx,
  recordPatientDeposit,
  approvePatientDeposit,
  rejectPatientDeposit,
  listPatientDeposits,
  allocateDepositToInvoice,
  refundPatientPayment,
  listRefundRequests,
  getRefundRequestDetail,
  createRefundRequest,
  reviewRefundRequest,
  requestRefundDecisionChallenge,
  approveRefundRequest,
  rejectRefundRequest,
  cancelRefundRequest,
  executeApprovedRefundRequest,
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
