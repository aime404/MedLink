import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatBloodPressure,
  formatPayerType,
  getAllowedNextQueueStatuses,
  getQueueBadgeProps,
  getUrgencyBadgeProps,
  getVisitBadgeProps,
  validateOpenVisitInput,
  validateTriageFormInput,
} from '../src/utils/visitsHelpers.js';

describe('visitsHelpers — Visits, Queue & Nursing Triage frontend helpers', () => {
  it('validates open visit form requirements for walk-in and appointment modes', () => {
    assert.equal(
      validateOpenVisitInput({
        patient_id: 1,
        visit_type: 'OPD',
        visit_source: 'walk_in',
        department_id: 2,
      }),
      null
    );
    assert.ok(validateOpenVisitInput({ visit_type: 'OPD', department_id: 2 }));
    assert.ok(validateOpenVisitInput({ patient_id: 1, visit_type: 'OPD' }));
    assert.ok(
      validateOpenVisitInput({
        patient_id: 1,
        visit_type: 'OPD',
        visit_source: 'appointment',
        department_id: 2,
      })
    );
  });

  it('validates triage vital sign ranges and requires at least one measurement or note', () => {
    assert.equal(
      validateTriageFormInput({
        bp_systolic: '120',
        bp_diastolic: '80',
        temperature: '37.1',
        spo2: '98',
        notes: 'Mild headache',
      }),
      null
    );
    assert.ok(validateTriageFormInput({}));
    assert.ok(validateTriageFormInput({ temperature: '55' }));
    assert.ok(validateTriageFormInput({ spo2: '10' }));
    assert.ok(validateTriageFormInput({ pain_score: '12', notes: 'Invalid pain' }));
    assert.equal(
      validateTriageFormInput({ pain_score: '7', presenting_symptoms: 'Chest discomfort' }),
      null
    );
    assert.equal(formatBloodPressure(120, 80), '120/80 mmHg');
  });

  it('formats 6E payer categories and triage urgency badges consistently', () => {
    assert.equal(formatPayerType('insurance'), 'Insurance Coverage');
    assert.equal(formatPayerType('self_pay'), 'Self-Pay Patient');
    assert.equal(getUrgencyBadgeProps('emergency', true).label, 'Emergency');
    assert.equal(getUrgencyBadgeProps('urgent', true).label, 'Urgent');
    assert.equal(getUrgencyBadgeProps('routine', false).label, 'Routine');
  });

  it('exposes safe deterministic queue transitions and status badges', () => {
    assert.deepEqual(getAllowedNextQueueStatuses('waiting_triage'), [
      'in_triage',
      'awaiting_doctor',
      'cancelled',
    ]);
    assert.deepEqual(getAllowedNextQueueStatuses('completed'), []);
    assert.equal(getQueueBadgeProps('awaiting_doctor').label, 'Awaiting Doctor');
    assert.equal(getVisitBadgeProps('in_progress').label, 'In Progress');
  });
});
