export const INVOICE_STATUS_META = {
  draft: { label: 'Draft', tone: 'slate' },
  pending: { label: 'Pending', tone: 'amber' },
  issued: { label: 'Issued', tone: 'blue' },
  partial: { label: 'Partially Paid', tone: 'indigo' },
  partially_covered: { label: 'Partially Covered', tone: 'indigo' },
  paid: { label: 'Paid', tone: 'emerald' },
  refunded: { label: 'Refunded', tone: 'amber' },
  cancelled: { label: 'Cancelled', tone: 'red' },
};

export const BILLING_TRIGGER_LABELS = {
  on_booking: 'On Booking / Intake',
  on_commencement: 'On Commencement / Specimen',
  on_completion: 'On Completion / Release',
  on_dispense: 'On Actual Dispensing',
  on_admission: 'Daily Inpatient / Admission',
  manual: 'Manual / Procedure',
};

export const SHIFT_STATUS_META = {
  open: { label: 'Open', tone: 'blue' },
  closed: { label: 'Closed (Awaiting Review)', tone: 'amber' },
  reviewed: { label: 'Reviewed & Signed Off', tone: 'emerald' },
};

export const COVERAGE_STATE_META = {
  eligibility_confirmed: { label: 'Eligibility Confirmed', tone: 'emerald' },
  coverage_estimate_eligibility_pending: { label: 'Estimate Only · Verification Pending', tone: 'amber' },
  authorization_pending: { label: 'Estimate Only · Pre-Auth Pending', tone: 'amber' },
  self_pay: { label: 'Self-Pay', tone: 'slate' },
};

export const CLAIM_STATUS_META = {
  draft: { label: 'Draft', tone: 'slate' },
  submitted: { label: 'Submitted', tone: 'blue' },
  under_review: { label: 'Under Review', tone: 'amber' },
  approved: { label: 'Approved (Unpaid)', tone: 'indigo' },
  partially_approved: { label: 'Partially Approved', tone: 'indigo' },
  rejected: { label: 'Rejected', tone: 'red' },
  partially_settled: { label: 'Partially Settled', tone: 'blue' },
  settled: { label: 'Settled', tone: 'emerald' },
  cancelled: { label: 'Cancelled', tone: 'slate' },
};

export const PAYMENT_METHOD_OPTIONS = [
  { value: 'cash', label: 'Cash (Counter)' },
  { value: 'momo', label: 'MTN MoMo (Staff Recorded)' },
  { value: 'airtel', label: 'Airtel Money (Staff Recorded)' },
  { value: 'card', label: 'Bank Card / POS (Staff Recorded)' },
  { value: 'bank', label: 'Bank Transfer' },
  { value: 'insurance', label: 'Insurance Remittance' },
];

export const PAYER_TYPE_LABELS = {
  self_pay: 'Self-Pay',
  insurance: 'Insurance Covered',
  shared_payment: 'Shared Payment (Copay)',
  institutional_sponsor: 'Institutional Sponsor',
  approved_credit: 'Approved Credit',
};

export function getInvoiceStatusBadgeProps(status) {
  return INVOICE_STATUS_META[status] || { label: status || 'Unknown', tone: 'slate' };
}

export const PAYMENT_APPROVAL_META = {
  pending_approval: { label: 'Pending Finance Approval', tone: 'amber' },
  approved: { label: 'Finance Approved', tone: 'emerald' },
  rejected: { label: 'Rejected', tone: 'red' },
  legacy_unverified: { label: 'Legacy Unverified', tone: 'slate' },
};

export const CASH_RESOLUTION_META = {
  not_applicable: { label: 'N/A', tone: 'slate' },
  held_in_drawer: { label: 'Cash Held in Drawer', tone: 'amber' },
  returned_to_patient: { label: 'Cash Returned to Patient', tone: 'emerald' },
  under_investigation: { label: 'Under Investigation', tone: 'amber' },
  resolved: { label: 'Resolved', tone: 'emerald' },
};

