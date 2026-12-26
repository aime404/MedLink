# MEDLINK — STAGE 4F FINANCIAL SUBLEDGER COMPLETION REPORT

**Date:** 2026-12-25  
**Target Environment:** `medlink_test` (MariaDB 10.4.28)  
**Protected Production Database (`medlink`):** Untouched  
**Overall Verdict:** **PASS** (All Stage 4F financial subledgers implemented, integrated with GL/Cash Flow/Notes, and verified; missing historical unit costs and unconfigured policies transparently disclosed)

---

## 1. Initial Discovery Matrix

| Area | Existing implementation | Missing functionality | Proposed integration |
|---|---|---|---|
| Fixed assets | `assets.view/manage/approve` permissions only; no `fixed_assets` table | Asset financial register, capitalization threshold policy, GL capitalization (`1500`) | Added `fixed_assets` + `facility_accounting_policies` + GL capitalization workflow (`PASS`) |
| Depreciation | None | Configurable methods, schedules, duplicate-period prevention, `5040`/`1590` GL posting | Added `fixed_asset_depreciation_runs` (`uq_asset_dep_period`) + SoD approval (`PASS`) |
| Inventory valuation | `drugs`, `drug_stock_movements`, `consumable_items`, `consumable_stock_movements`, `stores` (quantities only) | `unit_cost`, `inventory_valuation_events`, GL `1200` reconciliation, unvalued stock disclosure | Added `unit_cost` columns, `inventory_valuation_events`, and GL `1200` reconciliation (`PASS`) |
| Borrowings | None | Loan register, repayment schedules, principal vs interest/fee separation, GL `2200/2500/2250/5050` | Added `borrowings`, `borrowing_repayment_schedules`, `borrowing_transactions` (`PASS`) |
| Related parties | None | Controlled related-party register and disclosure approvals | Added `related_parties` & `related_party_transactions` with SoD approval (`PASS`) |
| Financial Notes | `financial_statement_notes`, `financial_statement_note_versions` with static `missing_information` | Live subledger schedules for PPE, inventory, borrowings, related parties & policies | Upgraded `buildSystemNoteFigures` in `stage4cFinance.service.js` (`PASS`) |

---

## 2. Existing Modules Reused

- `glPosting.service.js` (`postJournalEntryTx`, `resolveAccountIdsByCodeTx`) — balanced postings, closed period protection, audit logging.
- `accounting.service.js` (`getTrialBalance`, `getBalanceSheet`, `getIncomeStatement`, `getArApAgingReport`).
- `stage4cFinance.service.js` (`computeCashFlowPeriod`, `buildSystemNoteFigures`, `listFinancialNotes`).
- `reportScope.service.js` (`resolveReportFacilityScope`) and existing RBAC middleware (`requirePermission`, `requireAnyPermission`).
- `FinanceAccountingPage.jsx` and `financeService.js`.

---

## 3. Missing Functionality Implemented

- Configurable `facility_accounting_policies` (no invented capitalization thresholds or costing methods).
- Complete Fixed Asset lifecycle (`registerFixedAsset`, `capitalizeFixedAsset`, `generateDepreciationRun`, `approveDepreciationRun`, `requestAssetDisposal`, `approveAssetDisposal`, `getFixedAssetReconciliation`).
- Complete Inventory Valuation subledger (`getInventoryValuationSummary`, `recordInventoryValuationEvent`, `approveInventoryValuationEvent`) preserving quantities for unvalued SKUs (`5/5` active drugs currently lack `unit_cost`).
- Complete Borrowings & Loan subledger (`createBorrowing`, `approveAndDisburseBorrowing`, `recordBorrowingTransaction`, `approveBorrowingTransaction`, `getBorrowingsReconciliation`).
- Complete Related-Party Register & Disclosures (`createRelatedParty`, `approveRelatedParty`, `recordRelatedPartyTransaction`, `approveRelatedPartyTransaction`).
- Unified Subledger-to-GL Reconciliation (`getSubledgerGlReconciliation`).
- Frontend `Stage4fSubledgerPanel` integrated into `FinanceAccountingPage.jsx`.

---

## 4. Database Migrations and Checksums

- **Migration File:** [042_stage4f_financial_subledgers.sql](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/database/migrations/042_stage4f_financial_subledgers.sql)
- **SHA-256:** `706e102e7d948e0bbe045f0fc7e801e9670cb8bd6d9b0726e0f7c12a5ea330e3`
- **Recorded in `schema_migrations`:** `version = '042'`, `applied_at = '2026-12-25 19:12:47'`
- **COA Accounts Seeded:** `1200`, `1500`, `1590`, `2200`, `2250`, `2500`, `4080`, `5040`, `5050`, `5080`.

---

## 5. Backup Details and Checksum

- **Backup File:** `database/backups/medlink_test_pre_stage4f_20261225.sql`
- **Size:** `3.0M`
- **SHA-256:** `6b52b6fc29c7eb590498695a4fd05cc00a8cc959439d005237b479dd1e4bb0d6`

---

## 6. Fixed Asset Subledger Evidence (**PASS**)

Verified in `stage4fFinancialSubledgers.test.js` Test 1:
- Below-threshold asset (`40,000` < `50,000` threshold) blocked from capitalization (`409`).
- Above-threshold asset (`120,000`) capitalized (`Dr 1500 / Cr 2010`), depreciated (`10,000`, `Dr 5040 / Cr 1590`), duplicate period `2026-12` blocked (`409`), self-approval blocked (`403`), and disposed (`115,000` proceeds → `5,000` gain to `4080`, `NBV = 0`).

