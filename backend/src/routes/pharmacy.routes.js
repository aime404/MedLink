const express = require('express');
const { authenticateUser, requirePermission, requireAnyPermission } = require('../middleware/auth.middleware');
const pharmacyController = require('../controllers/pharmacy.controller');
const p10Controller = require('../controllers/pharmacyStageP10.controller');

const router = express.Router();

router.get(
  '/dashboard',
  authenticateUser,
  requirePermission('pharmacy.view'),
  pharmacyController.getDashboard
);

router.get(
  '/prescriptions',
  authenticateUser,
  requirePermission('pharmacy.view'),
  pharmacyController.listPrescriptions
);

router.get(
  '/prescriptions/:id',
  authenticateUser,
  requirePermission('pharmacy.view'),
  pharmacyController.getPrescriptionDetail
);

router.post(
  '/prescriptions/:id/dispense',
  authenticateUser,
  requirePermission('pharmacy.dispense'),
  pharmacyController.dispensePrescription
);

router.post(
  '/prescriptions/:id/cancel',
  authenticateUser,
  requirePermission('pharmacy.dispense'),
  pharmacyController.cancelPrescription
);

router.get(
  '/dispensations',
  authenticateUser,
  requirePermission('pharmacy.view'),
  pharmacyController.listDispensations
);

router.post(
  '/dispensations/:id/reverse',
  authenticateUser,
  requirePermission('pharmacy.dispense'),
  pharmacyController.reverseDispensation
);

router.get(
  '/drugs',
  authenticateUser,
  requirePermission('pharmacy.view'),
  pharmacyController.listDrugs
);

router.get(
  '/stock-movements',
  authenticateUser,
  requirePermission('pharmacy.view'),
  pharmacyController.listStockMovements
);

router.post(
  '/drugs/:id/adjust-stock',
  authenticateUser,
  requirePermission('pharmacy.stock.manage'),
  pharmacyController.adjustStock
);

router.post(
  '/prescriptions/:id/substitute',
  authenticateUser,
  requireAnyPermission('pharmacy.dispense', 'pharmacy.stock.manage'),
  pharmacyController.substitutePrescription
);

router.post(
  '/drugs',
  authenticateUser,
  requirePermission('pharmacy.stock.manage'),
  pharmacyController.createDrug
);

router.put(
  '/drugs/:id',
  authenticateUser,
  requirePermission('pharmacy.stock.manage'),
  pharmacyController.updateDrug
);

// Stage P10 — Multi-batch FEFO, Recalls, Controlled Drugs, OTC POS & Analytics
router.get('/batches', authenticateUser, requireAnyPermission('pharmacy.view', 'pharmacy.stock.manage'), p10Controller.listDrugBatches);
router.post('/batches', authenticateUser, requirePermission('pharmacy.stock.manage'), p10Controller.createDrugBatch);
router.post('/batches/:batchId/quarantine', authenticateUser, requirePermission('pharmacy.stock.manage'), p10Controller.quarantineOrRecallBatch);
router.get('/recalls', authenticateUser, requireAnyPermission('pharmacy.view', 'pharmacy.stock.manage'), p10Controller.listDrugRecalls);
router.post('/recalls/:recallId/verify', authenticateUser, requireAnyPermission('pharmacy.stock.manage', 'inventory.adjust.approve'), p10Controller.verifyAndDisposeRecall);
router.get('/controlled-logs', authenticateUser, requireAnyPermission('pharmacy.view', 'pharmacy.dispense', 'pharmacy.stock.manage'), p10Controller.listControlledDrugLogs);
router.get('/pos/sales', authenticateUser, requireAnyPermission('pharmacy.view', 'pharmacy.dispense', 'finance.payments.collect'), p10Controller.listPosSales);
router.post('/pos/sales', authenticateUser, requireAnyPermission('pharmacy.dispense', 'finance.payments.collect'), p10Controller.createPosSale);
router.post('/pos/sales/:id/return', authenticateUser, requireAnyPermission('pharmacy.stock.manage', 'finance.approve'), p10Controller.returnPosSale);
router.get('/analytics', authenticateUser, requireAnyPermission('pharmacy.view', 'reports.view'), p10Controller.getPharmacyAnalytics);
router.get('/prescriptions/:id/verify-qr', authenticateUser, requireAnyPermission('pharmacy.view', 'pharmacy.dispense', 'consultations.view', 'portal.self.view'), p10Controller.verifyPrescriptionQr);

module.exports = router;
