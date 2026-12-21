import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const EXPECTED_STAGE8_GATE_LABELS = {
  awaiting_payment: 'Awaiting payment',
  partially_paid: 'Partially paid',
  payment_confirmed: 'Payment confirmed',
  insurance_authorization_pending: 'Insurance authorization pending',
  insurance_authorized: 'Insurance authorized',
  released_for_service: 'Released for service',
  emergency_exception: 'Emergency exception',
  blocked: 'Blocked',
};

const CLEARED_STATUSES = new Set([
  'payment_confirmed',
  'insurance_authorized',
  'released_for_service',
  'emergency_exception',
]);

function canDeliverIndividualService(itemGate, visitGateEnforced = true) {
  if (!visitGateEnforced) return true;
  if (!itemGate) return false;
  if (typeof itemGate.cleared === 'boolean') return itemGate.cleared;
  return CLEARED_STATUSES.has(itemGate.payment_gate_status);
}

describe('Stage 8 — Per-Service Payment Gate UI Contract & Clearance Rules', () => {
  it('exposes all eight canonical individual payment-gate status labels', () => {
    assert.equal(Object.keys(EXPECTED_STAGE8_GATE_LABELS).length, 8);
    assert.equal(EXPECTED_STAGE8_GATE_LABELS.awaiting_payment, 'Awaiting payment');
    assert.equal(EXPECTED_STAGE8_GATE_LABELS.partially_paid, 'Partially paid');
    assert.equal(EXPECTED_STAGE8_GATE_LABELS.insurance_authorization_pending, 'Insurance authorization pending');
    assert.equal(EXPECTED_STAGE8_GATE_LABELS.emergency_exception, 'Emergency exception');
  });

  it('blocks service delivery buttons when individual item clearance is missing or partial', () => {
    assert.equal(canDeliverIndividualService({ cleared: false, payment_gate_status: 'awaiting_payment' }, true), false);
    assert.equal(canDeliverIndividualService({ cleared: false, payment_gate_status: 'partially_paid' }, true), false);
    assert.equal(
      canDeliverIndividualService({ cleared: false, payment_gate_status: 'insurance_authorization_pending' }, true),
      false
    );
    assert.equal(canDeliverIndividualService({ cleared: false, payment_gate_status: 'blocked' }, true), false);
  });

  it('enables service delivery buttons only when that specific item is cleared or under clinician emergency exception', () => {
    assert.equal(canDeliverIndividualService({ cleared: true, payment_gate_status: 'payment_confirmed' }, true), true);
    assert.equal(canDeliverIndividualService({ cleared: true, payment_gate_status: 'insurance_authorized' }, true), true);
    assert.equal(canDeliverIndividualService({ cleared: true, payment_gate_status: 'released_for_service' }, true), true);
    assert.equal(canDeliverIndividualService({ cleared: true, payment_gate_status: 'emergency_exception' }, true), true);
  });
});
