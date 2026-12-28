const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const { resolveAuthorizedPatientScope } = require('./patientPortal.service');

const STATUS_EXPLANATIONS = {
  pending_approval: 'Payment submitted and awaiting finance approval; not yet applied to cleared balance.',
  approved: 'Payment verified and approved by finance.',
  rejected: 'Payment rejected by finance; does not reduce outstanding balance.',
  reversed: 'Payment reversed or refunded.',
};

async function getPortalBillingOverview({ userId, requestedPatientId = null }) {
  const scope = await resolveAuthorizedPatientScope(userId, requestedPatientId);
  const pid = scope.targetPatientId;

  const [invoices] = await pool.execute(
    `SELECT i.id, i.invoice_no, i.visit_id, i.facility_id, f.name AS facility_name,
            i.payer_type, i.status, i.subtotal_amount, i.discount_amount, i.total_amount,
            i.patient_amount, i.insurance_amount, DATE_FORMAT(i.created_at, '%Y-%m-%d %H:%i') AS created_at_str,
            COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id = i.id AND p.status = 'recorded' AND p.approval_status = 'approved' AND p.payment_type IN ('patient','sponsor') AND p.method <> 'insurance' AND COALESCE(p.payment_direction, 'inflow') = 'inflow'), 0) AS approved_patient_paid,
            COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id = i.id AND p.status = 'recorded' AND p.approval_status = 'approved' AND (p.payment_type = 'insurance' OR p.method = 'insurance') AND COALESCE(p.payment_direction, 'inflow') = 'inflow'), 0) AS approved_insurer_paid,
            COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id = i.id AND p.status = 'recorded' AND p.approval_status = 'pending_approval'), 0) AS pending_approval_amount
     FROM invoices i
     LEFT JOIN facilities f ON f.id = i.facility_id
     WHERE i.patient_id = ?
     ORDER BY i.created_at DESC, i.id DESC`,
    [pid]
  );

  const enrichedInvoices = invoices.map((inv) => {
    const patResp = Number(inv.patient_amount || 0);
    const insResp = Number(inv.insurance_amount || 0);
    const patPaid = Number(inv.approved_patient_paid || 0);
    const insPaid = Number(inv.approved_insurer_paid || 0);
    return {
      ...inv,
      total_amount: Number(inv.total_amount || 0),
      patient_amount: patResp,
      insurance_amount: insResp,
      approved_patient_paid: patPaid,
      approved_insurer_paid: insPaid,
      pending_approval_amount: Number(inv.pending_approval_amount || 0),
      outstanding_patient_balance: Math.max(0, Number((patResp - patPaid).toFixed(2))),
      outstanding_insurer_balance: Math.max(0, Number((insResp - insPaid).toFixed(2))),
    };
  });

  const [payments] = await pool.execute(
    `SELECT p.id, p.invoice_id, i.invoice_no, p.payment_type, p.transaction_kind, p.payment_direction,
            p.amount, p.method, p.payment_reference, p.receipt_no, p.status, p.approval_status,
            DATE_FORMAT(p.paid_at, '%Y-%m-%d %H:%i') AS paid_at_str
     FROM payments p
     JOIN invoices i ON i.id = p.invoice_id
     WHERE i.patient_id = ?
     ORDER BY p.paid_at DESC, p.id DESC`,
    [pid]
  );

  const enrichedPayments = payments.map((p) => ({
    ...p,
    amount: Number(p.amount || 0),
    receipt_available: Boolean(p.receipt_no && p.status === 'recorded' && p.approval_status === 'approved'),
    status_explanation:
      p.status === 'reversed'
        ? STATUS_EXPLANATIONS.reversed
        : STATUS_EXPLANATIONS[p.approval_status] || 'Payment recorded.',
  }));

  const [arrangements] = await pool.execute(
    `SELECT id, arrangement_no, arrangement_type, status, max_arrangement_amount, utilized_amount, conditions_notes,
            DATE_FORMAT(created_at, '%Y-%m-%d') AS created_at_str
     FROM hospital_payment_arrangements
     WHERE patient_id = ?
     ORDER BY id DESC`,
    [pid]
  );

  const [claims] = await pool.execute(
    `SELECT ic.id, ic.claim_no, ic.invoice_id, ic.status, ic.claimed_amount, ic.approved_amount,
            ins.name AS insurer_name
     FROM insurance_claims ic
     JOIN invoices i ON i.id = ic.invoice_id
     LEFT JOIN insurers ins ON ins.id = ic.insurer_id
     WHERE i.patient_id = ?
     ORDER BY ic.id DESC`,
    [pid]
  );

  const [inquiries] = await pool.execute(
    `SELECT id, inquiry_no, invoice_id, subject, message, status, staff_response,
            DATE_FORMAT(created_at, '%Y-%m-%d %H:%i') AS created_at_str
     FROM patient_billing_inquiries
     WHERE patient_id = ?
     ORDER BY id DESC`,
    [pid]
  );

  const [methods] = await pool.execute(
    `SELECT method_code, display_name, instructions FROM payment_method_configs WHERE is_active = 1 ORDER BY id ASC`
  ).catch(() => [[]]);

  return {
    patient_id: pid,
    invoices: enrichedInvoices,
    payments: enrichedPayments,
    arrangements,
    claims,
    inquiries,
    supported_payment_methods: methods.length > 0
      ? methods
      : [
          { method_code: 'momo', display_name: 'MTN Mobile Money', instructions: 'Pay at hospital cashier or via configured MoMo merchant code.' },
          { method_code: 'airtel', display_name: 'Airtel Money', instructions: 'Pay at hospital cashier or via configured Airtel Money.' },
          { method_code: 'cash', display_name: 'Cash', instructions: 'Pay at the hospital cashier desk.' },
          { method_code: 'bank', display_name: 'Bank Transfer / Card', instructions: 'Present transfer reference at cashier for finance verification.' },
        ],
  };
}

