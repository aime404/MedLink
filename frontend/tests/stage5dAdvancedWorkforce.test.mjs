import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Stage 5D — Advanced HR & Workforce Management Frontend Contract', () => {
  const pageSrc = fs.readFileSync(path.resolve('frontend/src/pages/Stage5dWorkforcePage.jsx'), 'utf8');
  const svcSrc = fs.readFileSync(path.resolve('frontend/src/services/hrProcurementService.js'), 'utf8');
  const navSrc = fs.readFileSync(path.resolve('frontend/src/app/navigation.js'), 'utf8');
  const routesSrc = fs.readFileSync(path.resolve('frontend/src/routes/AppRoutes.jsx'), 'utf8');

  assert.ok(pageSrc.includes('Advanced Workforce Management'));
  assert.ok(pageSrc.includes('Shift Calendar'));
  assert.ok(pageSrc.includes('Department Coverage'));
  assert.ok(pageSrc.includes('Credentials & Licences'));
  assert.ok(pageSrc.includes('Performance Reviews'));
  assert.ok(pageSrc.includes('HR Alerts'));

  assert.ok(svcSrc.includes('/stage5d/shifts'));
  assert.ok(svcSrc.includes('/stage5d/coverage'));
  assert.ok(svcSrc.includes('/stage5d/overtime'));
  assert.ok(svcSrc.includes('/stage5d/credentials'));
  assert.ok(svcSrc.includes('/stage5d/performance-reviews'));
  assert.ok(svcSrc.includes('/stage5d/alerts'));

  assert.ok(navSrc.includes("path: '/workforce'"));
  assert.ok(routesSrc.includes('path="/workforce"'));
});
