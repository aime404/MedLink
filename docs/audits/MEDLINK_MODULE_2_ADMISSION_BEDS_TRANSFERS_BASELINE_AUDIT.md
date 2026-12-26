# MEDLINK — Module 2: Admission, Beds & Patient Transfers — Baseline Audit

**Audit Type:** Strictly Read-Only  
**Database Inspected:** `medlink_test` (`SELECT DATABASE() = 'medlink_test'`; production `medlink` untouched)  
**Specification:** Official MEDLINK Guidebook (Module 2: Admission, Inpatient Management, Bed Management, Patient Transfers & Discharge)

---

## 1. Existing Working Functionality Verified

1. **Admission Requests & Bed Allocation (`hospitalOps.service.js`, `hospitalOps.routes.js`)**
   - `createAdmissionRequest` and `reviewAdmissionRequest` support clinician admission requests with urgency (`routine`, `urgent`, `emergency`), preferred ward, provisional diagnosis, and ward-staff review/approval.
   - `createInpatientAdmission` locks the target bed (`FOR UPDATE`), verifies `status = 'available'`, checks active ward (`wards.is_active`), prevents double-booking (`active_occupants > 0` and duplicate `admitted` admission per visit/patient), enforces admission payment-gate clearance (`assertAdmissionClearedForServiceTx`), marks the bed `occupied`, updates `visits.bed_no`, and logs `audit_logs`.
2. **Bed Transfers (`transferInpatientBed` in `hospitalOps.service.js`)**
   - Locks `admissions` and both `from_bed_id` / `to_bed_id` in deterministic ascending ID order to prevent AB-BA deadlocks during concurrent swaps.
   - Verifies destination bed is `available`, ward is active, and no active occupant exists; enforces bed-transfer payment gate (`assertBedTransferClearedTx` with `zero_charge_reason` support); releases old bed (`available`), occupies new bed (`occupied`), updates `admissions.bed_id` and `visits.bed_no`, and records `bed_transfers` with `transferred_by` and `transferred_at`.
3. **Discharge & Bed Release (`requestInpatientDischarge`, `dischargeInpatient`)**
   - Separates discharge request (`request-discharge`) from clinical discharge execution (`discharge`).
   - Enforces financial clearance (`assertInpatientDischargeClearedTx`) with authorized exception support (`billing.clearance.approve` / `finance.payments.approve`), sets `admissions.status = 'discharged'`, `discharged_at = NOW()`, releases the bed back to `available`, clears `visits.bed_no`, and writes `audit_logs`.
4. **Inpatient Clinical Workflows & Bed-Day Billing (`inpatientBilling.service.js`)**
   - Supports inpatient `admission_notes`, `medication_administrations` (MAR), `nursing_assessments`, consumable ordering/issuance with stock reservation and payment gates, calendar-day bed accrual (`resolveBedForAdmissionDateTx` with Africa/Kigali midnight/admission/discharge/same-day-transfer rules and `hospitalization_service_id` strict tariff lookup), and `getAdmissionFinancialSummary`.
5. **Dashboards & Analytics (`dashboard.routes.js`, `BedOccupancyPage.jsx`, `AdmissionsPage.jsx`)**
   - Bed occupancy analytics endpoint (`/api/dashboard/bed-occupancy`) and UI (`BedOccupancyPage.jsx`), plus full inpatient management UI (`AdmissionsPage.jsx`).

---

## 2. Existing Test Evidence (Read-Only Execution)

- `backend/tests/stage3bInpatientBillingCompleteness.test.js`: **3/3 passed** (consumable gates, calendar-day bed accrual, strict tariff mapping, same-day transfers, scheduler catch-up).
- `backend/tests/stage9HospitalOperations.test.js`: **4/4 passed** (admission request → bed assignment → MAR/care plan/transfer → nurse blocked from discharge → doctor discharge, plus diagnostics/pharmacy/governance).
- `backend/tests/stage11ManagementOperations.test.js`: **3/3 passed** (management operations RBAC & department scoping).
- `frontend/tests/stage9Operations.test.mjs` & `frontend/tests/stage11ManagementOperations.test.mjs`: **6/6 passed** across 3 suites.

