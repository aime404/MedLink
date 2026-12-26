import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Stage 5C — HR, Payroll & Procurement Management Dashboards Frontend Contract', () => {
  const pageSrc = fs.readFileSync(path.resolve('frontend/src/pages/Stage5cDashboardsPage.jsx'), 'utf8');
  const svcSrc = fs.readFileSync(path.resolve('frontend/src/services/hrProcurementService.js'), 'utf8');
  const navSrc = fs.readFileSync(path.resolve('frontend/src/app/navigation.js'), 'utf8');
  const routesSrc = fs.readFileSync(path.resolve('frontend/src/routes/AppRoutes.jsx'), 'utf8');

  assert.ok(pageSrc.includes('HR, Payroll & Procurement Analytics'));
  assert.ok(pageSrc.includes('Export CSV'));
  assert.ok(pageSrc.includes('Export Excel'));
  assert.ok(pageSrc.includes('Export PDF'));
  assert.ok(pageSrc.includes('GL 2150 Payable'));
  assert.ok(pageSrc.includes('GL 2010 AP Control'));
  assert.ok(pageSrc.includes('missing_cost_disclosure'));

  assert.ok(svcSrc.includes('/stage5c/hr'));
  assert.ok(svcSrc.includes('/stage5c/payroll'));
  assert.ok(svcSrc.includes('/stage5c/procurement'));
  assert.ok(svcSrc.includes('/stage5c/suppliers-ap'));
  assert.ok(svcSrc.includes('/stage5c/inventory-purchasing'));
  assert.ok(svcSrc.includes('/stage5c/export'));

  assert.ok(navSrc.includes("path: '/operations-analytics'"));
  assert.ok(routesSrc.includes('path="/operations-analytics"'));
});
