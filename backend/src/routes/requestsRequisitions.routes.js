const express = require('express');
const { authenticateUser, requirePermission, requireAnyPermission } = require('../middleware/auth.middleware');
const ctrl = require('../controllers/requestsRequisitions.controller');
const p10Ctrl = require('../controllers/pharmacyStageP10.controller');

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

// Stage P10 — Inter-Store Stock Transfers & Auto-Reorder Proposals (M02-R05 & M13-R02)
router.get('/transfers', authenticateUser, requireAnyPermission('inventory.view', 'inventory.issue', 'pharmacy.view', 'requests.view'), p10Ctrl.listStockTransfers);
router.post('/transfers', authenticateUser, requireAnyPermission('inventory.issue', 'pharmacy.stock.manage', 'requests.create'), p10Ctrl.createStockTransfer);
router.post('/transfers/:id/approve', authenticateUser, requireAnyPermission('requests.approve', 'inventory.adjust.approve', 'procurement.approve'), p10Ctrl.approveStockTransfer);
router.post('/transfers/:id/dispatch', authenticateUser, requireAnyPermission('inventory.issue', 'pharmacy.stock.manage', 'requests.fulfill'), p10Ctrl.dispatchStockTransfer);
router.post('/transfers/:id/receive', authenticateUser, requireAnyPermission('inventory.issue', 'pharmacy.stock.manage', 'requests.create'), p10Ctrl.receiveStockTransfer);
router.get('/reorder-proposals', authenticateUser, requireAnyPermission('inventory.view', 'pharmacy.view', 'procurement.view'), p10Ctrl.listAutoReorderProposals);
router.post('/reorder-proposals/generate', authenticateUser, requireAnyPermission('inventory.issue', 'pharmacy.stock.manage', 'procurement.create'), p10Ctrl.generateAutoReorderProposals);
router.post('/reorder-proposals/:id/review', authenticateUser, requireAnyPermission('procurement.create', 'procurement.approve', 'requests.approve'), p10Ctrl.reviewAutoReorderProposal);

module.exports = router;
