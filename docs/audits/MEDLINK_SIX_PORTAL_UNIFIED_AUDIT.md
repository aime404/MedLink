# MEDLINK — Six Portal Unified Audit (Phase 1: Read-Only Assessment)

**Date:** 2026-12-27  
**Project:** `/Applications/XAMPP/xamppfiles/htdocs/MedLink`  
**Database Inspected:** `medlink_test` ONLY (**production `medlink` untouched**)  
**Mode:** Strictly READ-ONLY (no source edits, no migrations, no database mutations)

---

## 1. Executive Summary

All six target MEDLINK portals exist with substantial working backend and frontend infrastructure, backed by 171 passing backend tests and 66 passing frontend tests. However, **none of the six portals should be classified as fully complete (A)** yet because of **one systemic Critical security gap** (missing multi-facility isolation across the five core Milestone 6C clinical portal controllers) and several **High/Medium role-permission, workflow-integration, and UX gaps**.

| Portal | Classification | Primary Strength | Key Blocking Gap(s) |
| --- | --- | --- | --- |
| 1. Receptionist Portal | **B** — Partially implemented | Registration, duplicate check, appointments, Google Calendar sync, check-in, portal activation | Missing facility isolation in `patients` & `visits`; no unified Receptionist landing dashboard |
| 2. Patient Portal | **B** — Partially implemented | Appointments, LiveKit telehealth, IPS, documents, invoices, RPM trends & exports | `guardian` role lacks `portal.self.view` & `portal.appointments.manage`; no online payment initiation |
| 3. Nurse Portal | **B** — Partially implemented | Triage, vitals, nursing assessments, MAR, deterioration alerts, bed transfers, RPM | Missing facility isolation in `visits.controller.js`; triage & inpatient split across `/triage` and `/admissions` |
| 4. Doctor Portal | **B** — Partially implemented | Queue, 4-state clinical clearance, consultations, Rx/orders, repeat-diagnosis alerts, LiveKit, RPM | Missing facility isolation in `consultations.controller.js`, `diagnostics.controller.js`, `pharmacy.controller.js` |
| 5. Radiology Portal | **B** — Partially implemented | Order worklist, scheduling, exam lifecycle, reports, amendments, payment gate | Missing facility isolation in `diagnostics`; `imaging` role lacks `documents.view`/`upload`; shares `LaboratoryPage.jsx`; no PACS/DICOMweb server |
| 6. Pharmacy Portal | **B** — Partially implemented | Rx queue, batch/expiry checks, partial dispense, substitution, reversals, payment gate, allergy banner | Missing facility isolation in `pharmacy`; `pharmacist` lacks `requests.view`/`create`; no automated drug-interaction engine |

---

## 2. Existing Implementation & Routes Inspected

### A. Receptionist Portal (`receptionist` — 19 permissions)
- **Frontend:** `PatientsPage.jsx` (`/patients`), `PatientProfilePage.jsx` (`/patients/:id`), `AppointmentsPage.jsx` (`/appointments`), `VisitsQueuePage.jsx` (`/visits`), `VisitDetailsPage.jsx` (`/visits/:id`). Default landing: `/patients`.
- **Backend:** `patients.routes.js`, `appointments.routes.js`, `visits.routes.js`, `patientPortal.routes.js` (`/accounts/activate`), `googleCalendar.routes.js`.
- **Verified Capabilities:** Registration with `patient_no` & QR token, National ID / demographic duplicate detection, insurance policy capture, slot-based appointments + check-in to visits, walk-in visit opening, portal account activation.

### B. Patient Portal (`patient` — 3 permissions; `guardian` — 1 permission)
- **Frontend:** `PatientPortalPage.jsx` (`/patient-portal`), `LiveKitTelehealthRoom.jsx`, `RpmTrendChart.jsx`.
- **Backend:** `patientPortal.routes.js` (`/api/portal/*`), `rpm.routes.js` (`/api/rpm/portal/*`).
- **Verified Capabilities:** Dashboard, online booking/rescheduling/cancellation, released lab/imaging results, prescriptions, invoices, document download, IPS view/PDF, LiveKit virtual consultation + consent + chat + document sharing, RPM consent/readings/trends/CSV+PDF exports/reminders.

