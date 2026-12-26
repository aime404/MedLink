import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Module 1B — Patient-Facing Portal Frontend Contract', () => {
  const pageSrc = fs.readFileSync(path.resolve('frontend/src/pages/PatientPortalPage.jsx'), 'utf8');
  const svcSrc = fs.readFileSync(path.resolve('frontend/src/services/patientPortalService.js'), 'utf8');
  const navSrc = fs.readFileSync(path.resolve('frontend/src/app/navigation.js'), 'utf8');
  const routesSrc = fs.readFileSync(path.resolve('frontend/src/routes/AppRoutes.jsx'), 'utf8');

  assert.ok(pageSrc.includes('Patient Portal'));
  assert.ok(pageSrc.includes('Released Results'));
  assert.ok(pageSrc.includes('Request Appointment'));
  assert.ok(pageSrc.includes('Prescriptions'));
  assert.ok(pageSrc.includes('Invoices'));

  assert.ok(svcSrc.includes("'/portal/me'"));
  assert.ok(svcSrc.includes("'/portal/appointments'"));
  assert.ok(svcSrc.includes('/portal/documents/'));

  assert.ok(navSrc.includes("path: '/patient-portal'"));
  assert.ok(routesSrc.includes('path="/patient-portal"'));
});
