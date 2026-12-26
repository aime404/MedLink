import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Stage 5B — HR, Payroll & Procurement Full System Frontend Integration Contract', () => {
  const hrPageSrc = fs.readFileSync(path.resolve('frontend/src/pages/HrPayrollPage.jsx'), 'utf8');
  const procPageSrc = fs.readFileSync(path.resolve('frontend/src/pages/ProcurementPage.jsx'), 'utf8');
  const svcSrc = fs.readFileSync(path.resolve('frontend/src/services/hrProcurementService.js'), 'utf8');
  const navSrc = fs.readFileSync(path.resolve('frontend/src/app/navigation.js'), 'utf8');
  const routesSrc = fs.readFileSync(path.resolve('frontend/src/routes/AppRoutes.jsx'), 'utf8');

  // HR & Payroll UI controls & SoD actions
  assert.ok(hrPageSrc.includes('Human Resources & Payroll'));
  assert.ok(hrPageSrc.includes('approvePayrollRun'));
  assert.ok(hrPageSrc.includes('payPayrollRun'));
  assert.ok(hrPageSrc.includes('My Payslips'));

  // Procurement UI controls & AP integration
  assert.ok(procPageSrc.includes('Procurement & Supply Chain'));
  assert.ok(procPageSrc.includes('reviewPurchaseRequest'));
  assert.ok(procPageSrc.includes('approvePurchaseOrder'));
  assert.ok(procPageSrc.includes('listGrns'));
  assert.ok(procPageSrc.includes('createApBillFromGrn'));

  // Service endpoints & route guards
  assert.ok(svcSrc.includes('/hr/me'));
  assert.ok(svcSrc.includes('/hr/payroll/periods'));
  assert.ok(svcSrc.includes('/procurement/grns'));
  assert.ok(navSrc.includes("path: '/hr-payroll'"));
  assert.ok(navSrc.includes("path: '/procurement'"));
  assert.ok(routesSrc.includes('path="/hr-payroll"'));
  assert.ok(routesSrc.includes('path="/procurement"'));
});
