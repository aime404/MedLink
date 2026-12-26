import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  REFUND_REQUEST_STATUS_BADGES,
  canDirectorApproveRefundRequest,
  canApprovePayment,
  extractPaginationProps,
  generatePaymentRequestId,
  getClaimStatusBadgeProps,
  getInvoiceStatusBadgeProps,
  getPaymentApprovalBadgeProps,
  validatePaymentForm,
  validateReasonInput,
} from '../src/utils/billingHelpers.js';

describe('billingHelpers — Billing, Payment & Claims validation utilities', () => {
  it('validates positive payments against payable balances, cash full-payment rule, and insurance claim requirement', () => {
    const partialCashBlocked = validatePaymentForm({ amount: 2500, maxPayable: 5000, method: 'cash', payment_type: 'patient', payer_type: 'self_pay' });
    assert.equal(partialCashBlocked.valid, false);

    const arrangedPartialOk = validatePaymentForm({
      amount: 2500,
      maxPayable: 5000,
      method: 'cash',
      payment_type: 'patient',
      payer_type: 'self_pay',
      has_approved_arrangement: true,
    });
    assert.equal(arrangedPartialOk.valid, true);

    const okCash = validatePaymentForm({ amount: 5000, maxPayable: 5000, method: 'cash', payment_type: 'patient', payer_type: 'self_pay' });
    assert.equal(okCash.valid, true);
    assert.equal(okCash.amount, 5000);

    const overPay = validatePaymentForm({ amount: 6000, maxPayable: 5000, method: 'cash', payment_type: 'patient' });
    assert.equal(overPay.valid, false);

    const zeroPay = validatePaymentForm({ amount: 0, maxPayable: 5000, method: 'cash', payment_type: 'patient' });
    assert.equal(zeroPay.valid, false);

    const insNoClaim = validatePaymentForm({ amount: 4000, maxPayable: 5000, method: 'insurance', payment_type: 'insurance' });
    assert.equal(insNoClaim.valid, false);

    const insOk = validatePaymentForm({ amount: 4000, maxPayable: 5000, method: 'insurance', payment_type: 'insurance', claim_id: 3 });
    assert.equal(insOk.valid, true);
  });

  it('validates mandatory reasons, status badges, and idempotent payment request keys', () => {
    assert.equal(validateReasonInput('no', 'Cancellation reason').valid, false);
    assert.equal(validateReasonInput('Wrong amount settled', 'Reversal reason').valid, true);
    assert.equal(getInvoiceStatusBadgeProps('paid').tone, 'emerald');
    assert.equal(getInvoiceStatusBadgeProps('refunded').label, 'Refunded');
    assert.equal(getClaimStatusBadgeProps('approved').label, 'Approved (Unpaid)');

    const k1 = generatePaymentRequestId();
    const k2 = generatePaymentRequestId();
    assert.ok(k1.startsWith('pay-') && k2.startsWith('pay-'));
    assert.notEqual(k1, k2);
  });

  it('normalizes BillingPage pagination props for empty, multi-page, and boundary inputs', () => {
    assert.deepEqual(extractPaginationProps(undefined), {
      page: 1,
      limit: 20,
      total: 0,
      totalPages: 1,
    });
    assert.deepEqual(extractPaginationProps({ page: 2, limit: 20, total: 45, total_pages: 3 }), {
      page: 2,
      limit: 20,
      total: 45,
      totalPages: 3,
    });
    // Boundary clamping when current page exceeds total_pages after filtering
    assert.deepEqual(extractPaginationProps({ page: 5, limit: 20, total: 12, total_pages: 1 }), {
      page: 1,
      limit: 20,
      total: 12,
      totalPages: 1,
    });
  });

  it('enforces Director-of-Finance-only refund approval UI guard and status badges', () => {
    const req = { id: 10, status: 'pending_approval', requested_by: 5 };
    assert.equal(canDirectorApproveRefundRequest({ id: 5, roles: ['director_of_finance'], permissions: ['finance.approve'] }, req), false);
    assert.equal(canDirectorApproveRefundRequest({ id: 9, roles: ['finance_manager'], permissions: ['finance.invoices.view'] }, req), false);
    assert.equal(canDirectorApproveRefundRequest({ id: 9, roles: ['cashier'], permissions: ['finance.payments.collect'] }, req), false);
    assert.equal(canDirectorApproveRefundRequest({ id: 9, roles: ['admin'], permissions: ['finance.approve'] }, req), false);
    assert.equal(canDirectorApproveRefundRequest({ id: 9, roles: ['director_of_finance'], permissions: ['finance.invoices.view'] }, req), false);
    assert.equal(canDirectorApproveRefundRequest({ id: 9, roles: ['director_of_finance'], permissions: ['finance.approve'] }, req), true);
    assert.equal(canDirectorApproveRefundRequest({ id: 9, roles: ['director_of_finance'], permissions: ['finance.approve'] }, { ...req, status: 'approved' }), false);
    assert.equal(REFUND_REQUEST_STATUS_BADGES.pending_approval.tone, 'amber');
    assert.equal(REFUND_REQUEST_STATUS_BADGES.executed.tone, 'emerald');
    assert.equal(canApprovePayment({ approval_status: 'pending_approval', received_by: 5 }, { id: 5 }), false);
    assert.equal(canApprovePayment({ approval_status: 'pending_approval', received_by: 5 }, { id: 9 }), true);
    assert.equal(getPaymentApprovalBadgeProps('pending_approval').tone, 'amber');
    assert.equal(getPaymentApprovalBadgeProps('approved').tone, 'emerald');
  });
});
