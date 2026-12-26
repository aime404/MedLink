# MEDLINK — STAGE 5B: HR, PAYROLL & PROCUREMENT INTEGRATION REPORT

**Date:** 2026-12-25  
**Database:** `medlink_test` ONLY (production `medlink` untouched)  
**Git HEAD:** `c8aa995` (no commits, pushes, resets, stashes, or history edits performed)  
**Stage 5A Reference Report:** `docs/audits/MEDLINK_STAGE_5A_HR_PAYROLL_PROCUREMENT_REPORT.md`

---

## 1. Initial Inspection Findings

- Inspected Stage 5A migration `043_stage5a_hr_payroll_procurement.sql`, `hrPayroll.service.js`, `procurement.service.js`, `accounting.service.js` (`approveApBill`, `payApBill`, `getTrialBalance`, `getIncomeStatement`, `getBalanceSheet`), `finance.routes.js`, `HrPayrollPage.jsx`, `ProcurementPage.jsx`, and `hrProcurementService.js`.
- Verified `SELECT DATABASE() = 'medlink_test'` before running any tests.
- Confirmed AP bill approval (`POST /api/finance/ap-bills/:id/approve`) debits `expense_account_id` (`1200` Inventory Asset for GRN-sourced bills) and credits `2010` (Accounts Payable), preventing double-expensing of inventory purchases on the Income Statement.
- Confirmed AP bill payment (`POST /api/finance/ap-bills/:id/pay`) requires `finance.expenses.manage` or `finance.approve` and credits `1010`/`1020` against `2010`.

---

## 2. Pre-Stage-5B Backup Verification

- **Backup File:** `database/backups/medlink_test_pre_stage5b_20261225.sql`
- **Size:** `3.2M`
- **SHA-256:** `6713ad6ebd3a94115c0c7422f422f2a078399022d39af98c7f5abb996679046d`

---

## 3. HR Lifecycle Integration Results

Verified via live HTTP calls against `medlink_test` in `backend/tests/stage5bHrPayrollProcurementIntegration.test.js`:
- **Employee Lifecycle:** Registration (`POST /api/hr/employees`) → Facility & Department assignment → Contract (`POST /api/hr/employees/:id/contracts`) → Attendance (`POST /api/hr/attendance`) → Authorized Correction (`PATCH /api/hr/attendance/:id/correct`).
- **Authorization & Eligibility:**
  - `hr_officer` without `hr.approve` was blocked (`403`) from correcting attendance; `hr_manager` succeeded (`200`).
  - Approved unpaid leave updated `hr_attendance` (`on_leave`) and deducted salary in payroll; **pending** and **rejected** unpaid leave requests did **not** affect attendance or payroll.
  - Employee marked `terminated` was automatically excluded from new payroll run eligibility (`items.length === 1`, active clinician only).

---

## 4. Payroll Calculations & Approval Results

Using controlled test values (`basic = 300,000`, `housing = 50,000`, `transport = 20,000`, `overtime = 4 hrs * 2,000 = 8,000`, `bonus = 15,000`, `approved unpaid leave = 1 day = 10,000`, `loan = 10,000`, `other = 5,000`, test-fixture statutory rule `10%` employee / `5%` employer):
- **Independent Math Verified:**
  - `allowances = 70,000`, `overtime_amount = 8,000`, `bonuses = 15,000`, `unpaid_leave_deduction = 10,000`
  - `gross_pay = 383,000`
  - `statutory_deductions = 38,300`, `employer_contributions = 19,150`
  - `net_pay = 329,700`
- **Approval & Payment Controls:**
  - `admin` blocked (`403`), preparer (`accountant`) blocked (`403`) from approving.
  - `director_of_finance` approved (`200`); duplicate approval blocked (`409`).
  - Approver (`director_of_finance`) blocked (`403`) from paying (SoD); `finance_manager` executed payment (`200`); duplicate payment blocked (`409`).

---

## 5. Payroll-to-GL Reconciliation

- **Accrual Entry (on Approval):** `Dr 5030 = 383,000`, `Dr 5035 = 19,150`, `Cr 2150 = 329,700`, `Cr 2160 = 57,450`, `Cr 2170 = 15,000` (`402,150 = 402,150`).
- **Disbursement Entry (on Payment):** `Dr 2150 = 329,700`, `Cr 1020 = 329,700` (netting `2150` to `0.00`).

---

## 6. Procurement Workflow Results

- Registered supplier in `ap_vendors` (`201`).
- Created Purchase Request (`201`); unauthorized `procurement_officer` blocked (`403`) from approving; `managing_director` approved (`200`).
- Created Purchase Order linked to PR (`201`); `managing_director` approved (`200`) with **zero GL expense entries posted on PO approval**.

---

## 7. GRN & Inventory Integration Results

- Recorded partial GRN (`6` received, `2` rejected, `1` damaged on `10` ordered @ `500` unit cost):
  - Available `drugs.stock_qty` increased by `6` only (rejected/damaged excluded).
  - `inventory_valuation_events` (`purchase_receipt`) recorded `+3,000`.
  - Over-receipt attempt (`5` when `4` remained) blocked (`409`).
