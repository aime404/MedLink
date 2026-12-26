import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { deriveClinicalClearance } from '../src/utils/clinicalClearance.js';

describe('MEDLINK Doctor Portal Clinical Clearance Presentation', () => {
  it('maps all 4 approved clinical states cleanly without financial details', () => {
    const cleared = deriveClinicalClearance({ cleared: true, status: 'payment_confirmed', patient_responsibility: '3000.00' });
    assert.equal(cleared.status, 'cleared');
    assert.equal(cleared.label, 'Cleared');
    assert.equal(cleared.cleared, true);

    const notCleared = deriveClinicalClearance({ cleared: false, status: 'awaiting_payment', balance_due: '3000.00' });
    assert.equal(notCleared.status, 'not_cleared');
    assert.equal(notCleared.label, 'Not Cleared');
    assert.equal(notCleared.cleared, false);
    assert.match(notCleared.message, /Cashier \/ Finance/i);

    const pendingAuth = deriveClinicalClearance({ cleared: false, status: 'pending_authorization', pending_authorization: true });
    assert.equal(pendingAuth.status, 'pending_authorization');
    assert.equal(pendingAuth.label, 'Pending Authorization');
    assert.equal(pendingAuth.cleared, false);
    assert.match(pendingAuth.message, /awaiting Finance authorization/i);

    const emergency = deriveClinicalClearance({ cleared: true, status: 'emergency_exception' });
    assert.equal(emergency.status, 'emergency_authorized');
    assert.equal(emergency.label, 'Emergency Authorized');
    assert.equal(emergency.cleared, true);

    for (const state of [cleared, notCleared, pendingAuth, emergency]) {
      assert.doesNotMatch(state.message, /\bcash\b|\bmomo\b|\bcard\b|RWF|INV-/i);
    }
  });
});
