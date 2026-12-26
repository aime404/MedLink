-- ============================================================================
-- MEDLINK Migration 040 — Stage 4D: Saved Reports, Execution History & RBAC
-- Target DB: medlink_test ONLY
-- ============================================================================

CREATE TABLE IF NOT EXISTS saved_reports (
  id BIGINT(20) NOT NULL AUTO_INCREMENT PRIMARY KEY,
  report_no VARCHAR(32) NOT NULL UNIQUE,
  name VARCHAR(150) NOT NULL,
  description VARCHAR(500) NULL,
  report_type ENUM(
    'management_overview',
    'patient_ar',
    'insurance_receivables',
    'cashier_performance',
    'doctor_attribution',
    'doctor_comparisons',
    'consolidated_dashboard',
    'cash_flow',
    'trial_balance',
    'income_statement',
    'balance_sheet'
  ) NOT NULL,
  filters_json LONGTEXT NULL,
  facility_id INT(11) NULL,
  department_id INT(11) NULL,
  period_from DATE NULL,
  period_to DATE NULL,
  is_shared TINYINT(1) NOT NULL DEFAULT 0,
  allowed_roles_json VARCHAR(500) NULL,
  created_by INT(11) NOT NULL,
  updated_by INT(11) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NULL ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_sr_owner_shared (created_by, is_shared),
  KEY idx_sr_type_fac (report_type, facility_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS saved_report_executions (
  id BIGINT(20) NOT NULL AUTO_INCREMENT PRIMARY KEY,
  saved_report_id BIGINT(20) NOT NULL,
  executed_by INT(11) NOT NULL,
  facility_scope_json VARCHAR(255) NULL,
  department_scope_json VARCHAR(255) NULL,
  export_format VARCHAR(20) NOT NULL DEFAULT 'json',
  status ENUM('succeeded','denied','failed') NOT NULL DEFAULT 'succeeded',
  executed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_sre_report_time (saved_report_id, executed_at),
  CONSTRAINT fk_sre_report FOREIGN KEY (saved_report_id) REFERENCES saved_reports(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Stage 4D RBAC Permissions (general admin and cashier excluded)
INSERT INTO permissions
  (permission_code, permission_name, module_name, description, module_code, resource_code, action_code, default_scope)
VALUES
  ('finance.doctor_analytics.view', 'View Doctor Revenue Attribution & Performance', 'finance', 'View doctor revenue attribution and clinical-financial comparisons', 'finance', 'doctor_analytics', 'view', 'facility'),
  ('finance.saved_reports.manage', 'Manage & Execute Saved Reports', 'finance', 'Save, share, edit, delete, and execute reusable financial report definitions', 'finance', 'saved_reports', 'manage', 'facility'),
  ('finance.reports.print', 'Print & Export Financial Reports', 'finance', 'Generate print-friendly, PDF, Excel, and CSV financial reports', 'finance', 'financial_report', 'print', 'facility')
ON DUPLICATE KEY UPDATE
  permission_name = VALUES(permission_name),
  description = VALUES(description),
  module_code = VALUES(module_code),
  resource_code = VALUES(resource_code),
  action_code = VALUES(action_code),
  default_scope = VALUES(default_scope);

-- Doctor analytics: managing_director, director_of_finance, finance_manager, accountant, auditor, clinical_director
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code = 'finance.doctor_analytics.view'
WHERE LOWER(r.name) IN ('managing_director', 'director_of_finance', 'finance_manager', 'accountant', 'auditor', 'clinical_director');

-- Saved reports: managing_director, director_of_finance, finance_manager, accountant, auditor
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code = 'finance.saved_reports.manage'
WHERE LOWER(r.name) IN ('managing_director', 'director_of_finance', 'finance_manager', 'accountant', 'auditor');

-- Print / Export: managing_director, director_of_finance, finance_manager, accountant, auditor, board_member
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code = 'finance.reports.print'
WHERE LOWER(r.name) IN ('managing_director', 'director_of_finance', 'finance_manager', 'accountant', 'auditor', 'board_member');
