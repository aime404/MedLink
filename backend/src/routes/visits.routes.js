const express = require('express');
const {
  authenticateUser,
  requirePermission,
  requireAnyPermission,
} = require('../middleware/auth.middleware');
const visitsController = require('../controllers/visits.controller');

const router = express.Router();

// Operational dropdown metadata (active departments & doctors)
router.get(
  '/options',
  authenticateUser,
  requireAnyPermission(
    'visits.view',
    'visits.create',
    'visits.manage_queue',
    'triage.view',
    'triage.record'
  ),
  visitsController.getReferenceOptions
);

// Eligible scheduled/confirmed appointments ready for arrival check-in
router.get(
  '/eligible-appointments',
  authenticateUser,
  requireAnyPermission('visits.view', 'visits.create', 'appointments.manage'),
  visitsController.listEligibleAppointments
);

// Visits & Reception Queue listing
router.get(
  '/',
  authenticateUser,
  requireAnyPermission('visits.view', 'visits.manage_queue', 'triage.view', 'triage.record'),
  visitsController.listVisits
);

// Visit Details (includes triage history if caller holds triage.view or triage.record)
router.get(
  '/:id',
  authenticateUser,
  requireAnyPermission('visits.view', 'visits.manage_queue', 'triage.view', 'triage.record'),
  visitsController.getVisitById
);

// Open walk-in or appointment-based patient visit
router.post(
  '/',
  authenticateUser,
  requirePermission('visits.create'),
  visitsController.openVisit
);

// Reception Queue & Visit status transitions
router.patch(
  '/:id/queue',
  authenticateUser,
  requirePermission('visits.manage_queue'),
  visitsController.updateVisitQueue
);

// Nursing Triage history & entry recording
router.get(
  '/:id/triage',
  authenticateUser,
  requireAnyPermission('triage.view', 'triage.record'),
  visitsController.listVisitTriage
);
router.post(
  '/:id/triage',
  authenticateUser,
  requirePermission('triage.record'),
  visitsController.recordTriage
);

module.exports = router;
