import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateDispenseRequestId,
  getDispensationStatusBadgeProps,
  getPharmacyStatusBadgeProps,
  validateCancelPrescriptionReason,
  validateDispenseForm,
  validateReversalReason,
} from '../src/utils/pharmacyHelpers.js';

describe('pharmacyHelpers — Pharmacy Dispensing validation & utilities', () => {
  it('validates partial and full dispense quantities against remaining balance and stock', () => {
    const partial = validateDispenseForm({
      quantity_dispensed: '4',
      remaining_quantity: 10,
      drug_stock_qty: 50,
      notes: 'Half supply',
    });
    assert.equal(partial.valid, true);
    assert.equal(partial.willComplete, false);

    const full = validateDispenseForm({
      quantity_dispensed: '10',
      remaining_quantity: 10,
      drug_stock_qty: 50,
    });
    assert.equal(full.valid, true);
    assert.equal(full.willComplete, true);

    const invalidZero = validateDispenseForm({
      quantity_dispensed: 0,
      remaining_quantity: 10,
      drug_stock_qty: 50,
    });
    assert.equal(invalidZero.valid, false);

    const exceedsRemaining = validateDispenseForm({
      quantity_dispensed: 12,
      remaining_quantity: 10,
      drug_stock_qty: 50,
    });
    assert.equal(exceedsRemaining.valid, false);

    const exceedsStock = validateDispenseForm({
      quantity_dispensed: 8,
      remaining_quantity: 10,
      drug_stock_qty: 5,
    });
    assert.equal(exceedsStock.valid, false);
  });

  it('validates reversal and cancellation reasons, status badges, and idempotency keys cleanly', () => {
    assert.equal(validateReversalReason('no').valid, false);
    assert.equal(validateReversalReason('Incorrect count issued').valid, true);
    assert.equal(validateCancelPrescriptionReason('x').valid, false);
    assert.equal(validateCancelPrescriptionReason('Patient reported allergy').valid, true);

    assert.equal(getPharmacyStatusBadgeProps('partially_dispensed').label, 'Partially Dispensed');
    assert.equal(getPharmacyStatusBadgeProps('dispensed').tone, 'emerald');
    assert.equal(getDispensationStatusBadgeProps('reversed').tone, 'red');

    const k1 = generateDispenseRequestId();
    const k2 = generateDispenseRequestId();
    assert.ok(k1.startsWith('rx-') && k2.startsWith('rx-'));
    assert.notEqual(k1, k2);
  });
});
