-- ============================================================================
-- MEDLINK Migration 043 — Stage 5A: HR, Payroll & Procurement Implementation
-- Target DB: medlink_test ONLY
-- ============================================================================

-- 1. Payroll COA Liability & Employer Contribution Accounts
INSERT INTO chart_of_accounts (account_code, account_name, account_type, normal_balance, is_active)
VALUES
  ('2150', 'Salaries & Wages Payable', 'liability', 'credit', 1),
  ('2160', 'Statutory Payroll Deductions Payable', 'liability', 'credit', 1),
  ('2170', 'Employee Payroll Deductions & Loans Payable', 'liability', 'credit', 1),
  ('5035', 'Employer Payroll Contributions', 'expense', 'debit', 1)
ON DUPLICATE KEY UPDATE
  account_name = VALUES(account_name),
  account_type = VALUES(account_type),
  normal_balance = VALUES(normal_balance),
  is_active = VALUES(is_active);

-- 2. Stage 5A Least-Privilege Permissions (do NOT grant payroll approvals to admin)
INSERT INTO permissions (permission_code, permission_name, module_name, description)
VALUES
  ('hr.self.view', 'View Own HR Profile, Leave & Payslips', 'HR & Payroll', 'Self-service access to own employee profile, leave and payslips'),
  ('payroll.view', 'View Payroll Runs & Summaries', 'HR & Payroll', 'View payroll periods, runs and summary reports'),
  ('payroll.prepare', 'Prepare & Calculate Payroll Runs', 'HR & Payroll', 'Create and calculate draft payroll runs'),
  ('payroll.approve', 'Approve Payroll Runs', 'HR & Payroll', 'Approve payroll runs and post payroll liabilities to GL'),
  ('payroll.pay', 'Execute Payroll Salary Payments', 'HR & Payroll', 'Record salary disbursements and settle payroll liabilities'),
  ('procurement.receive', 'Record Goods Received Notes (GRN)', 'Procurement', 'Receive goods against approved purchase orders')
ON DUPLICATE KEY UPDATE
  permission_name = VALUES(permission_name);

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.permission_code = 'hr.self.view'
WHERE r.name IN ('doctor','nurse','pharmacist','lab','imaging','receptionist','cashier','accountant','hr_officer','hr_manager','department_head','director_of_finance','finance_manager','procurement_officer','main_storekeeper','clinical_storekeeper','inventory_manager','asset_officer','auditor');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.permission_code = 'payroll.view'
WHERE r.name IN ('hr_officer','hr_manager','accountant','finance_manager','director_of_finance','auditor','managing_director');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.permission_code = 'payroll.prepare'
WHERE r.name IN ('hr_officer','hr_manager','accountant');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.permission_code = 'payroll.approve'
WHERE r.name IN ('hr_manager','director_of_finance','managing_director');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.permission_code = 'payroll.pay'
WHERE r.name IN ('accountant','finance_manager','director_of_finance');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.permission_code = 'procurement.receive'
WHERE r.name IN ('main_storekeeper','clinical_storekeeper','inventory_manager','procurement_officer');

