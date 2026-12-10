-- MEDLINK Milestone 6C — Phase A: Approved 33-Role Governance Catalog (OD-1)
-- Target: medlink_test ONLY (isolated staging/test database)
-- Preserves all 8 existing protected roles, their IDs, and existing user/permission assignments.
-- Seeds 6 additional Protected System Roles (is_system = 1) and 19 Editable System Templates (is_system = 0).
-- Global UNIQUE KEY `name` (`name`) preserved; `facility_id` remains NULL until Facility #1 identity is confirmed.
-- Zero unverified permissions are created or assigned here.

INSERT INTO `roles` (`name`, `display_name`, `role_category`, `is_system`, `facility_id`)
VALUES
  -- 8 Existing Protected System Roles (preserved & classified)
  ('admin', 'System Administrator', 'system', 1, NULL),
  ('receptionist', 'Receptionist', 'admin_ops', 1, NULL),
  ('nurse', 'Nurse', 'clinical', 1, NULL),
  ('doctor', 'Medical Doctor', 'clinical', 1, NULL),
  ('lab', 'Laboratory Technician', 'clinical', 1, NULL),
  ('imaging', 'Radiology / Imaging Staff', 'clinical', 1, NULL),
  ('pharmacist', 'Pharmacist', 'clinical', 1, NULL),
  ('cashier', 'Cashier', 'finance', 1, NULL),

  -- 6 Additional Owner-Approved Protected System Roles (OD-1)
  ('managing_director', 'Managing Director', 'executive', 1, NULL),
  ('clinical_director', 'Clinical Director', 'clinical', 1, NULL),
  ('director_of_finance', 'Director of Finance', 'finance', 1, NULL),
  ('auditor', 'Auditor / Compliance Officer', 'audit', 1, NULL),
  ('patient', 'Patient', 'portal', 1, NULL),
  ('guardian', 'Authorized Guardian / Caregiver', 'portal', 1, NULL),

  -- 19 Owner-Approved Editable System Templates (OD-1)
  ('board_member', 'Board Member', 'executive', 0, NULL),
  ('department_head', 'Head of Department', 'executive', 0, NULL),
  ('ward_staff', 'Ward / Admission Staff', 'clinical', 0, NULL),
  ('blood_bank_staff', 'Authorized Blood-Bank Staff', 'clinical', 0, NULL),
  ('accountant', 'Accountant / Finance Officer', 'finance', 0, NULL),
  ('hr_officer', 'HR Officer', 'hr', 0, NULL),
  ('hr_manager', 'HR Manager', 'hr', 0, NULL),
  ('inventory_manager', 'Inventory Manager', 'inventory', 0, NULL),
  ('main_storekeeper', 'Main Storekeeper', 'inventory', 0, NULL),
  ('clinical_storekeeper', 'Clinical Storekeeper', 'inventory', 0, NULL),
  ('procurement_officer', 'Procurement Officer', 'inventory', 0, NULL),
  ('asset_officer', 'Equipment / Asset Officer', 'assets', 0, NULL),
  ('biomedical_engineer', 'Biomedical Engineer / Technician', 'assets', 0, NULL),
  ('maintenance_supervisor', 'Maintenance Supervisor', 'assets', 0, NULL),
  ('it_officer', 'IT Officer', 'system', 0, NULL),
  ('records_officer', 'Records / Archive Officer', 'admin_ops', 0, NULL),
  ('insurance_officer', 'Insurance Officer', 'finance', 0, NULL),
  ('customer_care_officer', 'Customer-Care Officer', 'admin_ops', 0, NULL),
  ('hmis_officer', 'HMIS Officer', 'admin_ops', 0, NULL)
ON DUPLICATE KEY UPDATE
  `display_name` = VALUES(`display_name`),
  `role_category` = VALUES(`role_category`),
  `is_system` = VALUES(`is_system`);
