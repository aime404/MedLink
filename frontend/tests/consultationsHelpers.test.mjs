import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  canReopenConsultation,
  filterServicesByType,
  formatPhysicalExamText,
  getConsultationBadgeProps,
  getDiagnosisTypeBadgeProps,
  validateAmendmentInput,
  validateConsultationInput,
  validatePrescriptionInput,
  validateReopenReason,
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

  it('validates expired consultation badge, reopen authorization, and mandatory reopen reason', () => {
    const expiredBadge = getConsultationBadgeProps('expired');
    assert.equal(expiredBadge.label, 'Expired (Read-Only)');
    assert.equal(expiredBadge.tone, 'red');

    const expiredConsult = { id: 10, status: 'expired', doctor_id: 42 };
    const draftConsult = { id: 11, status: 'draft', doctor_id: 42 };

    assert.equal(
      canReopenConsultation(expiredConsult, {
        id: 42,
        roles: ['doctor'],
        permissions: ['consultations.reopen'],
      }),
      true
    );
    assert.equal(
      canReopenConsultation(expiredConsult, {
        id: 99,
        roles: ['doctor'],
        permissions: ['consultations.reopen'],
      }),
      false
    );
    assert.equal(
      canReopenConsultation(expiredConsult, {
        id: 99,
        roles: ['clinical_director'],
        permissions: ['consultations.reopen'],
      }),
      true
    );
    assert.equal(
      canReopenConsultation(expiredConsult, {
        id: 1,
        roles: ['admin'],
        permissions: ['consultations.read'],
      }),
      false
    );
    assert.equal(
      canReopenConsultation(draftConsult, {
        id: 42,
        roles: ['doctor'],
        permissions: ['consultations.reopen'],
      }),
      false
    );

    assert.ok(validateReopenReason(''));
    assert.ok(validateReopenReason('abc'));
    assert.ok(validateReopenReason('x'.repeat(501)));
    assert.equal(validateReopenReason('Patient returned with updated lab results.'), null);
  });
});
