-- ============================================================================
-- MEDLINK Migration 037 — Stage 4B Closure Remediation
-- Target DB: medlink_test ONLY
-- 1. Extend audit_logs.action ENUM additively with 'view' and 'export'
--    (preserving all existing values and historical records).
-- 2. Add nullable facility_id to ap_bills for facility-scoped AP aging & GL recon.
-- 3. Remove unjustified financial/billing/insurance permissions from general
--    admin role to enforce separation of system administration from finance.
-- ============================================================================

-- 1. Extend audit_logs.action ENUM additively
ALTER TABLE audit_logs
  MODIFY COLUMN action ENUM('create','update','delete','login','view','export','print','reopen') NOT NULL;

-- 2. Add facility_id to ap_bills for facility-scoped AP reporting
ALTER TABLE ap_bills
  ADD COLUMN IF NOT EXISTS facility_id INT NULL AFTER vendor_id,
  ADD INDEX IF NOT EXISTS idx_ap_bills_facility (facility_id);

-- 3. Revoke financial, billing, and insurance permissions from general admin
DELETE rp
FROM role_permissions rp
INNER JOIN roles r ON r.id = rp.role_id
INNER JOIN permissions p ON p.id = rp.permission_id
WHERE LOWER(r.name) = 'admin'
  AND p.permission_code IN (
    'finance.reports.view',
    'finance.patient_ar.view',
    'finance.cashier_reports.view',
    'finance.approve',
    'finance.export',
    'finance.invoices.create',
    'finance.invoices.view',
    'finance.payments.collect',
    'finance.refunds.manage',
    'finance.shifts.manage',
    'finance.expenses.manage',
    'billing.manage',
    'billing.tariffs.manage',
    'insurance.claims.approve',
    'insurance.claims.manage',
    'insurance.view'
  );
