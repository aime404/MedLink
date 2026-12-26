import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Module 1F — Google Calendar Synchronization Frontend Contract', () => {
  const panelSrc = fs.readFileSync(path.resolve('frontend/src/components/appointments/GoogleCalendarSyncPanel.jsx'), 'utf8');
  const svcSrc = fs.readFileSync(path.resolve('frontend/src/services/googleCalendarService.js'), 'utf8');
  const apptSrc = fs.readFileSync(path.resolve('frontend/src/pages/AppointmentsPage.jsx'), 'utf8');

  assert.ok(panelSrc.includes('Google Calendar Synchronization'));
  assert.ok(panelSrc.includes('Connect Google Calendar'));
  assert.ok(panelSrc.includes('Disconnect'));

  assert.ok(svcSrc.includes('/calendar/google/status'));
  assert.ok(svcSrc.includes('/calendar/google/oauth/url'));
  assert.ok(svcSrc.includes('/disconnect'));

  assert.ok(apptSrc.includes('GoogleCalendarSyncPanel'));
  assert.ok(apptSrc.includes('calendar.google.sync'));
  assert.ok(apptSrc.includes('calendar.google.connect'));
});