-- 3. Module A — Human Resources
CREATE TABLE IF NOT EXISTS hr_employees (
  id BIGINT(20) NOT NULL AUTO_INCREMENT,
  employee_no VARCHAR(40) NOT NULL,
  user_id INT(11) NULL,
  full_name VARCHAR(150) NOT NULL,
  email VARCHAR(120) NULL,
  phone VARCHAR(40) NULL,
  facility_id INT(11) NOT NULL,
  department_id INT(11) NULL,
  job_title VARCHAR(100) NOT NULL,
  employment_type ENUM('full_time','part_time','contract','locum') NOT NULL DEFAULT 'full_time',
  status ENUM('active','on_leave','suspended','terminated','resigned') NOT NULL DEFAULT 'active',
  hire_date DATE NOT NULL,
  termination_date DATE NULL,
  reporting_manager_id BIGINT(20) NULL,
  emergency_contact_name VARCHAR(150) NULL,
  emergency_contact_phone VARCHAR(40) NULL,
  document_ref VARCHAR(150) NULL,
  created_by INT(11) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_hr_emp_no (employee_no),
  UNIQUE KEY uq_hr_emp_user (user_id),
  KEY idx_hre_fac_dept (facility_id, department_id, status),
  CONSTRAINT fk_hre_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_hre_fac FOREIGN KEY (facility_id) REFERENCES facilities(id),
  CONSTRAINT fk_hre_dept FOREIGN KEY (department_id) REFERENCES departments(id),
  CONSTRAINT fk_hre_mgr FOREIGN KEY (reporting_manager_id) REFERENCES hr_employees(id),
  CONSTRAINT fk_hre_created FOREIGN KEY (created_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS hr_contracts (
  id BIGINT(20) NOT NULL AUTO_INCREMENT,
  employee_id BIGINT(20) NOT NULL,
  contract_no VARCHAR(40) NOT NULL,
  contract_type ENUM('permanent','fixed_term','probation','locum') NOT NULL DEFAULT 'fixed_term',
  start_date DATE NOT NULL,
  end_date DATE NULL,
  renewal_date DATE NULL,
  document_ref VARCHAR(150) NULL,
  status ENUM('active','expired','renewed','terminated') NOT NULL DEFAULT 'active',
  created_by INT(11) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_hr_contract_no (contract_no),
  CONSTRAINT fk_hrc_emp FOREIGN KEY (employee_id) REFERENCES hr_employees(id),
  CONSTRAINT fk_hrc_created FOREIGN KEY (created_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS hr_attendance (
  id BIGINT(20) NOT NULL AUTO_INCREMENT,
  employee_id BIGINT(20) NOT NULL,
  facility_id INT(11) NOT NULL,
  department_id INT(11) NULL,
  attendance_date DATE NOT NULL,
  clock_in DATETIME NULL,
  clock_out DATETIME NULL,
  status ENUM('present','absent','late','on_leave','half_day') NOT NULL DEFAULT 'present',
  overtime_hours DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  correction_reason VARCHAR(255) NULL,
  corrected_by INT(11) NULL,
  approved_by INT(11) NULL,
  recorded_by INT(11) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_hr_att_emp_date (employee_id, attendance_date),
  KEY idx_hra_fac_date (facility_id, attendance_date),
  CONSTRAINT fk_hra_emp FOREIGN KEY (employee_id) REFERENCES hr_employees(id),
  CONSTRAINT fk_hra_fac FOREIGN KEY (facility_id) REFERENCES facilities(id),
  CONSTRAINT fk_hra_dept FOREIGN KEY (department_id) REFERENCES departments(id),
  CONSTRAINT fk_hra_rec FOREIGN KEY (recorded_by) REFERENCES users(id),
  CONSTRAINT fk_hra_corr FOREIGN KEY (corrected_by) REFERENCES users(id),
  CONSTRAINT fk_hra_app FOREIGN KEY (approved_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS hr_leave_types (
  id INT(11) NOT NULL AUTO_INCREMENT,
  code VARCHAR(32) NOT NULL,
  name VARCHAR(80) NOT NULL,
  annual_days INT(11) NOT NULL DEFAULT 18,
  is_paid TINYINT(1) NOT NULL DEFAULT 1,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  PRIMARY KEY (id),
  UNIQUE KEY uq_hr_lt_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO hr_leave_types (code, name, annual_days, is_paid, is_active) VALUES
  ('ANNUAL', 'Annual Leave', 18, 1, 1),
  ('SICK', 'Sick Leave', 15, 1, 1),
  ('UNPAID', 'Unpaid Leave', 30, 0, 1);

CREATE TABLE IF NOT EXISTS hr_leave_balances (
  id BIGINT(20) NOT NULL AUTO_INCREMENT,
  employee_id BIGINT(20) NOT NULL,
  leave_type_id INT(11) NOT NULL,
  leave_year INT(11) NOT NULL,
  allocated_days DECIMAL(6,2) NOT NULL,
  used_days DECIMAL(6,2) NOT NULL DEFAULT 0.00,
  PRIMARY KEY (id),
  UNIQUE KEY uq_hr_lb (employee_id, leave_type_id, leave_year),
  CONSTRAINT fk_hrlb_emp FOREIGN KEY (employee_id) REFERENCES hr_employees(id),
  CONSTRAINT fk_hrlb_lt FOREIGN KEY (leave_type_id) REFERENCES hr_leave_types(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS hr_leave_requests (
  id BIGINT(20) NOT NULL AUTO_INCREMENT,
  employee_id BIGINT(20) NOT NULL,
  leave_type_id INT(11) NOT NULL,
  facility_id INT(11) NOT NULL,
  department_id INT(11) NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  days_requested DECIMAL(6,2) NOT NULL,
  reason VARCHAR(255) NOT NULL,
  status ENUM('pending','approved','rejected','cancelled') NOT NULL DEFAULT 'pending',
  requested_by INT(11) NOT NULL,
  reviewed_by INT(11) NULL,
  reviewed_at DATETIME NULL,
  decision_reason VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_hrlr_fac_status (facility_id, status),
  CONSTRAINT fk_hrlr_emp FOREIGN KEY (employee_id) REFERENCES hr_employees(id),
  CONSTRAINT fk_hrlr_lt FOREIGN KEY (leave_type_id) REFERENCES hr_leave_types(id),
  CONSTRAINT fk_hrlr_fac FOREIGN KEY (facility_id) REFERENCES facilities(id),
  CONSTRAINT fk_hrlr_req FOREIGN KEY (requested_by) REFERENCES users(id),
  CONSTRAINT fk_hrlr_rev FOREIGN KEY (reviewed_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 4. Module B — Payroll Management
CREATE TABLE IF NOT EXISTS payroll_statutory_rules (
  id INT(11) NOT NULL AUTO_INCREMENT,
  rule_code VARCHAR(40) NOT NULL,
  rule_name VARCHAR(120) NOT NULL,
  effective_from DATE NOT NULL,
  effective_to DATE NULL,
  employee_rate DECIMAL(7,4) NOT NULL DEFAULT 0.0000,
  employer_rate DECIMAL(7,4) NOT NULL DEFAULT 0.0000,
  fixed_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  configured_by INT(11) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_psr_code_eff (rule_code, effective_from, is_active),
  CONSTRAINT fk_psr_cfg FOREIGN KEY (configured_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS payroll_employee_configs (
  id BIGINT(20) NOT NULL AUTO_INCREMENT,
  employee_id BIGINT(20) NOT NULL,
  basic_salary DECIMAL(14,2) NOT NULL,
  housing_allowance DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  transport_allowance DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  other_allowance DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  overtime_hourly_rate DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  loan_deduction DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  other_deduction DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  effective_from DATE NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  configured_by INT(11) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_pec_emp_active (employee_id, is_active),
  CONSTRAINT fk_pec_emp FOREIGN KEY (employee_id) REFERENCES hr_employees(id),
  CONSTRAINT fk_pec_cfg FOREIGN KEY (configured_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS payroll_periods (
  id BIGINT(20) NOT NULL AUTO_INCREMENT,
  period_code VARCHAR(32) NOT NULL,
  period_name VARCHAR(100) NOT NULL,
  facility_id INT(11) NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  status ENUM('open','closed') NOT NULL DEFAULT 'open',
  created_by INT(11) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_pp_code (period_code),
  CONSTRAINT fk_pp_fac FOREIGN KEY (facility_id) REFERENCES facilities(id),
  CONSTRAINT fk_pp_created FOREIGN KEY (created_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS payroll_runs (
  id BIGINT(20) NOT NULL AUTO_INCREMENT,
  run_no VARCHAR(40) NOT NULL,
  period_id BIGINT(20) NOT NULL,
  facility_id INT(11) NOT NULL,
  total_gross DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  total_allowances DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  total_overtime DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  total_bonuses DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  total_statutory_deductions DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  total_other_deductions DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  total_employer_contributions DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  total_net_pay DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  status ENUM('draft','approved','paid','cancelled') NOT NULL DEFAULT 'draft',
  accrual_je_id BIGINT(20) NULL,
  payment_je_id BIGINT(20) NULL,
  prepared_by INT(11) NOT NULL,
  approved_by INT(11) NULL,
  approved_at DATETIME NULL,
  paid_by INT(11) NULL,
  paid_at DATETIME NULL,
  payment_reference VARCHAR(80) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_pr_run_no (run_no),
  UNIQUE KEY uq_pr_period_fac (period_id, facility_id),
  CONSTRAINT fk_pr_period FOREIGN KEY (period_id) REFERENCES payroll_periods(id),
  CONSTRAINT fk_pr_fac FOREIGN KEY (facility_id) REFERENCES facilities(id),
  CONSTRAINT fk_pr_accr_je FOREIGN KEY (accrual_je_id) REFERENCES journal_entries(id),
  CONSTRAINT fk_pr_pay_je FOREIGN KEY (payment_je_id) REFERENCES journal_entries(id),
  CONSTRAINT fk_pr_prep FOREIGN KEY (prepared_by) REFERENCES users(id),
  CONSTRAINT fk_pr_app FOREIGN KEY (approved_by) REFERENCES users(id),
  CONSTRAINT fk_pr_paid FOREIGN KEY (paid_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS payroll_run_items (
  id BIGINT(20) NOT NULL AUTO_INCREMENT,
  run_id BIGINT(20) NOT NULL,
  employee_id BIGINT(20) NOT NULL,
  basic_salary DECIMAL(14,2) NOT NULL,
  allowances DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  overtime_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  bonuses DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  unpaid_leave_deduction DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  statutory_deductions DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  loan_deductions DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  other_deductions DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  gross_pay DECIMAL(14,2) NOT NULL,
  net_pay DECIMAL(14,2) NOT NULL,
  employer_contributions DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  adjustment_reason VARCHAR(255) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_pri_run_emp (run_id, employee_id),
  CONSTRAINT fk_pri_run FOREIGN KEY (run_id) REFERENCES payroll_runs(id),
  CONSTRAINT fk_pri_emp FOREIGN KEY (employee_id) REFERENCES hr_employees(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 5. Module C — Procurement Management (extending ap_vendors)
ALTER TABLE ap_vendors
  ADD COLUMN IF NOT EXISTS supplier_category VARCHAR(80) NULL AFTER tax_id,
  ADD COLUMN IF NOT EXISTS status ENUM('active','inactive','suspended') NOT NULL DEFAULT 'active' AFTER is_active,
  ADD COLUMN IF NOT EXISTS supporting_doc_ref VARCHAR(150) NULL AFTER status;

CREATE TABLE IF NOT EXISTS procurement_purchase_requests (
  id BIGINT(20) NOT NULL AUTO_INCREMENT,
  pr_no VARCHAR(40) NOT NULL,
  facility_id INT(11) NOT NULL,
  department_id INT(11) NULL,
  priority ENUM('low','normal','high','urgent') NOT NULL DEFAULT 'normal',
  justification VARCHAR(255) NOT NULL,
  status ENUM('draft','submitted','approved','rejected','converted') NOT NULL DEFAULT 'submitted',
  requested_by INT(11) NOT NULL,
  approved_by INT(11) NULL,
  approved_at DATETIME NULL,
  decision_reason VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_ppr_no (pr_no),
  KEY idx_ppr_fac_status (facility_id, status),
  CONSTRAINT fk_ppr_fac FOREIGN KEY (facility_id) REFERENCES facilities(id),
  CONSTRAINT fk_ppr_dept FOREIGN KEY (department_id) REFERENCES departments(id),
  CONSTRAINT fk_ppr_req FOREIGN KEY (requested_by) REFERENCES users(id),
  CONSTRAINT fk_ppr_app FOREIGN KEY (approved_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS procurement_purchase_request_items (
  id BIGINT(20) NOT NULL AUTO_INCREMENT,
  pr_id BIGINT(20) NOT NULL,
  item_category ENUM('medicine','lab_reagent','medical_supply','consumable','fixed_asset','service') NOT NULL,
  drug_id INT(11) NULL,
  consumable_item_id INT(11) NULL,
  item_description VARCHAR(200) NOT NULL,
  quantity INT(11) NOT NULL,
  estimated_unit_cost DECIMAL(14,2) NULL,
  PRIMARY KEY (id),
  CONSTRAINT fk_ppri_pr FOREIGN KEY (pr_id) REFERENCES procurement_purchase_requests(id),
  CONSTRAINT fk_ppri_drug FOREIGN KEY (drug_id) REFERENCES drugs(id),
  CONSTRAINT fk_ppri_cons FOREIGN KEY (consumable_item_id) REFERENCES consumable_items(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS procurement_purchase_orders (
  id BIGINT(20) NOT NULL AUTO_INCREMENT,
  po_no VARCHAR(40) NOT NULL,
  pr_id BIGINT(20) NULL,
  vendor_id INT(11) NOT NULL,
  facility_id INT(11) NOT NULL,
  store_id INT(11) NULL,
  order_date DATE NOT NULL,
  expected_delivery_date DATE NULL,
  delivery_address VARCHAR(200) NULL,
  payment_terms VARCHAR(100) NULL,
  total_amount DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  status ENUM('draft','approved','partially_received','received','cancelled') NOT NULL DEFAULT 'draft',
  created_by INT(11) NOT NULL,
  approved_by INT(11) NULL,
  approved_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_ppo_no (po_no),
  KEY idx_ppo_fac_status (facility_id, status),
  CONSTRAINT fk_ppo_pr FOREIGN KEY (pr_id) REFERENCES procurement_purchase_requests(id),
  CONSTRAINT fk_ppo_vendor FOREIGN KEY (vendor_id) REFERENCES ap_vendors(id),
  CONSTRAINT fk_ppo_fac FOREIGN KEY (facility_id) REFERENCES facilities(id),
  CONSTRAINT fk_ppo_store FOREIGN KEY (store_id) REFERENCES stores(id),
  CONSTRAINT fk_ppo_created FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT fk_ppo_app FOREIGN KEY (approved_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS procurement_purchase_order_items (
  id BIGINT(20) NOT NULL AUTO_INCREMENT,
  po_id BIGINT(20) NOT NULL,
  item_category ENUM('medicine','lab_reagent','medical_supply','consumable','fixed_asset','service') NOT NULL,
  drug_id INT(11) NULL,
  consumable_item_id INT(11) NULL,
  item_description VARCHAR(200) NOT NULL,
  ordered_qty INT(11) NOT NULL,
  received_qty INT(11) NOT NULL DEFAULT 0,
  unit_cost DECIMAL(14,2) NOT NULL,
  line_total DECIMAL(14,2) NOT NULL,
  PRIMARY KEY (id),
  CONSTRAINT fk_ppoi_po FOREIGN KEY (po_id) REFERENCES procurement_purchase_orders(id),
  CONSTRAINT fk_ppoi_drug FOREIGN KEY (drug_id) REFERENCES drugs(id),
  CONSTRAINT fk_ppoi_cons FOREIGN KEY (consumable_item_id) REFERENCES consumable_items(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS procurement_grns (
  id BIGINT(20) NOT NULL AUTO_INCREMENT,
  grn_no VARCHAR(40) NOT NULL,
  po_id BIGINT(20) NOT NULL,
  facility_id INT(11) NOT NULL,
  store_id INT(11) NULL,
  received_date DATE NOT NULL,
  received_by INT(11) NOT NULL,
  reference_no VARCHAR(80) NULL,
  notes VARCHAR(255) NULL,
  status ENUM('recorded','invoiced') NOT NULL DEFAULT 'recorded',
  ap_bill_id BIGINT(20) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_pgrn_no (grn_no),
  UNIQUE KEY uq_pgrn_po_ref (po_id, reference_no),
  CONSTRAINT fk_pgrn_po FOREIGN KEY (po_id) REFERENCES procurement_purchase_orders(id),
  CONSTRAINT fk_pgrn_fac FOREIGN KEY (facility_id) REFERENCES facilities(id),
  CONSTRAINT fk_pgrn_store FOREIGN KEY (store_id) REFERENCES stores(id),
  CONSTRAINT fk_pgrn_rec FOREIGN KEY (received_by) REFERENCES users(id),
  CONSTRAINT fk_pgrn_apb FOREIGN KEY (ap_bill_id) REFERENCES ap_bills(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS procurement_grn_items (
  id BIGINT(20) NOT NULL AUTO_INCREMENT,
  grn_id BIGINT(20) NOT NULL,
  po_item_id BIGINT(20) NOT NULL,
  received_qty INT(11) NOT NULL,
  rejected_qty INT(11) NOT NULL DEFAULT 0,
  damaged_qty INT(11) NOT NULL DEFAULT 0,
  unit_cost DECIMAL(14,2) NOT NULL,
  valuation_event_id BIGINT(20) NULL,
  PRIMARY KEY (id),
  CONSTRAINT fk_pgrni_grn FOREIGN KEY (grn_id) REFERENCES procurement_grns(id),
  CONSTRAINT fk_pgrni_poi FOREIGN KEY (po_item_id) REFERENCES procurement_purchase_order_items(id),
  CONSTRAINT fk_pgrni_val FOREIGN KEY (valuation_event_id) REFERENCES inventory_valuation_events(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
