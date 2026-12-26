import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

test('Module 6B Frontend — Virtual Consultation Booking, Consent, Waiting Room & Doctor Queue UI', () => {
  const portalSvc = fs.readFileSync(path.join(root, 'src/services/patientPortalService.js'), 'utf8');
  assert.match(portalSvc, /listPortalVirtualConsultations/);
  assert.match(portalSvc, /recordPortalVirtualConsent/);
  assert.match(portalSvc, /withdrawPortalVirtualConsent/);
  assert.match(portalSvc, /enterPortalVirtualWaitingRoom/);
  assert.match(portalSvc, /requestPortalVirtualJoinToken/);

  const portalPage = fs.readFileSync(path.join(root, 'src/pages/PatientPortalPage.jsx'), 'utf8');
  assert.match(portalPage, /Virtual Consultation/);
  assert.match(portalPage, /Give Telehealth Consent/);
  assert.match(portalPage, /Enter Waiting Room/);
  assert.match(portalPage, /Join Consultation/);

  const vcSvc = fs.readFileSync(path.join(root, 'src/services/virtualConsultationsService.js'), 'utf8');
  assert.match(vcSvc, /listDoctorVirtualRooms/);
  assert.match(vcSvc, /transitionDoctorVirtualRoom/);

  const docPage = fs.readFileSync(path.join(root, 'src/pages/DoctorWorkstationPage.jsx'), 'utf8');
  assert.match(docPage, /Virtual Consultation Queue/);
  assert.match(docPage, /Admit/);
  assert.match(docPage, /Start Consultation/);
  assert.match(docPage, /End Consultation/);
});
