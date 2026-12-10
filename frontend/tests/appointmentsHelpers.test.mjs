import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  canCancelAppointment,
  canCheckInAppointment,
  canRescheduleOrConfirm,
  formatAppointmentSlot,
  getAppointmentBadgeProps,
  validateAppointmentFormInput,
} from '../src/utils/appointmentsHelpers.js';

describe('appointmentsHelpers — Appointments Management helpers', () => {
  it('validates appointment creation & time slot format cleanly', () => {
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    assert.equal(
      validateAppointmentFormInput({
        patient_id: 1,
        department_id: 43,
        appointment_date: tomorrow,
        appointment_time: '09:30',
      }),
      null
    );
    assert.ok(validateAppointmentFormInput({ department_id: 43, appointment_date: tomorrow }));
    assert.ok(validateAppointmentFormInput({ patient_id: 1, appointment_date: tomorrow }));
    assert.ok(
      validateAppointmentFormInput({
        patient_id: 1,
        department_id: 43,
        appointment_date: tomorrow,
        appointment_time: '25:99',
      })
    );
  });

  it('formats appointment slots and guards terminal transition helpers', () => {
    assert.equal(formatAppointmentSlot('2026-12-20', '14:30:00'), '2026-12-20 · 14:30');
    assert.equal(formatAppointmentSlot('2026-12-20', ''), '2026-12-20 (No fixed time)');
    assert.equal(getAppointmentBadgeProps('confirmed').label, 'Confirmed');
    assert.equal(canCheckInAppointment({ status: 'scheduled', linked_visit_id: null }), true);
    assert.equal(canCheckInAppointment({ status: 'scheduled', linked_visit_id: 10 }), false);
    assert.equal(canCancelAppointment({ status: 'cancelled' }), false);
    assert.equal(canRescheduleOrConfirm({ status: 'confirmed' }), true);
    assert.equal(canRescheduleOrConfirm({ status: 'completed' }), false);
  });
});
