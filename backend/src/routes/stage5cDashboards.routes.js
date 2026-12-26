const express = require('express');
const { authenticateUser, requireAnyPermission, requirePermission } = require('../middleware/auth.middleware');
const ctrl = require('../controllers/stage5cDashboards.controller');

const router = express.Router();

router.get('/hr', authenticateUser, requireAnyPermission('hr.staff.view', 'hr.staff.manage', 'hr.approve'), ctrl.getHrDashboard);
router.get('/payroll', authenticateUser, requirePermission('payroll.view'), ctrl.getPayrollDashboard);
router.get('/procurement', authenticateUser, requireAnyPermission('procurement.view', 'procurement.create', 'procurement.approve', 'procurement.receive'), ctrl.getProcurementDashboard);
router.get('/suppliers-ap', authenticateUser, requireAnyPermission('finance.view', 'finance.expenses.manage', 'finance.approve', 'reports.view', 'procurement.view'), ctrl.getSupplierApDashboard);
router.get('/inventory-purchasing', authenticateUser, requireAnyPermission('inventory.view', 'procurement.view', 'finance.view'), ctrl.getInventoryPurchasingDashboard);
router.get('/export', authenticateUser, ctrl.exportDashboardReport);

module.exports = router;
