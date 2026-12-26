-- ============================================================================
-- MEDLINK Migration 039 — Stage 4C: Cash Flow, Bank/MoMo/Gateway/Insurance
-- Reconciliations, Financial Statement Notes & Accounting Period Close
-- Target DB: medlink_test ONLY
-- ============================================================================

-- 1. Extend bank_reconciliations additively
ALTER TABLE bank_reconciliations
  ADD COLUMN IF NOT EXISTS facility_id INT NULL AFTER bank_account_id,
  ADD COLUMN IF NOT EXISTS period_from DATE NULL AFTER statement_date,
  ADD COLUMN IF NOT EXISTS statement_opening_balance DECIMAL(14,2) NOT NULL DEFAULT 0.00 AFTER period_from,
  ADD COLUMN IF NOT EXISTS adjusted_book_balance DECIMAL(14,2) NULL AFTER book_balance,
  ADD COLUMN IF NOT EXISTS adjusted_statement_balance DECIMAL(14,2) NULL AFTER adjusted_book_balance,
  ADD COLUMN IF NOT EXISTS completed_by INT NULL AFTER approved_at,
  ADD COLUMN IF NOT EXISTS completed_at DATETIME NULL AFTER completed_by,
  MODIFY COLUMN status ENUM('draft','in_progress','reconciled','approved') NOT NULL DEFAULT 'draft';

