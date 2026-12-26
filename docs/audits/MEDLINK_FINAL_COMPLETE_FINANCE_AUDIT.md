# MEDLINK — FINAL COMPLETE FINANCE AUDIT (Stages 1–4D)

**Audit Date:** 2026-12-23  
**Project Directory:** `/Applications/XAMPP/xamppfiles/htdocs/MedLink`  
**Audited Database:** `medlink_test` (MariaDB 10.4.28, `127.0.0.1:3306`)  
**Production Database:** `medlink` — **NOT ACCESSED OR MODIFIED**  
**Audit Authorization:** Strictly Read-Only Audit (zero application code, migration, or test modifications)  

---

## 1. Executive Summary

MEDLINK's finance and management reporting implementation across **Stages 1–4D** provides strong foundational controls: two-step payment authorization (`pending_approval` → `approved`/`rejected`), separation of duties (blocking cashiers and preparers from self-approving payments, bank adjustments, settlement reconciliations, financial notes, and period reopenings), server-side facility/department scoping (`resolveReportFacilityScope`), strict exclusion of general `admin` from financial operations and reporting, double-entry GL posting with closed-period protection, and 130/130 passing backend sequential tests plus 15/15 passing frontend test suites and a clean Vite production build.

However, this independent audit identified **zero Critical**, **zero High** (within Stages 1–4D finance), **five Medium**, and **three Low** findings—primarily concerning payment-channel GL clearing accounts (Mobile Money/Card posting directly to GL `1020`), `saved_reports` `allowed_roles_json`/`department_id` enforcement gaps on execution, `finance_expenses` lacking facility-level scoping, `invoice_items.provider_user_id` not being populated by `billingEngine.service.js`, unimplemented fixed-asset/borrowings/consumable-valuation subledgers (properly disclosed via `missing_information`), and pre-existing `tests/integration/mariadb.integration.test.js` failures outside Stages 1–4D.

**Overall Conclusion:** **B. CONDITIONALLY READY — REMEDIATION REQUIRED** (for production review; not yet authorized for production deployment).

---

## 2. Scope and Audit Methodology

- **Code & Schema Inspection:** Audited backend services, controllers, routes, middleware, frontend pages/guards, and SQL migrations `031`–`040`.
- **Database Verification:** Verified `SELECT DATABASE() = 'medlink_test'`, `backend/.env` (`DB_NAME=medlink_test`), `schema_migrations` versions `031`–`040` with SHA-256 checksums, `journal_entry_lines` double-entry balance (`tot_dr = 20500.00`, `tot_cr = 20500.00`, `unbalanced_je = 0`), and five timestamped backups.
- **Automated Test Execution:** Executed the complete sequential backend suite (`cd backend && node --test --test-concurrency=1 tests/*.test.js`), all 15 frontend `.test.mjs` suites, and `vite build`.

---

## 3. Guidebook Requirements Matrix (Modules 9, 21, 23 & 24)

*Note: `MEDLINK GUIDEBOOK-1.pdf` was not present inside the repository root; compliance is evaluated against the authoritative Guidebook requirements specified in Modules 9 (pp. 51–66), 21 (pp. 127–134), 23 (pp. 142–158), and 24 (pp. 158–171).*

