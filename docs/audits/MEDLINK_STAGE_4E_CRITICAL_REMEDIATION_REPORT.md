# MEDLINK — STAGE 4E CRITICAL REMEDIATION REPORT
## Runtime Accounting Fixes, Orphaned Journal Investigation & Recovery Plan

**Date:** 2026-12-25  
**Target Environment:** `medlink_test` (Production `medlink` untouched)  
**Final Decision:** **C. DATABASE RECOVERY BLOCKED — APPROVAL REQUIRED**

---

## 1. Original Critical Findings

From [MEDLINK_STAGE_4E_INDEPENDENT_VERIFICATION.md](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/docs/audits/MEDLINK_STAGE_4E_INDEPENDENT_VERIFICATION.md):

| Finding | Status |
| --- | --- |
| 1. Undefined `exp.facility_id` references in `accounting.service.js` (`recordOtherIncome`, `approveApBill`, `payApBill`) | **RESOLVED** |
| 2. Orphaned `journal_entries` / `journal_entry_lines` and resulting `-28,200.00` RWF balance in `1030` in `medlink_test` | **BLOCKED — AWAITING APPROVAL** |

---

## 2. Root Cause of Each Runtime Failure

During Stage 4E (`FIN-ACC-04`), `facilityId: exp.facility_id || null` was added to `payExpense` in `accounting.service.js` (`L694`, where `exp` is the locked `finance_expenses` row) and inadvertently copied into three adjacent `postJournalEntryTx` calls where no `exp` variable exists:
1. `recordOtherIncome` ([accounting.service.js:776](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/accounting.service.js#L776)) — `exp` undefined (`ReferenceError: exp is not defined`).
2. `approveApBill` ([accounting.service.js:896](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/accounting.service.js#L896)) — `exp` undefined (`ReferenceError: exp is not defined`); `ap_bills` already stores `bill.facility_id`.
3. `payApBill` ([accounting.service.js:977](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/accounting.service.js#L977)) — `exp` undefined (`ReferenceError: exp is not defined`); `ap_bills` already stores `bill.facility_id`.

---

## 3. Exact Fixes and Affected Functions

1. **`resolveValidatedFacilityIdTx(conn, facilityId)`** ([accounting.service.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/accounting.service.js)): validates optional `facilityId` as a positive integer and confirms the facility exists in `facilities` (`400` / `404` on invalid/missing ID).
2. **`recordOtherIncome`** ([accounting.service.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/accounting.service.js), [finance.controller.js:354](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/controllers/finance.controller.js#L354)): accepts `facilityId` (resolved via `resolveReportFacilityScope` in controller), validates via `resolveValidatedFacilityIdTx`, and passes `facilityId: effFacilityId` to `postJournalEntryTx`.
3. **`createApBill`** ([accounting.service.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/accounting.service.js), [finance.controller.js:419](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/controllers/finance.controller.js#L419)): resolves `facilityId` via `resolveReportFacilityScope` in controller, validates via `resolveValidatedFacilityIdTx`, and persists `ap_bills.facility_id`.
4. **`approveApBill` & `payApBill`** ([accounting.service.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/accounting.service.js)): pass `facilityId: bill.facility_id || null` from the locked `ap_bills` row `bill`, preserving SoD (`bill.created_by !== actorId`), approval checks, and audit logging.

---

## 4. Regression Test Evidence

Added Test 6 (`Accounting runtime fixes: recordOtherIncome, approveApBill & payApBill propagate facility_id and enforce SoD`) to [stage4eFinalRemediation.test.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/tests/stage4eFinalRemediation.test.js):
- Verifies `403` at HTTP layer and `404 FACILITY_NOT_FOUND` at service layer for invalid `facility_id = 99999999`.
- Verifies `recordOtherIncome` posts `journal_entries.facility_id = facA`.
- Verifies `createApBill` persists `ap_bills.facility_id = facA`, blocks self-approval (`403`), and both `approveApBill` and `payApBill` post `journal_entries.facility_id = facA`.
- `cd backend && node --test tests/stage4eFinalRemediation.test.js`: **7/7 passed** (`0` failed).

---

## 5. Complete Orphaned Journal Investigation (Read-Only)

Read-only inspection of `medlink_test` identified **19** journal entries whose `source_id` is absent from `invoices` (`10`), `payments` (`6`), or `settlement_reconciliations` (`3`):

- **Baseline Historical (`2` rows — `2026-12-21`, users `6794` Admin 6A / `6804` Cash 6A):**
  - `2154` (`JE-2026-38F0AA`, `invoice_issued`, `source_id=705`, `5,000.00` RWF: `1100 Dr 5000 / 4010 Cr 5000`)
  - `2155` (`JE-2026-88CEE4`, `payment_received`, `source_id=1327`, `5,000.00` RWF: `1010 Dr 5000 / 1100 Cr 5000`)
  - Pre-existing Stage 6A baseline records preserved by prior phases.
- **Stage 4E Failed Test Cleanup (`15` rows — `2026-12-23`, `4e_recep_a_*` / `4e_dof_a_*`):**
  - `9` `invoice_issued` JEs (`4225, 4226, 4227, 4230, 4233, 4255, 4258, 4261, 4283`), each `11,000.00` RWF (`1100 Dr 11000 / 4010 Cr 4000 / 4020 Cr 2000 / 4030 Cr 5000`).
  - `5` `payment_received` JEs (`4228, 4231, 4259, 4262, 4284`) with `0.00` lines (`journal_entry_lines` already deleted, header row left orphaned).
  - `1` `settlement_clearing` JE (`4229`, `source_id=13`) with `0.00` lines (`journal_entry_lines` already deleted, header row left orphaned).
- **Stage 4C Incomplete Test Cleanup (`2` rows — `2026-12-30`, `4c_dof_*`):**
  - `4254` (`JE-2026-C0F56F`, `settlement_clearing`, `source_id=16`, `facility_id=620` `[TEMP 4C] Fac A 1798019932281`, `14,100.00` RWF: `1020 Dr 13700 / 5020 Dr 400 / 1030 Cr 14100`).
  - `4282` (`JE-2026-C36AA7`, `settlement_clearing`, `source_id=22`, `facility_id=634` `[TEMP 4C] Fac A 1798020048950`, `14,100.00` RWF: `1020 Dr 13700 / 5020 Dr 400 / 1030 Cr 14100`).
  - Sum of `4254` + `4282` = **`28,200.00` RWF**, accounting for 100% of the `-28,200.00` RWF balance in `1030` (`+27,400.00` in `1020`, `+800.00` in `5020`).

---

## 6. Recovery Mapping and Proposed Actions (Awaiting Explicit Approval)

| Journal entry | Source type | Source reference | Amount (RWF) | Facility | Finding | Recommended treatment |
|---|---|---|---:|---|---|---|
| `2154` (`JE-2026-38F0AA`) | `invoice_issued` | `705` (`INV-2026-55557D`) | `5,000.00` | `NULL` | Legitimate posting with missing source record (Stage 6A baseline, `6794`) | **Preserve untouched** |
| `2155` (`JE-2026-88CEE4`) | `payment_received` | `1327` (`RCP-2026-53C063`) | `5,000.00` | `NULL` | Legitimate posting with missing source record (Stage 6A baseline, `6804`) | **Preserve untouched** |
| `4225` (`JE-2026-012C0E`) | `invoice_issued` | `3253` (`INV-2026-E756AB`) | `11,000.00` | `NULL` | Failed or incomplete test transaction (`11062` `4e_recep_a`) | Remove synthetic test JE + lines after backup |
| `4226` (`JE-2026-22F1C5`) | `invoice_issued` | `3254` (`INV-2026-D9E2CF`) | `11,000.00` | `NULL` | Failed or incomplete test transaction (`11071` `4e_recep_a`) | Remove synthetic test JE + lines after backup |
| `4227` (`JE-2026-FBBB72`) | `invoice_issued` | `3255` (`INV-2026-8FD7D2`) | `11,000.00` | `NULL` | Failed or incomplete test transaction (`11080` `4e_recep_a`) | Remove synthetic test JE + lines after backup |
| `4228` (`JE-2026-C1B8A5`) | `payment_received` | `2508` (`RCP-2026-22677F`) | `0.00` (`0` lines) | `NULL` | Failed or incomplete test transaction (`11073` `4e_dof_a`) | Remove empty synthetic JE header after backup |
| `4229` (`JE-2026-AD0B57`) | `settlement_clearing` | `13` (`SREC-2026-43171D`) | `0.00` (`0` lines) | `NULL` | Failed or incomplete test transaction (`11073` `4e_dof_a`) | Remove empty synthetic JE header after backup |
| `4230` (`JE-2026-36D631`) | `invoice_issued` | `3256` (`INV-2026-FCC7D8`) | `11,000.00` | `NULL` | Failed or incomplete test transaction (`11089` `4e_recep_a`) | Remove synthetic test JE + lines after backup |
| `4231` (`JE-2026-70DC93`) | `payment_received` | `2509` (`RCP-2026-7A2C13`) | `0.00` (`0` lines) | `NULL` | Failed or incomplete test transaction (`11082` `4e_dof_a`) | Remove empty synthetic JE header after backup |
| `4233` (`JE-2026-5B62C0`) | `invoice_issued` | `3257` (`INV-2026-2169EB`) | `11,000.00` | `NULL` | Failed or incomplete test transaction (`11098` `4e_recep_a`) | Remove synthetic test JE + lines after backup |
| `4254` (`JE-2026-C0F56F`) | `settlement_clearing` | `16` (`SREC-2026-20413A`) | `14,100.00` | `620` (`[TEMP 4C]`) | Failed or incomplete test transaction (`11135` `4c_dof`) | Remove synthetic `[TEMP 4C]` JE + lines after backup |
| `4255` (`JE-2026-DDD826`) | `invoice_issued` | `3540` (`INV-2026-2F3A8C`) | `11,000.00` | `NULL` | Failed or incomplete test transaction (`11152` `4e_recep_a`) | Remove synthetic test JE + lines after backup |
| `4258` (`JE-2026-E2D42E`) | `invoice_issued` | `3541` (`INV-2026-306296`) | `11,000.00` | `NULL` | Failed or incomplete test transaction (`11161` `4e_recep_a`) | Remove synthetic test JE + lines after backup |
| `4259` (`JE-2026-594248`) | `payment_received` | `2534` (`RCP-2026-D39DAD`) | `0.00` (`0` lines) | `NULL` | Failed or incomplete test transaction (`11154` `4e_dof_a`) | Remove empty synthetic JE header after backup |
| `4261` (`JE-2026-971A32`) | `invoice_issued` | `3542` (`INV-2026-6E591D`) | `11,000.00` | `NULL` | Failed or incomplete test transaction (`11170` `4e_recep_a`) | Remove synthetic test JE + lines after backup |
| `4262` (`JE-2026-794D8E`) | `payment_received` | `2535` (`RCP-2026-3122D1`) | `0.00` (`0` lines) | `NULL` | Failed or incomplete test transaction (`11163` `4e_dof_a`) | Remove empty synthetic JE header after backup |
| `4282` (`JE-2026-C36AA7`) | `settlement_clearing` | `22` (`SREC-2026-93D481`) | `14,100.00` | `634` (`[TEMP 4C]`) | Failed or incomplete test transaction (`11207` `4c_dof`) | Remove synthetic `[TEMP 4C]` JE + lines after backup |
| `4283` (`JE-2026-975E4B`) | `invoice_issued` | `3825` (`INV-2026-5C7DB7`) | `11,000.00` | `NULL` | Failed or incomplete test transaction (`11224` `4e_recep_a`) | Remove synthetic test JE + lines after backup |
| `4284` (`JE-2026-582074`) | `payment_received` | `2558` (`RCP-2026-6AA3AE`) | `0.00` (`0` lines) | `NULL` | Failed or incomplete test transaction (`11217` `4e_dof_a`) | Remove empty synthetic JE header after backup |

---

## 7. Before-and-After Accounting Balances

**Database recovery was NOT executed** (awaiting explicit user approval per Part B3 & Final Stop Condition). Current observed balances in `medlink_test`:
- `1010` (`Cash on Hand`): `5,000.00` RWF (`5,000.00 Dr / 0.00 Cr`)
- `1020` (`Bank Operating Account`): `27,400.00` RWF (`27,400.00 Dr / 0.00 Cr`)
- `1030` (`Mobile Money Clearing Account`): **`-28,200.00` RWF** (`0.00 Dr / 28,200.00 Cr`)
- `1035` (`Airtel Money Clearing Account`): `0.00` RWF
- `1040` (`Card / Payment Gateway Clearing Account`): `0.00` RWF
- `5020` (`Operating & Administrative Expenses`): `800.00` RWF (`800.00 Dr / 0.00 Cr`)
- `unbalanced_je`: `0`

---

## 8. Remaining Orphaned Entries and Explanations

All 19 orphaned entries listed in Section 5 remain untouched in `medlink_test` pending explicit recovery authorization.

---

## 9. Account 1030, 1020 and 5020 Verification

- `1030` (`Mobile Money Clearing Account`) and `1020` (`Bank Operating Account`) are active asset accounts; their current `-28,200.00` / `+27,400.00` balances are caused solely by orphaned `[TEMP 4C]` `settlement_clearing` JEs `4254` and `4282`.
- `5020` is `Operating & Administrative Expenses` (`expense`, `debit`, `is_active = 1`). Note: it is not named `Payment Processing Fees` in `chart_of_accounts`, so any dedicated fee sub-account would require separate accounting policy approval.

---

## 10. Full Backend / Frontend Test Results

- **Full Sequential Backend Suite** (`cd backend && node --test --test-concurrency=1 tests/*.test.js`): **137/137 passed** across **25/25 suites** (`0` failed, `0` skipped, `0` cancelled, duration `110.1s`).
- **Frontend Test Suite** (`ls -1 frontend/tests/*.test.mjs | wc -l` = **15** files; `for f in frontend/tests/*.test.mjs; do node --test "$f" || exit 1; done`): **15/15 test files passed** (`0` failed).
- **Frontend Production Build** (`cd frontend && npm run build`): **Passed** (`✓ built in 23.96s`).

---

## 11. Backup Path and SHA256

No new database recovery backup was created in this task because database recovery was **not** executed (awaiting authorization). Latest pre-Stage-4E backup remains `database/backups/medlink_test_pre_stage4e_20261223.sql` (SHA-256: `8da2af2f699746177a5e1f3eff733a698880a5b2df36c3dba90c3b1c9626cd8d`).

---

## 12. Database Isolation Evidence

- `SELECT DATABASE()` returned `medlink_test`.
- `backend/.env` `DB_NAME=medlink_test`; `backend/src/config/env.js:33-37` blocks non-production connections to `medlink`.
- Production `medlink` was never accessed or modified.

---

## 13. Exact Files Changed

- [accounting.service.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/services/accounting.service.js)
- [finance.controller.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/src/controllers/finance.controller.js)
- [stage4eFinalRemediation.test.js](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/backend/tests/stage4eFinalRemediation.test.js)
- [MEDLINK_STAGE_4E_CRITICAL_REMEDIATION_REPORT.md](file:///Applications/XAMPP/xamppfiles/htdocs/MedLink/docs/audits/MEDLINK_STAGE_4E_CRITICAL_REMEDIATION_REPORT.md)

---

## 14. Outstanding Non-Critical Findings

1. `8` `[TEMP 4E]` facility rows from pre-fix test iterations in this session, plus `[TEMP 4C]` (`620, 621, 634, 635`) and `[TEMP 12F]` (`535`–`538`) facility rows remain in `medlink_test.facilities`.
2. `5020` is named `Operating & Administrative Expenses` rather than a dedicated `Payment Processing Fees` account.
3. `airtel` (`1035`) and `card` (`1040`) clearing flows are not yet covered by E2E settlement tests.

---

### FINAL DECISION

**C. DATABASE RECOVERY BLOCKED — APPROVAL REQUIRED**
