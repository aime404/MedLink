import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  getAbnormalFlagBadgeProps,
  getPriorityBadgeProps,
  getWorkflowStageBadgeProps,
  validateCancelOrderForm,
  validateImagingReportForm,
  validateLabResultForm,
  validateSpecimenForm,
  validateSpecimenRejectionForm,
} from '../src/utils/diagnosticsHelpers.js';

describe('diagnosticsHelpers — Laboratory & Imaging validation and utilities', () => {
  it('validates specimen collection, rejection reasons, lab results, and imaging findings', () => {
    assert.equal(validateSpecimenForm({ specimen_type: 'Whole Blood (EDTA)' }).valid, true);
    assert.equal(validateSpecimenForm({ specimen_type: 'A' }).valid, false);

    assert.equal(validateSpecimenRejectionForm({ rejection_reason: 'no' }).valid, false);
    assert.equal(validateSpecimenRejectionForm({ rejection_reason: 'Hemolyzed sample' }).valid, true);

    assert.equal(validateLabResultForm({ numeric_value: '', result_text: '' }).valid, false);
    assert.equal(validateLabResultForm({ numeric_value: 'abc', result_text: 'Note' }).valid, false);
    assert.equal(validateLabResultForm({ numeric_value: '12.5', result_text: '' }).valid, true);

    assert.equal(validateImagingReportForm({ findings: 'ab' }).valid, false);
    assert.equal(validateImagingReportForm({ findings: 'Lung fields clear' }).valid, true);

    assert.equal(validateCancelOrderForm({ mode: 'cancelled', reason: 'no' }).valid, false);
    assert.equal(validateCancelOrderForm({ mode: 'invalid', reason: 'Valid reason' }).valid, false);
    assert.equal(validateCancelOrderForm({ mode: 'not_performed', reason: 'Patient refused blood draw' }).valid, true);
  });

  it('returns consistent badge props for priority, workflow stage, and abnormal flags', () => {
    assert.equal(getPriorityBadgeProps('stat').tone, 'red');
    assert.equal(getWorkflowStageBadgeProps('verified').tone, 'blue');
    assert.equal(getWorkflowStageBadgeProps('released').tone, 'emerald');
    assert.equal(getAbnormalFlagBadgeProps('critical').tone, 'red');
  });
});