---

## 7. Inventory Valuation Evidence (**PASS**)

Verified in `stage4fFinancialSubledgers.test.js` Test 2:
- Unvalued event (`unit_cost = null`) saved as `status = 'unvalued'` without fabricating a GL entry.
- Valued `purchase_receipt` (`10 * 500 = 5,000`) posted (`Dr 1200 / Cr 2010`) with duplicate source reference blocked (`409`).
- Existing `5` active `drugs` in `medlink_test` have `unit_cost IS NULL`, so physical quantities are preserved and `missing_cost_disclosure` is reported.

---

## 8. Borrowings Subledger Evidence (**PASS**)

Verified in `stage4fFinancialSubledgers.test.js` Test 3:
- Loan (`100,000` RWF) disbursed (`Dr 1020 / Cr 2500`, self-approval blocked `403`).
- Combined principal (`25,000`) + interest (`2,000`) repayment posted (`Dr 2500 25,000 / Dr 5050 2,000 / Cr 1020 27,000`), reducing `outstanding_principal` to `75,000` and reconciling 100% with GL (`is_reconciled = true`).

---

## 9. Related-Party Disclosure Evidence (**PASS**)

Verified in `stage4fFinancialSubledgers.test.js` Test 4:
- Related party registration & transaction disclosure require `finance.approve` with SoD enforced (`403` on self-approval).

---

## 10. Financial Notes Evidence (**PASS**)

Verified in `stage4fFinancialSubledgers.test.js` Test 4 and `stage4eFinalRemediation.test.js` Test 5:
- `buildSystemNoteFigures` in `stage4cFinance.service.js` now pulls live `fixed_assets`, `drugs`, `consumable_items`, `borrowings`, `related_parties`, and `facility_accounting_policies` figures while preserving truthful `missing_information` flags where data/policy is unconfigured.

---

## 11. Cash Flow and GL Integration Evidence (**PASS**)

- `computeCashFlowPeriod` in `stage4cFinance.service.js` splits combined `loan_repayment` entries so principal (`-25,000`) maps to **Financing**, interest (`-2,000`) maps to **Operating**, loan proceeds (`+100,000`) map to **Financing**, and asset disposal proceeds (`+115,000`) map to **Investing**, reconciling `100%` with GL cash (`gl_reconciliation.is_reconciled = true`).
- Post-suite check: `unbalanced_je = 0`.

---

## 12. Facility and Role-Based Security Results (**PASS**)

- `admin` without `finance.approve` blocked (`403`) from setting accounting policies and financial approvals.
- Cross-facility access (`facB` queried by `facA`-scoped user) blocked (`403`).
- Closed accounting period blocks backdated capitalization (`409 ACCOUNTING_PERIOD_CLOSED`).

---

## 13. Backend and Frontend Test Results (**PASS**)

- **Full Sequential Backend Suite** (`cd backend && node --test --test-concurrency=1 tests/*.test.js`): **142/142 passed** across **25/25 suites** (`0` failed, `0` skipped, `0` cancelled, duration `80.1s`), including **5/5** in `stage4fFinancialSubledgers.test.js`.
- **Frontend Test Suite** (`16` `.test.mjs` files): **16/16 passed** (`0` failed).
- **Frontend Production Build** (`cd frontend && npm run build`): **Passed** (`✓ built in 22.03s`).

---

## 14. Remaining Limitations and Missing Source Data

- Existing `5` active `drugs` in `medlink_test` have `unit_cost IS NULL` (historical stock without purchase cost); preserved as physical quantities with explicit `missing_cost_disclosure`.
- Default `facility_accounting_policies` thresholds/costing methods remain `NULL` until configured by Finance for each facility.

---

## 15. Production Isolation Confirmation

- `SELECT DATABASE()` confirmed `medlink_test`.
- Production `medlink` was never connected to, queried, migrated, or modified.
- No Git history operations occurred (`HEAD` remains `c8aa995`).

---

## 16. Exact Files Changed

- **Created:**
  - [042_stage4f_financial_subledgers.sql](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/database/migrations/042_stage4f_financial_subledgers.sql)
  - [stage4fSubledgers.service.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/stage4fSubledgers.service.js)
  - [stage4fSubledgers.controller.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/controllers/stage4fSubledgers.controller.js)
  - [stage4fFinancialSubledgers.test.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/tests/stage4fFinancialSubledgers.test.js)
  - [Stage4fSubledgerPanels.jsx](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/frontend/src/components/finance/Stage4fSubledgerPanels.jsx)
  - [stage4fSubledgers.test.mjs](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/frontend/tests/stage4fSubledgers.test.mjs)
  - [MEDLINK_STAGE_4F_FINANCIAL_SUBLEDGER_COMPLETION_REPORT.md](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/docs/audits/MEDLINK_STAGE_4F_FINANCIAL_SUBLEDGER_COMPLETION_REPORT.md)
- **Modified:**
  - [stage4cFinance.service.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/stage4cFinance.service.js)
  - [finance.routes.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/routes/finance.routes.js)
  - [financeService.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/frontend/src/services/financeService.js)
  - [FinanceAccountingPage.jsx](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/frontend/src/pages/FinanceAccountingPage.jsx)
