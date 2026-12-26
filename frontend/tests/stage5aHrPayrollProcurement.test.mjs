import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Stage 5A — HR, Payroll & Procurement Frontend Integration Contract', () => {
  const hrPagePath = path.resolve('frontend/src/pages/HrPayrollPage.jsx');
  const procPagePath = path.resolve('frontend/src/pages/ProcurementPage.jsx');
  const svcPath = path.resolve('frontend/src/services/hrProcurementService.js');
  const navPath = path.resolve('frontend/src/app/navigation.js');
  const routesPath = path.resolve('frontend/src/routes/AppRoutes.jsx');

  const hrPageSrc = fs.readFileSync(hrPagePath, 'utf8');
  const procPageSrc = fs.readFileSync(procPagePath, 'utf8');
  const svcSrc = fs.readFileSync(svcPath, 'utf8');
  const navSrc = fs.readFileSync(navPath, 'utf8');
  const routesSrc = fs.readFileSync(routesPath, 'utf8');

  assert.ok(hrPageSrc.includes('Human Resources & Payroll'));
  assert.ok(hrPageSrc.includes('My Payslips'));
  assert.ok(hrPageSrc.includes('Payroll Runs'));
  assert.ok(procPageSrc.includes('Procurement & Supply Chain'));
  assert.ok(procPageSrc.includes('Goods Received Notes'));
  assert.ok(procPageSrc.includes('AP Bill'));

  assert.ok(svcSrc.includes('/hr/employees'));
  assert.ok(svcSrc.includes('/hr/payroll/runs'));
  assert.ok(svcSrc.includes('/procurement/suppliers'));
  assert.ok(svcSrc.includes('/procurement/purchase-requests'));
  assert.ok(svcSrc.includes('/procurement/purchase-orders'));
  assert.ok(svcSrc.includes('/procurement/grns'));

  assert.ok(navSrc.includes("path: '/hr-payroll'"));
  assert.ok(navSrc.includes("path: '/procurement'"));
  assert.ok(routesSrc.includes('path="/hr-payroll"'));
  assert.ok(routesSrc.includes('path="/procurement"'));
});
