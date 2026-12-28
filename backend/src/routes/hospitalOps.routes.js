const express = require('express');
const { authenticateUser, requireAnyPermission, requirePermission } = require('../middleware/auth.middleware');
const ctrl = require('../controllers/hospitalOps.controller');
const mgmtCtrl = require('../controllers/managementOperations.controller');

const router = express.Router();

// Wards, Beds, Admission Requests & Inpatient Admissions
router.get('/wards-beds', authenticateUser, requireAnyPermission('admissions.view', 'admissions.manage'), ctrl.getWardsAndBeds);
router.get('/admission-requests', authenticateUser, requireAnyPermission('admissions.view', 'admissions.create', 'admissions.manage', 'consultations.create'), ctrl.listAdmissionRequests);
router.post('/admission-requests', authenticateUser, requireAnyPermission('consultations.create', 'consultations.update', 'admissions.create'), ctrl.createAdmissionRequest);
router.post('/admission-requests/:id/review', authenticateUser, requireAnyPermission('admissions.create', 'admissions.manage'), ctrl.reviewAdmissionRequest);
router.get('/admissions', authenticateUser, requireAnyPermission('admissions.view', 'admissions.manage'), ctrl.listAdmissions);
router.get('/admissions/:id', authenticateUser, requireAnyPermission('admissions.view', 'admissions.manage'), ctrl.getAdmission);
router.post('/admissions', authenticateUser, requireAnyPermission('admissions.create', 'admissions.manage'), ctrl.createAdmission);
router.post('/admissions/:id/transfer-bed', authenticateUser, requireAnyPermission('admissions.update', 'admissions.manage'), ctrl.transferBed);
router.post('/admissions/:id/notes', authenticateUser, requireAnyPermission('admissions.update', 'admissions.manage', 'consultations.create', 'clinical.mar.record'), ctrl.addAdmissionNote);
router.post('/admissions/:id/request-discharge', authenticateUser, requireAnyPermission('admissions.create', 'admissions.manage', 'admissions.update', 'consultations.create', 'consultations.update'), ctrl.requestDischarge);
router.post('/admissions/:id/discharge', authenticateUser, requireAnyPermission('admissions.create', 'admissions.manage', 'consultations.update'), ctrl.dischargeAdmission);

// Stage 3B: Inpatient Consumables, Automated Daily Bed Accrual & Financial Visibility
router.get('/consumables', authenticateUser, requireAnyPermission('admissions.view', 'nursing.procedures.record', 'inventory.view', 'inventory.issue'), ctrl.listConsumables);
router.get('/admissions/:id/consumables', authenticateUser, requireAnyPermission('admissions.view', 'nursing.procedures.record', 'inventory.view'), ctrl.listAdmissionConsumables);
router.post('/admissions/:id/consumables/request', authenticateUser, requireAnyPermission('nursing.procedures.record', 'consultations.create', 'admissions.update'), ctrl.requestAdmissionConsumable);
router.post('/consumables/orders/:orderId/issue', authenticateUser, requireAnyPermission('inventory.issue', 'nursing.procedures.record'), ctrl.issueConsumableOrder);
router.post('/consumables/orders/:orderId/cancel', authenticateUser, requireAnyPermission('nursing.procedures.record', 'consultations.create', 'admissions.update', 'inventory.issue'), ctrl.cancelConsumableOrder);
router.get('/admissions/:id/financial-summary', authenticateUser, requireAnyPermission('admissions.view', 'finance.invoices.view', 'billing.manage'), ctrl.getAdmissionFinancialSummary);
router.post('/admissions/:id/accrue-bed-charges', authenticateUser, requireAnyPermission('finance.invoices.create', 'billing.manage', 'admissions.manage'), ctrl.accrueBedCharges);
router.post('/admissions/:id/accrue-hourly-bed-charges', authenticateUser, requireAnyPermission('finance.invoices.create', 'billing.manage', 'admissions.manage'), ctrl.accrueHourlyBedCharges);

// Medication Administration Record (MAR) & Nursing Assessments
router.get('/visits/:visitId/mar', authenticateUser, requireAnyPermission('clinical.mar.record', 'admissions.view', 'consultations.view', 'nursing.procedures.record'), ctrl.listMar);
router.post('/visits/:visitId/mar', authenticateUser, requirePermission('clinical.mar.record'), ctrl.recordMar);
router.get('/visits/:visitId/nursing-assessments', authenticateUser, requireAnyPermission('nursing.procedures.record', 'clinical.mar.record', 'admissions.view', 'consultations.view'), ctrl.listNursingAssessments);
router.post('/visits/:visitId/nursing-assessments', authenticateUser, requireAnyPermission('nursing.procedures.record', 'clinical.mar.record'), ctrl.recordNursingAssessment);

// Internal & External Referrals
router.get('/referrals', authenticateUser, requireAnyPermission('referrals.view', 'referrals.manage'), ctrl.listReferrals);
router.post('/referrals', authenticateUser, requirePermission('referrals.manage'), ctrl.createReferral);
router.patch('/referrals/:id/status', authenticateUser, requirePermission('referrals.manage'), ctrl.updateReferralStatus);

