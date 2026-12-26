# MEDLINK — Module 2C: Inpatient Monitoring & Patient Transfer Gap Verification

**Audit Type:** Strictly Read-Only Gap Verification  
**Database Inspected:** `medlink_test` (`SELECT DATABASE() = 'medlink_test'`; production `medlink` untouched)  
**Baseline Test Context:** Full backend suite (`160/160`, `25` suites), frontend tests (`58/58`, `16` suites), and `vite build` passed immediately prior to this read-only inspection. No files or database records were modified.

---

## 1. Internal Transfers (`bed_transfers` & `transfers`)

- **What Works:**
  - Bed-to-bed transfers (`POST /api/operations/admissions/:id/transfer-bed`, `hospitalOps.service.js::transferInpatientBed`) lock `admissions` and beds in ascending ID order, enforce `assertBedTransferClearedTx`, enforce Stage 2A facility scope, update `admissions.bed_id` and `visits.bed_no`, transition the vacated bed to `cleaning`, and log `bed_transfers` (`from_bed_id`, `to_bed_id`, `transfer_reason`, `transferred_by`, `transferred_at`).
  - Inter-department referrals (`POST /api/operations/referrals` with `referral_scope = 'internal'`, `transfers` table) record `from_department_id`, `to_department_id`, `urgency`, `reason`, `clinical_summary`, `treatment_received`, `transfer_status` (`requested | approved | in_transit | received | cancelled`), `approved_by`, `received_by`, `received_at`, and `followup_notes`.
- **Gaps Identified:**
  - **CRITICAL (Security):** `listReferrals`, `createReferral`, and `updateReferralStatus` in `hospitalOps.controller.js` (lines 274–325) and `hospitalOps.service.js` (lines 1165–1350) do **not** call `resolveInpatientScope` or `assertFacilityMatch`, and `createReferral` does not populate `transfers.facility_id` from `visits.facility_id`. Cross-facility referral/transfer reads and mutations are not blocked.
  - **IMPORTANT:** `transfers` lacks `admission_id`, `departure_at` (`in_transit` timestamp), and receiving-nurse handover confirmation; `updateReferralStatus` does not enforce valid state-machine transitions (`requested` → `approved` → `in_transit` → `received` / `cancelled`). `bed_transfers` does not record clinical handover or receiving-nurse confirmation.

---

## 2. External Transfers (`transfers` with `referral_scope = 'external'`)

- **What Works:** `createReferral` / `updateReferralStatus` capture `receiving_facility`, `receiving_service`, `contact_person`, `contact_phone`, `urgency`, `reason`, `clinical_summary`, `treatment_received`, `referred_by`, and status lifecycle (`requested`, `approved`, `in_transit`, `received`, `cancelled`).
- **Gaps Identified:**
  - **IMPORTANT:** `transfers.extra_cost` (ambulance/transfer charges) is never billed to `billing_events` / `invoices` or linked to a payer.
  - **IMPORTANT:** No structured fields or workflow for `transport_arrangements`, `accompanying_staff`, receiving-facility acceptance confirmation metadata, or auto-generated referral letter PDF/attachment bundling investigations and medications.

---

## 3. Inpatient Clinical Monitoring

- **What Works:**
  - `admission_notes` (`daily_round`, `nursing_observation`, `progress`, `discharge_plan`, `vitals_snapshot`).
  - `nursing_assessments` (`initial_nursing`, `wound_care`, `vital_observation`, `escalation`, `care_plan`, `shift_handover`, `general`, `escalation_required`, `escalated_to_doctor_id`, `handover_to_user_id`).
  - `medication_administrations` (MAR with `assertMarClearedForServiceTx` payment gate and `administered`/`missed` tracking).
  - Module 1 consultations, diagnoses, and lab/imaging orders & released results.
- **Gaps Identified:**
  - **CRITICAL (Security):** `listMar`, `recordMar`, `listNursingAssessments`, and `recordNursingAssessment` in `hospitalOps.controller.js` (lines 180–272) do **not** call `resolveInpatientScope` or `assertFacilityMatch`, allowing cross-facility access/recording on visit MAR and nursing assessment endpoints.
  - **IMPORTANT:** Setting `escalation_required = true` (or `assessment_type = 'escalation'`) in `recordNursingAssessment` does **not** dispatch a notification via `stage5fNotifications.service.js` or create an operational/deterioration alert.
  - **MINOR:** `admission_notes.vitals_snapshot` and `nursing_assessments.findings` are unstructured text/JSON rather than structured vital-sign columns with automated abnormal-range flags.

---

## 4. Admission Record Completeness

- **What Works:** `admissions` records `admitted_at`, `admitting_doctor_id`, `admission_reason`, `admission_diagnosis`, `bed_id`, `discharged_at`, `discharge_doctor_id`, `discharge_diagnosis`, `discharge_summary`, `discharge_instructions`, `discharge_requested_by/at`, and `facility_id`; `admission_requests` records `requested_by` and `reviewed_by`.
- **Gaps Identified:**
  - **IMPORTANT:** `admissions` lacks `attending_nurse_id` / nursing team attribution and receiving-nurse arrival confirmation (`arrival_confirmed_by`, `arrival_confirmed_at`); `getAdmissionDetail` does not aggregate `consultation_diagnoses`, `service_orders` (lab/imaging/procedures), or `patient_documents` directly.
  - **MINOR:** `beds` table has no `room` column (also noted in `dashboard.service.js`).

---

## 5. Billing & Clinical Continuity

- **What Works:** `inpatientBilling.service.js` implements strict calendar-day bed accrual (`resolveBedForAdmissionDateTx` + `accrueDailyBedChargeForDateTx`) with `1` charge per admission per Africa/Kigali date, same-day transfer rules, strict `hospitalization_service_id` tariff lookup, consumable stock reservation/issuance, and unified discharge clearance (`assertInpatientDischargeClearedTx`).
- **Gaps Identified:**
  - **IMPORTANT:** No hour-based length-of-stay (LOS) calculation or insurer-configured hour-based billing rule support (calendar-day accrual only).

---

## 6. Recommended Next Stage

Implement **Stage 2C: Inpatient Monitoring, Transfer Lifecycle & Facility-Scope Remediation**:
1. **Critical:** Enforce `resolveInpatientScope` + `assertFacilityMatch` on `listReferrals`, `createReferral`, `updateReferralStatus`, `listMar`, `recordMar`, `listNursingAssessments`, and `recordNursingAssessment`, and populate `transfers.facility_id`.
2. **Important:** Add state-machine validation, `admission_id`, `departure_at`, `transport_arrangements`, `accompanying_staff`, receiving-nurse confirmation, and optional ambulance/transfer `billing_events` emission to `transfers`; trigger `stage5fNotifications` deterioration alerts on `escalation_required`; add `attending_nurse_id` / arrival confirmation on `admissions` and configurable hour-based LOS billing support.

---

## 7. Final Decision

**C — Critical remediation required.**  
*(Two sets of inpatient endpoints — `referrals`/`transfers` and `mar`/`nursing-assessments` in `hospitalOps.controller.js` — currently lack Stage 2A `resolveInpatientScope` facility isolation.)*