### C. Nurse Portal (`nurse` — 28 permissions)
- **Frontend:** `TriageQueuePage.jsx` (`/triage`), `AdmissionsPage.jsx` (`/admissions`), `RpmClinicianPage.jsx` (`/rpm`), `RequestsRequisitionsPage.jsx` (`/requests-requisitions`).
- **Backend:** `visits.routes.js` (`/triage`), `hospitalOps.routes.js` (nursing assessments, MAR, care plans, bed assignment/transfers, deterioration alerts), `rpm.routes.js`.

### D. Doctor Portal (`doctor` — 46 permissions)
- **Frontend:** `DoctorWorkstationPage.jsx` (`/doctor`), `DoctorConsultationPage.jsx` (`/doctor/visits/:visitId`), `AdmissionsPage.jsx`, `RpmClinicianPage.jsx`, `ClinicalOperationsPage.jsx` (`/clinical-ops`).
- **Backend:** `consultations.routes.js`, `diagnostics.routes.js`, `pharmacy.routes.js`, `virtualConsultations.routes.js`, `rpm.routes.js`, `clinicalAlerts.routes.js`, `ips.routes.js`, `recordCorrections.routes.js`.
- **Verified Capabilities:** Privacy-safe 4-state clinical clearance badges, consultation notes/diagnoses/prescriptions/lab+imaging orders, 24h expiration & reopening, repeat-diagnosis 4th-occurrence alerts, LiveKit telehealth queue, RPM plans/alerts/interventions.

### E. Radiology Portal (`imaging` — 6 permissions)
- **Frontend:** Shares `LaboratoryPage.jsx` (`<LaboratoryPage defaultModality="imaging" />` at `/imaging`) and `DiagnosticOrderPage.jsx` (`/imaging/orders/:id`). Default landing: `/imaging`.
- **Backend:** `diagnostics.routes.js`, `diagnostics.service.js`.
- **PACS / DICOM Status:** **No PACS or DICOMweb server integration exists.** Only local binary `.dcm` file upload/download (`patientDocuments.service.js`, magic bytes `DICM` at offset 128) is implemented, and `imaging` role currently lacks `documents.view` / `documents.upload`.

### F. Pharmacy Portal (`pharmacist` — 8 permissions)
- **Frontend:** `PharmacyPage.jsx` (`/pharmacy`), `PharmacyPrescriptionPage.jsx` (`/pharmacy/prescriptions/:id`). Default landing: `/pharmacy`.
- **Backend:** `pharmacy.routes.js`, `pharmacy.service.js`.
- **Verified Capabilities:** Prescription queue, batch/expiry validation, per-item payment gate, partial/full dispensing, therapeutic substitution, reversals/returns, `drug_stock_movements` deduction, `patient_allergies` & `patient_chronic_diseases` warning banners.

---

## 3. Unified Patient Journey Audit

`Receptionist` (register/check-in) -> `Visit` (`visits`) -> `Nurse Triage` (`triage`) -> `Doctor Consultation` (`consultations`) -> `Orders/Rx` (`service_orders`, `prescriptions`) -> `Radiology/Lab` (`diagnostic_reports`) -> `Pharmacy` (`prescription_dispensations`) -> `Patient Portal` -> `Discharge/Follow-up`:
- **Consistent Linkage:** `patient_id`, `visit_id`, `consultation_id`, `service_order_id`, and `billing_events` / `invoice_items` link cleanly end-to-end without duplicate billing or duplicate orders.
- **Disconnections Found:**
  1. `guardian`-only accounts cannot open `/patient-portal` (`portal.self.view` missing from `guardian` role).
  2. `imaging` role cannot upload/view `.dcm` or radiology attachment files in `patient_documents` (`documents.view` / `documents.upload` missing).
  3. `pharmacist` role cannot raise internal pharmacy stock requests via Module 8 (`requests.view` / `requests.create` missing).

