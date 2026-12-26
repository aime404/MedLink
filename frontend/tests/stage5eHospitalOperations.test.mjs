import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Stage 5E — Hospital Operations Control Center Frontend Contract', () => {
  const pageSrc = fs.readFileSync(path.resolve('frontend/src/pages/Stage5eHospitalOpsPage.jsx'), 'utf8');
  const svcSrc = fs.readFileSync(path.resolve('frontend/src/services/hrProcurementService.js'), 'utf8');
  const navSrc = fs.readFileSync(path.resolve('frontend/src/app/navigation.js'), 'utf8');
  const routesSrc = fs.readFileSync(path.resolve('frontend/src/routes/AppRoutes.jsx'), 'utf8');

  assert.ok(pageSrc.includes('Hospital Operations Control Center'));
  assert.ok(pageSrc.includes('Approval Center'));
  assert.ok(pageSrc.includes('Operational Alerts'));
  assert.ok(pageSrc.includes('Sync Operational Alerts'));

  assert.ok(svcSrc.includes('/stage5e/overview'));
  assert.ok(svcSrc.includes('/stage5e/approvals'));
  assert.ok(svcSrc.includes('/stage5e/approvals/decide'));
  assert.ok(svcSrc.includes('/stage5e/alerts/sync'));
  assert.ok(svcSrc.includes('/stage5e/alerts'));

  assert.ok(navSrc.includes("path: '/hospital-control'"));
  assert.ok(routesSrc.includes('path="/hospital-control"'));
});