-- 2. Bank statement lines & matching
CREATE TABLE IF NOT EXISTS bank_statement_lines (
  id BIGINT(20) NOT NULL AUTO_INCREMENT PRIMARY KEY,
  reconciliation_id BIGINT(20) NOT NULL,
  bank_account_id INT(11) NOT NULL,
  facility_id INT(11) NULL,
  line_hash VARCHAR(64) NOT NULL,
  txn_date DATE NOT NULL,
  reference_no VARCHAR(100) NULL,
  description VARCHAR(255) NOT NULL,
  direction ENUM('credit','debit') NOT NULL,
  amount DECIMAL(14,2) NOT NULL,
  line_type ENUM('deposit','withdrawal','bank_charge','interest','other') NOT NULL DEFAULT 'other',
  match_status ENUM('unmatched','matched','adjusted','ignored') NOT NULL DEFAULT 'unmatched',
  created_by INT(11) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_bsl_recon_hash (reconciliation_id, line_hash),
  KEY idx_bsl_recon_status (reconciliation_id, match_status),
  KEY idx_bsl_bank_date (bank_account_id, txn_date),
  CONSTRAINT fk_bsl_recon FOREIGN KEY (reconciliation_id) REFERENCES bank_reconciliations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS bank_reconciliation_matches (
  id BIGINT(20) NOT NULL AUTO_INCREMENT PRIMARY KEY,
  reconciliation_id BIGINT(20) NOT NULL,
  statement_line_id BIGINT(20) NOT NULL,
  journal_entry_id BIGINT(20) NOT NULL,
  matched_amount DECIMAL(14,2) NOT NULL,
  match_type ENUM('auto_suggested','manual') NOT NULL DEFAULT 'manual',
  status ENUM('pending_approval','approved','rejected') NOT NULL DEFAULT 'approved',
  matched_by INT(11) NOT NULL,
  approved_by INT(11) NULL,
  approved_at DATETIME NULL,
  notes VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_brm_stmt_line (statement_line_id),
  UNIQUE KEY uniq_brm_recon_je (reconciliation_id, journal_entry_id),
  CONSTRAINT fk_brm_recon FOREIGN KEY (reconciliation_id) REFERENCES bank_reconciliations(id),
  CONSTRAINT fk_brm_line FOREIGN KEY (statement_line_id) REFERENCES bank_statement_lines(id),
  CONSTRAINT fk_brm_je FOREIGN KEY (journal_entry_id) REFERENCES journal_entries(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS bank_reconciliation_adjustments (
  id BIGINT(20) NOT NULL AUTO_INCREMENT PRIMARY KEY,
  reconciliation_id BIGINT(20) NOT NULL,
  statement_line_id BIGINT(20) NULL,
  adjustment_type ENUM('bank_charge','bank_interest','other_adjustment') NOT NULL,
  gl_account_id INT(11) NOT NULL,
  amount DECIMAL(14,2) NOT NULL,
  direction ENUM('debit_bank','credit_bank') NOT NULL,
  reason VARCHAR(500) NOT NULL,
  status ENUM('pending_approval','approved','rejected') NOT NULL DEFAULT 'pending_approval',
  journal_entry_id BIGINT(20) NULL,
  requested_by INT(11) NOT NULL,
  approved_by INT(11) NULL,
  approved_at DATETIME NULL,
  rejected_by INT(11) NULL,
  rejected_at DATETIME NULL,
  rejection_reason VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_bra_recon_status (reconciliation_id, status),
  CONSTRAINT fk_bra_recon FOREIGN KEY (reconciliation_id) REFERENCES bank_reconciliations(id),
  CONSTRAINT fk_bra_gl FOREIGN KEY (gl_account_id) REFERENCES chart_of_accounts(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 3. Mobile Money, Payment Gateway & Insurance Settlement Reconciliations
CREATE TABLE IF NOT EXISTS settlement_reconciliations (
  id BIGINT(20) NOT NULL AUTO_INCREMENT PRIMARY KEY,
  reconciliation_no VARCHAR(32) NOT NULL UNIQUE,
  channel_type ENUM('momo','airtel','card_gateway','insurance') NOT NULL,
  provider_name VARCHAR(120) NOT NULL,
  insurer_id INT(11) NULL,
  facility_id INT(11) NULL,
  period_from DATE NOT NULL,
  period_to DATE NOT NULL,
  expected_gross_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  actual_settled_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  total_fees_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  total_deductions_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  outstanding_balance DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  status ENUM('draft','in_progress','completed','approved') NOT NULL DEFAULT 'draft',
  notes VARCHAR(500) NULL,
  prepared_by INT(11) NOT NULL,
  approved_by INT(11) NULL,
  approved_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_sr_channel_fac (channel_type, facility_id, period_from)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS settlement_reconciliation_lines (
  id BIGINT(20) NOT NULL AUTO_INCREMENT PRIMARY KEY,
  settlement_reconciliation_id BIGINT(20) NOT NULL,
  line_hash VARCHAR(64) NOT NULL,
  settlement_date DATE NOT NULL,
  external_reference VARCHAR(100) NULL,
  expected_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  settled_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  fee_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  deduction_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  payment_id INT(11) NULL,
  claim_id INT(11) NULL,
  match_status ENUM('unmatched','matched','partial','disputed') NOT NULL DEFAULT 'unmatched',
  adjustment_reason VARCHAR(255) NULL,
  journal_entry_id BIGINT(20) NULL,
  approved_by INT(11) NULL,
  approved_at DATETIME NULL,
  created_by INT(11) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_srl_recon_hash (settlement_reconciliation_id, line_hash),
  UNIQUE KEY uniq_srl_recon_payment (settlement_reconciliation_id, payment_id),
  KEY idx_srl_claim (claim_id),
  CONSTRAINT fk_srl_recon FOREIGN KEY (settlement_reconciliation_id) REFERENCES settlement_reconciliations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 4. Notes to Financial Statements
CREATE TABLE IF NOT EXISTS financial_statement_notes (
  id BIGINT(20) NOT NULL AUTO_INCREMENT PRIMARY KEY,
  note_no VARCHAR(32) NOT NULL UNIQUE,
  facility_id INT(11) NULL,
  period_from DATE NULL,
  period_to DATE NULL,
  note_category ENUM(
    'accounting_policies',
    'revenue_recognition',
    'patient_receivables',
    'insurance_receivables',
    'inventory',
    'property_equipment',
    'payables',
    'borrowings',
    'cash_bank_balances',
    'related_parties_contingencies'
  ) NOT NULL,
  title VARCHAR(180) NOT NULL,
  narrative TEXT NULL,
  system_figures_json LONGTEXT NULL,
  version_no INT(11) NOT NULL DEFAULT 1,
  status ENUM('draft','reviewed','approved') NOT NULL DEFAULT 'draft',
  prepared_by INT(11) NOT NULL,
  reviewed_by INT(11) NULL,
  reviewed_at DATETIME NULL,
  approved_by INT(11) NULL,
  approved_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NULL ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_fsn_cat_fac (note_category, facility_id, period_from, period_to)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS financial_statement_note_versions (
  id BIGINT(20) NOT NULL AUTO_INCREMENT PRIMARY KEY,
  note_id BIGINT(20) NOT NULL,
  version_no INT(11) NOT NULL,
  narrative TEXT NULL,
  system_figures_json LONGTEXT NULL,
  status VARCHAR(30) NOT NULL,
  changed_by INT(11) NOT NULL,
  change_reason VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_fsnv_note (note_id, version_no),
  CONSTRAINT fk_fsnv_note FOREIGN KEY (note_id) REFERENCES financial_statement_notes(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 5. Accounting Period Management & Period Close
CREATE TABLE IF NOT EXISTS accounting_periods (
  id BIGINT(20) NOT NULL AUTO_INCREMENT PRIMARY KEY,
  period_code VARCHAR(32) NOT NULL UNIQUE,
  period_name VARCHAR(100) NOT NULL,
  facility_id INT(11) NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  status ENUM('open','closing','closed','reopened') NOT NULL DEFAULT 'open',
  opened_by INT(11) NOT NULL,
  opened_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  closed_by INT(11) NULL,
  closed_at DATETIME NULL,
  close_notes VARCHAR(500) NULL,
  reopen_count INT(11) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_ap_fac_dates (facility_id, start_date, end_date, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS accounting_period_events (
  id BIGINT(20) NOT NULL AUTO_INCREMENT PRIMARY KEY,
  period_id BIGINT(20) NOT NULL,
  event_type ENUM('opened','pre_close_check','closed','reopen_requested','reopened','reopen_rejected') NOT NULL,
  actor_id INT(11) NOT NULL,
  approved_by INT(11) NULL,
  reason VARCHAR(500) NULL,
  validation_snapshot_json LONGTEXT NULL,
  previous_status VARCHAR(20) NULL,
  resulting_status VARCHAR(20) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_ape_period (period_id, created_at),
  CONSTRAINT fk_ape_period FOREIGN KEY (period_id) REFERENCES accounting_periods(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 6. Stage 4C Permissions & Least-Privilege Role Grants (admin excluded!)
INSERT INTO permissions
  (permission_code, permission_name, module_name, description, module_code, resource_code, action_code, default_scope)
VALUES
  ('finance.cash_flow.view', 'View Cash Flow Statement', 'finance', 'View operating, investing, and financing cash flow statements', 'finance', 'cash_flow', 'view', 'facility'),
  ('finance.bank_recon.view', 'View Bank Reconciliation', 'finance', 'View bank accounts, statement lines, and reconciliation history', 'finance', 'bank_reconciliation', 'view', 'facility'),
  ('finance.bank_recon.manage', 'Manage Bank Reconciliation', 'finance', 'Import bank statements, match transactions, and prepare bank reconciliations', 'finance', 'bank_reconciliation', 'manage', 'facility'),
  ('finance.bank_recon.approve', 'Approve Bank Reconciliation & Adjustments', 'finance', 'Approve bank reconciliation matches, adjustments, and completion', 'finance', 'bank_reconciliation', 'approve', 'facility'),
  ('finance.settlement_recon.manage', 'Manage MoMo, Gateway & Insurance Settlements', 'finance', 'Import and match Mobile Money, payment gateway, and insurance settlement statements', 'finance', 'settlement_reconciliation', 'manage', 'facility'),
  ('finance.settlement_recon.approve', 'Approve Settlement Reconciliations', 'finance', 'Approve Mobile Money, gateway, and insurance settlement reconciliations', 'finance', 'settlement_reconciliation', 'approve', 'facility'),
  ('finance.notes.view', 'View Notes to Financial Statements', 'finance', 'View system-generated and narrative notes to financial statements', 'finance', 'financial_notes', 'view', 'facility'),
  ('finance.notes.edit', 'Edit Notes to Financial Statements', 'finance', 'Prepare and edit draft notes to financial statements', 'finance', 'financial_notes', 'edit', 'facility'),
  ('finance.notes.approve', 'Approve Notes to Financial Statements', 'finance', 'Review and approve finalized notes to financial statements', 'finance', 'financial_notes', 'approve', 'facility'),
  ('finance.periods.manage', 'Manage Accounting Periods', 'finance', 'Create accounting periods, run pre-close checks, and request reopening', 'finance', 'accounting_periods', 'manage', 'facility'),
  ('finance.periods.close', 'Close & Reopen Accounting Periods', 'finance', 'Approve accounting period closure and reopening requests', 'finance', 'accounting_periods', 'close', 'facility')
ON DUPLICATE KEY UPDATE
  permission_name = VALUES(permission_name),
  description = VALUES(description),
  module_code = VALUES(module_code),
  resource_code = VALUES(resource_code),
  action_code = VALUES(action_code),
  default_scope = VALUES(default_scope);

-- View permissions: managing_director, director_of_finance, finance_manager, accountant, auditor, board_member (cash_flow & notes)
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code IN ('finance.cash_flow.view', 'finance.notes.view')
WHERE LOWER(r.name) IN ('managing_director', 'director_of_finance', 'finance_manager', 'accountant', 'auditor', 'board_member');

-- Bank recon view: managing_director, director_of_finance, finance_manager, accountant, auditor
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code = 'finance.bank_recon.view'
WHERE LOWER(r.name) IN ('managing_director', 'director_of_finance', 'finance_manager', 'accountant', 'auditor');

-- Prepare/Manage permissions: director_of_finance, finance_manager, accountant
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code IN (
  'finance.bank_recon.manage',
  'finance.settlement_recon.manage',
  'finance.notes.edit',
  'finance.periods.manage'
)
WHERE LOWER(r.name) IN ('director_of_finance', 'finance_manager', 'accountant');

-- Operational approval permissions: director_of_finance, finance_manager
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code IN (
  'finance.bank_recon.approve',
  'finance.settlement_recon.approve'
)
WHERE LOWER(r.name) IN ('director_of_finance', 'finance_manager');

-- Executive approval / period close / notes finalization: managing_director, director_of_finance
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code IN (
  'finance.notes.approve',
  'finance.periods.close'
)
WHERE LOWER(r.name) IN ('managing_director', 'director_of_finance');
