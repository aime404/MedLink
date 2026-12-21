const express = require('express');
const {
  authenticateUser,
  requirePermission,
  requireAnyPermission,
} = require('../middleware/auth.middleware');
const diagnosticsController = require('../controllers/diagnostics.controller');

const router = express.Router();

// Combined diagnostics summary (filtered per caller's lab.view / imaging.view)
router.get(
  '/dashboard',
  authenticateUser,
  requireAnyPermission('lab.view', 'imaging.view'),
  diagnosticsController.getDashboard
);

// Laboratory workflow endpoints
router.get(
  '/lab/orders',
  authenticateUser,
  requirePermission('lab.view'),
  diagnosticsController.listLabOrders
);

router.get(
  '/lab/orders/:id',
  authenticateUser,
  requirePermission('lab.view'),
  diagnosticsController.getLabOrderDetail
);

router.patch(
  '/lab/orders/:id/priority',
  authenticateUser,
  requireAnyPermission('lab.specimen', 'lab.result', 'lab.verify'),
  diagnosticsController.updateLabPriority
);

router.post(
  '/lab/orders/:id/specimens',
  authenticateUser,
  requirePermission('lab.specimen'),
  diagnosticsController.registerSpecimen
);

router.post(
  '/lab/specimens/:specimenId/reject',
  authenticateUser,
  requirePermission('lab.specimen'),
  diagnosticsController.rejectSpecimen
);

router.put(
  '/lab/orders/:id/result',
  authenticateUser,
  requirePermission('lab.result'),
  diagnosticsController.enterLabResult
);

router.post(
  '/lab/orders/:id/verify',
  authenticateUser,
  requirePermission('lab.verify'),
  diagnosticsController.verifyLabResult
);

router.post(
  '/lab/orders/:id/release',
  authenticateUser,
  requirePermission('lab.release'),
  diagnosticsController.releaseLabResult
);

router.post(
  '/lab/orders/:id/cancel',
  authenticateUser,
  requireAnyPermission('lab.cancel', 'lab.verify'),
  diagnosticsController.cancelLabOrder
);

// Imaging / Radiology workflow endpoints
router.get(
  '/imaging/orders',
  authenticateUser,
  requirePermission('imaging.view'),
  diagnosticsController.listImagingOrders
);

router.get(
  '/imaging/orders/:id',
  authenticateUser,
  requirePermission('imaging.view'),
  diagnosticsController.getImagingOrderDetail
);

router.patch(
  '/imaging/orders/:id/priority',
  authenticateUser,
  requireAnyPermission('imaging.report', 'imaging.verify'),
  diagnosticsController.updateImagingPriority
);

router.post(
  '/imaging/orders/:id/schedule',
  authenticateUser,
  requirePermission('imaging.report'),
  diagnosticsController.scheduleImagingOrder
);

router.post(
  '/imaging/orders/:id/start',
  authenticateUser,
  requirePermission('imaging.report'),
  diagnosticsController.startImagingExam
);

router.post(
  '/imaging/orders/:id/complete-exam',
  authenticateUser,
  requirePermission('imaging.report'),
  diagnosticsController.completeImagingExam
);

router.put(
  '/imaging/orders/:id/report',
  authenticateUser,
  requirePermission('imaging.report'),
  diagnosticsController.enterImagingReport
);

router.post(
  '/imaging/orders/:id/verify-release',
  authenticateUser,
  requirePermission('imaging.verify'),
  diagnosticsController.verifyAndReleaseImagingReport
);

router.post(
  '/imaging/orders/:id/cancel',
  authenticateUser,
  requireAnyPermission('imaging.report', 'imaging.verify'),
  diagnosticsController.cancelImagingOrder
);

router.post(
  '/reports/:id/acknowledge-critical',
  authenticateUser,
  requireAnyPermission('consultations.create', 'consultations.update', 'lab.release', 'imaging.verify'),
  diagnosticsController.acknowledgeCriticalResult
);

router.post(
  '/reports/:id/amend',
  authenticateUser,
  requireAnyPermission('lab.verify', 'lab.release', 'imaging.verify'),
  diagnosticsController.amendDiagnosticReport
);

module.exports = router;
