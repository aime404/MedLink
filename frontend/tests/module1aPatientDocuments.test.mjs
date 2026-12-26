import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('Module 1A — Patient Documents & Clinical Attachments Frontend Contract', () => {
  const panelSrc = fs.readFileSync(path.resolve('frontend/src/components/common/PatientDocumentsPanel.jsx'), 'utf8');
  const svcSrc = fs.readFileSync(path.resolve('frontend/src/services/documentsService.js'), 'utf8');
  const patSrc = fs.readFileSync(path.resolve('frontend/src/pages/PatientProfilePage.jsx'), 'utf8');
  const diagSrc = fs.readFileSync(path.resolve('frontend/src/pages/DiagnosticOrderPage.jsx'), 'utf8');

  assert.ok(panelSrc.includes('radiology_image'));
  assert.ok(panelSrc.includes('dental_xray'));
  assert.ok(panelSrc.includes('Upload Attachment'));
  assert.ok(panelSrc.includes('Preview'));
  assert.ok(panelSrc.includes('Download'));

  assert.ok(svcSrc.includes("'/documents'"));
  assert.ok(svcSrc.includes('/content'));
  assert.ok(patSrc.includes('PatientDocumentsPanel'));
  assert.ok(diagSrc.includes('PatientDocumentsPanel'));
});
