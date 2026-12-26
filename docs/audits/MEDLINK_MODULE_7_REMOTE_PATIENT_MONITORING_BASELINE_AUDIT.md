# MEDLINK — Module 7A: Remote Patient Monitoring (RPM) Baseline Audit

**Date:** 2026-12-26  
**Database:** `medlink_test` ONLY (production `medlink` untouched)  
**Authoritative Specification:** `/Users/aime/Downloads/DOCS/MEDLINK GUIDEBOOK-1.pdf` (Module 7, pages 45–48)  
**Audit Mode:** Strictly READ-ONLY (no migrations, no source edits, no package installs)  
**Decision:** **B — VERIFIED WITH FOLLOW-UPS** (Strong reusable platform foundations exist across RBAC, facility scoping, portal auth, consents, alerts, notifications, and clinical vitals, while dedicated Module 7 RPM workflows, tables, and device integrations are **not yet implemented**.)

---

## 1. Executive Summary

MEDLINK currently has **no dedicated Remote Patient Monitoring (RPM) module**. There are no RPM database tables, no RPM API routes/services, no device-linking or wearable/CGM/Bluetooth integrations, and no RPM clinician or patient dashboards. However, substantial **reusable hospital infrastructure** already exists from Modules 1–6 and Stages 2–5 (`triage`, `nursing_assessments`, `operational_alerts`, `notifications`, `automation_jobs`, `appointment_reminder_policies`, `patient_consents`, `clinical_retention_policies`, `patient_portal_accounts`, `patient_guardians`, `audit_logs`, and `recharts`). Building Module 7 on top of these existing services avoids duplication and preserves MEDLINK's security, RBAC, and multi-facility invariants.

---

## 2. Guidebook Compliance Matrix (Module 7, pp. 45–48)

### A. Health Parameters (`7.1`)

| Parameter | Manual Recording | Device-Generated | External Platform | Trends | Configurable Thresholds | Alert Generation | Current Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Heart Rate | Visit-only (`triage.heart_rate`) | No | No | No | No | Inpatient deterioration only (Stage 2D) | **Partial (In-visit only)** |
| Blood Pressure (Sys/Dia) | Visit-only (`triage.bp_systolic`, `bp_diastolic`) | No | No | No | No | Inpatient deterioration only | **Partial (In-visit only)** |
| Blood Oxygen (SpO2) | Visit-only (`triage.spo2`) | No | No | No | No | Inpatient deterioration only | **Partial (In-visit only)** |
| Body Temperature | Visit-only (`triage.temperature`) | No | No | No | No | Inpatient deterioration only | **Partial (In-visit only)** |
| Respiratory Rate | Visit-only (`triage.resp_rate`) | No | No | No | No | Inpatient deterioration only | **Partial (In-visit only)** |
| Blood Glucose / CGM | No | No | No | No | No | No | **Not Implemented** |
| Physical Activity & Movement | No | No | No | No | No | No | **Not Implemented** |
| Sleep Patterns | No | No | No | No | No | No | **Not Implemented** |
| Falls & Inactivity | No | No | No | No | No | No | **Not Implemented** |
| Stress Indicators (as estimates) | No | No | No | No | No | No | **Not Implemented** |
| Medication Reminders | No (Rx exists, no patient reminder/ack loop) | N/A | No | N/A | No | No | **Not Implemented** |
| Appointment Reminders | Policy exists (`appointment_reminder_policies`) | N/A | Mock/configurable (`notification_provider_configs`) | N/A | Yes | Yes (Stage 5F) | **Partial (Appointments only)** |
| GPS Location (consented emergency only) | No | No | No | No | No | No | **Not Implemented** |

### B. Monitoring Workflow (`7.2`)

1. Clinician enrolls patient & records monitored condition: **Not Implemented**
2. Clinician creates monitoring plan & patient-specific thresholds: **Not Implemented**
3. Compatible device linked to patient: **Not Implemented**
4. Secure device reading ingestion & duplicate prevention: **Not Implemented**
5. Current/historical readings & trends + missing/delayed detection: **Not Implemented**
6. Threshold abnormality alerts & clinician/care-team notification: **Reusable alert/notification engine exists** (`operational_alerts`, `notifications`), **RPM trigger not implemented**
7. Clinical assessment, intervention, treatment adjustment & follow-up: **Visit consultation/orders exist**, **RPM alert-to-intervention linkage not implemented**
8. Patient-level & facility-level RPM reports: **Not Implemented**

### C. User Roles, Security & Clinical Safety (`7.3`)

- **RBAC & Multi-Facility Isolation:** Existing `authenticateUser`, `requirePermission`, `facility_id` scoping, and `patient_portal_accounts`/`patient_guardians` ownership checks are mature and reusable; RPM-specific permissions do not yet exist.
- **Data Quality & Safety:** `triage` lacks source attribution (`manual` vs `device`), measurement vs received timestamps, explicit units per reading, device quality/validation flags (e.g., smartwatch BP disclaimer), duplicate ingestion keys, and non-diagnostic disclaimers for alerts/stress/AI estimates and emergency guidance.

---

## 3. Existing Implementation & Reusable Infrastructure

