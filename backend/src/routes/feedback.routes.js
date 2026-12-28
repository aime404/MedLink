const express = require('express');
const { authenticateUser, requirePermission, requireAnyPermission } = require('../middleware/auth.middleware');
const ctrl = require('../controllers/feedback.controller');

const router = express.Router();

router.get('/', authenticateUser, requirePermission('support.feedback.manage'), ctrl.listQueue);
router.post('/:id/workflow', authenticateUser, requirePermission('support.feedback.manage'), ctrl.updateWorkflow);
router.get('/report', authenticateUser, requireAnyPermission('support.feedback.manage', 'reports.view'), ctrl.getReport);

module.exports = router;
