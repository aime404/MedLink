# MEDLINK — STAGE P7: UNIFIED CONSOLIDATED INVOICING & PER-SERVICE PAYMENT AUTHORIZATION REPORT

**Date:** 2026-12-27  
**Project:** `/Applications/XAMPP/xamppfiles/htdocs/MedLink`  
**Database:** `medlink_test` ONLY (Production `medlink` untouched)  
**Pre-Implementation Backup:** `database/backups/medlink_test_pre_stage_p7_20261227.sql` (`4.3M`, SHA-256: `b91c00725819fd05e64f92cd610acfdaa9d9362c1e5575d1c60dd3cb9d344031`)  
**Migration Applied:** `database/migrations/066_stage_p7_unified_invoicing_and_policies.sql` (`schema_migrations` version `066`)

---

## 1. Implementation Details

### A. Database Migration (`066_stage_p7_unified_invoicing_and_policies.sql`)
- Extended `payments.method` enum with `'mtn_momo_code'` alongside `'cash'`, `'momo'`, `'airtel'`, `'card'`, `'bank'`, and `'insurance'`.
- Created `payment_authorization_policies` table supporting facility-, service-type-, service-, and payer-type-specific `required_deposit_percent` and `allow_partial_release` configuration.

### B. Consolidated Visit Invoicing (`billing.service.js`, `billing.controller.js`, `billing.routes.js`)
- Added `POST /api/billing/visits/:visitId/consolidate-invoice` (`consolidateVisitInvoice`):
  - Reuses the single active consolidated invoice on a visit (`status NOT IN ('cancelled', 'refunded')`), appending new service lines (`visit_consultation`, `service_order`, `prescription`, `billing_event`) without creating duplicate invoices per department.
  - Enforces `409 DUPLICATE_CHARGE` via `active_bill_key` uniqueness, recalculates `subtotal_amount`, `total_amount`, `insurance_amount`, `patient_amount`, and invoice `status`, syncs `syncVisitPaymentGatesTx`, and records `audit_logs`.

### C. Configurable Per-Service Payment Authorization (`paymentGate.service.js`, `billing.service.js`, `glPosting.service.js`, `accounting.service.js`)
- Added `resolveAuthorizationPolicyTx` in `paymentGate.service.js` and `v.facility_id` selection in `loadVisitGateContextTx`.
- Updated `checkInvoiceLinesClearanceTx` and `recordPayment` (`billing.service.js`) so:
  - By default (when no custom policy row exists), 100% of patient responsibility is required (`CASH_PARTIAL_PAYMENT_FORBIDDEN` preserved).
  - When a `payment_authorization_policies` row configures `allow_partial_release = 1` and a `required_deposit_percent` (e.g. `50%`), partial instalments below the threshold remain blocked (`402 PAYMENT_CLEARANCE_REQUIRED`), and instalments meeting/exceeding the configured threshold release that specific service line.
- Added `GET /api/billing/authorization-policies` and `POST /api/billing/authorization-policies`.
- Mapped `'mtn_momo_code'` to Mobile Money clearing account `1030` in `glPosting.service.js` and `VALID_PAYMENT_METHODS` in `accounting.service.js`.

---

## 2. Verification Results

- **Stage P7 Focused Suite (`backend/tests/stageP7UnifiedInvoicing.test.js`):** **1/1 passed** (`0` failures) — verifies consultation prepayment gate (`402` before -> `201` after `mtn_momo_code` payment & Finance Manager approval), cashier self-approval SoD rejection (`403`), consolidating Lab + Imaging onto the SAME visit invoice (`invoice.id`, 3 separate lines, accurate `outstanding_balance`), duplicate line rejection (`409`), configurable 50% deposit policy (40% blocked `402` -> 50% released `201`), and instalment balance reconciliation (`8,000` paid, `25,000` outstanding).
- **Existing Coverage Reused & Verified:** Stage 8 (`stage8PaymentGates.test.js` — emergency exceptions, insurance split, cross-patient/cross-service isolation) and Milestone 6H (`billing.test.js`, `billingExtended.test.js` — cancelled/unperformed items not billed, deposits, refunds, claims).
- **Frontend Tests & Production Build:** `node --test frontend/tests/*.test.mjs` -> **66/66 passed**; `cd frontend && npm run build` -> **succeeded** (`22.19s`).
- **Full Sequential Backend Suite:** `cd backend && node --test --test-concurrency=1 --test-force-exit tests/*.test.js` -> **177/177 passed, 0 failed** across 25 suites.
- **Database Integrity (`medlink_test`):**
  - `SELECT DATABASE()` -> `medlink_test`
  - Trial Balance: `tb_debit = 214800.00`, `tb_credit = 214800.00`
  - `unbalanced_jes = 0`
  - Production database `medlink` was **never accessed or modified**.
