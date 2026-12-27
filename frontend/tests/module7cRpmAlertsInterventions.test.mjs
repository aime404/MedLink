import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

test('Module 7C Frontend — RPM Alerts, Interventions & Reminders UI Contract', () => {
  const rpmSvc = fs.readFileSync(path.join(root, 'src/services/rpmService.js'), 'utf8');
  assert.match(rpmSvc, /listRpmAlerts/);
  assert.match(rpmSvc, /transitionRpmAlert/);
  assert.match(rpmSvc, /recordRpmIntervention/);
  assert.match(rpmSvc, /createRpmReminder/);
  assert.match(rpmSvc, /acknowledgePortalRpmReminder/);

  const rpmPage = fs.readFileSync(path.join(root, 'src/pages/RpmClinicianPage.jsx'), 'utf8');
  assert.match(rpmPage, /RPM Alerts/);
  assert.match(rpmPage, /Document Intervention/);
  assert.match(rpmPage, /Schedule Reminder/);

  const portalPage = fs.readFileSync(path.join(root, 'src/pages/PatientPortalPage.jsx'), 'utf8');
  assert.match(portalPage, /Monitoring Notices/);
  assert.match(portalPage, /Report Taken \(Self-Reported\)/);
});