export function getPaymentApprovalBadgeProps(status) {
  return PAYMENT_APPROVAL_META[status] || { label: status || 'Pending', tone: 'slate' };
}

export function canApprovePayment(payment, currentUser) {
  if (!payment || !currentUser) return false;
  if (payment.approval_status !== 'pending_approval') return false;
  return Number(payment.received_by) !== Number(currentUser.id);
}

export function getClaimStatusBadgeProps(status) {
  return CLAIM_STATUS_META[status] || { label: status || 'Unknown', tone: 'slate' };
}

export function validatePaymentForm({
  amount,
  maxPayable,
  method,
  payment_type,
  claim_id,
  payer_type = 'self_pay',
  has_approved_arrangement = false,
  is_itemized_full_payment = false,
}) {
  const num = Number(amount);
  if (!Number.isFinite(num) || num <= 0) {
    return { valid: false, error: 'Payment amount must be a valid positive number.' };
  }
  const cents = Math.round(num * 100);
  const maxCents = Math.round(Number(maxPayable || 0) * 100);
  if (cents > maxCents) {
    return {
      valid: false,
      error: `Payment (${num.toLocaleString()} RWF) exceeds remaining payable balance (${Number(maxPayable || 0).toLocaleString()} RWF).`,
    };
  }
  if (
    payment_type !== 'insurance' &&
    payer_type === 'self_pay' &&
    !has_approved_arrangement &&
    !is_itemized_full_payment &&
    cents < maxCents
  ) {
    return {
      valid: false,
      error: 'Cash patients must pay the full applicable balance unless an approved hospital payment arrangement is attached.',
    };
  }
  if (!method) {
    return { valid: false, error: 'Select a payment method.' };
  }
  if ((method === 'insurance' || payment_type === 'insurance') && !claim_id) {
    return { valid: false, error: 'Select an approved insurance claim to record an insurance settlement.' };
  }
  return { valid: true, error: null, amount: cents / 100 };
}

export function validateReasonInput(reason, label = 'Reason') {
  const trimmed = String(reason || '').trim();
  if (trimmed.length < 3 || trimmed.length > 255) {
    return { valid: false, error: `${label} must be between 3 and 255 characters.` };
  }
  return { valid: true, error: null, reason: trimmed };
}

export function generatePaymentRequestId() {
  return `pay-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Normalizes backend pagination payload ({ page, limit, total, total_pages })
 * to the flat prop contract expected by <Pagination />.
 */
export function extractPaginationProps(pagination = {}, defaultLimit = 20) {
  const limit = Math.max(1, Number(pagination?.limit || defaultLimit));
  const total = Math.max(0, Number(pagination?.total || 0));
  const totalPages = Math.max(
    1,
    Number(pagination?.total_pages ?? pagination?.totalPages ?? (Math.ceil(total / limit) || 1))
  );
  const rawPage = Math.max(1, Number(pagination?.page || 1));
  const page = Math.min(rawPage, totalPages);
  return { page, limit, total, totalPages };
}

export const REFUND_REQUEST_STATUS_BADGES = {
  pending_approval: { label: 'Pending Director Approval', tone: 'amber' },
  approved: { label: 'Approved (Ready to Execute)', tone: 'indigo' },
  executed: { label: 'Executed', tone: 'emerald' },
  rejected: { label: 'Rejected', tone: 'red' },
  cancelled: { label: 'Cancelled', tone: 'slate' },
};

/**
 * UI-only guard mirroring backend Director-of-Finance-only refund approval policy.
 * Finance Managers, Cashiers, and the requester cannot approve.
 */
export function canDirectorApproveRefundRequest(user, refundRequest) {
  if (!user || !refundRequest || refundRequest.status !== 'pending_approval') {
    return false;
  }
  const roles = Array.isArray(user.roles) ? user.roles.map((r) => String(r).trim().toLowerCase()) : [];
  const perms = Array.isArray(user.permissions) ? user.permissions : [];
  if (!roles.includes('director_of_finance') || !perms.includes('finance.approve')) {
    return false;
  }
  return Number(refundRequest.requested_by) !== Number(user.id);
}