---

## 4. Security, Permissions & Priority Defects

| Severity | Finding | Evidence |
| --- | --- | --- |
| **CRITICAL** | **Missing Facility Isolation in 5 Core Portal Controllers/Services:** `patients`, `visits`, `consultations`, `diagnostics`, and `pharmacy` do not call `resolveAppointmentScope` or filter queries/mutations by `effectiveFacilityIds`. Cross-facility IDOR is possible for staff in Facility B accessing Facility A records. | `grep` confirmed zero `facilityIds`/`effectiveFacilityIds` usage in `patients.controller.js`, `visits.controller.js`, `consultations.controller.js`, `diagnostics.controller.js`, `pharmacy.controller.js`. |
| **HIGH** | **`guardian` Role Blocked from Patient Portal:** `guardian` has only `rpm.self.view`, lacking `portal.self.view` and `portal.appointments.manage`. | `medlink_test` `role_permissions` query + `AppRoutes.jsx` line 535 (`anyPermissions={['portal.self.view']}`). |
| **HIGH** | **`imaging` Role Lacks Document Permissions & Dedicated Radiology UI:** Radiologists cannot view/upload imaging attachments/DICOMs; `/imaging` shares `LaboratoryPage.jsx`; no PACS/DICOMweb integration exists. | `role_permissions` for `imaging` (6 perms, no `documents.*`); `AppRoutes.jsx` lines 257–274. |
| **MEDIUM** | **`pharmacist` Lacks Module 8 Request Permissions & Automated Drug-Interaction Checks:** Pharmacists cannot submit internal supply requests (`requests.create`); allergy warnings are display-only without automated drug-drug interaction table. | `role_permissions` for `pharmacist` (8 perms, no `requests.*`); `PharmacyPrescriptionPage.jsx` line 401. |
| **MEDIUM** | **No Unified Receptionist Home Dashboard:** Receptionist lands on `PatientsPage.jsx` and must switch across 4 pages (`/patients`, `/appointments`, `/visits`, `/billing`) for arrival/triage handoff. | `navigation.js` `getDefaultLandingPath`; `PatientsPage.jsx`. |

---

## 5. Existing Tests & Coverage

- Existing regression suite (verified prior to this read-only audit): **171/171** backend tests and **66/66** frontend tests pass, covering functional workflows of Reception, Portal, Nurse, Doctor, Radiology, and Pharmacy, **but lacking cross-facility IDOR tests** on `patients`, `visits`, `consultations`, `diagnostics`, and `pharmacy`.
- **Not executed during this audit:** No mutating tests or database writes were run to preserve the strict read-only boundary.

---

## 6. Recommended Implementation Sequence

1. **Stage P1 — Critical Multi-Facility Isolation Remediation (Priority 1):** Enforce `resolveAppointmentScope` + `effectiveFacilityIds` across `patients`, `visits`, `consultations`, `diagnostics`, and `pharmacy` controllers/services + add cross-facility IDOR regression tests.
2. **Stage P2 — Receptionist & Patient Portal Completion:** Grant `guardian` role `portal.self.view` & `portal.appointments.manage` (keeping `patient_guardians` `scope_mask` enforcement), add unified Receptionist arrival/handoff dashboard.
3. **Stage P3 — Radiology & Pharmacy Portal Completion:** Grant `imaging` `documents.view`/`documents.upload`, create dedicated Radiology Worklist & Viewer enhancements (honest local DICOM/image viewer, no fake PACS), grant `pharmacist` `requests.view`/`requests.create` + structured allergy/interaction check prompt.
4. **Stage P4 — Nurse & Doctor Portal Polish & End-to-End 6-Portal Integration Verification:** Unified Nurse shift/triage/MAR task view, cross-portal E2E journey test from Reception -> Triage -> Doctor -> Radiology -> Pharmacy -> Patient Portal.