async function getPortalInvoiceDetail({ userId, invoiceId, requestedPatientId = null }) {
  const scope = await resolveAuthorizedPatientScope(userId, requestedPatientId);
  const [[inv]] = await pool.execute(`SELECT * FROM invoices WHERE id = ?`, [Number(invoiceId)]);
  if (!inv) throw new AppError(404, 'Invoice not found.', 'NOT_FOUND');
  if (!scope.authorizedIds.includes(Number(inv.patient_id))) {
    throw new AppError(403, 'Access denied for this invoice.', 'FORBIDDEN');
  }

  const [items] = await pool.execute(
    `SELECT id, item_type, description, quantity, unit_price, discount_amount, line_total,
            insurance_share, patient_share
     FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC`,
    [inv.id]
  );
  const [payments] = await pool.execute(
    `SELECT id, amount, method, payment_type, status, approval_status, receipt_no,
            DATE_FORMAT(paid_at, '%Y-%m-%d %H:%i') AS paid_at_str
     FROM payments WHERE invoice_id = ? ORDER BY id DESC`,
    [inv.id]
  );

  return {
    invoice: inv,
    items,
    payments: payments.map((p) => ({
      ...p,
      receipt_available: Boolean(p.receipt_no && p.status === 'recorded' && p.approval_status === 'approved'),
    })),
  };
}

async function getPortalReceipt({ userId, paymentId, requestedPatientId = null }) {
  const scope = await resolveAuthorizedPatientScope(userId, requestedPatientId);
  const [[pay]] = await pool.execute(
    `SELECT p.*, i.invoice_no, i.patient_id, f.name AS facility_name
     FROM payments p
     JOIN invoices i ON i.id = p.invoice_id
     LEFT JOIN facilities f ON f.id = i.facility_id
     WHERE p.id = ?`,
    [Number(paymentId)]
  );
  if (!pay) throw new AppError(404, 'Payment not found.', 'NOT_FOUND');
  if (!scope.authorizedIds.includes(Number(pay.patient_id))) {
    throw new AppError(403, 'Access denied for this receipt.', 'FORBIDDEN');
  }
  if (pay.status !== 'recorded' || pay.approval_status !== 'approved' || !pay.receipt_no) {
    throw new AppError(409, 'Receipt is only available for approved, non-reversed payments.', 'RECEIPT_NOT_AVAILABLE');
  }
  return {
    receipt_no: pay.receipt_no,
    invoice_no: pay.invoice_no,
    facility_name: pay.facility_name,
    amount: Number(pay.amount),
    method: pay.method,
    paid_at: pay.paid_at,
    approval_status: pay.approval_status,
  };
}

async function submitBillingInquiry({ userId, requestedPatientId = null, invoiceId = null, subject, message, clientRequestId = null, requestMeta = {} }) {
  if (!subject || !String(subject).trim() || !message || !String(message).trim()) {
    throw new AppError(400, 'subject and message are required.', 'VALIDATION_ERROR');
  }
  const scope = await resolveAuthorizedPatientScope(userId, requestedPatientId);
  const pid = scope.targetPatientId;

  return withTransaction(async (conn) => {
    let effFacilityId = null;
    if (invoiceId) {
      const [[inv]] = await conn.execute(`SELECT id, patient_id, facility_id FROM invoices WHERE id = ?`, [Number(invoiceId)]);
      if (!inv) throw new AppError(404, 'Invoice not found.', 'NOT_FOUND');
      if (!scope.authorizedIds.includes(Number(inv.patient_id))) {
        throw new AppError(403, 'Cannot submit inquiry for another patient invoice.', 'FORBIDDEN');
      }
      effFacilityId = inv.facility_id;
    } else {
      const [[pat]] = await conn.execute(`SELECT registered_facility_id FROM patients WHERE id = ?`, [pid]);
      effFacilityId = pat?.registered_facility_id || 1;
    }

    if (clientRequestId) {
      const [[dup]] = await conn.execute(
        `SELECT id FROM patient_billing_inquiries WHERE patient_id = ? AND client_request_id = ? LIMIT 1`,
        [pid, String(clientRequestId)]
      );
      if (dup) throw new AppError(409, 'Duplicate billing inquiry submission.', 'DUPLICATE_INQUIRY');
    }

    const inquiryNo = `BINQ-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
    const [ins] = await conn.execute(
      `INSERT INTO patient_billing_inquiries (inquiry_no, facility_id, patient_id, invoice_id, subject, message, client_request_id, status, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
      [inquiryNo, effFacilityId, pid, invoiceId ? Number(invoiceId) : null, String(subject).trim().slice(0, 150), String(message).trim(), clientRequestId || null, userId]
    );
    await logAuditEvent(
      { userId, action: 'create', tableName: 'patient_billing_inquiries', recordId: ins.insertId, newValue: { inquiry_no: inquiryNo, invoice_id: invoiceId }, ...requestMeta },
      conn
    );
    const [[row]] = await conn.execute(`SELECT * FROM patient_billing_inquiries WHERE id = ?`, [ins.insertId]);
    return row;
  });
}

module.exports = {
  getPortalBillingOverview,
  getPortalInvoiceDetail,
  getPortalReceipt,
  submitBillingInquiry,
};
