const express = require('express');
const { authenticateUser, requireAnyPermission, requirePermission } = require('../middleware/auth.middleware');
const ctrl = require('../controllers/procurement.controller');

const router = express.Router();

// Suppliers
router.get('/suppliers', authenticateUser, requireAnyPermission('procurement.view', 'procurement.create', 'finance.expenses.manage'), ctrl.listSuppliers);
router.post('/suppliers', authenticateUser, requireAnyPermission('procurement.create', 'finance.expenses.manage'), ctrl.registerSupplier);

// Purchase Requests
router.get('/purchase-requests', authenticateUser, requireAnyPermission('procurement.view', 'procurement.create', 'procurement.approve'), ctrl.listPurchaseRequests);
router.post('/purchase-requests', authenticateUser, requirePermission('procurement.create'), ctrl.createPurchaseRequest);
router.post('/purchase-requests/:id/review', authenticateUser, requirePermission('procurement.approve'), ctrl.reviewPurchaseRequest);

// Purchase Orders
router.get('/purchase-orders', authenticateUser, requireAnyPermission('procurement.view', 'procurement.create', 'procurement.approve', 'procurement.receive'), ctrl.listPurchaseOrders);
router.post('/purchase-orders', authenticateUser, requirePermission('procurement.create'), ctrl.createPurchaseOrder);
router.post('/purchase-orders/:id/approve', authenticateUser, requirePermission('procurement.approve'), ctrl.approvePurchaseOrder);

// Goods Received Notes (GRN) -> Inventory & AP Bill
router.get('/grns', authenticateUser, requireAnyPermission('procurement.view', 'procurement.receive', 'inventory.view'), ctrl.listGrns);
router.post('/grns', authenticateUser, requireAnyPermission('procurement.receive', 'inventory.issue'), ctrl.recordGrn);
router.post('/grns/:id/create-ap-bill', authenticateUser, requireAnyPermission('finance.expenses.manage', 'procurement.approve'), ctrl.createApBillFromGrn);

module.exports = router;
