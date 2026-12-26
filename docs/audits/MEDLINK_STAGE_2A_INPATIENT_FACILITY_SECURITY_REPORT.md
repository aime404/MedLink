# MEDLINK — Stage 2A: Critical Inpatient Multi-Facility Security Remediation Report

**Target Environment:** `medlink_test` ONLY (production `medlink` untouched)  
**Pre-Stage-2A Backup:** `database/backups/medlink_test_pre_stage2a_20261226.sql` (`3.5M`, SHA-256: `de0d8479d80c2db786c023c8fbb56abb5ef49f38d661248185782f448cf0b973`)  
**Schema Migrations Added:** None required (enforced at controller/service layer using existing `facility_id` columns and `reportScope.service.js`).

---

## 1. Vulnerable Endpoints Identified & Remediated

### Primary Inpatient Endpoints (`/api/hospital-ops` & `/api/operations`)
- `GET /wards-beds` (`getWardsAndBeds`)
- `GET /admissions` (`listAdmissions`)
- `GET /admissions/:id` (`getAdmission`) & `GET /admissions/:id/financial-summary` (`getAdmissionFinancialSummary`)
- `GET /admission-requests` (`listAdmissionRequests`), `POST /admission-requests` (`createAdmissionRequest`), `POST /admission-requests/:id/review` (`reviewAdmissionRequest`)
- `POST /admissions` (`createAdmission`)
- `POST /admissions/:id/transfer-bed` (`transferBed`)
- `POST /admissions/:id/notes` (`addAdmissionNote`)
- `POST /admissions/:id/request-discharge` (`requestDischarge`)
- `POST /admissions/:id/discharge` (`dischargeAdmission`)

### Parallel Legacy Inpatient Endpoints (`/api/billing`)
- `GET /wards-beds`, `POST /wards`, `POST /beds`, `GET /admissions`, `POST /visits/:visitId/admit`, `POST /admissions/:id/daily-bed-charge`, `POST /admissions/:id/discharge`, `POST /admissions/:id/clearance-exception` in [billing.controller.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/controllers/billing.controller.js) and [financeOps.service.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/financeOps.service.js).

---

## 2. Security Changes Implemented

1. **Server-Side Facility Scope Resolution ([hospitalOps.controller.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/controllers/hospitalOps.controller.js)):**
   - Added `resolveInpatientScope` wrapping `resolveReportFacilityScope` from [reportScope.service.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/reportScope.service.js) — derives permitted facilities strictly from server-side `req.user` role assignments and rejects unauthorized `facility_id` requests with HTTP `403 FORBIDDEN`.
2. **Read & Write Facility Isolation ([hospitalOps.service.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/hospitalOps.service.js)):**
   - Filtered `listWardsAndBeds`, `listAdmissions`, and `listAdmissionRequests` by `effFacIds`.
   - Updated `getAdmissionDetail` to query `WHERE a.id = ?` directly and enforce `assertFacilityMatch`.
   - Enforced `assertFacilityMatch` and same-facility cross-resource validation (visit ↔ ward ↔ bed ↔ admission ↔ destination bed) inside `createAdmissionRequest`, `reviewAdmissionRequest`, `createInpatientAdmission`, `transferInpatientBed`, `addAdmissionNote`, `requestInpatientDischarge`, and `dischargeInpatient` while preserving row-level `FOR UPDATE` locks and deadlock-safe ascending bed lock ordering.
   - Propagated `facility_id` onto newly created `admissions` rows.
3. **Legacy Route Remediation ([billing.controller.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/controllers/billing.controller.js), [financeOps.service.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/financeOps.service.js)):**
   - Enforced `resolveReportFacilityScope` and `assertInpatientFacilityMatch` across all 8 legacy inpatient endpoints (`listWardsAndBeds`, `createWard`, `createBed`, `listAdmissions`, `admitVisitPatient`, `postDailyBedCharge`, `dischargeAdmission`, `approveDischargeBillingException`).

---

## 3. Verification Results & Database Integrity

- **Stage 2A Facility-Isolation Suite (`backend/tests/stage2aInpatientFacilitySecurity.test.js`):** `1/1` passed — verified Facility A cannot list Facility B wards/beds/admissions, cannot view Facility B admission details or financial summary, cannot admit/request/transfer/discharge across facilities (`403`), cannot bypass via legacy `/api/billing` inpatient endpoints (`403`), unassigned users requesting a facility fail closed (`403`), multi-facility users retain access to both Facility A & Facility B, and authorized single-facility transfer + discharge + bed release succeeds.
- **Full Sequential Backend Suite (`cd backend && node --test --test-concurrency=1 --test-force-exit tests/*.test.js`):** `159/159` passed across `25` suites (`0` failed, `0` skipped), including `stage3bInpatientBillingCompleteness.test.js`, `stage9HospitalOperations.test.js`, and `billingExtended.test.js`.
- **Frontend Tests & Build (`node --test frontend/tests/*.test.mjs` & `cd frontend && npm run build`):** `57/57` passed across `16` suites, and `vite build` succeeded.
- **Database Integrity:** Confirmed `SELECT DATABASE() = 'medlink_test'` and `0` leftover `S2A` test records. Production `medlink` was never accessed or modified.
- **Remaining Critical Errors:** None. Stage 2A is accepted; ready for Stage 2B when authorized.
