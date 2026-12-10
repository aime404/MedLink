const express = require('express');
const { authenticateUser, requirePermission } = require('../middleware/auth.middleware');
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

module.exports = router;
