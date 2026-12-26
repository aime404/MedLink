import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Module 1D — Repeated-Diagnosis Clinical Alerts Frontend Contract', () => {
  const bannerSrc = fs.readFileSync(path.resolve('frontend/src/components/clinical/RepeatedDiagnosisAlertBanner.jsx'), 'utf8');
  const svcSrc = fs.readFileSync(path.resolve('frontend/src/services/clinicalAlertsService.js'), 'utf8');
  const consultSrc = fs.readFileSync(path.resolve('frontend/src/pages/DoctorConsultationPage.jsx'), 'utf8');

  assert.ok(bannerSrc.includes('Repeated-Diagnosis Clinical Warning'));
  assert.ok(bannerSrc.includes('Previous Qualifying Clinical Records'));
  assert.ok(bannerSrc.includes('Acknowledge'));

  assert.ok(svcSrc.includes('/clinical-alerts/consultation/'));
  assert.ok(svcSrc.includes('/acknowledge'));

  assert.ok(consultSrc.includes('RepeatedDiagnosisAlertBanner'));
  assert.ok(consultSrc.includes('clinical_alerts.view'));
  assert.ok(consultSrc.includes('clinical_alerts.acknowledge'));
});
