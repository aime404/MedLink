const express = require('express');
const { authenticateUser, requirePermission } = require('../middleware/auth.middleware');
const ctrl = require('../controllers/stage5fNotifications.controller');

const router = express.Router();

// Self-service notification center & preferences (authenticated users see only their own)
router.get('/notifications', authenticateUser, ctrl.listMyNotifications);
router.patch('/notifications/:id/read', authenticateUser, ctrl.markAsRead);
router.post('/notifications/read-all', authenticateUser, ctrl.markAllAsRead);
router.get('/preferences', authenticateUser, ctrl.getMyPreferences);
router.put('/preferences', authenticateUser, ctrl.updateMyPreference);

// Provider & Delivery administration
router.get('/providers', authenticateUser, requirePermission('notifications.manage'), ctrl.listProviders);
router.put('/providers', authenticateUser, requirePermission('notifications.manage'), ctrl.updateProviderConfig);
router.get('/deliveries', authenticateUser, requirePermission('notifications.manage'), ctrl.listDeliveries);
router.post('/deliveries/:id/retry', authenticateUser, requirePermission('notifications.manage'), ctrl.retryDelivery);

// Automation Jobs & Scheduler
router.get('/jobs', authenticateUser, requirePermission('automation.manage'), ctrl.listJobs);
router.post('/jobs/:jobCode/run', authenticateUser, requirePermission('automation.manage'), ctrl.triggerJob);

module.exports = router;
