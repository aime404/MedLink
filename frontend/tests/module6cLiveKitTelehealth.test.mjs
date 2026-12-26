import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');

test('Module 6C Frontend — LiveKit Telehealth Room, Chat, Document Exchange & Fail-Closed UI', () => {
  const roomComp = fs.readFileSync(path.join(root, 'src/components/telehealth/LiveKitTelehealthRoom.jsx'), 'utf8');
  assert.match(roomComp, /@livekit\/components-react/);
  assert.match(roomComp, /LiveKitRoom/);
  assert.match(roomComp, /VideoConference/);
  assert.match(roomComp, /No automatic recording|Recording is disabled/i);
  assert.match(roomComp, /Unavailable|not configured/i);
  assert.match(roomComp, /Consultation Chat/);
  assert.match(roomComp, /Shared Documents/);

  const portalSvc = fs.readFileSync(path.join(root, 'src/services/patientPortalService.js'), 'utf8');
  assert.match(portalSvc, /requestPortalLiveKitToken/);
  assert.match(portalSvc, /listPortalRoomMessages/);
  assert.match(portalSvc, /sendPortalRoomMessage/);
  assert.match(portalSvc, /listPortalRoomDocuments/);
  assert.match(portalSvc, /uploadPortalRoomDocument/);
  assert.match(portalSvc, /downloadPortalRoomDocument/);

  const vcSvc = fs.readFileSync(path.join(root, 'src/services/virtualConsultationsService.js'), 'utf8');
  assert.match(vcSvc, /requestDoctorLiveKitToken/);
  assert.match(vcSvc, /listDoctorRoomMessages/);
  assert.match(vcSvc, /sendDoctorRoomMessage/);
  assert.match(vcSvc, /listDoctorRoomDocuments/);
  assert.match(vcSvc, /uploadDoctorRoomDocument/);
  assert.match(vcSvc, /downloadDoctorRoomDocument/);

  const portalPage = fs.readFileSync(path.join(root, 'src/pages/PatientPortalPage.jsx'), 'utf8');
  assert.match(portalPage, /LiveKitTelehealthRoom/);
  assert.match(portalPage, /activeLiveKitRoom/);

  const docPage = fs.readFileSync(path.join(root, 'src/pages/DoctorWorkstationPage.jsx'), 'utf8');
  assert.match(docPage, /LiveKitTelehealthRoom/);
  assert.match(docPage, /Open Telehealth Room/);
  assert.match(docPage, /activeTelehealthRoom/);
});
