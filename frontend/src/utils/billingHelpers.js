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

export function getClaimStatusBadgeProps(status) {
  return CLAIM_STATUS_META[status] || { label: status || 'Unknown', tone: 'slate' };
}

export function validatePaymentForm({ amount, maxPayable, method, payment_type, claim_id }) {
  const num = Number(amount);
  if (!Number.isFinite(num) || num <= 0) {
    return { valid: false, error: 'Payment amount must be a valid positive number.' };
  }
  const cents = Math.round(num * 100);
  const maxCents = Math.round(Number(maxPayable || 0) * 100);
  if (cents > maxCents) {
    return {
      valid: false,
      error: `Amount exceeds remaining payable balance (${Number(maxPayable || 0).toLocaleString()} RWF).`,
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
