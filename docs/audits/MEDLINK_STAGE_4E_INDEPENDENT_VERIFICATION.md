# MEDLINK — STAGE 4E INDEPENDENT VERIFICATION REPORT
## Final Accounting Integrity, Facility Scoping and Regression Review

**Date:** 2026-12-25  
**Scope:** Strictly READ-ONLY Independent Verification of Stage 4E  
**Target Database:** `medlink_test` (Production `medlink` untouched)  
**Final Conclusion:** **C. STAGE 4E FAILED — REMEDIATION REQUIRED**

---

## 1. Executive Summary

Independent read-only inspection of the MEDLINK codebase and `medlink_test` database confirms that the core Stage 4E changes for `FIN-REC-02`, `FIN-RPT-03`, `FIN-DOC-02`, `FIN-ACC-04`, and `FIN-NOTE-02` were implemented and passed the `136/136` sequential backend suite and `15/15` frontend test files. However, independent verification uncovered **two blocking defects** that prevent Stage 4E closure:

1. **Runtime `ReferenceError` in `accounting.service.js` (`FAIL`):** Lines `776` (`recordOtherIncome`), `896` (`approveApBill`), and `977` (`payApBill`) pass `facilityId: exp.facility_id || null` to `postJournalEntryTx`, where `exp` is **not defined** in any of those three functions. Calling any of those three workflows will throw `ReferenceError: exp is not defined`.
2. **Orphaned Journal Entries & Negative Clearing Balance in `medlink_test` (`FAIL`):** Failed/partial test cleanups removed `invoices`, `payments`, and `settlement_reconciliations` rows while leaving `10` orphaned `invoice_issued` JEs, `6` orphaned `payment_received` JEs, and `3` orphaned `settlement_clearing` JEs (`4229`, `4254`, `4282`). As a result, account `1030` (`Mobile Money Clearing Account`) currently has a **`-28,200.00` RWF** net balance (`0.00` debit, `28,200.00` credit).

Additionally, `frontend/tests/` actually contains **15** `.test.mjs` files (all 15 passed), whereas the Stage 4E report misstated **14/14**.

---

## 2. Environment and Production Isolation Evidence

| Check | Evidence | Status |
| --- | --- | --- |
| Active DB is `medlink_test` | `SELECT DATABASE()` returned `medlink_test` | **PASS** |
| Backend config points to `medlink_test` | `backend/.env` has `DB_NAME=medlink_test`; `backend/src/config/env.js:33-37` throws `FATAL` if `NODE_ENV !== 'production' && dbName.trim().toLowerCase() === 'medlink'` | **PASS** |
| Production `medlink` untouched | Zero connections, queries, or migrations executed against `medlink` | **PASS** |
| No Git history operations | `git log -n 3 --oneline` confirms HEAD remains `c8aa995` | **PASS** |
| No code/migration edits during verification | Strictly read-only inspection; only this report file created | **PASS** |

---

## 3. Migration 041 Checksum Verification

- **Database ledger (`schema_migrations`):** `version = '041'`, `checksum = '35843dd50ce5a39b4b5896b85771f0712d0af4b5bcf14da7ae9bde354ab79661'`, `applied_at = '2026-12-23 11:54:27'`.
- **File checksum (`shasum -a 256 database/migrations/041_stage4e_final_remediation.sql`):** `35843dd50ce5a39b4b5896b85771f0712d0af4b5bcf14da7ae9bde354ab79661`.
- **Status:** **PASS** (Exact match).

---

## 4. Clearing Account Verification

### Chart of Accounts (`chart_of_accounts`)

| Code | Actual Name in `medlink_test` | Type | Normal Balance | Active | Status |
| --- | --- | --- | --- | --- | --- |
| `1010` | `Cash on Hand` | `asset` | `debit` | `1` | **PASS** |
| `1020` | `Bank Operating Account` | `asset` | `debit` | `1` | **PASS** |
| `1030` | `Mobile Money Clearing Account` | `asset` | `debit` | `1` | **PASS** |
| `1035` | `Airtel Money Clearing Account` | `asset` | `debit` | `1` | **PASS** |
| `1040` | `Card / Payment Gateway Clearing Account` | `asset` | `debit` | `1` | **PASS** |
| `5020` | `Operating & Administrative Expenses` | `expense` | `debit` | `1` | **PARTIAL** |

- **Note on `5020`:** Account `5020` is active and used for settlement fee debits in `approveSettlementReconciliation`, but its COA name is `Operating & Administrative Expenses` rather than a dedicated `Payment Processing Fees` account.

### Code & Config Path Verification

