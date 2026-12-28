const express = require('express');
const { authenticateUser, requirePermission, requireAnyPermission } = require('../middleware/auth.middleware');
const ctrl = require('../controllers/hmis.controller');

const router = express.Router();

router.get('/reports', authenticateUser, requireAnyPermission('hmis.view', 'reports.view'), ctrl.listReports);
router.post('/reports', authenticateUser, requireAnyPermission('hmis.view', 'hmis.export'), ctrl.generateReport);
router.get('/reports/:id', authenticateUser, requireAnyPermission('hmis.view', 'reports.view'), ctrl.getReport);
router.post('/reports/:id/review', authenticateUser, requireAnyPermission('hmis.view', 'hmis.export'), ctrl.reviewReport);
router.post('/reports/:id/approve', authenticateUser, requirePermission('hmis.export'), ctrl.approveReport);
router.post('/reports/:id/reopen', authenticateUser, requirePermission('hmis.export'), ctrl.reopenReport);
router.get('/reports/:id/export', authenticateUser, requirePermission('hmis.export'), ctrl.exportReport);

module.exports = router;