---

## 3. Identified Gaps & Findings

### Critical Findings
1. **Missing Multi-Facility Isolation in Inpatient Operations (`hospitalOps.controller.js`, `hospitalOps.service.js`)**
   - `getWardsAndBeds`, `listAdmissions`, `getAdmission`, `listAdmissionRequests`, `createAdmissionRequest`, `reviewAdmissionRequest`, `createAdmission`, `transferBed`, `requestDischarge`, and `dischargeAdmission` do **not** invoke `resolveReportFacilityScope` or filter/validate `facility_id`.
   - **Impact:** A staff member scoped to Facility A can view Facility B's wards/beds/inpatient clinical records, admit a Facility B patient into a Facility A bed (or vice versa), transfer beds across facilities, or discharge Facility B's patients.

### Important Findings
2. **Parallel Legacy Inpatient Routes in `billing.routes.js`**
   - Legacy endpoints (`/api/billing/wards-beds`, `/api/billing/beds`, `/api/billing/admissions`, `/api/billing/visits/:visitId/admit`, `/api/billing/admissions/:id/daily-bed-charge`, `/api/billing/admissions/:id/discharge`) remain active alongside `/api/ops/...`, creating RBAC/facility-scoping maintenance drift risk.
3. **Bed Housekeeping / Maintenance Lifecycle & Ward/Bed Management UI**
   - `beds.status` ENUM supports `available | occupied | maintenance | reserved | cleaning`, but `transferInpatientBed` and `dischargeInpatient` always set released beds directly to `available`. There is no controlled post-discharge `cleaning` / `maintenance` / `reserved` transition API or UI workflow.
4. **Unmapped `hospitalization_service_id` & `facility_id` on Existing `medlink_test` Beds/Wards**
   - Live query of `medlink_test` shows `3` beds (`407`, `408`, `409`) in ward `238`, all with `hospitalization_service_id = NULL` and `facility_id = NULL`. `resolveStrictBedTariffTx` safely fails closed (`402 BED_TARIFF_NOT_CONFIGURED`), so daily bed accrual cannot run on those fixtures until mapped.
5. **Admissions UI Displays Legacy `daily_bed_rate` Input**
   - `AdmissionsPage.jsx` includes a manual `daily_bed_rate` field on admission creation, whereas Stage 3B daily bed accrual strictly uses `beds.hospitalization_service_id` + `service_prices`.

### Minor Findings
6. **`getAdmissionDetail` & `listAdmissions` Performance/Pagination**
   - `getAdmissionDetail(admissionId)` calls `listAdmissions({})` (capped at `LIMIT 100`) and filters in JavaScript instead of querying `WHERE a.id = ?` directly; `listAdmissions` lacks pagination metadata.
7. **`BedOccupancyPage.jsx` Missing `Cleaning` Color Mapping**
   - `BED_COLORS` defines `Available`, `Occupied`, `Reserved`, `Maintenance`, omitting `Cleaning`.

---

## 4. Recommended Implementation Stages

- **Stage 2A (Critical Remediation & Facility Isolation):** Enforce `resolveReportFacilityScope` across all `hospitalOps` ward, bed, admission, transfer, and discharge endpoints; prevent cross-facility bed/ward/admission access and cross-facility bed transfers; fix `getAdmissionDetail` direct ID query; add facility-isolation regression tests.
- **Stage 2B (Bed Lifecycle, Housekeeping & Legacy Route Consolidation):** Add controlled bed status transitions (`cleaning`, `maintenance`, `reserved`, `available`) with RBAC and audit logging, update `AdmissionsPage.jsx` / `BedOccupancyPage.jsx` for bed lifecycle & tariff visibility, and deprecate/align duplicate `billing.routes.js` inpatient endpoints.

## 5. Final Decision

**Remediate critical issue first (Stage 2A):** Implement multi-facility isolation across `hospitalOps` inpatient endpoints before expanding Module 2 bed-lifecycle features.
