# MEDLINK — STAGE 5A: HR, PAYROLL & PROCUREMENT IMPLEMENTATION REPORT

**Date:** 2026-12-25  
**Database:** `medlink_test` ONLY (production `medlink` untouched)  
**Git HEAD:** `c8aa995` (no commits, pushes, resets, or stashes performed)  
**Migration:** `043_stage5a_hr_payroll_procurement.sql` (SHA-256: `b5e4215e6cc0538c1573e882d2574c41656ce12ef7177e04ff608b587120116c`)  
**Pre-Implementation Backup:** `database/backups/medlink_test_pre_stage5a_20261225.sql` (`3.2M`, SHA-256: `399b0ecb078fcfa4ecd1516657bc64a7352f188bac675a489abb661d50cd634f`)

---

## 1. Executive Summary

Stage 5A implements complete, integrated **Human Resources**, **Payroll Management**, and **Procurement & Receiving** modules across the MEDLINK database, backend API, and React frontend, integrated with existing Finance/GL, Inventory Valuation, Accounts Payable, RBAC, Facility Scoping, and Audit Logging systems.

---

## 2. Safety & Database Isolation Verification

- **Active Database:** Verified `SELECT DATABASE() = 'medlink_test'`.
- **Production Isolation:** Production `medlink` was never connected to, queried, migrated, or modified.
- **Pre-Migration Backup:** Created and verified `database/backups/medlink_test_pre_stage5a_20261225.sql` (`3.2M`, SHA-256 `399b0ecb078fcfa4ecd1516657bc64a7352f188bac675a489abb661d50cd634f`).
- **Historical Data Preservation:** Zero historical financial, clinical, or inventory records were altered; the `5` existing unvalued active drugs (`unit_cost IS NULL`) remain untouched.
- **Clean Test State:** Zero `[TEMP 5A]` test records remain in `medlink_test`.

---

## 3. Schema & Migration 043 Summary

File: `database/migrations/043_stage5a_hr_payroll_procurement.sql` (recorded in `schema_migrations` id `42`, version `043`, applied `2026-12-25 19:44:44`):

- **Chart of Accounts Extensions:** `2150` (Net Salaries Payable), `2160` (Payroll Statutory Deductions Payable), `2170` (Other Payroll Deductions Payable), `5035` (Employer Payroll Contributions).
- **RBAC Permissions:** Seeded `hr.self.view`, `payroll.view`, `payroll.prepare`, `payroll.approve`, `payroll.pay`, `procurement.receive`. Least-privilege enforced: `admin` is intentionally excluded from `payroll.*` permissions.
- **HR Tables:** `hr_employees`, `hr_contracts`, `hr_attendance`, `hr_leave_types`, `hr_leave_balances`, `hr_leave_requests`.
- **Payroll Tables:** `payroll_statutory_rules`, `payroll_employee_configs`, `payroll_periods`, `payroll_runs`, `payroll_run_items`.
- **Procurement Tables & Extensions:** Extended `ap_vendors` (`supplier_category`, `status`, `supporting_doc_ref`); added `procurement_purchase_requests`, `procurement_purchase_request_items`, `procurement_purchase_orders`, `procurement_purchase_order_items`, `procurement_grns`, `procurement_grn_items`.

---

## 4. Module A — Human Resources Implementation

- **Files:** `backend/src/services/hrPayroll.service.js`, `backend/src/controllers/hrPayroll.controller.js`, `backend/src/routes/hrPayroll.routes.js`.
- **Capabilities:**
  - Employee registration (`POST /api/hr/employees`) with duplicate `employee_no` conflict protection (`409`) and facility/department scoping.
  - Employment contracts (`POST /api/hr/employees/:id/contracts`).
  - Attendance recording (`POST /api/hr/attendance`) and authorized correction (`PATCH /api/hr/attendance/:id/correct` requiring `hr.approve`) with overtime tracking.
  - Leave management (`GET /api/hr/leave-types`, `POST /api/hr/leave-requests`, `POST /api/hr/leave-requests/:id/review`) updating `hr_leave_balances` and reflecting approved leave days into `hr_attendance` (`status = 'on_leave'`) using timezone-safe local date formatting.
  - Staff self-service (`GET /api/hr/me`) returning the authenticated user's employee profile, leave balances, and approved/paid payslips.

---

## 5. Module B — Payroll Management & GL Integration

- **Configurable Statutory Rules:** Effective-dated rules (`GET/POST /api/hr/payroll/statutory-rules`) with no hardcoded national tax/pension rates.
- **Employee Compensation Config:** Base salary, allowances, overtime hourly rate, loan & other deductions (`PUT /api/hr/employees/:id/payroll-config`).
- **Payroll Lifecycle & Segregation of Duties:**
  1. `POST /api/hr/payroll/periods` & `POST /api/hr/payroll/runs` (`payroll.prepare`): calculates gross pay, attendance overtime, unpaid leave deductions, configurable statutory deductions, employer contributions, and net pay in `draft` status with duplicate period/facility guard (`409`) and zero GL impact while `draft`.
  2. `POST /api/hr/payroll/runs/:id/approve` (`payroll.approve`): enforces SoD (preparer cannot approve), posts balanced accrual journal entry (`Dr 5030`, `Dr 5035`, `Cr 2150`, `Cr 2160`, `Cr 2170`).
  3. `POST /api/hr/payroll/runs/:id/pay` (`payroll.pay`): enforces SoD (approver cannot execute disbursement), posts balanced settlement journal entry (`Dr 2150`, `Cr 1020`/`1010`), marks run `paid`.
