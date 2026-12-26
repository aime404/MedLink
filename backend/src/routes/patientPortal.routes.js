const express = require('express');
const rateLimit = require('express-rate-limit');
const { authenticateUser, requirePermission } = require('../middleware/auth.middleware');
const ctrl = require('../controllers/patientPortal.controller');

const router = express.Router();

const portalTokenLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
});

// Staff portal account management
router.post('/accounts/activate', authenticateUser, requirePermission('portal.accounts.manage'), ctrl.activateAccount);
router.patch('/accounts/:id/status', authenticateUser, requirePermission('portal.accounts.manage'), ctrl.setAccountStatus);

// Patient / Guardian self-service endpoints
router.get('/me', authenticateUser, requirePermission('portal.self.view'), ctrl.getDashboard);
router.get('/booking-options', authenticateUser, requirePermission('portal.appointments.manage'), ctrl.getBookingOptions);
router.get('/available-slots', authenticateUser, requirePermission('portal.appointments.manage'), ctrl.getAvailableSlots);
router.post('/appointments', authenticateUser, requirePermission('portal.appointments.manage'), ctrl.bookAppointment);
router.post('/appointments/:id/reschedule', authenticateUser, requirePermission('portal.appointments.manage'), ctrl.rescheduleAppointment);
router.post('/appointments/:id/cancel', authenticateUser, requirePermission('portal.appointments.manage'), ctrl.cancelAppointment);
router.get('/virtual-consultations', authenticateUser, requirePermission('portal.self.view'), ctrl.listVirtualConsultations);
router.post('/virtual-consultations/:roomId/consent', authenticateUser, requirePermission('portal.appointments.manage'), ctrl.recordVirtualConsent);
router.post('/virtual-consultations/:roomId/consent/withdraw', authenticateUser, requirePermission('portal.appointments.manage'), ctrl.withdrawVirtualConsent);
router.post('/virtual-consultations/:roomId/wait', authenticateUser, requirePermission('portal.appointments.manage'), ctrl.enterVirtualWaitingRoom);
router.post('/virtual-consultations/:roomId/join-token', authenticateUser, portalTokenLimiter, requirePermission('portal.appointments.manage'), ctrl.requestVirtualJoinToken);
router.get('/virtual-consultations/livekit-status', authenticateUser, requirePermission('portal.self.view'), ctrl.getLiveKitStatus);
router.post('/virtual-consultations/:roomId/livekit-token', authenticateUser, portalTokenLimiter, requirePermission('portal.appointments.manage'), ctrl.requestLiveKitToken);
router.get('/virtual-consultations/:roomId/messages', authenticateUser, requirePermission('portal.self.view'), ctrl.listRoomMessages);
router.post('/virtual-consultations/:roomId/messages', authenticateUser, requirePermission('portal.appointments.manage'), ctrl.sendRoomMessage);
router.get('/virtual-consultations/:roomId/documents', authenticateUser, requirePermission('portal.self.view'), ctrl.listRoomDocuments);
router.post('/virtual-consultations/:roomId/documents', authenticateUser, requirePermission('portal.appointments.manage'), ctrl.uploadRoomDocument);
router.get('/virtual-consultations/:roomId/documents/:documentId/content', authenticateUser, requirePermission('portal.self.view'), ctrl.downloadRoomDocument);
router.get('/documents/:id/content', authenticateUser, requirePermission('portal.self.view'), ctrl.downloadDocument);
router.get('/ips', authenticateUser, requirePermission('portal.self.view'), ctrl.getIps);
router.get('/ips/pdf', authenticateUser, requirePermission('portal.self.view'), ctrl.exportIpsPdf);

module.exports = router;
