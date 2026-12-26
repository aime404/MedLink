const express = require('express');
const { authenticateUser, requirePermission } = require('../middleware/auth.middleware');
const ctrl = require('../controllers/patientPortal.controller');

const router = express.Router();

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
router.get('/documents/:id/content', authenticateUser, requirePermission('portal.self.view'), ctrl.downloadDocument);
router.get('/ips', authenticateUser, requirePermission('portal.self.view'), ctrl.getIps);
router.get('/ips/pdf', authenticateUser, requirePermission('portal.self.view'), ctrl.exportIpsPdf);

module.exports = router;
