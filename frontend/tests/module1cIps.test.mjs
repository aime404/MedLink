import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Module 1C — International Patient Summary (IPS) Frontend Contract', () => {
  const panelSrc = fs.readFileSync(path.resolve('frontend/src/components/common/IpsSummaryPanel.jsx'), 'utf8');
  const svcSrc = fs.readFileSync(path.resolve('frontend/src/services/ipsService.js'), 'utf8');
  const profileSrc = fs.readFileSync(path.resolve('frontend/src/pages/PatientProfilePage.jsx'), 'utf8');
  const portalSrc = fs.readFileSync(path.resolve('frontend/src/pages/PatientPortalPage.jsx'), 'utf8');
  const portalSvcSrc = fs.readFileSync(path.resolve('frontend/src/services/patientPortalService.js'), 'utf8');

  assert.ok(panelSrc.includes('International Patient Summary (IPS)'));
  assert.ok(panelSrc.includes('Generate Draft'));
  assert.ok(panelSrc.includes('Export PDF'));
  assert.ok(panelSrc.includes('Version History'));

  assert.ok(svcSrc.includes('/ips/patient/'));
  assert.ok(svcSrc.includes('/approve'));
  assert.ok(svcSrc.includes('/pdf'));

  assert.ok(profileSrc.includes('IpsSummaryPanel'));
  assert.ok(portalSrc.includes("id: 'ips'"));
  assert.ok(portalSvcSrc.includes("'/portal/ips'"));
});
