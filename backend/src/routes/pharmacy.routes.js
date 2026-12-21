const express = require('express');
const { authenticateUser, requirePermission, requireAnyPermission } = require('../middleware/auth.middleware');
const pharmacyController = require('../controllers/pharmacy.controller');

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

module.exports = router;
