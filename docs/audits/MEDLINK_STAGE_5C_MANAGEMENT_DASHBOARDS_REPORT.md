# MEDLINK — STAGE 5C: HR, PAYROLL & PROCUREMENT MANAGEMENT DASHBOARDS REPORT

**Date:** 2026-12-25  
**Database:** `medlink_test` ONLY (production `medlink` untouched)  
**Git HEAD:** `c8aa995` (no commits, pushes, resets, stashes, or history edits performed)

---

## 1. Initial Discovery Findings

- Existing MEDLINK reporting uses `resolveReportFacilityScope` (`reportScope.service.js`) for facility/department scoping, `logSensitiveReportEvent` (`audit.service.js`) for fail-closed `view`/`export` audit logging, and `getInventoryValuationSummary` (`stage4fSubledgers.service.js`) for inventory valuation and unvalued SKU disclosures.
- Reused `accountingService.getTrialBalance` and `stage4fService.getInventoryValuationSummary` directly so Stage 5C dashboards reconcile against GL and Inventory Valuation without duplicating accounting logic.

---

## 2. Dashboards Implemented

1. **HR Management Dashboard (`GET /api/stage5c/hr`):** Workforce counts (active, inactive, new hires in period), breakdowns by department, facility, employment type, and status, expiring contracts (next 45 days), attendance summary & daily trends (present, absent, late, on_leave, overtime hours), and leave analytics (pending, approved, rejected, by type, employees currently on leave). Private salary/bank details are excluded.
2. **Payroll Management Dashboard (`GET /api/stage5c/payroll`):** Gross, net, deductions, employer contributions, awaiting-approval, approved-unpaid, paid payroll, statutory & other liabilities, period comparison, department summary, paginated payroll register (`page`, `limit`, `search`), and live GL reconciliation (`5030`, `5035`, `2150`, `2160`, `2170`).
3. **Procurement Management Dashboard (`GET /api/stage5c/procurement`):** PR counts (`pending`, `approved` including `converted`, `rejected`, avg approval turnaround hours), PO counts (`outstanding`, `partially_received`, `completed`, `overdue`, committed value without expense recognition), top suppliers, facility breakdown, top items, and GRN receiving metrics (`received`, `outstanding`, `rejected`, `damaged`).
4. **Supplier & Accounts Payable Dashboard (`GET /api/stage5c/suppliers-ap`):** Active suppliers, open unpaid bills, paid invoices, payable aging (`current`, `1-30`, `31-60`, `61-90`, `90+` days), supplier balances, and live GL `2010` reconciliation.
5. **Inventory Purchasing Analytics (`GET /api/stage5c/inventory-purchasing`):** Reuses `getInventoryValuationSummary` (preserving the `5` active unvalued drugs disclosure), low-stock drugs & consumables, and GRN received/rejected/damaged totals by facility.

---

## 3. Reports & Export Functionality

- `GET /api/stage5c/export?report_type=...&format=csv|excel|pdf` supports CSV, Excel XML (`.xls`), and PDF (`%PDF-1.4`) exports across all 5 Stage 5C dashboards.
- Every dashboard `GET` logs `action: 'view'` and every export logs `action: 'export'` via `logSensitiveReportEvent`.

---

## 4. Backend Endpoints & Frontend Components

- **Backend:**
  - `backend/src/services/stage5cDashboards.service.js`
  - `backend/src/controllers/stage5cDashboards.controller.js`
  - `backend/src/routes/stage5cDashboards.routes.js` (mounted at `/api/stage5c` in `backend/src/app.js`)
- **Frontend:**
  - `frontend/src/pages/Stage5cDashboardsPage.jsx`
  - `frontend/src/services/hrProcurementService.js`
  - `frontend/src/app/navigation.js` (`/operations-analytics`)
  - `frontend/src/routes/AppRoutes.jsx`

---

## 5. Role & Facility Security

