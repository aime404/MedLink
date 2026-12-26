import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Stage 5F — Notifications & Automation Frontend Contract', () => {
  const pageSrc = fs.readFileSync(path.resolve('frontend/src/pages/Stage5fNotificationsPage.jsx'), 'utf8');
  const svcSrc = fs.readFileSync(path.resolve('frontend/src/services/hrProcurementService.js'), 'utf8');
  const navSrc = fs.readFileSync(path.resolve('frontend/src/app/navigation.js'), 'utf8');
  const routesSrc = fs.readFileSync(path.resolve('frontend/src/routes/AppRoutes.jsx'), 'utf8');

  assert.ok(pageSrc.includes('Notifications & Automation'));
  assert.ok(pageSrc.includes('Notification Center'));
  assert.ok(pageSrc.includes('Notification Settings'));
  assert.ok(pageSrc.includes('Automation Jobs'));
  assert.ok(pageSrc.includes('Delivery Monitoring'));
  assert.ok(pageSrc.includes('Mark All Read'));

  assert.ok(svcSrc.includes('/stage5f/notifications'));
  assert.ok(svcSrc.includes('/stage5f/preferences'));
  assert.ok(svcSrc.includes('/stage5f/providers'));
  assert.ok(svcSrc.includes('/stage5f/deliveries'));
  assert.ok(svcSrc.includes('/stage5f/jobs'));

  assert.ok(navSrc.includes("path: '/notifications'"));
  assert.ok(routesSrc.includes('path="/notifications"'));
});