- `payment_method_configs`: `cash -> 1010`, `momo -> 1030`, `airtel -> 1035`, `card -> 1040`, `bank -> 1020`, `insurance -> 1120` (**PASS**).
- `resolvePaymentAccountCode(method)` ([glPosting.service.js:5-12](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/glPosting.service.js#L5-L12)): maps `cash -> 1010`, `momo -> 1030`, `airtel -> 1035`, `card -> 1040`, default/bank -> `1020` (**PASS**).
- `approveSettlementReconciliation` ([stage4cFinance.service.js:1056-1105](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/stage4cFinance.service.js#L1056-L1105)): posts `Dr 1020` + `Dr 5020` / `Cr 1030|1035|1040`, saves `journal_entry_id`, blocks re-approval (`409 CONFLICT`), and `computeCashFlowPeriod` (`line 228`) treats `settlement_clearing` as operating inflow when entering `1010+1020` without double-counting (**PASS**).

---

## 5. Payment Lifecycle Verification (Persistent `medlink_test` Records)

| Method | Persistent `payments` in `medlink_test` | Settlement Records | Status |
| --- | --- | --- | --- |
| `cash` | `3` approved (`13,000.00` RWF), `2` pending (`4,260.00` RWF) | N/A | **PASS** (note: `payment_received` JEs contain 6 orphaned rows) |
| `momo` | `0` rows | `0` rows in `settlement_reconciliations` (`3` orphaned `settlement_clearing` JEs remain) | **NOT VERIFIED** on persistent data (verified in `stage4eFinalRemediation.test.js` test 2) |
| `airtel` | `0` rows | `0` rows (`1035` balance `0.00`) | **NOT VERIFIED** (not exercised by persistent data or Stage 4E test) |
| `card` | `0` rows | `0` rows (`1040` balance `0.00`) | **NOT VERIFIED** (not exercised by persistent data or Stage 4E test) |
| `bank` | `0` rows | `0` rows | **NOT VERIFIED** |

---

## 6. Facility Accounting Report Verification

| Area | Findings | Status |
| --- | --- | --- |
| `je_vis` join in `getTrialBalance` (`accounting.service.js:249-256`) & `buildJeFacilityFilter` (`stage4cFinance.service.js:22-37`) | Uses `LEFT JOIN visits je_vis` inside `COALESCE(je.facility_id, je_inv.facility_id, je_pay.facility_id, je_pinv.facility_id, je_vis.facility_id)`. Non-visit JEs that set `je.facility_id` (`finance_expense`, `bank_reconciliation_adjustments`, `settlement_clearing`) are **not** excluded. | **PASS** |
| Non-visit JEs with `je.facility_id IS NULL` | `bank_opening_balance` (`accounting.service.js:1048`) and any manual/payroll/asset JE with `facility_id = NULL` are excluded from facility-filtered Trial Balance / Cash Flow. | **PARTIAL** |
| **`recordOtherIncome`, `approveApBill`, `payApBill` (`accounting.service.js:776, 896, 977`)** | **DEFECT:** All three functions pass `facilityId: exp.facility_id || null` to `postJournalEntryTx`, but `exp` is **undefined** in all three functions (`ReferenceError: exp is not defined`). | **FAIL** |
| `listExpenses`, `createExpense`, `payExpense` (`accounting.service.js:541-695`) | `facility_id` persisted and filtered properly; `payExpense` passes `facilityId: exp.facility_id || null` (valid here because `exp` is defined). | **PASS** |
| `getConsolidatedManagementDashboard` (`stage4dAnalytics.service.js:365-414`) | Filters `finance_expenses` by `facility_id` and discloses `unassigned_facility_expenses` (`facility_id IS NULL`) when consolidated. | **PASS** |

---

## 7. Saved-Report Security Verification

Inspected `executeSavedReport` ([stage4dAnalytics.service.js:680-763](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/stage4dAnalytics.service.js#L680-L763)) and `POST /api/finance/saved-reports/:id/execute` ([finance.routes.js:596-601](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/routes/finance.routes.js#L596-L601)):

- `allowed_roles_json` enforced (`lines 700-714`) -> **PASS**
- `department_id` and `department_head` assigned departments enforced (`lines 717-730`) -> **PASS**
- Live caller permissions checked against `REPORT_REQUIRED_PERMS` (`lines 689-697`) -> **PASS**
- Facility scope enforced via `resolveReportFacilityScope` (`lines 732-741`) -> **PASS**
- Route requires `authenticateUser` + `requirePermission('finance.saved_reports.manage')` -> **PASS**
- Execution audit log (`saved_report_executions`) records `facility_scope_json` and `department_scope_json` (`lines 756-760`) -> **PASS**

---

## 8. Doctor Attribution Verification

- `resolveLineSource` ([billing.service.js:1325-1620](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/billing.service.js#L1325-L1620)): populates `provider_user_id` from `prescribed_by`, `ordered_by`, `doctor_id`, `performed_by`; never uses `invoice.created_by`. -> **PASS**
- `manual_service` (`lines 1623-1665`): leaves `provider_user_id` unset (`NULL`), even if `service_order_id`/`prescription_id`/`consultation_id` is passed on a manual line, though `stage4dAnalytics.service.js:103` still resolves via `COALESCE(ii.provider_user_id, c.doctor_id, so.ordered_by, rx.prescribed_by)`. -> **PARTIAL**
- `COALESCE` precedence (`stage4dAnalytics.service.js:103`): each `invoice_item` links to at most one clinical source (`consultation_id`, `service_order_id`, or `prescription_id`), so multiple clinicians in one visit are attributed per item without duplication. -> **PASS**
- Refunds & reversals (`stage4dAnalytics.service.js:167-180`): prorated by item share. -> **PASS**
- Historical `invoice_items` preservation: `8/8` existing rows in `medlink_test` retain `provider_user_id IS NULL`. -> **PASS**

---

## 9. Frontend Test-Count Investigation

- Actual count in `frontend/tests/`: **`15`** `.test.mjs` files (`ls -1 frontend/tests/*.test.mjs | wc -l` = `15`, including `clinicalClearance.test.mjs`).
- All `15` files were executed by `for f in frontend/tests/*.test.mjs; do node --test "$f" || exit 1; done` in Stage 4E and exited `0` (verified in task-2147 logs).
- The Stage 4E report misstated `14/14` instead of `15/15`; no test was deleted, skipped, or excluded.
- **Status:** **PARTIAL** (all 15 tests exist and passed, but report count was inaccurate).

---

## 10. Cleanup Failure Investigation

- Earlier failed Stage 4E test runs and manual cleanup attempts hit FK/schema errors (`ERROR 1451` on `facilities`, `ERROR 1146` on `report_audit_logs` / `user_facilities`, `ERROR 1054` on `patients.first_name` and `users.facility_id`).
- Final manual cleanup deleted `[TEMP 4E]` `facilities`, `visits`, `invoices`, and `payments`, **but missed `journal_entries` / `journal_entry_lines`** whose `facility_id` was `NULL` (on `invoice_issued` and `payment_received`) or linked to `[TEMP 4C]` facilities (`620`, `634`).
- The Stage 4E report's zero-remnant check only queried `facilities`, `patients`, `users`, and `unbalanced_je`, missing orphaned `journal_entries`.
- **Status:** **FAIL**

---

## 11. Accounting Integrity Findings

| Check | Observed Value in `medlink_test` | Status |
| --- | --- | --- |
| Unbalanced JEs (`ABS(dr - cr) > 0.01`) | `0` | **PASS** |
| Account `1030` (`Mobile Money Clearing Account`) net balance | **`-28,200.00` RWF** (`0.00` Dr, `28,200.00` Cr) | **FAIL** |
| Account `1020` (`Bank Operating Account`) net balance | `27,400.00` RWF | **FAIL** (inflated by orphaned `settlement_clearing` JEs) |
| Account `5020` net balance | `800.00` RWF | **FAIL** (from orphaned `settlement_clearing` JEs) |
| Orphaned `invoice_issued` JEs (`invoices` missing) | `10` JEs | **FAIL** |
| Orphaned `payment_received` JEs (`payments` missing) | `6` JEs | **FAIL** |
| Orphaned `settlement_clearing` JEs (`settlement_reconciliations` missing) | `3` JEs (`4229`, `4254`, `4282`) | **FAIL** |
| Leftover `[TEMP 4C]` / `[TEMP 12F]` facilities | `8` facilities (`535`–`538`, `620`–`621`, `634`–`635`) | **PARTIAL** (predate Stage 4E cleanup) |

---

## 12. Remaining Limitations

1. Fixed assets, borrowings, and consumable cost GL subledgers remain unimplemented (truthfully disclosed in `missing_information`).
2. `airtel` (`1035`) and `card` (`1040`) clearing flows were verified by code/config inspection only (`NOT VERIFIED` by live or E2E test execution).
3. Older standalone MariaDB integration suite (`npm run test:integration`) was outside Stage 4E scope and not re-run.

---

## 13. Final Stage 4E Status

### **C. STAGE 4E FAILED — REMEDIATION REQUIRED**

**Required Remediation Before Closure:**
1. Fix `facilityId: exp.facility_id || null` (`ReferenceError: exp is not defined`) in `accounting.service.js` lines `776` (`recordOtherIncome`), `896` (`approveApBill`), and `977` (`payApBill`), and add regression tests covering those three functions.
2. Back up `medlink_test` and cleanly remove the confirmed orphaned test `journal_entries` / `journal_entry_lines` (the `10` `invoice_issued`, `6` `payment_received` excluding legitimate historical entries if any, and `3` `settlement_clearing` JEs `4229`, `4254`, `4282`) so `1030` reconciles to `0.00`.
3. Add E2E verification for `airtel` (`1035`) and `card` (`1040`) clearing + settlement flows and correct the frontend test count in the closure report to `15/15`.
