# MEDLINK — Stage 2C: Critical Clinical & Referral Facility Security Remediation Report

**Target Environment:** `medlink_test` ONLY (production `medlink` untouched)  
**Pre-Stage-2C Backup:** `database/backups/medlink_test_pre_stage2c_20261226.sql` (`3.6M`, SHA-256: `5f22caa0b6812e61758b79386b63778b517f51bc92d22ccace690d5d75db3dbe`)  
**Schema Migrations Added:** None required.

---

## 1. Files Modified & Endpoints Secured

- **Files Changed:**
  - `backend/src/controllers/hospitalOps.controller.js`
  - `backend/src/services/hospitalOps.service.js`
  - `backend/tests/stage2cClinicalFacilitySecurity.test.js` (new)
- **Endpoints Secured (`resolveInpatientScope` + `assertFacilityMatch`):**
  1. `GET /api/hospital-ops/referrals` (`listReferrals`)
  2. `POST /api/hospital-ops/referrals` (`createReferral`)
  3. `PATCH /api/hospital-ops/referrals/:id/status` (`updateReferralStatus`)
  4. `GET /api/hospital-ops/visits/:visitId/mar` (`listMar`)
  5. `POST /api/hospital-ops/visits/:visitId/mar` (`recordMar`)
  6. `GET /api/hospital-ops/visits/:visitId/nursing-assessments` (`listNursingAssessments`)
  7. `POST /api/hospital-ops/visits/:visitId/nursing-assessments` (`recordNursingAssessment`)
  *(Also applies to `/api/operations/...` mount.)*

---

## 2. Facility-Scope Enforcement Details

- **Referrals (`transfers`):**
  - `listReferrals` filters `COALESCE(t.facility_id, v.facility_id) IN (...)` for facility-scoped users.
  - `createReferral` validates visit facility ownership inside the transaction and persists trusted `transfers.facility_id` from `visits.facility_id`.
  - `updateReferralStatus` locks the `transfers` row (`FOR UPDATE`) and validates `COALESCE(t.facility_id, v.facility_id)` against `effFacIds` before applying updates (`403 FORBIDDEN` on cross-facility access).
- **MAR (`medication_administrations`):**
  - `listMarForVisit` and `recordMar` validate `visits.facility_id` against `effFacIds`.
  - When `prescriptionId` is supplied, `recordMar` validates both `prescriptions` facility ownership and patient ownership inside the transaction (`403` on cross-facility or cross-patient prescription).
- **Nursing Assessments (`nursing_assessments`):**
  - `listNursingAssessmentsForVisit` and `recordNursingAssessment` validate `visits.facility_id` and `expectedPatientId`/`admissionId` ownership (`403` on cross-facility access), preserving `escalation_required` and `escalated_to_doctor_id`.
- **Fail-Closed & Multi-Facility Support:**
  - Unassigned users requesting a specific `facility_id` fail closed (`403 FORBIDDEN`); authorized multi-facility users retain legitimate access across all assigned facilities.

---

## 3. Verification Results & Database Integrity

- **Stage 2C Security Suite (`backend/tests/stage2cClinicalFacilitySecurity.test.js`):** `1/1` passed — verified same-facility listing/creation/updates, `transfers.facility_id` persistence, cross-facility denial (`403`) across referrals, MAR (visit & prescription), and nursing assessments, unassigned fail-closed (`403`), multi-facility access, and `escalation_required` preservation.
- **Full Sequential Backend Suite (`cd backend && node --test --test-concurrency=1 --test-force-exit tests/*.test.js`):** **161/161 passed** across **25 suites** (`0` failed, `0` skipped), including Stage 2A, Stage 2B, Stage 2C, and Stage 9.
- **Frontend Tests & Build (`node --test frontend/tests/*.test.mjs` & `cd frontend && npm run build`):** **58/58 passed** across **16 suites**, and `vite build` succeeded.
- **Database Integrity (`medlink_test`):**
  - `SELECT DATABASE() = 'medlink_test'`
  - Pre-existing `transfers` rows with missing `facility_id`: `0` (`total_transfers = 0`)
  - `leftover_s2c_fac = 0`
  - `unbalanced_jes = 0`; Trial Balance balanced (`tb_debit = 391100.00`, `tb_credit = 391100.00`, `tb_diff = 0.00`)
  - Production `medlink` was never accessed or modified.

---

## 4. Remaining Findings (Out of Scope for Stage 2C)

- **Critical:** None.
- **Important (Deferred from Module 2C Gap Report):** External transfer ambulance billing (`extra_cost` -> `billing_events`), referral state-machine transition guards, deterioration alert notifications on `escalation_required`, and configurable hour-based LOS billing rules.
- **Minor:** Unstructured `vitals_snapshot` / `findings` text.

**Decision:** **A — VERIFIED**
