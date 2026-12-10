import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  generatePaymentRequestId,
  getClaimStatusBadgeProps,
  getInvoiceStatusBadgeProps,
  validatePaymentForm,
  validateReasonInput,
} from '../src/utils/billingHelpers.js';

describe('billingHelpers — Billing, Payment & Claims validation utilities', () => {
  it('validates positive payments against payable balances and insurance claim requirement', () => {
    const okCash = validatePaymentForm({ amount: 2500, maxPayable: 5000, method: 'cash', payment_type: 'patient' });
    assert.equal(okCash.valid, true);
    assert.equal(okCash.amount, 2500);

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
});
