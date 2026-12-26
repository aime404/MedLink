const express = require('express');
const rateLimit = require('express-rate-limit');
const { authenticateUser, requireAnyPermission } = require('../middleware/auth.middleware');
const ctrl = require('../controllers/virtualConsultations.controller');

const router = express.Router();

const tokenRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
});

router.get('/livekit-status', authenticateUser, requireAnyPermission('virtual_consultations.view', 'virtual_consultations.manage', 'consultations.view'), ctrl.getLiveKitStatus);
router.get(
  '/rooms',
  authenticateUser,
  requireAnyPermission('virtual_consultations.view', 'virtual_consultations.manage', 'consultations.view'),
  ctrl.listRooms
);
router.post(
  '/rooms/:roomId/livekit-token',
  authenticateUser,
  tokenRateLimiter,
  requireAnyPermission('virtual_consultations.manage', 'consultations.update'),
  ctrl.issueDoctorLiveKitToken
);
router.get(
  '/rooms/:roomId/messages',
  authenticateUser,
  requireAnyPermission('virtual_consultations.view', 'virtual_consultations.manage', 'consultations.view'),
  ctrl.listDoctorRoomMessages
);
router.post(
  '/rooms/:roomId/messages',
  authenticateUser,
  requireAnyPermission('virtual_consultations.manage', 'consultations.update'),
  ctrl.sendDoctorRoomMessage
);
router.get(
  '/rooms/:roomId/documents',
  authenticateUser,
  requireAnyPermission('virtual_consultations.view', 'virtual_consultations.manage', 'consultations.view'),
  ctrl.listDoctorRoomDocuments
);
router.post(
  '/rooms/:roomId/documents',
  authenticateUser,
  requireAnyPermission('virtual_consultations.manage', 'consultations.update'),
  ctrl.uploadDoctorRoomDocument
);
router.get(
  '/rooms/:roomId/documents/:documentId/content',
  authenticateUser,
  requireAnyPermission('virtual_consultations.view', 'virtual_consultations.manage', 'consultations.view'),
  ctrl.downloadDoctorRoomDocument
);
router.post(
  '/rooms/:roomId/admit',
  authenticateUser,
  requireAnyPermission('virtual_consultations.manage', 'consultations.update'),
  ctrl.admitPatient
);
router.post(
  '/rooms/:roomId/start',
  authenticateUser,
  requireAnyPermission('virtual_consultations.manage', 'consultations.update'),
  ctrl.startConsultation
);
router.post(
  '/rooms/:roomId/end',
  authenticateUser,
  requireAnyPermission('virtual_consultations.manage', 'consultations.update'),
  ctrl.endConsultation
);
router.post(
  '/rooms/:roomId/reject',
  authenticateUser,
  requireAnyPermission('virtual_consultations.manage', 'consultations.update'),
  ctrl.rejectPatient
);
router.post(
  '/rooms/:roomId/cancel',
  authenticateUser,
  requireAnyPermission('virtual_consultations.manage', 'consultations.update'),
  ctrl.cancelRoom
);
router.post(
  '/rooms/:roomId/no-show',
  authenticateUser,
  requireAnyPermission('virtual_consultations.manage', 'consultations.update'),
  ctrl.markNoShow
);
router.post(
  '/rooms/:roomId/expire',
  authenticateUser,
  requireAnyPermission('virtual_consultations.manage', 'consultations.update'),
  ctrl.expireRoom
);
router.post('/rooms/:roomId/consume-token', authenticateUser, ctrl.consumeJoinToken);

module.exports = router;
