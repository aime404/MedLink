const express = require('express');
const { authenticateUser, requireAnyPermission, requirePermission } = require('../middleware/auth.middleware');
const ctrl = require('../controllers/stage5eHospitalOps.controller');

const router = express.Router();

router.get('/overview', authenticateUser, requireAnyPermission('ops.overview.view', 'reports.view'), ctrl.getUnifiedOperationsDashboard);
router.get('/departments/:id', authenticateUser, requireAnyPermission('ops.department.manage', 'ops.overview.view'), ctrl.getDepartmentOversight);
router.get('/approvals', authenticateUser, requireAnyPermission('ops.overview.view', 'hr.approve', 'payroll.approve', 'procurement.approve', 'finance.approve', 'finance.payments.approve'), ctrl.listPendingApprovals);
router.post('/approvals/decide', authenticateUser, requireAnyPermission('hr.approve', 'payroll.approve', 'procurement.approve', 'finance.approve', 'finance.payments.approve'), ctrl.decideApprovalItem);
router.post('/alerts/sync', authenticateUser, requirePermission('ops.alerts.manage'), ctrl.syncOperationalAlerts);
router.get('/alerts', authenticateUser, requireAnyPermission('ops.alerts.manage', 'ops.overview.view'), ctrl.listOperationalAlerts);
router.post('/alerts/:id/transition', authenticateUser, requirePermission('ops.alerts.manage'), ctrl.transitionAlert);

module.exports = router;