| Finding ID | Guidebook Module & Requirement | Status | Risk | Evidence |
|---|---|---|---|---|
| **GB-M9-01** | Module 9: Two-step payment cycle, receipts, partial payments, and receivables separation | **PASS** | Low | `billing.service.js`, `financeOps.service.js`, `phase1PaymentAuthorization.test.js` (10/10) |
| **GB-M9-02** | Module 9: Double-entry GL, Trial Balance, Income Statement, Balance Sheet | **PASS** | Low | `glPosting.service.js`, `accounting.service.js`, `unbalanced_je = 0` in `medlink_test` |
| **GB-M9-03** | Module 9: Cash Flow Statement & Period Close | **PASS** | Low | `stage4cFinance.service.js`, `glPosting.service.js` (`ACCOUNTING_PERIOD_CLOSED`), `stage4cFinancialStatementsAndClose.test.js` (6/6) |
| **GB-M9-04** | Module 9: Bank vs Mobile Money / Payment Gateway clearing separation | **PARTIAL** | Medium | `glPosting.service.js:5` maps `momo`/`airtel`/`card` directly to GL `1020` (`Bank Operating Account`) prior to settlement recon |
| **GB-M9-05** | Module 9: Notes to Financial Statements (PPE, Borrowings, Inventory valuation) | **PARTIAL** | Medium | `stage4cFinance.service.js` links GL/AR/AP/cash/drugs/consumables and flags `missing_information` for unbuilt PPE/borrowings/consumable-cost ledgers |
| **GB-M21-01** | Module 21: RBAC separation, SoD, and exclusion of general `admin` from finance | **PASS** | Low | Migrations `034`, `036`, `037`, `039`, `040`; `admin` holds 0 `finance.*`/`billing.*`/`insurance.*` perms in `medlink_test` |
| **GB-M21-02** | Module 21: Facility and department scoping | **PARTIAL** | Medium | Enforced on management/accounting/cash-flow endpoints (`resolveReportFacilityScope`); `finance_expenses` lacks `facility_id` |
| **GB-M23-01** | Module 23: Sensitive report audit logging (`view`, `export`, `print`, fail-closed) | **PASS** | Low | `audit.service.js` (`logSensitiveReportEvent`), `stage4bReportingSecurityAndScoping.test.js` (6/6), `stage4dAdvancedReporting.test.js` (6/6) |
| **GB-M23-02** | Module 23: Saved reports access revalidation | **PARTIAL** | Medium | `executeSavedReport` revalidates `REPORT_REQUIRED_PERMS` and facility scope, but ignores `allowed_roles_json` and `department_id` |
| **GB-M24-01** | Module 24: Operational-to-GL integration & per-service inpatient payment gates | **PASS** | Low | `paymentGate.service.js`, `inpatientBilling.service.js`, `stage3aPaymentGateIntegrity.test.js`, `stage3bInpatientBillingCompleteness.test.js` |

---

## 4. Stage-by-Stage Implementation Assessment

- **Stage 1 (Payment Authorization & Shift Controls):** **PASS** — Cashier collection creates `pending_approval`; finance officer/DOF approval unlocks gates and posts GL idempotently; rejected cash remains tracked (`held_in_drawer` / `returned_to_patient`).
- **Stage 2 (24-Hour Consultation Expiration):** **PASS** — Fixed 24h deadline, lazy + scheduler expiration, append-only lifecycle events, Doctor/Clinical Director reopening.
- **Stage 3A (Gate Integrity & MAR/Discharge RBAC):** **PASS** — `approved_credit` requires active `hospital_payment_arrangements` with transactional reservation/settlement; Finance Manager limits enforced; MAR historical bypass closed.
- **Stage 3B (Inpatient Billing Completeness):** **PASS** — Calendar-day bed accrual (Africa/Kigali midnight rule) and patient consumables with stock reservation and individual payment gates.
- **Stage 4A (KPI & Financial Integrity):** **PASS** — Sargable timestamp ranges, `opening_balance` fix, full-dataset aggregates (no `LIMIT 250`/`100` truncation), `paid_at` attribution, draft/submitted/under-review claims excluded from collectible AR.
- **Stage 4B (Reporting Security & Audit Logging):** **PASS** — Separated operational vs financial permissions, `admin` excluded, `view`/`export`/`print` audit actions, fail-closed `500` on audit failure.
- **Stage 4C (Cash Flow, Reconciliations, Notes, Period Close):** **PARTIAL** — All 6 capabilities implemented and tested; PPE/borrowings/consumable-valuation subledgers absent (explicitly disclosed); MoMo/card post to `1020` directly.
- **Stage 4D (Doctor Attribution, Consolidated Dashboard, Drilldowns, Saved Reports, Exports/Print):** **PARTIAL** — Line-item attribution, PII redaction, CSV/Excel/PDF/print, and saved reports work; `allowed_roles_json`/`department_id` on saved reports and `provider_user_id` auto-population have gaps.