// Informed Consent & Documented Refusal
router.get('/consents', authenticateUser, requireAnyPermission('patients.view', 'consents.manage'), ctrl.listConsents);
router.post('/consents', authenticateUser, requirePermission('consents.manage'), ctrl.recordConsent);

// Clinical Incidents & Restricted Investigation
router.get('/incidents', authenticateUser, requireAnyPermission('incidents.report', 'incidents.investigate'), ctrl.listIncidents);
router.post('/incidents', authenticateUser, requirePermission('incidents.report'), ctrl.reportIncident);
router.post('/incidents/:id/investigate', authenticateUser, requirePermission('incidents.investigate'), ctrl.investigateIncident);

// Medical Certificates
router.get('/certificates', authenticateUser, requireAnyPermission('patients.view', 'certificates.issue'), ctrl.listCertificates);
router.post('/certificates', authenticateUser, requirePermission('certificates.issue'), ctrl.issueCertificate);

// Operational Reporting Summary & Stage 11 Management Operations Dashboards
router.get('/reports/summary', authenticateUser, requirePermission('reports.view'), ctrl.getOperationalReports);
router.get('/management/overview', authenticateUser, requireAnyPermission('reports.view', 'hmis.view'), mgmtCtrl.getOverview);
router.get('/management/departments', authenticateUser, requireAnyPermission('reports.view', 'hmis.view'), mgmtCtrl.getDepartments);
router.get('/management/staff-workload', authenticateUser, requireAnyPermission('reports.view', 'hmis.view', 'hr.staff.view'), mgmtCtrl.getStaffWorkload);
router.get('/management/resources', authenticateUser, requireAnyPermission('reports.view', 'hmis.view'), mgmtCtrl.getResources);
router.get('/management/export', authenticateUser, requireAnyPermission('reports.view', 'hmis.export'), mgmtCtrl.exportReport);

// Stage 2B — Bed Lifecycle, Cleaning, Maintenance & Reservations
router.get('/beds/lifecycle', authenticateUser, requireAnyPermission('beds.status.view', 'admissions.view', 'admissions.manage'), ctrl.getBedLifecycleBoard);
router.post('/beds/:bedId/cleaning', authenticateUser, requirePermission('beds.cleaning.manage'), ctrl.createBedCleaningTask);
router.post('/beds/cleaning/:taskId/start', authenticateUser, requirePermission('beds.cleaning.manage'), ctrl.startBedCleaningTask);
router.post('/beds/cleaning/:taskId/complete', authenticateUser, requirePermission('beds.cleaning.manage'), ctrl.completeBedCleaningTask);
router.post('/beds/cleaning/:taskId/verify', authenticateUser, requirePermission('beds.cleaning.verify'), ctrl.verifyBedCleaningTask);
router.post('/beds/:bedId/maintenance', authenticateUser, requirePermission('beds.maintenance.manage'), ctrl.reportBedMaintenance);
router.post('/beds/maintenance/:ticketId/start', authenticateUser, requirePermission('beds.maintenance.manage'), ctrl.startBedMaintenance);
router.post('/beds/maintenance/:ticketId/complete', authenticateUser, requirePermission('beds.maintenance.manage'), ctrl.completeBedMaintenance);
router.post('/beds/:bedId/reservations', authenticateUser, requirePermission('beds.reservations.manage'), ctrl.createBedReservation);
router.post('/beds/reservations/:reservationId/release', authenticateUser, requirePermission('beds.reservations.manage'), ctrl.releaseBedReservation);

// Stage 2D — Inpatient Deterioration Alerts & Responsible Nurse Assignment
router.get('/deterioration-alerts', authenticateUser, requireAnyPermission('clinical_alerts.deterioration.manage', 'admissions.view', 'nursing.procedures.record'), ctrl.listDeteriorationAlerts);
router.post('/deterioration-alerts/:alertId/transition', authenticateUser, requirePermission('clinical_alerts.deterioration.manage'), ctrl.transitionDeteriorationAlert);
router.get('/admissions/:id/nurse-assignments', authenticateUser, requireAnyPermission('admissions.view', 'admissions.manage', 'admissions.nurse.assign'), ctrl.listAdmissionNurseHistory);
router.post('/admissions/:id/assign-nurse', authenticateUser, requirePermission('admissions.nurse.assign'), ctrl.assignAdmissionNurse);
router.post('/nurse-assignments/:id/acknowledge', authenticateUser, requireAnyPermission('triage.record', 'nursing.procedures.record', 'clinical.mar.record', 'admissions.update', 'admissions.nurse.assign'), ctrl.acknowledgeNurseHandover);
router.get('/nurse-dashboard', authenticateUser, requireAnyPermission('triage.view', 'triage.record', 'nursing.procedures.record', 'clinical.mar.record', 'admissions.view'), ctrl.getNurseDashboard);

module.exports = router;
