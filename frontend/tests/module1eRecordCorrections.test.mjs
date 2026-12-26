import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Module 1E — Clinical Record Correction & Deletion Approval Frontend Contract', () => {
  const panelSrc = fs.readFileSync(path.resolve('frontend/src/components/common/RecordCorrectionsPanel.jsx'), 'utf8');
  const svcSrc = fs.readFileSync(path.resolve('frontend/src/services/recordCorrectionsService.js'), 'utf8');
  const profileSrc = fs.readFileSync(path.resolve('frontend/src/pages/PatientProfilePage.jsx'), 'utf8');

  assert.ok(panelSrc.includes('Clinical Record Correction & Deletion Approvals'));
  assert.ok(panelSrc.includes('Submit Correction Request'));
  assert.ok(panelSrc.includes('Approve'));
  assert.ok(panelSrc.includes('Reject'));

  assert.ok(svcSrc.includes('/record-corrections'));
  assert.ok(svcSrc.includes('/approve'));
  assert.ok(svcSrc.includes('/reject'));

  assert.ok(profileSrc.includes('RecordCorrectionsPanel'));
  assert.ok(profileSrc.includes('records.correction.view'));
  assert.ok(profileSrc.includes('records.correction.request'));
  assert.ok(profileSrc.includes('records.correction.approve'));
});