- The `5` pre-existing active unvalued drugs (`unit_cost IS NULL`) remained untouched and disclosed.

---

## 8. Supplier Invoice & AP Reconciliation

- Generated AP Bill from GRN 1 (`POST /api/procurement/grns/:id/create-ap-bill`, `total_amount = 3,000`); duplicate AP bill from same GRN blocked (`409`).
- Approved AP Bill (`POST /api/finance/ap-bills/:id/approve` by `director_of_finance` != creator `accountant`): posted `Dr 1200 = 3,000`, `Cr 2010 = 3,000`.
- Paid AP Bill (`POST /api/finance/ap-bills/:id/pay` by `accountant`, `cash`, `3,000`): posted `Dr 2010 = 3,000`, `Cr 1010 = 3,000`, setting status to `paid` and netting `2010` to `0.00`.

---

## 9. Finance & Management Reporting Results

- `GET /api/finance/reports/trial-balance?facility_id=<facA>`: `200`, `is_balanced = true`, `5030.total_debit = 383,000`, `5035.total_debit = 19,150`, `1200.total_debit = 3,000`, `2150.net_balance = 0`, `2010.net_balance = 0`.
- `GET /api/finance/reports/income-statement?facility_id=<facA>`: `200`, `total_expense = 402,150` (confirms payroll expenses recognized and `3,000` inventory purchase NOT double-expensed).
- `GET /api/finance/reports/balance-sheet?facility_id=<facA>`, `GET /api/finance/reports/cash-flow?facility_id=<facA>`, `GET /api/finance/inventory-valuation`, `GET /api/finance/subledger-reconciliation`, and `GET /api/finance/management/overview`: all returned `200`.

---

## 10. Security & Segregation-of-Duties Results

- Cross-facility access to Facility A Trial Balance by Facility B user returned `403`.
- Facility B user list queries excluded Facility A employees.
- All SoD boundaries (attendance correction, payroll approval/payment, PR/PO approval, AP bill approval) enforced at service & route layers.

---

## 11. Backend & Frontend Test Results

- **Full Sequential Backend Suite (`cd backend && node --test --test-concurrency=1 tests/*.test.js`):**
  - **148/148 tests passed**, **25/25 suites passed**, **0 failed**, **0 cancelled**, **0 skipped** (`89696ms`).
  - Includes `backend/tests/stage5bHrPayrollProcurementIntegration.test.js` (passed).
- **Frontend Tests (`for f in frontend/tests/*.test.mjs; do node --test "$f"; done`):**
  - **18/18 test files passed** (including `frontend/tests/stage5bHrPayrollProcurementIntegration.test.mjs`).
- **Frontend Production Build (`cd frontend && npm run build`):**
  - **Passed** (`vite build`, `14.13s`).

---

## 12. Database Integrity Evidence (`medlink_test`)

- `SELECT DATABASE()` = `medlink_test`
- `unbalanced_je` = `0`
- Trial Balance across all posted journal entries: `SUM(debit_amount) = 391100.00`, `SUM(credit_amount) = 391100.00`
- `dup_payroll_je` = `0`
- `dup_grn_ap` = `0`
- `unvalued_active_drugs` = `5`
- `[TEMP 5B]` test remnants = `0` across `facilities`, `users`, `hr_employees`, `ap_vendors`, `drugs`

---

## 13. Critical, Important & Minor Findings

- **Critical Findings:** `0`
- **Important Findings:** `0`
- **Minor Findings:**
  1. Statutory rules UI management screen is not yet exposed in `HrPayrollPage.jsx` (rules are managed via `/api/hr/payroll/statutory-rules`).
  2. GRN creation modal is wired in `hrProcurementService.js` while `ProcurementPage.jsx` currently displays GRNs and AP bill generation actions.

---

## 14. Exact Files Changed / Added in Stage 5B

- Added `backend/tests/stage5bHrPayrollProcurementIntegration.test.js`
- Added `frontend/tests/stage5bHrPayrollProcurementIntegration.test.mjs`
- Added `database/backups/medlink_test_pre_stage5b_20261225.sql`
- Added `docs/audits/MEDLINK_STAGE_5B_HR_PAYROLL_PROCUREMENT_INTEGRATION_REPORT.md`
- No existing application source files or migrations required modification.

---

## 15. Production Database Isolation

Confirmed: `medlink` (production) was never connected to, queried, migrated, or modified. All queries and tests ran exclusively on `medlink_test`.

---

## 16. Git History Confirmation

Confirmed: `git log -n 1 --oneline` remains `c8aa995`. No commits, pushes, resets, stashes, or history rewrites occurred.

---

## 17. Recommended Next Stage & Final Decision

- **Recommended Next Stage:** **Stage 5C** (or remaining MEDLINK programme modules such as Patient Portal, Google Calendar, Radiology Document/Image Viewing, and Controlled Record Correction Approval).
- **Final Decision:** **`A — STAGE 5B VERIFIED`**

Work is stopped here prior to Stage 5C.
