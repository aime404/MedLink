const express = require('express');
const {
  authenticateUser,
  requirePermission,
  requireAnyPermission,
} = require('../middleware/auth.middleware');
const appointmentsController = require('../controllers/appointments.controller');

const router = express.Router();

// Dropdown metadata (departments, doctors, configured services)
router.get(
  '/options',
  authenticateUser,
  requireAnyPermission(
    'appointments.view',
    'appointments.create',
    'appointments.update',
    'appointments.manage',
    'visits.create'
  ),
  appointmentsController.getReferenceOptions
);

// Appointment listing & filtering
router.get(
  '/',
  authenticateUser,
  requireAnyPermission('appointments.view', 'appointments.manage', 'appointments.create'),
  appointmentsController.listAppointments
);

// Appointment details + audit trail history
router.get(
  '/:id',
  authenticateUser,
  requireAnyPermission('appointments.view', 'appointments.manage'),
  appointmentsController.getAppointmentById
);

// Create booking with duplicate / slot conflict checking
router.post(
  '/',
  authenticateUser,
  requireAnyPermission('appointments.create', 'appointments.manage'),
  appointmentsController.createAppointment
);

// Confirm, reschedule, or transition status (no_show/completed)
router.patch(
  '/:id',
  authenticateUser,
  requireAnyPermission('appointments.update', 'appointments.manage'),
  appointmentsController.updateAppointment
);

// Cancel scheduled/confirmed appointment with required reason
router.post(
  '/:id/cancel',
  authenticateUser,
  requireAnyPermission('appointments.cancel', 'appointments.manage'),
  appointmentsController.cancelAppointment
);

// Check in patient and atomically open linked visit
router.post(
  '/:id/check-in',
  authenticateUser,
  requirePermission('visits.create'),
  appointmentsController.checkInAppointment
);

module.exports = router;
