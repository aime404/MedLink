import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

test('Stage 2D Frontend — Transfers, Deterioration Alerts & Nurse Handover UI integration', () => {
  const opsService = fs.readFileSync(path.join(root, 'src/services/operationsService.js'), 'utf8');
  assert.match(opsService, /listDeteriorationAlerts/);
  assert.match(opsService, /transitionDeteriorationAlert/);
  assert.match(opsService, /listAdmissionNurseHistory/);
  assert.match(opsService, /assignAdmissionNurse/);

  const clinPage = fs.readFileSync(path.join(root, 'src/pages/ClinicalOperationsPage.jsx'), 'utf8');
  assert.match(clinPage, /transport_arrangements/);
  assert.match(clinPage, /accompanying_staff/);
  assert.match(clinPage, /handover_notes/);
  assert.match(clinPage, /transfer_service_id/);
  assert.match(clinPage, /Dispatch \/ In Transit/);
  assert.match(clinPage, /Confirm Received/);

  const admPage = fs.readFileSync(path.join(root, 'src/pages/AdmissionsPage.jsx'), 'utf8');
  assert.match(admPage, /admissions\.nurse\.assign/);
  assert.match(admPage, /clinical_alerts\.deterioration\.manage/);
  assert.match(admPage, /Responsible Nurse &amp; Shift Handover/);
  assert.match(admPage, /Clinical Deterioration Alerts/);
  assert.match(admPage, /handleAssignNurse/);
  assert.match(admPage, /handleAlertTransition/);
});
