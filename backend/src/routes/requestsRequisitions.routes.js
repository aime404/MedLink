const express = require('express');
const { authenticateUser, requirePermission, requireAnyPermission } = require('../middleware/auth.middleware');
const ctrl = require('../controllers/requestsRequisitions.controller');

const router = express.Router();

router.get('/dashboard', authenticateUser, requireAnyPermission('requests.view', 'procurement.view'), ctrl.getDashboard);

// Section 8.1 Internal Requests
router.get('/requests', authenticateUser, requireAnyPermission('requests.view', 'requests.create', 'requests.approve', 'requests.fulfill'), ctrl.listRequests);
router.post('/requests', authenticateUser, requirePermission('requests.create'), ctrl.createRequest);
router.get('/requests/:id', authenticateUser, requireAnyPermission('requests.view', 'requests.create', 'requests.approve', 'requests.fulfill'), ctrl.getRequestDetails);
router.post('/requests/:id/submit', authenticateUser, requirePermission('requests.create'), ctrl.submitRequest);
router.post('/requests/:id/review', authenticateUser, requirePermission('requests.approve'), ctrl.reviewRequest);
router.post('/requests/:id/cancel', authenticateUser, requirePermission('requests.create'), ctrl.cancelRequest);
router.post('/requests/:id/fulfill', authenticateUser, requirePermission('requests.fulfill'), ctrl.fulfillRequest);

// Section 8.2 Requisitions & Reviews
router.post('/requests/:id/requisition', authenticateUser, requireAnyPermission('requests.fulfill', 'procurement.create'), ctrl.createShortageRequisition);
router.post('/requisitions/:prId/finance-review', authenticateUser, requirePermission('requisitions.finance_review'), ctrl.financeReviewRequisition);
router.post('/requisitions/:prId/procurement-review', authenticateUser, requirePermission('requisitions.procurement_review'), ctrl.procurementReviewRequisition);
router.post('/requisitions/:prId/approve', authenticateUser, requireAnyPermission('requisitions.approve', 'procurement.approve'), ctrl.mdApproveRequisition);

// PO Supplier Tracking
router.patch('/purchase-orders/:poId/supplier-status', authenticateUser, requireAnyPermission('procurement.create', 'procurement.approve'), ctrl.updatePoSupplierStatus);

module.exports = router;
