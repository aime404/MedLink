const express = require('express');
const { authenticateUser, requirePermission } = require('../middleware/auth.middleware');
const patientsController = require('../controllers/patients.controller');

const router = express.Router();

// Search & listing
router.get('/', authenticateUser, requirePermission('patients.view'), patientsController.listPatients);

// Real-time duplicate screening before registration
router.post(
  '/check-duplicates',
  authenticateUser,
  requirePermission('patients.view'),
  patientsController.checkDuplicates
);

// Patient profile & registration
router.get(
  '/:id',
  authenticateUser,
  requirePermission('patients.view'),
  patientsController.getPatientById
);
router.post(
  '/',
  authenticateUser,
  requirePermission('patients.create'),
  patientsController.createPatient
);
router.patch(
  '/:id',
  authenticateUser,
  requirePermission('patients.update'),
  patientsController.updatePatient
);

// Next-of-Kin / Emergency Contacts
router.get(
  '/:id/contacts',
  authenticateUser,
  requirePermission('patients.view'),
  patientsController.listEmergencyContacts
);
router.post(
  '/:id/contacts',
  authenticateUser,
  requirePermission('patients.update'),
  patientsController.addEmergencyContact
);
router.patch(
  '/:id/contacts/:contactId',
  authenticateUser,
  requirePermission('patients.update'),
  patientsController.updateEmergencyContact
);
router.delete(
  '/:id/contacts/:contactId',
  authenticateUser,
  requirePermission('patients.update'),
  patientsController.deleteEmergencyContact
);

// Patient History & Related Clinical/Billing Records
router.get(
  '/:id/history',
  authenticateUser,
  requirePermission('patients.view'),
  patientsController.getPatientHistory
);

// Stage P11 — Patient Immunizations (M01-R09)
router.get(
  '/:id/immunizations',
  authenticateUser,
  requirePermission('patients.view'),
  patientsController.listImmunizations
);
router.post(
  '/:id/immunizations',
  authenticateUser,
  requirePermission('patients.update'),
  patientsController.recordImmunization
);
router.post(
  '/:id/immunizations/:immId/cancel',
  authenticateUser,
  requirePermission('patients.update'),
  patientsController.cancelImmunization
);

module.exports = router;
