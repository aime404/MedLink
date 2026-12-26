const express = require('express');
const { authenticateUser, requireAnyPermission, requirePermission } = require('../middleware/auth.middleware');
const ctrl = require('../controllers/stage5dWorkforce.controller');

const router = express.Router();

// Module A — Shifts & Templates
router.get('/shift-templates', authenticateUser, requireAnyPermission('hr.shifts.view', 'hr.shifts.manage', 'hr.staff.view'), ctrl.listShiftTemplates);
router.post('/shift-templates', authenticateUser, requirePermission('hr.shifts.manage'), ctrl.createShiftTemplate);
router.get('/shifts', authenticateUser, requireAnyPermission('hr.shifts.view', 'hr.shifts.manage', 'hr.staff.view'), ctrl.listShiftAssignments);
router.post('/shifts', authenticateUser, requirePermission('hr.shifts.manage'), ctrl.assignShift);
router.patch('/shifts/:id/status', authenticateUser, requirePermission('hr.shifts.manage'), ctrl.updateShiftStatus);
router.post('/shifts/swap', authenticateUser, requirePermission('hr.shifts.manage'), ctrl.swapShifts);

// Module B — Staffing Targets & Coverage
router.get('/staffing-targets', authenticateUser, requireAnyPermission('hr.shifts.view', 'hr.shifts.manage'), ctrl.listStaffingTargets);
router.post('/staffing-targets', authenticateUser, requirePermission('hr.shifts.manage'), ctrl.upsertStaffingTarget);
router.get('/coverage', authenticateUser, requireAnyPermission('hr.shifts.view', 'hr.shifts.manage'), ctrl.getCoverageReport);

// Module C — Overtime Requests
router.get('/overtime', authenticateUser, requireAnyPermission('hr.staff.view', 'hr.approve', 'payroll.view'), ctrl.listOvertimeRequests);
router.post('/overtime', authenticateUser, requireAnyPermission('hr.staff.manage', 'hr.self.view'), ctrl.requestOvertime);
router.post('/overtime/:id/review', authenticateUser, requirePermission('hr.approve'), ctrl.reviewOvertime);

// Module D — Credentials & Policies
router.put('/credential-policies', authenticateUser, requireAnyPermission('hr.credentials.verify', 'hr.staff.manage'), ctrl.upsertCredentialPolicy);
router.get('/credentials', authenticateUser, requireAnyPermission('hr.staff.view', 'hr.staff.manage', 'hr.credentials.verify', 'hr.self.view'), ctrl.listCredentials);
router.post('/credentials', authenticateUser, requireAnyPermission('hr.staff.manage', 'hr.self.view'), ctrl.createCredential);
router.post('/credentials/:id/verify', authenticateUser, requirePermission('hr.credentials.verify'), ctrl.verifyCredential);

// Module E — Training & Competency
router.get('/training/programmes', authenticateUser, requireAnyPermission('hr.training.manage', 'hr.staff.view'), ctrl.listTrainingProgrammes);
router.post('/training/programmes', authenticateUser, requirePermission('hr.training.manage'), ctrl.createTrainingProgramme);
router.post('/training/sessions', authenticateUser, requirePermission('hr.training.manage'), ctrl.createTrainingSession);
router.post('/training/enrolments', authenticateUser, requirePermission('hr.training.manage'), ctrl.enrolAndUpdateTraining);
router.post('/training/competencies', authenticateUser, requirePermission('hr.training.manage'), ctrl.recordCompetencyAssessment);

// Module F — Performance Management
router.get('/performance-reviews', authenticateUser, requireAnyPermission('hr.performance.manage', 'hr.self.view'), ctrl.listPerformanceReviews);
router.post('/performance-reviews', authenticateUser, requirePermission('hr.performance.manage'), ctrl.createPerformanceReview);
router.post('/performance-reviews/:id/acknowledge', authenticateUser, requireAnyPermission('hr.self.view', 'hr.performance.manage'), ctrl.acknowledgePerformanceReview);

// Module G — Workforce Alerts
router.get('/alerts', authenticateUser, requireAnyPermission('hr.shifts.view', 'hr.staff.view', 'hr.staff.manage'), ctrl.getWorkforceAlerts);

module.exports = router;
