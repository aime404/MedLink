import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Stage 2B — Bed Lifecycle, Housekeeping & Reservations Frontend Contract', () => {
  const panelSrc = fs.readFileSync(path.resolve('frontend/src/components/inpatient/BedLifecyclePanel.jsx'), 'utf8');
  const svcSrc = fs.readFileSync(path.resolve('frontend/src/services/operationsService.js'), 'utf8');
  const admSrc = fs.readFileSync(path.resolve('frontend/src/pages/AdmissionsPage.jsx'), 'utf8');
  const occSrc = fs.readFileSync(path.resolve('frontend/src/pages/BedOccupancyPage.jsx'), 'utf8');

  assert.ok(panelSrc.includes('Bed Lifecycle, Housekeeping'));
  assert.ok(panelSrc.includes('Cleaning Queue'));
  assert.ok(panelSrc.includes('Maintenance Tickets'));
  assert.ok(panelSrc.includes('Bed Reservations'));

  assert.ok(svcSrc.includes('/operations/beds/lifecycle'));
  assert.ok(svcSrc.includes('/verify'));
  assert.ok(svcSrc.includes('/maintenance'));
  assert.ok(svcSrc.includes('/reservations'));

  assert.ok(admSrc.includes('BedLifecyclePanel'));
  assert.ok(occSrc.includes('Cleaning'));
});