- Enforces per-dashboard permissions (`hr.staff.*`/`hr.approve` for HR, `payroll.view` for Payroll—blocking `admin` with `403`, `procurement.*` for Procurement, `finance.*`/`reports.view`/`procurement.view` for Suppliers & AP, `inventory.view`/`procurement.view`/`finance.view` for Inventory).
- Enforces facility scoping via `resolveReportFacilityScope`, returning `403` on unauthorized cross-facility queries.
- Exports validate both `report_type` permissions and facility scope before generating artifacts or logging audit events.

---

## 6. Dashboard Reconciliation Evidence

Tested on `medlink_test` in `backend/tests/stage5cManagementDashboards.test.js`:
- Payroll `total_gross` (`202,000`) matched `gl_5030_salaries_expense` (`202,000`) and `unpaid_payroll_matches_2150 === true`.
- Suppliers & AP `open_payable_balance` (`2,500`) matched `gl_2010_accounts_payable` (`2,500`) and `reconciled_to_gl_2010 === true`.
- Inventory Purchasing preserved `unvalued_sku_count >= 5` with `missing_cost_disclosure`.

---

## 7. Query Performance Observations

- All aggregations run in MariaDB using filtered `SUM(CASE ...)` and `GROUP BY` queries without loading raw tables into the browser or creating 1-to-many join duplication.
- Payroll register uses server-side `LIMIT` / `OFFSET` pagination (`page`, `limit`) and `COUNT(*)`.

---

## 8. Backend Test Results

- **Full Sequential Backend Suite (`cd backend && node --test --test-concurrency=1 tests/*.test.js`):**
  - **149/149 passed**, **25/25 suites passed**, **0 failed**, **0 cancelled**, **0 skipped** (`82021ms`).
  - Includes `backend/tests/stage5cManagementDashboards.test.js` (`923ms`, passed).

---

## 9. Frontend Test Results

- **Frontend Tests (`for f in frontend/tests/*.test.mjs; do node --test "$f"; done`):**
  - **19/19 test files passed** (including `frontend/tests/stage5cManagementDashboards.test.mjs`).

---

## 10. Production Build Result

- `cd frontend && npm run build`: **Passed** (`vite build`, `15.85s`).

---

## 11. Critical, Important & Minor Findings

- **Critical:** `0`
- **Important:** `0`
- **Minor:**
  1. Stage 5C frontend page currently uses summary KPI cards and tables; interactive chart visualizations (e.g., Recharts trend bars) can be added as an enhancement without changing backend APIs.
  2. Initial test run caught that converted PRs (`status = 'converted'`) were excluded from `approved_prs`; fixed in `stage5cDashboards.service.js` (`pr.status IN ('approved', 'converted')`).

---

## 12. Remaining Incomplete Functionality

- None for Stage 5C core dashboard, reconciliation, export, and security scope.

---

## 13. Pre-Stage-5C Backup Verification

- **File:** `database/backups/medlink_test_pre_stage5c_20261225.sql`
- **Size:** `3.2M`
- **SHA-256:** `9c4ece7f11dc01b1dd4775c22237ae86d805e614a319ad90f6ad75d849b914d9`

---

## 14. Database Isolation Confirmation

Confirmed: `SELECT DATABASE()` = `medlink_test`; `unbalanced_je = 0`; Trial Balance `391100.00 = 391100.00`; `unvalued_active_drugs = 5`; `0` `[TEMP 5C]` remnants. Production `medlink` was never accessed or modified.

---

## 15. Git History Confirmation

Confirmed: `git log -n 1 --oneline` remains `c8aa995`. No commits, pushes, resets, stashes, or history edits occurred.

---

## 16. Recommended Next Stage & Final Decision

- **Recommended Next Stage:** **Stage 5D** (or next authorized MEDLINK development programme module).
- **Final Decision:** **`A — STAGE 5C VERIFIED`**

Work is stopped here prior to Stage 5D.
