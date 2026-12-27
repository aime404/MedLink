const express = require('express');
const {
  authenticateUser,
  requirePermission,
  requireAnyPermission,
} = require('../middleware/auth.middleware');
const consultationsController = require('../controllers/consultations.controller');

const router = express.Router();

// Doctor queue & reference catalogs (diagnoses, drugs, services)
router.get(
  '/catalogs',
  authenticateUser,
  requireAnyPermission(
    'consultations.view',
    'consultations.create',
    'prescriptions.create',
    'orders.create'
  ),
  consultationsController.getClinicalCatalogs
);

router.get(
  '/doctor-queue',
  authenticateUser,
  requireAnyPermission('consultations.create', 'consultations.update'),
  consultationsController.listDoctorQueue
);

// Visit clinical workspace (visit + patient allergies + triage + prior visits + consultations + prescriptions + orders)
router.get(
  '/visits/:visitId/workspace',
  authenticateUser,
  requirePermission('consultations.view'),
  consultationsController.getVisitClinicalWorkspace
);

// Doctor consultation CRUD, finalization & immutable amendment trail
router.get(
  '/consultations/:id',
  authenticateUser,
  requirePermission('consultations.view'),
  consultationsController.getConsultationById
);

router.post(
  '/visits/:visitId/consultations',
  authenticateUser,
  requirePermission('consultations.create'),
  consultationsController.createConsultation
);

router.patch(
  '/consultations/:id',
  authenticateUser,
  requirePermission('consultations.update'),
  consultationsController.updateConsultation
);

router.post(
  '/consultations/:id/finalize',
  authenticateUser,
  requirePermission('consultations.update'),
  consultationsController.finalizeConsultation
);

router.post(
  '/consultations/:id/amend',
  authenticateUser,
  requirePermission('consultations.update'),
  consultationsController.amendConsultation
);

router.post(
  '/consultations/:id/reopen',
  authenticateUser,
  requirePermission('consultations.reopen'),
  consultationsController.reopenConsultation
);

router.get(
  '/consultations/:id/lifecycle',
  authenticateUser,
  requirePermission('consultations.view'),
  consultationsController.getConsultationLifecycle
);

// Diagnosis attachment, classification update & removal on consultation
router.post(
  '/consultations/:id/diagnoses',
  authenticateUser,
  requirePermission('consultations.create'),
  consultationsController.addDiagnosis
);

router.patch(
  '/consultations/:id/diagnoses/:diagnosisId',
  authenticateUser,
  requirePermission('consultations.update'),
  consultationsController.updateDiagnosis
);

router.delete(
  '/consultations/:id/diagnoses/:diagnosisId',
  authenticateUser,
  requirePermission('consultations.update'),
  consultationsController.removeDiagnosis
);

// Prescriptions & Lab/Imaging Service Orders
router.post(
  '/visits/:visitId/prescriptions',
  authenticateUser,
  requirePermission('prescriptions.create'),
  consultationsController.createPrescription
);

router.post(
  '/prescriptions/:id/cancel',
  authenticateUser,
  requirePermission('prescriptions.create'),
  consultationsController.cancelPrescription
);

router.post(
  '/visits/:visitId/service-orders',
  authenticateUser,
  requirePermission('orders.create'),
  consultationsController.createServiceOrder
);

router.post(
  '/visits/:visitId/nursing-procedures',
  authenticateUser,
  requireAnyPermission('nursing.procedures.record', 'billing.manage'),
  consultationsController.recordNursingProcedure
);

router.post(
  '/service-orders/:id/complete',
  authenticateUser,
  requireAnyPermission('nursing.procedures.record', 'consultations.create', 'consultations.update', 'orders.create'),
  consultationsController.completeServiceOrderProcedure
);

router.post(
  '/service-orders/:id/cancel',
  authenticateUser,
  requirePermission('orders.create'),
  consultationsController.cancelServiceOrder
);

router.get(
  '/visits/:visitId/service-orders/:orderId/report',
  authenticateUser,
  requirePermission('consultations.view'),
  consultationsController.getReleasedServiceOrderReport
);

// Complete consultation & close outpatient visit cleanly
router.post(
  '/visits/:visitId/complete',
  authenticateUser,
  requirePermission('consultations.update'),
  consultationsController.completeConsultationVisit
);

router.get(
  '/doctor-dashboard',
  authenticateUser,
  requirePermission('consultations.view'),
  consultationsController.getDoctorDashboard
);

module.exports = router;
