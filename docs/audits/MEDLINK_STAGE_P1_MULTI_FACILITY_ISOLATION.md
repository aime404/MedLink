# MEDLINK — STAGE P1: CRITICAL MULTI-FACILITY ISOLATION REMEDIATION REPORT

**Date:** 2026-12-27  
**Project:** `/Applications/XAMPP/xamppfiles/htdocs/MedLink`  
**Database:** `medlink_test` ONLY (Production `medlink` untouched)  
**Pre-Implementation Backup:** `database/backups/medlink_test_pre_stage_p1_20261227.sql` (`4.0M`, SHA-256: `85677e991eb9ac0733f3c1a65a2f79a904dc163b0b7163ce48bd3d84ddc22fd8`)  
**Classification:** **A — PASSED & VERIFIED**

---

## 1. Scope & Objective

Remediate missing server-side facility isolation across the five core clinical portal controllers and their supporting services, reusing MEDLINK's existing `resolveAppointmentScope` and `reportScope.service.js` helpers without weakening RBAC, payment gates, audit logging, or existing test contracts.

---

## 2. Implemented Changes

### A. Shared Facility Scope Helpers (`backend/src/services/reportScope.service.js`)
Added and exported reusable entity-to-facility assertion helpers:
- `assertFacilityAccess(effectiveFacilityIds, targetFacilityId, message)`
- `assertPatientFacilityScope(db, patientId, effectiveFacilityIds)`
- `assertVisitFacilityScope(db, visitId, effectiveFacilityIds)`
- `assertConsultationFacilityScope(db, consultationId, effectiveFacilityIds)`
- `assertOrderFacilityScope(db, orderId, effectiveFacilityIds)`
- `assertReportFacilityScope(db, reportId, effectiveFacilityIds)`
- `assertPrescriptionFacilityScope(db, prescriptionId, effectiveFacilityIds)`
- `assertDispensationFacilityScope(db, dispensationId, effectiveFacilityIds)`
- `assertSpecimenFacilityScope(db, specimenId, effectiveFacilityIds)`

Each helper is a no-op when `effectiveFacilityIds` is `null` (`org_wide` or legacy unassigned test harness users), preserves `404` behavior when the target ID does not exist, and throws `403 FORBIDDEN` when a facility-scoped actor attempts cross-facility access.

### B. Patients (`patients.controller.js` + `patients.service.js`)
- Scoped `listPatients` and `checkDuplicates` (`findDuplicateCandidates`) to `p.registered_facility_id IN (...)` when `facilityIds` is an array.
- Enforced `resolveAppointmentScope` on `createPatient`, `listPatients`, `checkDuplicates`, `getPatientById`, `updatePatient`, `listEmergencyContacts`, `addEmergencyContact`, `updateEmergencyContact`, `deleteEmergencyContact`, and `getPatientHistory`.
- Enforced `assertPatientFacilityScope` on all single-patient and nested emergency-contact/history operations, and validated target `registered_facility_id` on `createPatient`/`updatePatient`.

### C. Visits & Triage (`visits.controller.js` + `visits.service.js`)
- Scoped `listVisits` (`v.facility_id IN (...)` and `vq.department_id IN (...)`) and `listEligibleAppointments` (`a.facility_id IN (...)`).
- Enforced `resolveAppointmentScope` + `assertPatientFacilityScope` / `assertVisitFacilityScope` on `getReferenceOptions`, `listEligibleAppointments`, `listVisits`, `getVisitById`, `openVisit`, `updateVisitQueue`, `listVisitTriage`, and `recordTriage`.