---

## 5. Accounting Integrity Findings

- **FIN-ACC-01 (PASS | Low):** Double-entry integrity verified across `medlink_test` (`SUM(debit) = 20,500.00`, `SUM(credit) = 20,500.00`, `0` unbalanced entries). Source: `glPosting.service.js`, `accounting.service.js`.
- **FIN-ACC-02 (PASS | Low):** Cash Flow Statement (`stage4cFinance.service.js`) excludes internal `1010`↔`1020` transfers, separates investing (`asset_purchase`/`15xx`) and financing (`loan_proceeds`, `loan_repayment`, `capital_contribution`/`22xx`/`30xx`), and reconciles closing cash to GL `1010 + 1020`.
- **FIN-ACC-03 (PASS | Low):** Closed-period posting guard in `glPosting.service.js` blocks backdated entries (`409 ACCOUNTING_PERIOD_CLOSED`) unless `allowClosedPeriodAdjustment = true` or period is formally reopened.
- **FIN-ACC-04 (PARTIAL | Medium):** `finance_expenses` has no `facility_id` column, so `getConsolidatedManagementDashboard` (`stage4dAnalytics.service.js`) filters expenses by date only rather than facility. **Recommended action:** Add nullable `facility_id` to `finance_expenses` and filter by `facilityIds`.

---

## 6. Payment Gates and Tariff Findings

- **FIN-GATE-01 (PASS | Low):** `paymentGate.service.js` enforces per-service clearance across OPD, IPD, nursing, consultation, lab, imaging, pharmacy, consumables, and daily bed charges.
- **FIN-GATE-02 (PASS | Low):** `inpatientBilling.service.js` preserves Primary, Secondary, and Tertiary tariff levels from `service_prices` without fallback to `beds.daily_rate` or `admissions.daily_bed_rate`, failing closed on missing tariffs.

---

## 7. Insurance and Receivables Findings

- **FIN-INS-01 (PASS | Low):** `managementFinance.service.js` (`getInsuranceReceivables`) restricts collectible receivables to `approved`, `partially_approved`, `partially_settled`, and `settled` claims (`total_pending_review` tracked separately for `draft`, `submitted`, `under_review`).
- **FIN-INS-02 (PASS | Low):** Rejected insurance claims remain separated and never auto-convert to patient debt; GL `1100` (Patient AR) and GL `1120` (Insurance AR) reconcile against subledgers without synthetic balancing entries.

---

## 8. Refund and Approval Findings

- **FIN-REF-01 (PASS | Low):** `financeOps.service.js` enforces SoD (`requested_by !== actorId`), checks refundable balances (`assertPaymentRefundEligibleTx`), requires MFA challenge verification for Director of Finance refund approvals (`verifyAndConsumeChallengeTx`), and enforces TOTP step-up for tariff approvals (`accounting.service.js:1206`).

---

## 9. Bank and Payment-Channel Reconciliation Findings

- **FIN-REC-01 (PASS | Low):** `stage4cFinance.service.js` separates Bank Reconciliation (`bank_statement_lines`, `bank_reconciliation_matches`, `bank_reconciliation_adjustments`) from Mobile Money, Airtel, Card Gateway, and Insurance settlement reconciliations (`settlement_reconciliations`), enforcing SHA-256 deduplication and adjustment/approval SoD.
- **FIN-REC-02 (PARTIAL | Medium):** `glPosting.service.js:5` (`resolvePaymentAccountCode`) maps `momo`, `airtel`, and `card` directly to GL `1020` (`Bank Operating Account`) rather than channel clearing accounts (`e.g. 1030/1040`), treating Mobile Money as bank cash equivalent prior to settlement. **Recommended action:** Introduce dedicated clearing accounts for `momo`/`airtel`/`card` and settle into `1020` upon settlement reconciliation approval.

