import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  filterServicesByType,
  formatPhysicalExamText,
  getConsultationBadgeProps,
  getDiagnosisTypeBadgeProps,
  validateAmendmentInput,
  validateConsultationInput,
  validatePrescriptionInput,
  validateServiceOrderInput,
} from '../src/utils/consultationsHelpers.js';

describe('consultationsHelpers — Doctor Workstation frontend validation & utilities', () => {
  it('validates consultation notes, prescription regimens, and service order inputs', () => {
    assert.equal(validateConsultationInput({ complaints: 'Fever and cough' }), null);
    assert.equal(validateConsultationInput({ history_of_present_illness: '3 days fever', assessment: 'Viral URI' }), null);
    assert.ok(validateConsultationInput({}));
    assert.ok(validateAmendmentInput({ reason: 'ok', assessment: 'test' }));
    assert.equal(validateAmendmentInput({ reason: 'Updated after exam review', assessment: 'Final impression' }), null);
    assert.equal(getConsultationBadgeProps('finalized').label, 'Finalized (Locked)');
    assert.equal(getDiagnosisTypeBadgeProps('differential').label, 'Differential');

    assert.equal(
      validatePrescriptionInput({
        drug_id: 1,
        dose: '500mg',
        frequency: 'TID',
        duration_days: '5',
        instructions: 'Take with food',
        quantity: '15',
      }),
      null
    );
    assert.ok(validatePrescriptionInput({ drug_id: '', dose: '500mg', frequency: 'TID', quantity: '10' }));
    assert.ok(validatePrescriptionInput({ drug_id: 1, dose: '500mg', frequency: 'TID', quantity: '0' }));
    assert.ok(validatePrescriptionInput({ drug_id: 1, dose: '500mg', frequency: 'TID', duration_days: '999', quantity: '5' }));

    assert.equal(validateServiceOrderInput({ service_id: 2, quantity: '1', clinical_notes: 'Rule out TB' }), null);
    assert.ok(validateServiceOrderInput({ service_id: '', quantity: '1' }));
    assert.ok(validateServiceOrderInput({ service_id: 2, quantity: '200' }));
  });

  it('formats physical exam JSON objects and filters clinical service catalogs cleanly', () => {
    assert.equal(formatPhysicalExamText({ findings: 'Lungs clear bilaterally' }), 'Lungs clear bilaterally');
    assert.equal(formatPhysicalExamText(null), '');

    const services = [
      { id: 1, service_type: 'lab', name: 'FBC' },
      { id: 2, service_type: 'imaging', name: 'Chest X-Ray' },
      { id: 3, service_type: 'procedure', name: 'Wound Dressing' },
    ];
    assert.equal(filterServicesByType(services, 'lab').length, 1);
    assert.equal(filterServicesByType(services, 'imaging').length, 1);
    assert.equal(filterServicesByType(services, 'all').length, 3);
  });
});
