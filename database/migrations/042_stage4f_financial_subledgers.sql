-- ============================================================================
-- MEDLINK Migration 042 — Stage 4F Financial Subledger Completion & GL Integration
-- Target DB: medlink_test ONLY
-- ============================================================================

-- 1. Seed Financial Subledger COA Accounts
INSERT INTO chart_of_accounts (account_code, account_name, account_type, normal_balance, is_active)
VALUES
  ('1200', 'Inventory & Medical Supplies', 'asset', 'debit', 1),
  ('1500', 'Property, Plant & Equipment', 'asset', 'debit', 1),
  ('1590', 'Accumulated Depreciation - PPE', 'asset', 'credit', 1),
  ('2200', 'Current Borrowings & Short-Term Loans', 'liability', 'credit', 1),
  ('2250', 'Accrued Interest Payable', 'liability', 'credit', 1),
  ('2500', 'Non-Current Borrowings & Long-Term Loans', 'liability', 'credit', 1),
  ('4080', 'Gain on Asset Disposal', 'revenue', 'credit', 1),
  ('5040', 'Depreciation & Amortization Expense', 'expense', 'debit', 1),
  ('5050', 'Finance & Interest Expense', 'expense', 'debit', 1),
  ('5080', 'Loss on Asset Disposal & Inventory Write-Down', 'expense', 'debit', 1)
ON DUPLICATE KEY UPDATE
  account_name = VALUES(account_name),
  account_type = VALUES(account_type),
  normal_balance = VALUES(normal_balance),
  is_active = VALUES(is_active);

