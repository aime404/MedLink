-- ============================================================================
-- MEDLINK Migration 036 — Stage 4B: Reporting Security, Separation & Scoping
-- Target DB: medlink_test ONLY
-- Idempotent permission seeding for separated financial reporting vs.
-- general operational reporting (Guidebook Modules 21 & 23).
-- ============================================================================

INSERT INTO permissions
  (permission_code, permission_name, module_name, description, module_code, resource_code, action_code, default_scope)
VALUES
  (
    'finance.reports.view',
    'View Financial Summary Reports',
    'finance',
    'View consolidated financial summaries, accounting statements, and non-identifiable financial overviews',
    'finance',
    'financial_report',
    'view',
    'facility'
  ),
  (
    'finance.patient_ar.view',
    'View Patient-Identifiable Receivables',
    'finance',
    'View detailed patient-identifiable accounts receivable, aging, and patient billing history',
    'finance',
    'patient_receivable',
    'view',
    'facility'
  ),
  (
    'finance.cashier_reports.view',
    'View All-Cashier Performance & Cash-Drawer Reports',
    'finance',
    'View cashier shift totals, cash-drawer counts, variances, and discrepancies across all cashiers',
    'finance',
    'cashier_report',
    'view',
    'facility'
  )
ON DUPLICATE KEY UPDATE
  permission_name = VALUES(permission_name),
  description = VALUES(description),
  module_code = VALUES(module_code),
  resource_code = VALUES(resource_code),
  action_code = VALUES(action_code),
  default_scope = VALUES(default_scope);

-- 1. Consolidated financial summary reporting:
--    admin, managing_director, director_of_finance, finance_manager, accountant, auditor, board_member
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code = 'finance.reports.view'
WHERE LOWER(r.name) IN (
  'admin',
  'managing_director',
  'director_of_finance',
  'finance_manager',
  'accountant',
  'auditor',
  'board_member'
);

-- 2. Detailed patient-identifiable financial receivables:
--    admin, managing_director, director_of_finance, finance_manager, accountant, auditor
--    (EXCLUDES board_member, clinical_director, department_head, hmis_officer, cashier)
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code = 'finance.patient_ar.view'
WHERE LOWER(r.name) IN (
  'admin',
  'managing_director',
  'director_of_finance',
  'finance_manager',
  'accountant',
  'auditor'
);

-- 3. All-cashier shift & cash-drawer performance details:
--    admin, managing_director, director_of_finance, finance_manager, accountant, auditor
--    (EXCLUDES board_member, clinical_director, department_head, hmis_officer; cashier sees own shifts only)
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code = 'finance.cashier_reports.view'
WHERE LOWER(r.name) IN (
  'admin',
  'managing_director',
  'director_of_finance',
  'finance_manager',
  'accountant',
  'auditor'
);