---

## 10. Financial Statements and Notes Findings

- **FIN-NOTE-01 (PASS | Low):** `financial_statement_notes` and `financial_statement_note_versions` maintain append-only version history and SoD approval (`prepared_by !== actorId`).
- **FIN-NOTE-02 (PARTIAL | Medium):** Notes for `property_equipment`, `borrowings`, `related_parties_contingencies`, and consumable unit-cost valuation rely on `missing_information` disclosures because dedicated fixed-asset, loan, and consumable-cost GL subledgers are not yet implemented. **Recommended action:** Retain disclosures until dedicated asset/loan/inventory-valuation modules are authorized.

---

## 11. Doctor Attribution and Performance Findings

- **FIN-DOC-01 (PASS | Low):** `stage4dAnalytics.service.js` attributes each `invoice_items` row to at most one clinician (`COALESCE(ii.provider_user_id, c.doctor_id, so.ordered_by, rx.prescribed_by)`), preventing duplicate attribution across multi-doctor visits and never attributing to `invoices.created_by`. Disclaimers explicitly state attributed revenue is not compensation and not a measure of clinical quality.
- **FIN-DOC-02 (PARTIAL | Medium):** `billingEngine.service.js`, `billing.service.js`, and `inpatientBilling.service.js` do not populate `invoice_items.provider_user_id` directly (`0` occurrences found); manual or unlinked `invoice_items` without `consultation_id`/`service_order_id`/`prescription_id` fall back to `'Unattributed Clinical Service'`. **Recommended action:** Populate `provider_user_id` on `billing_events` and `invoice_items` during clinical order/dispensation billing.

---

## 12. Dashboard and Reporting Findings

- **FIN-RPT-01 (PASS | Low):** `managementFinance.service.js` computes full-dataset aggregates separately from paginated detail (`page`/`limit`, tested with 261 invoices), uses `Africa/Kigali` dates, sargable timestamp bounds, and `opening_balance`.
- **FIN-RPT-02 (PASS | Low):** CSV, Excel SpreadsheetML, PDF (`%PDF-1.4`), and print-friendly HTML exports log `export` vs `print` accurately in `audit_logs` and fail closed (`500`) on audit write failure.
- **FIN-RPT-03 (PARTIAL | Medium):** `executeSavedReport` in `stage4dAnalytics.service.js` revalidates `REPORT_REQUIRED_PERMS` and facility scope, but does not enforce `saved_reports.allowed_roles_json` when `is_shared = 1` and does not forward `saved_reports.department_id` into `runReportByType`. **Recommended action:** Enforce `allowed_roles_json` membership check and pass `department_id` into scoped report execution.

---

## 13. RBAC and Security Findings

- **FIN-SEC-01 (PASS | Low):** Verified in `medlink_test` that `admin` has **zero** `finance.*`, `billing.*`, or `insurance.*` permissions; `reportScope.service.js` has no `admin` bypass; `auditor` is read-only; `cashier` is self-scoped on cashier performance; cross-facility and cross-department requests return `403`.

---

## 14. End-to-End Workflow Findings

- **FIN-E2E-01 (PASS | Low):** End-to-end clinical-to-financial flows (registration → visit → consultation → order → tariff/insurance → pending payment → finance approval → GL posting → AR/reconciliation → reporting → refund/reversal → period close) are verified across `phase1PaymentAuthorization.test.js`, `stage3aPaymentGateIntegrity.test.js`, `stage3bInpatientBillingCompleteness.test.js`, `stage4aFinancialIntegrityAndKpis.test.js`, `stage4bReportingSecurityAndScoping.test.js`, `stage4cFinancialStatementsAndClose.test.js`, and `stage4dAdvancedReporting.test.js`.

---

## 15. Test Results

