const express = require('express');
const {
  authenticateUser,
  requireAdmin,
  requirePermission,
  requireAnyPermission,
} = require('../middleware/auth.middleware');
const dashboardController = require('../controllers/dashboard.controller');

const router = express.Router();

// Consolidated administrator overview (admin only)
router.get('/overview', authenticateUser, requireAdmin, dashboardController.getOverview);

// Appointments analytics (reports.view OR appointments.manage)
router.get(
  '/appointments',
  authenticateUser,
  requireAnyPermission('reports.view', 'appointments.manage'),
  dashboardController.getAppointments
);

// Revenue & financial analytics (BOTH reports.view AND billing.manage required)
router.get(
  '/revenue',
  authenticateUser,
  requirePermission('reports.view', 'billing.manage'),
  dashboardController.getRevenue
);

// Bed occupancy analytics (reports.view OR admissions.manage)
router.get(
  '/bed-occupancy',
  authenticateUser,
  requireAnyPermission('reports.view', 'admissions.manage'),
  dashboardController.getBedOccupancy
);

module.exports = router;
