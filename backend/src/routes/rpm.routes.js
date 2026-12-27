const express = require('express');
const rateLimit = require('express-rate-limit');
const { authenticateUser, requirePermission, requireAnyPermission } = require('../middleware/auth.middleware');
const ctrl = require('../controllers/rpm.controller');

const router = express.Router();

const deviceIngestionLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
});

// Authenticated device ingestion (X-RPM-Device-Token)
router.post('/device-ingestion/enrollments/:id/readings', deviceIngestionLimiter, ctrl.ingestDeviceReading);

// Technical provider integration endpoints (Admin / IT / Biomed — no clinical reading access)
router.get('/providers', authenticateUser, requireAnyPermission('rpm.integrations.manage', 'rpm.enrollments.view', 'rpm.self.view', 'portal.self.view'), ctrl.listProviders);
router.put('/providers/:providerCode', authenticateUser, requirePermission('rpm.integrations.manage'), ctrl.updateProvider);
router.post('/providers/:providerCode/sync', authenticateUser, requirePermission('rpm.integrations.manage'), ctrl.syncProvider);

// Clinician / Nurse / Monitoring Officer endpoints
router.get('/enrollments', authenticateUser, requirePermission('rpm.enrollments.view'), ctrl.listEnrollments);
router.post('/enrollments', authenticateUser, requirePermission('rpm.enrollments.manage'), ctrl.createEnrollment);
router.get('/enrollments/:id', authenticateUser, requirePermission('rpm.enrollments.view'), ctrl.getEnrollmentDetails);
router.post('/enrollments/:id/assign-staff', authenticateUser, requirePermission('rpm.enrollments.manage'), ctrl.assignStaff);
router.post('/enrollments/:id/plan', authenticateUser, requirePermission('rpm.enrollments.manage'), ctrl.configurePlan);
router.patch('/enrollments/:id/status', authenticateUser, requirePermission('rpm.enrollments.manage'), ctrl.updateStatus);
router.post('/enrollments/:id/consent', authenticateUser, requireAnyPermission('rpm.enrollments.manage', 'rpm.enrollments.view'), ctrl.recordStaffConsent);
router.post('/enrollments/:id/devices', authenticateUser, requirePermission('rpm.enrollments.manage'), ctrl.linkDeviceStaff);
router.post('/enrollments/:id/readings/manual', authenticateUser, requirePermission('rpm.readings.record'), ctrl.recordManualReadingStaff);

// Module 7C: Alerts, Interventions, Reminders & Missing-Readings Scheduler
router.get('/alerts', authenticateUser, requirePermission('rpm.enrollments.view'), ctrl.listAlerts);
router.get('/alerts/:alertId', authenticateUser, requirePermission('rpm.enrollments.view'), ctrl.getAlertDetails);
router.post('/alerts/:alertId/transition', authenticateUser, requireAnyPermission('rpm.enrollments.view', 'rpm.alerts.resolve'), ctrl.transitionAlert);
router.post('/alerts/:alertId/interventions', authenticateUser, requireAnyPermission('rpm.enrollments.view', 'rpm.alerts.resolve'), ctrl.recordIntervention);
router.get('/enrollments/:id/reminders', authenticateUser, requirePermission('rpm.enrollments.view'), ctrl.listEnrollmentReminders);
router.post('/enrollments/:id/reminders', authenticateUser, requirePermission('rpm.enrollments.manage'), ctrl.createReminder);
router.post('/jobs/missing-readings', authenticateUser, requireAnyPermission('rpm.enrollments.manage', 'rpm.integrations.manage'), ctrl.runMissingReadingsJob);

// Module 7D: Dashboards, Trends, Reports & Exports
router.get('/dashboard', authenticateUser, requirePermission('rpm.enrollments.view'), ctrl.getClinicianDashboard);
router.get('/enrollments/:id/trends', authenticateUser, requirePermission('rpm.readings.view'), ctrl.getPatientTrends);
router.get('/enrollments/:id/report', authenticateUser, requirePermission('rpm.enrollments.view'), ctrl.getPatientReport);
router.get('/enrollments/:id/report/export', authenticateUser, requirePermission('rpm.enrollments.view'), ctrl.exportPatientReport);
router.get('/reports/management', authenticateUser, requirePermission('rpm.reports.view'), ctrl.getManagementReport);
router.get('/reports/management/export', authenticateUser, requirePermission('rpm.reports.view'), ctrl.exportManagementReport);

// Patient / Guardian Portal endpoints
router.get('/portal/enrollments', authenticateUser, requireAnyPermission('rpm.self.view', 'portal.self.view'), ctrl.listPortalEnrollments);
router.get('/portal/enrollments/:id', authenticateUser, requireAnyPermission('rpm.self.view', 'portal.self.view'), ctrl.getPortalEnrollmentDetails);
router.get('/portal/enrollments/:id/trends', authenticateUser, requireAnyPermission('rpm.self.view', 'portal.self.view'), ctrl.getPortalTrends);
router.get('/portal/enrollments/:id/report', authenticateUser, requireAnyPermission('rpm.self.view', 'portal.self.view'), ctrl.getPortalReport);
router.get('/portal/enrollments/:id/report/export', authenticateUser, requireAnyPermission('rpm.self.view', 'portal.self.view'), ctrl.exportPortalReport);
router.post('/portal/enrollments/:id/consent', authenticateUser, requireAnyPermission('rpm.self.view', 'portal.appointments.manage'), ctrl.recordPortalConsent);
router.post('/portal/enrollments/:id/devices', authenticateUser, requireAnyPermission('rpm.self.view', 'portal.appointments.manage'), ctrl.linkDevicePortal);
router.post('/portal/enrollments/:id/readings/manual', authenticateUser, requireAnyPermission('rpm.self.view', 'portal.appointments.manage'), ctrl.recordManualReadingPortal);
router.get('/portal/alerts', authenticateUser, requireAnyPermission('rpm.self.view', 'portal.self.view'), ctrl.listPortalAlerts);
router.get('/portal/reminders', authenticateUser, requireAnyPermission('rpm.self.view', 'portal.self.view'), ctrl.listPortalReminders);
router.post('/portal/reminders/:reminderId/acknowledge', authenticateUser, requireAnyPermission('rpm.self.view', 'portal.appointments.manage'), ctrl.acknowledgePortalReminder);

module.exports = router;