-- 2. Configurable Facility Accounting Policies (never invent thresholds or costing defaults)
CREATE TABLE IF NOT EXISTS facility_accounting_policies (
  id INT(11) NOT NULL AUTO_INCREMENT,
  facility_id INT(11) NULL,
  capitalization_threshold DECIMAL(14,2) NULL,
  default_depreciation_method ENUM('straight_line','declining_balance') NULL,
  inventory_costing_method ENUM('weighted_average','fifo','specific_identification') NULL,
  interest_cash_flow_classification ENUM('operating','financing') NOT NULL DEFAULT 'operating',
  configured_by INT(11) NOT NULL,
  approved_by INT(11) NULL,
  approved_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_fac_policy_facility (facility_id),
  CONSTRAINT fk_fap_facility FOREIGN KEY (facility_id) REFERENCES facilities(id),
  CONSTRAINT fk_fap_cfg_by FOREIGN KEY (configured_by) REFERENCES users(id),
  CONSTRAINT fk_fap_app_by FOREIGN KEY (approved_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 3. Fixed Asset Financial Subledger
CREATE TABLE IF NOT EXISTS fixed_assets (
  id BIGINT(20) NOT NULL AUTO_INCREMENT,
  asset_code VARCHAR(40) NOT NULL,
  asset_name VARCHAR(150) NOT NULL,
  asset_classification VARCHAR(80) NOT NULL,
  serial_number VARCHAR(80) NULL,
  description VARCHAR(255) NULL,
  supplier_vendor_id INT(11) NULL,
  acquisition_source_type ENUM('procurement','purchase_order','grn','supplier_invoice','donation','transfer','other') NOT NULL DEFAULT 'supplier_invoice',
  acquisition_reference VARCHAR(80) NULL,
  ap_bill_id BIGINT(20) NULL,
  purchase_date DATE NOT NULL,
  capitalization_date DATE NULL,
  acquisition_cost DECIMAL(14,2) NOT NULL,
  facility_id INT(11) NOT NULL,
  department_id INT(11) NULL,
  location_text VARCHAR(150) NULL,
  custodian_user_id INT(11) NULL,
  supporting_doc_ref VARCHAR(150) NULL,
  depreciation_method ENUM('straight_line','declining_balance','none') NOT NULL DEFAULT 'straight_line',
  useful_life_months INT(11) NULL,
  residual_value DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  depreciation_start_date DATE NULL,
  depreciation_frequency ENUM('monthly','quarterly','annual') NOT NULL DEFAULT 'monthly',
  accumulated_depreciation DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  impairment_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  net_book_value DECIMAL(14,2) NOT NULL,
  asset_gl_account_id INT(11) NOT NULL,
  accum_dep_gl_account_id INT(11) NOT NULL,
  dep_expense_gl_account_id INT(11) NOT NULL,
  status ENUM('draft','capitalized','disposal_pending','disposed','impaired','written_off') NOT NULL DEFAULT 'draft',
  capitalization_je_id BIGINT(20) NULL,
  created_by INT(11) NOT NULL,
  approved_by INT(11) NULL,
  approved_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_fixed_asset_code (asset_code),
  KEY idx_fa_facility_status (facility_id, status),
  CONSTRAINT fk_fa_vendor FOREIGN KEY (supplier_vendor_id) REFERENCES ap_vendors(id),
  CONSTRAINT fk_fa_ap_bill FOREIGN KEY (ap_bill_id) REFERENCES ap_bills(id),
  CONSTRAINT fk_fa_facility FOREIGN KEY (facility_id) REFERENCES facilities(id),
  CONSTRAINT fk_fa_dept FOREIGN KEY (department_id) REFERENCES departments(id),
  CONSTRAINT fk_fa_custodian FOREIGN KEY (custodian_user_id) REFERENCES users(id),
  CONSTRAINT fk_fa_asset_gl FOREIGN KEY (asset_gl_account_id) REFERENCES chart_of_accounts(id),
  CONSTRAINT fk_fa_accum_gl FOREIGN KEY (accum_dep_gl_account_id) REFERENCES chart_of_accounts(id),
  CONSTRAINT fk_fa_exp_gl FOREIGN KEY (dep_expense_gl_account_id) REFERENCES chart_of_accounts(id),
  CONSTRAINT fk_fa_cap_je FOREIGN KEY (capitalization_je_id) REFERENCES journal_entries(id),
  CONSTRAINT fk_fa_created_by FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT fk_fa_approved_by FOREIGN KEY (approved_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS fixed_asset_depreciation_runs (
  id BIGINT(20) NOT NULL AUTO_INCREMENT,
  asset_id BIGINT(20) NOT NULL,
  period_key VARCHAR(16) NOT NULL,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  depreciation_amount DECIMAL(14,2) NOT NULL,
  accumulated_after DECIMAL(14,2) NOT NULL,
  nbv_after DECIMAL(14,2) NOT NULL,
  status ENUM('pending_approval','posted','reversed') NOT NULL DEFAULT 'pending_approval',
  journal_entry_id BIGINT(20) NULL,
  prepared_by INT(11) NOT NULL,
  approved_by INT(11) NULL,
  approved_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_asset_dep_period (asset_id, period_key),
  CONSTRAINT fk_fadr_asset FOREIGN KEY (asset_id) REFERENCES fixed_assets(id),
  CONSTRAINT fk_fadr_je FOREIGN KEY (journal_entry_id) REFERENCES journal_entries(id),
  CONSTRAINT fk_fadr_prep FOREIGN KEY (prepared_by) REFERENCES users(id),
  CONSTRAINT fk_fadr_app FOREIGN KEY (approved_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS fixed_asset_disposals (
  id BIGINT(20) NOT NULL AUTO_INCREMENT,
  asset_id BIGINT(20) NOT NULL,
  disposal_type ENUM('sale','scrap','write_off','transfer_out') NOT NULL,
  disposal_date DATE NOT NULL,
  reason VARCHAR(255) NOT NULL,
  supporting_doc_ref VARCHAR(150) NULL,
  proceeds_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  proceeds_account_id INT(11) NULL,
  cost_removed DECIMAL(14,2) NOT NULL,
  accum_dep_removed DECIMAL(14,2) NOT NULL,
  nbv_at_disposal DECIMAL(14,2) NOT NULL,
  gain_loss_amount DECIMAL(14,2) NOT NULL,
  status ENUM('pending_approval','approved','rejected') NOT NULL DEFAULT 'pending_approval',
  journal_entry_id BIGINT(20) NULL,
  requested_by INT(11) NOT NULL,
  approved_by INT(11) NULL,
  approved_at DATETIME NULL,
  decision_reason VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_fad_asset (asset_id, status),
  CONSTRAINT fk_fad_asset FOREIGN KEY (asset_id) REFERENCES fixed_assets(id),
  CONSTRAINT fk_fad_proc_acct FOREIGN KEY (proceeds_account_id) REFERENCES chart_of_accounts(id),
  CONSTRAINT fk_fad_je FOREIGN KEY (journal_entry_id) REFERENCES journal_entries(id),
  CONSTRAINT fk_fad_req FOREIGN KEY (requested_by) REFERENCES users(id),
  CONSTRAINT fk_fad_app FOREIGN KEY (approved_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 4. Inventory Valuation Columns & Financial Ledger
ALTER TABLE drugs
  ADD COLUMN IF NOT EXISTS unit_cost DECIMAL(12,2) NULL AFTER unit_price;

ALTER TABLE consumable_items
  ADD COLUMN IF NOT EXISTS unit_cost DECIMAL(12,2) NULL AFTER reserved_qty;

CREATE TABLE IF NOT EXISTS inventory_valuation_events (
  id BIGINT(20) NOT NULL AUTO_INCREMENT,
  facility_id INT(11) NOT NULL,
  store_id INT(11) NULL,
  item_category ENUM('medicine','lab_reagent','medical_supply','consumable','other') NOT NULL,
  drug_id INT(11) NULL,
  consumable_item_id INT(11) NULL,
  event_type ENUM('opening','purchase_receipt','issue_consumption','transfer_in','transfer_out','adjustment','return','expired_damaged','write_down') NOT NULL,
  reference_type VARCHAR(40) NULL,
  reference_id BIGINT(20) NULL,
  quantity_delta INT(11) NOT NULL,
  unit_cost DECIMAL(12,2) NULL,
  total_cost_delta DECIMAL(14,2) NULL,
  status ENUM('pending_approval','posted','unvalued') NOT NULL DEFAULT 'pending_approval',
  journal_entry_id BIGINT(20) NULL,
  reason VARCHAR(255) NULL,
  performed_by INT(11) NOT NULL,
  approved_by INT(11) NULL,
  approved_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_inv_val_source (reference_type, reference_id, event_type),
  KEY idx_ive_fac_cat (facility_id, item_category, status),
  CONSTRAINT fk_ive_fac FOREIGN KEY (facility_id) REFERENCES facilities(id),
  CONSTRAINT fk_ive_store FOREIGN KEY (store_id) REFERENCES stores(id),
  CONSTRAINT fk_ive_drug FOREIGN KEY (drug_id) REFERENCES drugs(id),
  CONSTRAINT fk_ive_cons FOREIGN KEY (consumable_item_id) REFERENCES consumable_items(id),
  CONSTRAINT fk_ive_je FOREIGN KEY (journal_entry_id) REFERENCES journal_entries(id),
  CONSTRAINT fk_ive_perf FOREIGN KEY (performed_by) REFERENCES users(id),
  CONSTRAINT fk_ive_app FOREIGN KEY (approved_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 5. Borrowings & Loan Subledger
CREATE TABLE IF NOT EXISTS borrowings (
  id BIGINT(20) NOT NULL AUTO_INCREMENT,
  loan_no VARCHAR(40) NOT NULL,
  lender_name VARCHAR(150) NOT NULL,
  facility_id INT(11) NOT NULL,
  original_principal DECIMAL(14,2) NOT NULL,
  outstanding_principal DECIMAL(14,2) NOT NULL,
  accrued_interest DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  currency VARCHAR(10) NOT NULL DEFAULT 'RWF',
  agreement_date DATE NOT NULL,
  disbursement_date DATE NULL,
  maturity_date DATE NULL,
  interest_rate_annual DECIMAL(7,4) NULL,
  interest_terms VARCHAR(255) NULL,
  liability_classification ENUM('current','non_current','mixed') NOT NULL DEFAULT 'non_current',
  current_portion DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  non_current_portion DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  loan_gl_account_id INT(11) NOT NULL,
  bank_gl_account_id INT(11) NOT NULL,
  supporting_doc_ref VARCHAR(150) NULL,
  status ENUM('draft','active','settled','cancelled') NOT NULL DEFAULT 'draft',
  disbursement_je_id BIGINT(20) NULL,
  created_by INT(11) NOT NULL,
  approved_by INT(11) NULL,
  approved_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_borrowing_loan_no (loan_no),
  KEY idx_bor_fac_status (facility_id, status),
  CONSTRAINT fk_bor_fac FOREIGN KEY (facility_id) REFERENCES facilities(id),
  CONSTRAINT fk_bor_loan_gl FOREIGN KEY (loan_gl_account_id) REFERENCES chart_of_accounts(id),
  CONSTRAINT fk_bor_bank_gl FOREIGN KEY (bank_gl_account_id) REFERENCES chart_of_accounts(id),
  CONSTRAINT fk_bor_disb_je FOREIGN KEY (disbursement_je_id) REFERENCES journal_entries(id),
  CONSTRAINT fk_bor_created FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT fk_bor_approved FOREIGN KEY (approved_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS borrowing_repayment_schedules (
  id BIGINT(20) NOT NULL AUTO_INCREMENT,
  borrowing_id BIGINT(20) NOT NULL,
  installment_no INT(11) NOT NULL,
  due_date DATE NOT NULL,
  principal_due DECIMAL(14,2) NOT NULL,
  interest_due DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  fee_due DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  status ENUM('scheduled','paid','overdue') NOT NULL DEFAULT 'scheduled',
  PRIMARY KEY (id),
  UNIQUE KEY uq_bor_sched_inst (borrowing_id, installment_no),
  CONSTRAINT fk_brs_borrowing FOREIGN KEY (borrowing_id) REFERENCES borrowings(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS borrowing_transactions (
  id BIGINT(20) NOT NULL AUTO_INCREMENT,
  borrowing_id BIGINT(20) NOT NULL,
  schedule_id BIGINT(20) NULL,
  transaction_type ENUM('disbursement','principal_repayment','interest_accrual','interest_payment','fee_charge') NOT NULL,
  transaction_date DATE NOT NULL,
  principal_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  interest_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  fee_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  reference_no VARCHAR(80) NULL,
  status ENUM('pending_approval','posted') NOT NULL DEFAULT 'pending_approval',
  journal_entry_id BIGINT(20) NULL,
  recorded_by INT(11) NOT NULL,
  approved_by INT(11) NULL,
  approved_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_borrowing_tx_ref (borrowing_id, transaction_type, reference_no),
  CONSTRAINT fk_bt_borrowing FOREIGN KEY (borrowing_id) REFERENCES borrowings(id),
  CONSTRAINT fk_bt_schedule FOREIGN KEY (schedule_id) REFERENCES borrowing_repayment_schedules(id),
  CONSTRAINT fk_bt_je FOREIGN KEY (journal_entry_id) REFERENCES journal_entries(id),
  CONSTRAINT fk_bt_rec FOREIGN KEY (recorded_by) REFERENCES users(id),
  CONSTRAINT fk_bt_app FOREIGN KEY (approved_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 6. Related-Party Register & Disclosures
CREATE TABLE IF NOT EXISTS related_parties (
  id BIGINT(20) NOT NULL AUTO_INCREMENT,
  party_name VARCHAR(150) NOT NULL,
  relationship_type ENUM('owner_shareholder','director_key_management','affiliate_entity','parent_subsidiary','family_member','other') NOT NULL,
  approved_classification VARCHAR(100) NULL,
  facility_id INT(11) NOT NULL,
  supporting_doc_ref VARCHAR(150) NULL,
  status ENUM('pending_approval','approved','inactive') NOT NULL DEFAULT 'pending_approval',
  created_by INT(11) NOT NULL,
  approved_by INT(11) NULL,
  approved_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_rp_fac_status (facility_id, status),
  CONSTRAINT fk_rp_fac FOREIGN KEY (facility_id) REFERENCES facilities(id),
  CONSTRAINT fk_rp_created FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT fk_rp_approved FOREIGN KEY (approved_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS related_party_transactions (
  id BIGINT(20) NOT NULL AUTO_INCREMENT,
  related_party_id BIGINT(20) NOT NULL,
  facility_id INT(11) NOT NULL,
  transaction_date DATE NOT NULL,
  transaction_ref VARCHAR(80) NOT NULL,
  transaction_type VARCHAR(60) NOT NULL,
  amount DECIMAL(14,2) NOT NULL,
  outstanding_balance DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  supporting_doc_ref VARCHAR(150) NULL,
  notes VARCHAR(255) NULL,
  status ENUM('pending_approval','approved','rejected') NOT NULL DEFAULT 'pending_approval',
  created_by INT(11) NOT NULL,
  approved_by INT(11) NULL,
  approved_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_rpt_rp_fac (related_party_id, facility_id, status),
  CONSTRAINT fk_rpt_rp FOREIGN KEY (related_party_id) REFERENCES related_parties(id),
  CONSTRAINT fk_rpt_fac FOREIGN KEY (facility_id) REFERENCES facilities(id),
  CONSTRAINT fk_rpt_created FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT fk_rpt_approved FOREIGN KEY (approved_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
