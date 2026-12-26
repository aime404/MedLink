# MEDLINK — MODULE 1B: PATIENT-FACING PORTAL REPORT

**Date:** 2026-12-26  
**Database:** `medlink_test` ONLY (production `medlink` untouched)  
**Git HEAD:** `c8aa995` (no commits, pushes, resets, stashes, or history edits performed)

---

## 1. Objective & Implementation Summary

Implemented the **Patient-Facing Portal** reusing existing `patient_portal_accounts`, `patient_guardians`, `roles` (`patient` id `53`), `appointments`, `visits`, `diagnostic_reports`, `prescriptions`, `invoices`, `payments`, `patient_documents` (Module 1A), and `notifications` (Stage 5F).

---

## 2. Migration & Pre-Implementation Backup

- **Pre-Module-1B Backup:** `database/backups/medlink_test_pre_module1b_20261226.sql` (`3.4M`, SHA-256: `e4d0bc2a5e94f83288bf4b015ac82bbb2bf353984bf7268d8e3971222b6c72dd`)
- **Migration 048:** `database/migrations/048_module1b_patient_portal.sql` (SHA-256: `1e59dec43373cd6adf33d6c4803dbfc138e2dc9d361460f33eeef6ee6b4029d4`, recorded in `schema_migrations` `id = 47`, applied `2026-12-26 03:04:51`).
  - Seeded `portal.self.view`, `portal.appointments.manage` (granted to `patient`), and `portal.accounts.manage` (granted to `receptionist`, `admin`).
  - Added `suspended_at` and `suspension_reason` to `patient_portal_accounts`.

---

## 3. Backend & Frontend Changes

- **Backend:**
  - `backend/src/services/patientPortal.service.js`: KYC account activation (`activatePortalAccount`), suspension/revocation with active session revocation (`setPortalAccountStatus`), strict server-side patient & active guardian scope resolution (`resolveAuthorizedPatientScope`), read-only clinical dashboard (`getPortalDashboard` returning strictly `released` diagnostic reports and excluding `restricted`/`sealed` documents), appointment booking & cancellation with patient/doctor slot conflict prevention and Stage 5F notifications, and authorized document downloads via `patientDocuments.service.js`.
  - `backend/src/controllers/patientPortal.controller.js`
  - `backend/src/routes/patientPortal.routes.js`
  - `backend/src/app.js` (mounted `/api/portal`)
- **Frontend:**
  - `frontend/src/services/patientPortalService.js`
  - `frontend/src/pages/PatientPortalPage.jsx`
  - `frontend/src/app/navigation.js` (`/patient-portal`)
  - `frontend/src/routes/AppRoutes.jsx`

---

## 4. Security Verification

Verified in `backend/tests/module1bPatientPortal.test.js`:
- Staff-only KYC activation (`doctor` blocked `403`, `receptionist` succeeded `201`).
- Guardian/dependent access enforced via active `patient_guardians` consent (`scope_mask`, `valid_from`, `expires_at`); unrelated `patient_id` blocked (`403 CROSS_PATIENT_FORBIDDEN`).
- Draft/unreleased diagnostic reports excluded from `released_results`.
- `restricted` and `sealed` documents excluded and blocked (`403 DOCUMENT_RESTRICTED`).
- Patient accounts blocked from internal staff endpoints (`/api/hr/employees`, `/api/finance/reports/trial-balance` -> `403`).
- Appointment overlap/slot conflicts blocked (`409`); cross-patient cancellation blocked (`403`).
- Account suspension revokes active `user_sessions` and denies subsequent portal requests.

---

## 5. Test & Build Results

- **Module 1B Backend Test (`backend/tests/module1bPatientPortal.test.js`):** Passed (`472ms`).
- **Full Sequential Backend Suite (`cd backend && node --test --test-concurrency=1 tests/*.test.js`):** **154/154 passed**, **25/25 suites passed**, **0 failed**, **0 cancelled**, **0 skipped** (`78967ms`).
- **Frontend Tests (`for f in frontend/tests/*.test.mjs; do node --test "$f"; done`):** **24/24 test files passed** (including `frontend/tests/module1bPatientPortal.test.mjs`).
- **Frontend Production Build (`cd frontend && npm run build`):** **Passed** (`vite build`, `9.69s`).

---

## 6. Database Integrity & Isolation

- `SELECT DATABASE()` = `medlink_test`
- `unbalanced_je` = `0`
- Trial Balance: `SUM(debit_amount) = 391100.00`, `SUM(credit_amount) = 391100.00`
- `[TEMP M1B]` remnants = `0`; `patient_portal_accounts = 0`
- Production `medlink` was never accessed or modified; `git HEAD` remains `c8aa995`.

---

## 7. Unresolved Findings & Next Step

- **Critical / Important Findings:** `0`
- Work is stopped here prior to **Module 1C**.
