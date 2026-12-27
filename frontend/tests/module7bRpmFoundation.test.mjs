import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

test('Module 7B Frontend — RPM Clinician & Patient Portal Foundation UI', () => {
  const rpmSvc = fs.readFileSync(path.join(root, 'src/services/rpmService.js'), 'utf8');
  assert.match(rpmSvc, /listRpmEnrollments/);
  assert.match(rpmSvc, /createRpmEnrollment/);
  assert.match(rpmSvc, /configureRpmPlan/);
  assert.match(rpmSvc, /linkRpmDevice/);
  assert.match(rpmSvc, /recordManualRpmReading/);
  assert.match(rpmSvc, /listPortalRpmEnrollments/);
  assert.match(rpmSvc, /recordPortalRpmConsent/);

  const rpmPage = fs.readFileSync(path.join(root, 'src/pages/RpmClinicianPage.jsx'), 'utf8');
  assert.match(rpmPage, /Remote Patient Monitoring/);
  assert.match(rpmPage, /does not replace direct clinical assessment or emergency services/);
  assert.match(rpmPage, /Smartwatch blood pressure readings are marked unvalidated by default/);
  assert.match(rpmPage, /Estimate only — not a diagnosis/);
  assert.match(rpmPage, /delayed/);

  const portalPage = fs.readFileSync(path.join(root, 'src/pages/PatientPortalPage.jsx'), 'utf8');
  assert.match(portalPage, /Remote Monitoring/);
  assert.match(portalPage, /Give RPM Consent/);
  assert.match(portalPage, /Withdraw RPM Consent/);
  assert.match(portalPage, /does not replace direct clinical assessment or emergency services/);

  const appRoutes = fs.readFileSync(path.join(root, 'src/routes/AppRoutes.jsx'), 'utf8');
  assert.match(appRoutes, /path="\/rpm"/);
  assert.match(appRoutes, /RpmClinicianPage/);

  const nav = fs.readFileSync(path.join(root, 'src/app/navigation.js'), 'utf8');
  assert.match(nav, /key: 'rpm'/);
  assert.match(nav, /rpm\.enrollments\.view/);
});