### D. Consultations & Clinical (`consultations.controller.js` + `consultations.service.js`)
- Scoped `listDoctorQueue` (`v.facility_id IN (...)` and `vq.department_id IN (...)`).
- Enforced `resolveAppointmentScope` + `assertVisitFacilityScope` / `assertConsultationFacilityScope` / `assertOrderFacilityScope` / `assertPrescriptionFacilityScope` across all 19 clinical endpoints (`listDoctorQueue`, `getVisitClinicalWorkspace`, `getConsultationById`, `createConsultation`, `updateConsultation`, `finalizeConsultation`, `amendConsultation`, `addDiagnosis`, `updateDiagnosis`, `removeDiagnosis`, `createPrescription`, `cancelPrescription`, `createServiceOrder`, `cancelServiceOrder`, `getReleasedServiceOrderReport`, `reopenConsultation`, `getConsultationLifecycle`, `completeConsultationVisit`, `recordNursingProcedure`, `completeServiceOrderProcedure`).

### E. Diagnostics — Lab & Imaging (`diagnostics.controller.js` + `diagnostics.service.js`)
- Scoped `getDiagnosticsDashboard` and `listDiagnosticOrders` to `v.facility_id IN (...)` for facility-scoped users (preserving exact SQL for `facilityIds === null`).
- Enforced `resolveAppointmentScope` + `assertOrderFacilityScope` / `assertSpecimenFacilityScope` / `assertReportFacilityScope` across all 17 diagnostic endpoints (`getDashboard`, `listOrders`, `getOrderDetail`, `updatePriority`, `registerSpecimen`, `rejectSpecimen`, `enterLabResult`, `verifyLabResult`, `releaseLabResult`, `scheduleImagingOrder`, `enterImagingReport`, `verifyAndReleaseImagingReport`, `startImagingExam`, `completeImagingExam`, `cancelOrder`, `acknowledgeCriticalResult`, `amendDiagnosticReport`).

### F. Pharmacy (`pharmacy.controller.js` + `pharmacy.service.js`)
- Scoped `getPharmacyDashboard` (prescription counts, today's dispensations, recent dispensations), `listPharmacyPrescriptions`, and `listDispensations` to `v.facility_id IN (...)` for facility-scoped users (preserving exact SQL for `facilityIds === null`).
- Enforced `resolveAppointmentScope` + `assertPrescriptionFacilityScope` / `assertDispensationFacilityScope` across `getDashboard`, `listPrescriptions`, `getPrescriptionDetail`, `dispensePrescription`, `reverseDispensation`, `listDispensations`, `cancelPrescription`, and `substitutePrescription`.

---

## 3. Verification Results

- **Stage P1 Focused Isolation Suite:** `cd backend && node --test --test-force-exit tests/stageP1MultiFacilityIsolation.test.js` -> **1/1 passed** (covers authorized single-facility, multi-facility, manipulated `facility_id`, and cross-facility IDOR `403` across all 5 modules).
- **Full Sequential Backend Suite:** `cd backend && node --test --test-concurrency=1 --test-force-exit tests/*.test.js` -> **172/172 passed, 0 failed** across 25 suites.
- **Frontend Tests:** `node --test frontend/tests/*.test.mjs` -> **66/66 passed, 0 failed** across 16 suites.
- **Frontend Production Build:** `cd frontend && npm run build` -> **succeeded** (`vite build`, 28.55s).
- **Database Integrity (`medlink_test`):**
  - `SELECT DATABASE()` -> `medlink_test`
  - Trial Balance (`journal_entry_lines` joined `journal_entries` where `status = 'posted'`): `tb_debit = 205800.00`, `tb_credit = 205800.00`
  - `unbalanced_jes = 0`

---

## 4. Non-P1 Follow-Ups Preserved for Subsequent Stages

The following items from the Six-Portal Unified Audit remain intentionally outside Stage P1 scope and are scheduled for Stage P2+:
1. **Stage P2 — Receptionist & Patient Portal Completion:** Guardian role portal permissions (`portal.self.view`, `portal.appointments.manage`) and unified Receptionist arrival/handoff dashboard.
2. **Stage P3 — Imaging & Pharmacy Portal Completion:** Imaging document upload/DICOM attachment permissions and Pharmacy interaction/stock-requisition integration.