| Command | Date/Time | Result | Notes |
|---|---|---|---|
| `cd backend && node --test --test-concurrency=1 tests/*.test.js` | 2026-12-23 11:50 | **130 passed, 0 failed, 0 skipped** (25 suites, `83.76s`) | Covers Milestones 5B, 6C–6H, Security, Stage 8, Stage 9, Phase 1–2, Stages 3A–4D |
| `for f in frontend/tests/*.test.mjs; do node --test "$f" \|\| exit 1; done` | 2026-12-23 11:49 | **15/15 files passed, 0 failed** | All frontend helper, RBAC, and contract tests |
| `cd frontend && npm run build` | 2026-12-23 11:49 | **Passed** (`18.54s`) | Vite production bundle built cleanly |
| `tests/integration/mariadb.integration.test.js` | Pre-existing baseline | **Pre-existing failures outside Stages 1–4D** | Not re-run/modified during this audit; documented as pre-existing |

---

## 16. Production Isolation Evidence

- `SELECT DATABASE()` returned `medlink_test`.
- `backend/.env` specifies `DB_HOST=127.0.0.1`, `DB_PORT=3306`, `DB_NAME=medlink_test`.
- All 5 pre-stage backups exist on disk with verified SHA-256 checksums (`medlink_test_pre_stage4a_20261223.sql` through `medlink_test_pre_stage4d_20261223.sql`).
- Production `medlink` was never connected to, queried, migrated, or modified.

---

## 17. Outstanding Defects & Dependencies

1. **FIN-REC-02 (Medium):** Mobile Money (`momo`/`airtel`) and `card` post to GL `1020` directly instead of dedicated clearing accounts.
2. **FIN-RPT-03 (Medium):** `executeSavedReport` does not enforce `allowed_roles_json` or forward `department_id`.
3. **FIN-DOC-02 (Medium):** `billingEngine.service.js` does not populate `invoice_items.provider_user_id` directly.
4. **FIN-ACC-04 (Medium):** `finance_expenses` lacks `facility_id` scoping in consolidated dashboard totals.
5. **FIN-NOTE-02 (Medium):** PPE, borrowings, and consumable unit-cost GL valuation depend on future subledger modules (currently disclosed via `missing_information`).
6. **FIN-TEST-01 (Low):** Pre-existing `mariadb.integration.test.js` failures and residual synthetic test users in `medlink_test.users` from prior interrupted test runs.

---

## 18. Risk Classification Summary

| Severity | Count | Finding IDs |
|---|---|---|
| **Critical** | 0 | — |
| **High** | 0 | — |
| **Medium** | 5 | `FIN-REC-02`, `FIN-RPT-03`, `FIN-DOC-02`, `FIN-ACC-04`, `FIN-NOTE-02` |
| **Low** | 12 | All verified `PASS` controls + `FIN-TEST-01` |

---

## 19. Recommended Remediation Priorities

1. **Priority 1 (Medium):** Enforce `saved_reports.allowed_roles_json` and `department_id` in `stage4dAnalytics.service.js` (`executeSavedReport`).
2. **Priority 2 (Medium):** Add clearing accounts for `momo`/`airtel`/`card` in `glPosting.service.js` and settle into `1020` upon settlement reconciliation approval.
3. **Priority 3 (Medium):** Add `facility_id` to `finance_expenses` and populate `invoice_items.provider_user_id` in `billingEngine.service.js`.
4. **Priority 4 (Low):** Resolve pre-existing `mariadb.integration.test.js` failures and clean residual synthetic test users in `medlink_test` before production cutover review.

---

## 20. Final Production-Readiness Conclusion

**B. CONDITIONALLY READY — REMEDIATION REQUIRED**

MEDLINK's core financial controls, payment gates, RBAC/SoD, facility scoping, audit logging, and financial statements across Stages 1–4D are substantially complete and pass all 130 sequential backend tests and 15 frontend suites on `medlink_test`. However, before production deployment authorization, the Medium findings above (`FIN-REC-02`, `FIN-RPT-03`, `FIN-DOC-02`, `FIN-ACC-04`) should be remediated and verified in a controlled pass, and production deployment must remain separately authorized.