- **Vitals & Clinical Assessments:** `triage` and `nursing_assessments` tables; [visits.service.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/visits.service.js).
- **Alerts & Escalation:** `operational_alerts` + `operational_alert_events` (deduplicated via `unresolved_key`, facility/department scoped, `open`/`acknowledged`/`escalated`/`resolved`).
- **Notifications & Reminders:** `notifications`, `notification_deliveries`, `notification_preferences`, `notification_provider_configs` (`email`/`sms`, currently `mock` provider by default), `appointment_reminder_policies`.
- **Background Scheduler:** `automation_jobs` + `automation_job_runs` (reusable for missing/delayed RPM reading checks).
- **Consent, Retention & Audit:** `patient_consents`, `virtual_consultation_consents` (consent + withdrawal pattern), `clinical_retention_policies`, `audit_logs`.
- **Portals & Charts:** [PatientPortalPage.jsx](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/frontend/src/pages/PatientPortalPage.jsx), [DoctorWorkstationPage.jsx](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/frontend/src/pages/DoctorWorkstationPage.jsx), and `recharts ^3.11.3` in [frontend/package.json](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/frontend/package.json).

---

## 4. Database & API Findings

- Inspected `medlink_test` (`SHOW TABLES`): **0 RPM tables** exist.
- Inspected [backend/src/routes/](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/routes): **0 RPM route modules** exist.

---

## 5. Device Integration Status

| Platform / Device | Status | Notes |
| --- | --- | --- |
| Apple Health / HealthKit | **Unsupported / Not Implemented** | No iOS bridge or webhook ingestion endpoint; no SDKs in `package.json`. |
| Google Health Connect | **Unsupported / Not Implemented** | No Android/cloud sync adapter or ingestion endpoint. |
| Fitbit | **Unsupported / Not Implemented** | No OAuth/webhook integration or credentials. |
| Garmin | **Unsupported / Not Implemented** | No Garmin Health API integration or credentials. |
| Bluetooth Blood Pressure Monitors | **Unsupported / Not Implemented** | No Web Bluetooth / gateway ingestion or validation metadata. |
| Glucose Meters & CGMs | **Unsupported / Not Implemented** | No glucose parameter storage or CGM trend ingestion. |

---

## 6. Security & Clinical Safety Findings

- **Not Implemented (Module 7 Gaps):**
  - No RPM enrollment/plan/threshold authorization or permissions.
  - No device authentication, HMAC/token ingestion verification, or idempotency/duplicate-reading guard.
  - No RPM consent / withdrawal enforcement or GPS emergency-only consent & break-glass restriction.
  - No measurement-timestamp vs received-timestamp separation, explicit unit validation, or device quality/validation metadata (including smartwatch BP non-validated warning).
  - No missing/delayed reading detection job or non-diagnostic / emergency-services guidance banner.
- **Verified Safe Baseline:** No existing cross-patient or cross-facility RPM leaks exist because no RPM endpoints are exposed yet; existing portal, consultation, and alert services enforce RBAC and facility scoping.

---

## 7. Test Results (Read-Only Baseline Run)

Ran relevant existing backend tests on `medlink_test` (`node --test --test-force-exit tests/visits.test.js tests/stage5fNotificationsAutomation.test.js tests/stage2dTransfersClinicalMonitoring.test.js`):
- **6/6 passed** (`0` failures).
- **Missing RPM test coverage:** Patient isolation, facility isolation, device auth, reading ingestion, duplicate prevention, threshold evaluation, alert delivery, consent withdrawal, clinical intervention documentation, and delayed/missing reading detection.

---

## 8. Missing Functionality & 9. Recommended Staged Implementation Plan

1. **Module 7B — RPM Core Foundation, Enrollment, Thresholds & Manual/API Reading Ingestion:**
   - Additive migration for `rpm_enrollments`, `rpm_plans`, `rpm_thresholds`, `rpm_devices`, `rpm_readings` (with `source_type`, `measured_at`, `received_at`, `unit`, `quality_flag`, `device_validated`, `idempotency_key`), `rpm_consents` (including separate `gps_emergency_consented` flag), and `rpm_interventions`.
   - Reuse `operational_alerts`, `notifications`, `audit_logs`, and `patient_portal_accounts`.
2. **Module 7C — Threshold Engine, Missing-Reading Scheduler, Medication Reminders & Clinical Interventions:**
   - Threshold evaluation on ingestion -> `operational_alerts` + clinician notifications; `automation_jobs` check for missing/delayed readings; medication reminder schedule + patient acknowledgement; clinician assessment/intervention documentation linked to follow-up appointments.
3. **Module 7D — Patient/Clinician/Management Dashboards, Reports & Device Connector Adapters:**
   - Trend charts (`recharts`), adherence & unresolved-alert facility reports, non-diagnostic/emergency disclaimers, and authenticated device-platform webhook/adapter framework (explicitly gated by external credentials).

---

## 10. Critical Blockers

- **None** for starting Module 7B design/implementation on `medlink_test`. External wearable/CGM cloud integrations require vendor developer credentials if live vendor sync is desired beyond authenticated MEDLINK ingestion APIs.
