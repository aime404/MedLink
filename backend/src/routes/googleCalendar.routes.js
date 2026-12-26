const express = require('express');
const { authenticateUser, requirePermission } = require('../middleware/auth.middleware');
const ctrl = require('../controllers/googleCalendar.controller');

const router = express.Router();

router.get('/status', authenticateUser, requirePermission('calendar.google.sync'), ctrl.getStatus);
router.get('/oauth/url', authenticateUser, requirePermission('calendar.google.connect'), ctrl.getAuthUrl);
router.get('/oauth/callback', ctrl.oauthBrowserCallback);
router.post('/oauth/callback', authenticateUser, requirePermission('calendar.google.connect'), ctrl.oauthCallback);
router.post('/connections/:id/disconnect', authenticateUser, requirePermission('calendar.google.connect'), ctrl.disconnect);
router.post('/appointments/:appointmentId/sync', authenticateUser, requirePermission('calendar.google.sync'), ctrl.syncAppointment);

module.exports = router;
