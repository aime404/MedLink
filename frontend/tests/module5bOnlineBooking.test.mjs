import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

test('Module 5B Frontend — Online Appointment Booking Discovery, Slots & Rescheduling UI', () => {
  const svc = fs.readFileSync(path.join(root, 'src/services/patientPortalService.js'), 'utf8');
  assert.match(svc, /getBookingOptions/);
  assert.match(svc, /getAvailableSlots/);
  assert.match(svc, /reschedulePortalAppointment/);

  const page = fs.readFileSync(path.join(root, 'src/pages/PatientPortalPage.jsx'), 'utf8');
  assert.match(page, /Select Facility/);
  assert.match(page, /Select Department \/ Specialty/);
  assert.match(page, /Select Doctor/);
  assert.match(page, /Available Time Slots/);
  assert.match(page, /Postpone/);
  assert.match(page, /handleReschedule/);
  assert.match(page, /previous_appointment_date/);
});
