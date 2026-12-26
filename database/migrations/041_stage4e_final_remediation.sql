-- ============================================================================
-- MEDLINK Migration 041 — Stage 4E Final Finance Remediation
-- Target DB: medlink_test ONLY
-- 1. FIN-REC-02: Dedicated clearing accounts (1030, 1035, 1040) for MoMo,
--    Airtel, and Card Gateway + settlement_reconciliations.journal_entry_id.
-- 2. FIN-ACC-04: Add facility_id and composite index to finance_expenses.
-- ============================================================================

-- 1. Seed channel clearing accounts in chart_of_accounts
INSERT INTO chart_of_accounts (account_code, account_name, account_type, normal_balance, is_active)
VALUES
  ('1030', 'Mobile Money Clearing Account', 'asset', 'debit', 1),
  ('1035', 'Airtel Money Clearing Account', 'asset', 'debit', 1),
  ('1040', 'Card / Payment Gateway Clearing Account', 'asset', 'debit', 1)
ON DUPLICATE KEY UPDATE
  account_name = VALUES(account_name),
  account_type = VALUES(account_type),
  normal_balance = VALUES(normal_balance),
  is_active = VALUES(is_active);

-- Update payment_method_configs so unsettled MoMo/Airtel/Card receipts clear through dedicated accounts
UPDATE payment_method_configs SET gl_account_code = '1030' WHERE method_code = 'momo';
UPDATE payment_method_configs SET gl_account_code = '1035' WHERE method_code = 'airtel';
UPDATE payment_method_configs SET gl_account_code = '1040' WHERE method_code = 'card';

-- Link settlement_reconciliations to GL transfer journal entry
ALTER TABLE settlement_reconciliations
  ADD COLUMN IF NOT EXISTS journal_entry_id BIGINT(20) NULL AFTER approved_at;

-- 2. Add facility_id to finance_expenses for facility-scoped expense reporting
ALTER TABLE finance_expenses
  ADD COLUMN IF NOT EXISTS facility_id INT(11) NULL AFTER expense_date,
  ADD INDEX IF NOT EXISTS idx_fe_facility_date (facility_id, expense_date);