- **RBAC Enforcement:** Verified `admin` receives `403` on payroll endpoints.

---

## 6. Module C — Procurement, Receiving & AP Integration

- **Files:** `backend/src/services/procurement.service.js`, `backend/src/controllers/procurement.controller.js`, `backend/src/routes/procurement.routes.js`.
- **Capabilities:**
  - Supplier registry reusing `ap_vendors` (`GET/POST /api/procurement/suppliers`) with duplicate `vendor_code` / `tax_id` guard (`409`).
  - Purchase Requests (`GET/POST /api/procurement/purchase-requests`, `POST /api/procurement/purchase-requests/:id/review`) with facility scoping.
  - Purchase Orders (`GET/POST /api/procurement/purchase-orders`, `POST /api/procurement/purchase-orders/:id/approve`) — PO approval records commitment without posting GL expense.
  - Goods Received Notes (`GET/POST /api/procurement/grns`) supporting partial and complete deliveries, rejected/damaged quantity tracking, atomic stock updates (`drugs` and `consumable_items`), and `inventory_valuation_events` (`purchase_receipt`).
  - AP Bill Generation (`POST /api/procurement/grns/:id/create-ap-bill`) creating `ap_bills` from verified GRN quantities with duplicate bill guard (`409`).

---

## 7. Frontend Integration

- **Files:**
  - `frontend/src/services/hrProcurementService.js`
  - `frontend/src/pages/HrPayrollPage.jsx`
  - `frontend/src/pages/ProcurementPage.jsx`
  - `frontend/src/app/navigation.js` (`/hr-payroll`, `/procurement`)
  - `frontend/src/routes/AppRoutes.jsx` (lazy-loaded protected routes)

---

## 8. Defects Identified & Resolved During Verification

1. **Local Date Shift in `hrPayroll.service.js`:** `formatDateOnly` from `utils/money.js` called `toISOString().slice(0, 10)` on `mysql2` local `Date` objects (`UTC+2` Africa/Kigali), shifting dates backward by 1 day during leave-to-attendance expansion. Fixed inside `hrPayroll.service.js` using local year/month/day extraction.
2. **Uncommitted Read After Transaction in `approvePayrollRun` & `payPayrollRun`:** Both functions called `getPayrollRunDetail(run.id)` on `pool` before `withTransaction` committed, returning stale `draft`/`approved` status and `null` JE IDs. Updated both to return `run.id` and call `.then((id) => getPayrollRunDetail(id))` post-commit.

---

## 9. Backend Verification Results

- **Full Sequential Backend Suite:**
  - Command: `cd backend && node --test --test-concurrency=1 tests/*.test.js`
  - Result: **147/147 passed**, **25/25 suites passed**, **0 failed**, **0 cancelled**, **0 skipped** (`86067ms`).
  - Includes `backend/tests/stage5aHrPayrollProcurement.test.js` covering HR registration/duplicate guard/contracts/attendance corrections/paid & unpaid leave/self-service, Payroll statutory rules/overtime & unpaid leave calculation/duplicate run guard/SoD approval & disbursement GL balance/`admin` 403 block, and Procurement supplier duplicate guard/PR/PO approval without GL expense/partial & full GRN/stock & valuation events/AP bill creation & duplicate guard/cross-facility isolation.

---

## 10. Frontend Verification Results

- **Frontend Unit/Contract Tests:**
  - Command: `for f in frontend/tests/*.test.mjs; do node --test "$f" || exit 1; done`
  - Result: **17/17 test files passed** (including `frontend/tests/stage5aHrPayrollProcurement.test.mjs`).
- **Frontend Production Build:**
  - Command: `cd frontend && npm run build`
  - Result: **Passed** (`vite build`, built in `14.19s`).

---

## 11. General Ledger & Database Integrity Verification

- `SELECT DATABASE()` = `medlink_test`
- `unbalanced_je` = `0`
- Trial Balance across all posted journal entries: `SUM(debit_amount) = 391100.00`, `SUM(credit_amount) = 391100.00` (balanced)
- `unvalued_active_drugs` = `5` (existing active unvalued drugs preserved without fabricated unit costs)
- `[TEMP 5A]` test remnants = `0` across `facilities`, `users`, `hr_employees`, `ap_vendors`, `drugs`, `consumable_items`

---

## 12. Known Boundaries & Non-Fabrication Notes

- Statutory tax/pension percentages are configurable per effective date in `payroll_statutory_rules`; no national statutory rates were hardcoded or invented.
- The `5` pre-existing active drugs with `unit_cost IS NULL` remain unvalued per Stage 4F/5A non-fabrication policy until priced via authorized valuation or procurement receipts.

---

## 13. Final Decision

**Decision: `A — STAGE 5A VERIFIED`**

Stage 5A (Human Resources, Payroll Management, and Procurement & Receiving) is verified on `medlink_test` with 147/147 backend tests passing, 17/17 frontend test files passing, a clean production frontend build, and balanced General Ledger integrity. Work is stopped here prior to Stage 5B.
