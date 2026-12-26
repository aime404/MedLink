# MEDLINK — Stage 2B: Bed Lifecycle, Housekeeping & Inpatient Route Consolidation Report

**Target Environment:** `medlink_test` ONLY (production `medlink` untouched)  
**Pre-Stage-2B Backup:** `database/backups/medlink_test_pre_stage2b_20261226.sql` (`3.5M`, SHA-256: `da704adc229dece9ff454d1e3ee9b84697fa783acf29ccb9523504c26fe677e3`)  
**Migration:** `database/migrations/053_stage2b_bed_lifecycle_housekeeping.sql` (SHA-256: `924e4c88d028f5464d20810a33ecb78f90c1476ee48b41e4ac1cbdfa41460ab3`, recorded in `schema_migrations` as `053`)

---

## 1. Files Created & Modified

- **Migration:** `database/migrations/053_stage2b_bed_lifecycle_housekeeping.sql`
- **Backend Services/Controllers/Routes:**
  - `backend/src/services/bedLifecycle.service.js` (new)
  - `backend/src/services/hospitalOps.service.js` (bed release to cleaning, reservation fulfillment & expiry release)
  - `backend/src/services/financeOps.service.js` (legacy route consolidation with `bedLifecycle.service.js`)
  - `backend/src/controllers/hospitalOps.controller.js` & `backend/src/routes/hospitalOps.routes.js`
- **Frontend:**
  - `frontend/src/components/inpatient/BedLifecyclePanel.jsx` (new)
  - `frontend/src/services/operationsService.js`
  - `frontend/src/pages/AdmissionsPage.jsx`
  - `frontend/src/pages/BedOccupancyPage.jsx`
- **Tests:**
  - `backend/tests/stage2bBedLifecycleHousekeeping.test.js` (new)
  - `frontend/tests/stage2bBedLifecycleHousekeeping.test.mjs` (new)
  - `backend/tests/stage2aInpatientFacilitySecurity.test.js` (updated discharged bed assertion to `cleaning`)
  - `backend/tests/stage3aPaymentGateIntegrity.test.js` (added housekeeping cleanup in `finally`)

---

## 2. Implemented Lifecycle Workflows & Permissions

1. **Bed Lifecycle (`available`, `occupied`, `cleaning`, `maintenance`, `reserved`):**
   - Discharged and transferred beds automatically transition from `occupied` to `cleaning`, creating a `pending` row in `bed_cleaning_tasks` and recording `bed_status_history`.
   - Beds in `cleaning`, `maintenance`, or `reserved` (for another patient/reason) cannot be assigned (`409`). Occupied beds cannot be cleaned, reserved, placed under maintenance, or manually marked `available`.
   - Cleaning requires `start` → `complete` → `verify` (`beds.cleaning.verify`) before returning the bed to `available`.
   - Maintenance (`beds.maintenance.manage`) blocks assignment until `complete` with mandatory `resolution_notes`.
   - Reservations (`beds.reservations.manage`) support patient/request linkage, mandatory reason, optional `expires_at` auto-expiry (`releaseExpiredReservationsTx`), release, and automatic fulfillment when the reserved patient is admitted.
   - All transitions use `SELECT ... FOR UPDATE` row locks, log `bed_status_history` and `audit_logs`, and enforce Stage 2A `resolveInpatientScope` facility isolation.
2. **Legacy Route Consolidation (`/api/billing`):**
   - `financeOps.service.js` `admitVisitPatient` and `dischargeAdmission` now delegate reservation expiry and post-discharge cleaning release to `bedLifecycle.service.js`, preserving facility isolation and payment-gate behavior.
3. **Permissions:**
   - `beds.status.view` (`ward_staff`, `nurse`, `doctor`, `clinical_director`, `maintenance_supervisor`, `receptionist`, `admin`)
   - `beds.cleaning.manage` & `beds.cleaning.verify` (`ward_staff`, `nurse`, `clinical_director`)
   - `beds.maintenance.manage` (`ward_staff`, `maintenance_supervisor`, `biomedical_engineer`, `clinical_director`)
   - `beds.reservations.manage` (`ward_staff`, `doctor`, `clinical_director`)
   - General `admin` is not granted write permissions for housekeeping/maintenance/reservations.

---

## 3. Verification Results & Database Integrity

- **Stage 2B Backend Suite (`backend/tests/stage2bBedLifecycleHousekeeping.test.js`):** `1/1` passed.
- **Full Sequential Backend Suite (`cd backend && node --test --test-concurrency=1 --test-force-exit tests/*.test.js`):** `160/160` passed across `25` suites (`0` failed, `0` skipped).
- **Frontend Tests (`node --test frontend/tests/*.test.mjs`):** `58/58` passed across `16` suites (`0` failed, `0` skipped).
- **Frontend Production Build (`cd frontend && npm run build`):** Passed (`vite build`).
- **Database Integrity (`medlink_test`):**
  - `SELECT DATABASE() = 'medlink_test'`
  - Migration `053` recorded in `schema_migrations`
  - `dup_active_beds = 0`, `occupied_without_adm = 0`, `available_with_adm = 0`
  - `leftover_s2b_fac = 0`, `cleaning_rows = 0`, `maint_rows = 0`, `res_rows = 0`, `hist_rows = 0`
  - `unbalanced_jes = 0`; Trial Balance balanced (`tb_debit = 391100.00`, `tb_credit = 391100.00`, `tb_diff = 0.00`)
  - Production `medlink` was never accessed or modified.

---

## 4. Limitations & Final Decision

- **Minor Note:** `stage9HospitalOperations.test.js` runs against an in-memory `mockDb.js` harness that does not mock `bed_cleaning_tasks`, so in that unit-test mock it retains its `'available'` fallback; live MariaDB (`medlink_test`) enforces the full `cleaning` workflow as verified in `stage2bBedLifecycleHousekeeping.test.js` and `stage2aInpatientFacilitySecurity.test.js`.

**Decision:** **A — VERIFIED**
