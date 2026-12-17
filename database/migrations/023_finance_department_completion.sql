-- MEDLINK Migration 023: Finance Department Completion
-- Target: medlink_test only. Never apply to production `medlink`.
-- Additive migration:
--   1. `tariff_change_requests` (Director-of-Finance approval before updating `service_prices`).
--   2. `chart_of_accounts`, `journal_entries`, `journal_entry_lines` (Double-Entry GL).
--   3. `finance_expenses`, `finance_other_income` (Expenses & Non-Patient Income).
--   4. `ap_vendors`, `ap_bills`, `ap_bill_payments` (Accounts Payable).
--   5. `bank_accounts`, `bank_reconciliations` (Bank Accounts & Reconciliation).

DELIMITER //
BEGIN NOT ATOMIC
  IF BINARY COALESCE(DATABASE(), '') <> BINARY 'medlink_test' THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 023 refused: active database must be medlink_test';
  END IF;

  CREATE TABLE IF NOT EXISTS tariff_change_requests (
    id BIGINT(20) NOT NULL AUTO_INCREMENT,
    request_no VARCHAR(32) NOT NULL,
    service_id INT(11) NOT NULL,
    tariff_group_id INT(11) NOT NULL,
    current_price_level1 DECIMAL(12,2) DEFAULT NULL,
    current_price_level2 DECIMAL(12,2) DEFAULT NULL,
    current_price_level3 DECIMAL(12,2) DEFAULT NULL,
    proposed_price_level1 DECIMAL(12,2) NOT NULL,
    proposed_price_level2 DECIMAL(12,2) DEFAULT NULL,
    proposed_price_level3 DECIMAL(12,2) DEFAULT NULL,
    reason VARCHAR(255) NOT NULL,
    status ENUM('pending_approval','approved','rejected','executed','cancelled') NOT NULL DEFAULT 'pending_approval',
    requested_by INT(11) NOT NULL,
    requested_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    approved_by INT(11) DEFAULT NULL,
    approved_at DATETIME DEFAULT NULL,
    decision_reason VARCHAR(500) DEFAULT NULL,
    executed_by INT(11) DEFAULT NULL,
    executed_at DATETIME DEFAULT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_tcr_request_no (request_no),
    KEY idx_tcr_status (status, requested_at),
    CONSTRAINT fk_tcr_service FOREIGN KEY (service_id) REFERENCES services (id),
    CONSTRAINT fk_tcr_group FOREIGN KEY (tariff_group_id) REFERENCES tariff_groups (id),
    CONSTRAINT fk_tcr_requester FOREIGN KEY (requested_by) REFERENCES users (id),
    CONSTRAINT fk_tcr_approver FOREIGN KEY (approved_by) REFERENCES users (id),
    CONSTRAINT fk_tcr_executor FOREIGN KEY (executed_by) REFERENCES users (id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

  CREATE TABLE IF NOT EXISTS chart_of_accounts (
    id INT(11) NOT NULL AUTO_INCREMENT,
    account_code VARCHAR(20) NOT NULL,
    account_name VARCHAR(120) NOT NULL,
    account_type ENUM('asset','liability','equity','revenue','expense') NOT NULL,
    normal_balance ENUM('debit','credit') NOT NULL,
    is_system TINYINT(1) NOT NULL DEFAULT 1,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_coa_code (account_code)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

  INSERT IGNORE INTO chart_of_accounts (account_code, account_name, account_type, normal_balance, is_system) VALUES
    ('1010', 'Cash on Hand', 'asset', 'debit', 1),
    ('1020', 'Bank Operating Account', 'asset', 'debit', 1),
    ('1100', 'Patient Accounts Receivable', 'asset', 'debit', 1),
    ('1120', 'Insurance Accounts Receivable', 'asset', 'debit', 1),
    ('2010', 'Accounts Payable - Suppliers', 'liability', 'credit', 1),
    ('2100', 'Patient Advance Deposits Liability', 'liability', 'credit', 1),
    ('3000', 'Hospital Equity / Retained Earnings', 'equity', 'credit', 1),
    ('4010', 'Clinical & Consultation Revenue', 'revenue', 'credit', 1),
    ('4020', 'Pharmacy Medication Revenue', 'revenue', 'credit', 1),
    ('4030', 'Laboratory & Imaging Revenue', 'revenue', 'credit', 1),
    ('4090', 'Other Hospital Income', 'revenue', 'credit', 1),
    ('5010', 'Medical Supplies & Pharmacy COGS', 'expense', 'debit', 1),
    ('5020', 'Operating & Administrative Expenses', 'expense', 'debit', 1),
    ('5030', 'Staff & Payroll Expenses', 'expense', 'debit', 1),
    ('5090', 'Bad Debt & Financial Write-Offs', 'expense', 'debit', 1);

  CREATE TABLE IF NOT EXISTS journal_entries (
    id BIGINT(20) NOT NULL AUTO_INCREMENT,
    entry_no VARCHAR(32) NOT NULL,
    entry_date DATE NOT NULL,
    source_type VARCHAR(50) NOT NULL,
    source_id BIGINT(20) DEFAULT NULL,
    description VARCHAR(255) NOT NULL,
    status ENUM('posted','reversed') NOT NULL DEFAULT 'posted',
    reversed_entry_id BIGINT(20) DEFAULT NULL,
    reversal_reason VARCHAR(255) DEFAULT NULL,
    posted_by INT(11) NOT NULL,
    posted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    facility_id INT(11) DEFAULT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_je_entry_no (entry_no),
    KEY idx_je_date_source (entry_date, source_type, source_id),
    CONSTRAINT fk_je_posted_by FOREIGN KEY (posted_by) REFERENCES users (id),
    CONSTRAINT fk_je_reversed FOREIGN KEY (reversed_entry_id) REFERENCES journal_entries (id),
    CONSTRAINT fk_je_facility FOREIGN KEY (facility_id) REFERENCES facilities (id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

  CREATE TABLE IF NOT EXISTS journal_entry_lines (
    id BIGINT(20) NOT NULL AUTO_INCREMENT,
    journal_entry_id BIGINT(20) NOT NULL,
    account_id INT(11) NOT NULL,
    debit_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    credit_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    memo VARCHAR(255) DEFAULT NULL,
    PRIMARY KEY (id),
    KEY idx_jel_entry (journal_entry_id),
    KEY idx_jel_account (account_id),
    CONSTRAINT fk_jel_entry FOREIGN KEY (journal_entry_id) REFERENCES journal_entries (id),
    CONSTRAINT fk_jel_account FOREIGN KEY (account_id) REFERENCES chart_of_accounts (id),
    CONSTRAINT chk_jel_amounts CHECK (debit_amount >= 0 AND credit_amount >= 0 AND (debit_amount > 0 OR credit_amount > 0))
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

  CREATE TABLE IF NOT EXISTS finance_expenses (
    id BIGINT(20) NOT NULL AUTO_INCREMENT,
    expense_no VARCHAR(32) NOT NULL,
    expense_date DATE NOT NULL,
    category VARCHAR(80) NOT NULL,
    expense_account_id INT(11) NOT NULL,
    payment_account_id INT(11) NOT NULL,
    vendor_name VARCHAR(120) DEFAULT NULL,
    description VARCHAR(255) NOT NULL,
    amount DECIMAL(12,2) NOT NULL,
    payment_method ENUM('cash','bank','momo','airtel','card') NOT NULL DEFAULT 'bank',
    reference_no VARCHAR(80) DEFAULT NULL,
    status ENUM('pending_approval','approved','rejected','paid','cancelled') NOT NULL DEFAULT 'pending_approval',
    requested_by INT(11) NOT NULL,
    approved_by INT(11) DEFAULT NULL,
    approved_at DATETIME DEFAULT NULL,
    decision_reason VARCHAR(500) DEFAULT NULL,
    paid_by INT(11) DEFAULT NULL,
    paid_at DATETIME DEFAULT NULL,
    journal_entry_id BIGINT(20) DEFAULT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_fe_expense_no (expense_no),
    KEY idx_fe_status (status, expense_date),
    CONSTRAINT fk_fe_exp_acct FOREIGN KEY (expense_account_id) REFERENCES chart_of_accounts (id),
    CONSTRAINT fk_fe_pay_acct FOREIGN KEY (payment_account_id) REFERENCES chart_of_accounts (id),
    CONSTRAINT fk_fe_req_by FOREIGN KEY (requested_by) REFERENCES users (id),
    CONSTRAINT fk_fe_app_by FOREIGN KEY (approved_by) REFERENCES users (id),
    CONSTRAINT fk_fe_paid_by FOREIGN KEY (paid_by) REFERENCES users (id),
    CONSTRAINT fk_fe_je FOREIGN KEY (journal_entry_id) REFERENCES journal_entries (id),
    CONSTRAINT chk_fe_amt CHECK (amount > 0)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

  CREATE TABLE IF NOT EXISTS finance_other_income (
    id BIGINT(20) NOT NULL AUTO_INCREMENT,
    income_no VARCHAR(32) NOT NULL,
    income_date DATE NOT NULL,
    category VARCHAR(80) NOT NULL,
    revenue_account_id INT(11) NOT NULL,
    deposit_account_id INT(11) NOT NULL,
    payer_name VARCHAR(120) NOT NULL,
    description VARCHAR(255) NOT NULL,
    amount DECIMAL(12,2) NOT NULL,
    method ENUM('cash','bank','momo','airtel','card') NOT NULL DEFAULT 'bank',
    reference_no VARCHAR(80) DEFAULT NULL,
    recorded_by INT(11) NOT NULL,
    journal_entry_id BIGINT(20) DEFAULT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_foi_income_no (income_no),
    KEY idx_foi_date (income_date),
    CONSTRAINT fk_foi_rev_acct FOREIGN KEY (revenue_account_id) REFERENCES chart_of_accounts (id),
    CONSTRAINT fk_foi_dep_acct FOREIGN KEY (deposit_account_id) REFERENCES chart_of_accounts (id),
    CONSTRAINT fk_foi_rec_by FOREIGN KEY (recorded_by) REFERENCES users (id),
    CONSTRAINT fk_foi_je FOREIGN KEY (journal_entry_id) REFERENCES journal_entries (id),
    CONSTRAINT chk_foi_amt CHECK (amount > 0)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

  CREATE TABLE IF NOT EXISTS ap_vendors (
    id INT(11) NOT NULL AUTO_INCREMENT,
    vendor_code VARCHAR(32) NOT NULL,
    name VARCHAR(120) NOT NULL,
    phone VARCHAR(40) DEFAULT NULL,
    email VARCHAR(120) DEFAULT NULL,
    tax_id VARCHAR(50) DEFAULT NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_by INT(11) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_apv_code (vendor_code),
    CONSTRAINT fk_apv_created_by FOREIGN KEY (created_by) REFERENCES users (id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

  CREATE TABLE IF NOT EXISTS ap_bills (
    id BIGINT(20) NOT NULL AUTO_INCREMENT,
    bill_no VARCHAR(32) NOT NULL,
    vendor_id INT(11) NOT NULL,
    bill_date DATE NOT NULL,
    due_date DATE NOT NULL,
    expense_account_id INT(11) NOT NULL,
    description VARCHAR(255) NOT NULL,
    total_amount DECIMAL(12,2) NOT NULL,
    paid_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    status ENUM('pending_approval','approved','partial','paid','rejected','cancelled') NOT NULL DEFAULT 'pending_approval',
    created_by INT(11) NOT NULL,
    approved_by INT(11) DEFAULT NULL,
    approved_at DATETIME DEFAULT NULL,
    decision_reason VARCHAR(500) DEFAULT NULL,
    journal_entry_id BIGINT(20) DEFAULT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_apb_bill_no (bill_no),
    KEY idx_apb_vendor_status (vendor_id, status),
    CONSTRAINT fk_apb_vendor FOREIGN KEY (vendor_id) REFERENCES ap_vendors (id),
    CONSTRAINT fk_apb_exp_acct FOREIGN KEY (expense_account_id) REFERENCES chart_of_accounts (id),
    CONSTRAINT fk_apb_created_by FOREIGN KEY (created_by) REFERENCES users (id),
    CONSTRAINT fk_apb_approved_by FOREIGN KEY (approved_by) REFERENCES users (id),
    CONSTRAINT fk_apb_je FOREIGN KEY (journal_entry_id) REFERENCES journal_entries (id),
    CONSTRAINT chk_apb_amt CHECK (total_amount > 0 AND paid_amount >= 0 AND paid_amount <= total_amount)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

  CREATE TABLE IF NOT EXISTS bank_accounts (
    id INT(11) NOT NULL AUTO_INCREMENT,
    account_code VARCHAR(32) NOT NULL,
    bank_name VARCHAR(120) NOT NULL,
    account_number VARCHAR(60) NOT NULL,
    gl_account_id INT(11) NOT NULL,
    currency CHAR(3) NOT NULL DEFAULT 'RWF',
    opening_balance DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    current_balance DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_by INT(11) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_ba_code (account_code),
    CONSTRAINT fk_ba_gl FOREIGN KEY (gl_account_id) REFERENCES chart_of_accounts (id),
    CONSTRAINT fk_ba_created_by FOREIGN KEY (created_by) REFERENCES users (id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

  CREATE TABLE IF NOT EXISTS ap_bill_payments (
    id BIGINT(20) NOT NULL AUTO_INCREMENT,
    payment_no VARCHAR(32) NOT NULL,
    bill_id BIGINT(20) NOT NULL,
    payment_date DATE NOT NULL,
    amount DECIMAL(12,2) NOT NULL,
    method ENUM('bank','cash','momo','card') NOT NULL DEFAULT 'bank',
    bank_account_id INT(11) DEFAULT NULL,
    reference_no VARCHAR(80) DEFAULT NULL,
    paid_by INT(11) NOT NULL,
    journal_entry_id BIGINT(20) DEFAULT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_apbp_no (payment_no),
    CONSTRAINT fk_apbp_bill FOREIGN KEY (bill_id) REFERENCES ap_bills (id),
    CONSTRAINT fk_apbp_bank FOREIGN KEY (bank_account_id) REFERENCES bank_accounts (id),
    CONSTRAINT fk_apbp_paid_by FOREIGN KEY (paid_by) REFERENCES users (id),
    CONSTRAINT fk_apbp_je FOREIGN KEY (journal_entry_id) REFERENCES journal_entries (id),
    CONSTRAINT chk_apbp_amt CHECK (amount > 0)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

  CREATE TABLE IF NOT EXISTS bank_reconciliations (
    id BIGINT(20) NOT NULL AUTO_INCREMENT,
    reconciliation_no VARCHAR(32) NOT NULL,
    bank_account_id INT(11) NOT NULL,
    statement_date DATE NOT NULL,
    statement_closing_balance DECIMAL(14,2) NOT NULL,
    book_balance DECIMAL(14,2) NOT NULL,
    variance_amount DECIMAL(14,2) NOT NULL,
    notes VARCHAR(500) DEFAULT NULL,
    status ENUM('reconciled','approved') NOT NULL DEFAULT 'reconciled',
    prepared_by INT(11) NOT NULL,
    approved_by INT(11) DEFAULT NULL,
    approved_at DATETIME DEFAULT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_br_no (reconciliation_no),
    CONSTRAINT fk_br_bank FOREIGN KEY (bank_account_id) REFERENCES bank_accounts (id),
    CONSTRAINT fk_br_prep_by FOREIGN KEY (prepared_by) REFERENCES users (id),
    CONSTRAINT fk_br_app_by FOREIGN KEY (approved_by) REFERENCES users (id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

  INSERT INTO schema_migrations (version, name, checksum)
  SELECT '023', 'finance_department_completion', COALESCE(@m023_source_sha256, SHA2('023_finance_department_completion', 256))
  WHERE NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '023');
END//
DELIMITER ;
