-- MEDLINK Milestone 6D — Role & Permission Catalogue Expansion, Scoped Assignments & SoD Rules
-- Target: medlink_test ONLY (isolated staging/test database)
-- Additive & reversible migration. Preserves existing migrations 001–012, all 33 existing roles,
-- existing role assignments, existing permissions 1–34, and full Admin access (migration 012).
-- IMPORTANT: Does NOT invent any facility or assign existing users to St. Michel; existing
-- user_roles rows remain cleanly with facility_id = NULL and scope_type = 'unassigned'.
--
-- Reversible rollback summary (if ever needed):
-- 1) DELETE FROM sod_conflict_rules WHERE rule_code LIKE 'SOD_6D_%';
-- 2) Remove newly seeded permissions 35+ (CASCADE removes their role_permissions rows) and restore role_permissions for 55..73 / 8,49,51,52 if seeded only by 013.
-- 3) ALTER TABLE user_roles DROP INDEX uq_ur_active_assignment, DROP COLUMN scope_key, DROP COLUMN active_revoked_token,
--    DROP FOREIGN KEY fk_ur_facility, DROP FOREIGN KEY fk_ur_department, DROP FOREIGN KEY fk_ur_granted_by, DROP FOREIGN KEY fk_ur_revoked_by,
--    DROP COLUMN revoked_at, DROP COLUMN revoked_by, DROP COLUMN created_at, DROP COLUMN granted_by,
--    DROP COLUMN expires_at, DROP COLUMN starts_at, DROP COLUMN is_active, DROP COLUMN scope_type,
--    DROP COLUMN department_id, DROP COLUMN facility_id, MODIFY COLUMN id INT(11) NOT NULL, DROP PRIMARY KEY, DROP COLUMN id,
--    ADD PRIMARY KEY (user_id, role_id), DROP INDEX idx_ur_user_role;
-- 4) ALTER TABLE roles DROP COLUMN description;

-- ============================================================================
-- 1. Extend `roles` with optional description and verify canonical 33-role catalog
-- ============================================================================
ALTER TABLE `roles`
  ADD COLUMN IF NOT EXISTS `description` TEXT NULL DEFAULT NULL AFTER `display_name`;

UPDATE `roles` SET `description` = CASE LOWER(`name`)
  WHEN 'admin' THEN 'Full platform administrator across system governance and all operational modules.'
  WHEN 'receptionist' THEN 'Front-desk patient registration, appointment check-in, and visit queue intake.'
  WHEN 'nurse' THEN 'Nursing triage, vital signs recording, patient safety alerts, and clinical chart viewing.'
  WHEN 'doctor' THEN 'Medical consultations, clinical notes, ICD diagnoses, prescriptions, and diagnostic orders.'
  WHEN 'lab' THEN 'Laboratory specimen tracking, analytical result drafting, and test workflow management.'
  WHEN 'imaging' THEN 'Diagnostic radiology scheduling, imaging report drafting, and report verification.'
  WHEN 'pharmacist' THEN 'Medication prescription queue review, dispensing, stock checks, and reversals.'
  WHEN 'cashier' THEN 'Front-office invoice viewing, payment collection, and receipt issuance.'
  WHEN 'managing_director' THEN 'Hospital executive leadership, strategic oversight, and high-level approvals.'
  WHEN 'clinical_director' THEN 'Senior clinical governance, result verification/release, and consultation oversight.'
  WHEN 'director_of_finance' THEN 'Financial governance, budget supervision, and high-tier financial approvals.'
  WHEN 'auditor' THEN 'Strictly read-only compliance inspection and audit log evidence verification.'
  WHEN 'patient' THEN 'Self-service patient portal access isolated strictly to own released clinical and billing records.'
  WHEN 'guardian' THEN 'Authorized caregiver/guardian portal access strictly bound by verified consent scopes.'
  WHEN 'board_member' THEN 'Executive governance oversight of non-identifying institutional KPIs and financial summaries.'
  WHEN 'department_head' THEN 'Department-level operational supervision, schedules, feedback review, and local requisitions.'
  WHEN 'ward_staff' THEN 'Inpatient ward administration, bed allocation tracking, and admission logistics.'
  WHEN 'blood_bank_staff' THEN 'Blood bank inventory logging, compatibility cross-matching, and safe component traceability.'
  WHEN 'accountant' THEN 'Accounting ledger entry, invoice preparation, journals, reconciliations, and financial statements.'
  WHEN 'hr_officer' THEN 'Operational human resources administration, staff files, rosters, and payroll preparation.'
  WHEN 'hr_manager' THEN 'Supervisory HR governance, leave approvals, and payroll review separation.'
  WHEN 'inventory_manager' THEN 'Cross-store inventory control, purchase requisitions, stock reconciliations, and valuation.'
  WHEN 'main_storekeeper' THEN 'Main hospital store custody, goods received notes, and stock issuance to clinical stores.'
  WHEN 'clinical_storekeeper' THEN 'Clinical store stock custody and ward medical-supply fulfilment.'
  WHEN 'procurement_officer' THEN 'Supplier registry, RFQs, tenders, vendor contracts, and purchase-order preparation.'
  WHEN 'asset_officer' THEN 'Fixed asset registry, QR tagging, custody tracking, and disposal initiation.'
  WHEN 'biomedical_engineer' THEN 'Medical equipment calibration, preventive maintenance, and biomedical repair logs.'
  WHEN 'maintenance_supervisor' THEN 'Facility maintenance planning, technician assignment, and work-order closure.'
  WHEN 'it_officer' THEN 'IT infrastructure assets, technical maintenance logs, and system support tickets.'
  WHEN 'records_officer' THEN 'Medical archive classification, confidentiality handling, and retention management.'
  WHEN 'insurance_officer' THEN 'Insurer contract administration, pre-authorizations, claims, and coverage verification.'
  WHEN 'customer_care_officer' THEN 'Patient experience, service quality tracking, and anonymous-safe feedback resolution.'
  WHEN 'hmis_officer' THEN 'Aggregated HMIS indicator validation, compliance review, and statutory reporting.'
  ELSE `description`
END
WHERE `description` IS NULL;

-- ============================================================================
-- 2. Backfill taxonomy metadata on legacy permissions (1-11) & seed granular permissions
--    (Zero underscores '_' added in permission_code/permission_name/module_name so LIKE '%' / '_' tests stay exact)
-- ============================================================================
UPDATE `permissions` SET `module_code`='admin', `resource_code`='user', `action_code`='view', `default_scope`='facility', `is_deprecated`=0 WHERE `permission_code`='users.view' AND `module_code` IS NULL;
UPDATE `permissions` SET `module_code`='admin', `resource_code`='user', `action_code`='create', `default_scope`='facility', `is_deprecated`=0 WHERE `permission_code`='users.create' AND `module_code` IS NULL;
UPDATE `permissions` SET `module_code`='admin', `resource_code`='user', `action_code`='update', `default_scope`='facility', `is_deprecated`=0 WHERE `permission_code`='users.update' AND `module_code` IS NULL;
UPDATE `permissions` SET `module_code`='admin', `resource_code`='user', `action_code`='deactivate', `default_scope`='facility', `is_deprecated`=0 WHERE `permission_code`='users.deactivate' AND `module_code` IS NULL;
UPDATE `permissions` SET `module_code`='admin', `resource_code`='role', `action_code`='manage', `default_scope`='facility', `is_deprecated`=0 WHERE `permission_code`='roles.manage' AND `module_code` IS NULL;
UPDATE `permissions` SET `module_code`='admin', `resource_code`='permission', `action_code`='manage', `default_scope`='facility', `is_deprecated`=0 WHERE `permission_code`='permissions.manage' AND `module_code` IS NULL;
UPDATE `permissions` SET `module_code`='audit', `resource_code`='auditlog', `action_code`='view', `default_scope`='facility', `is_deprecated`=0 WHERE `permission_code`='audit.view' AND `module_code` IS NULL;
UPDATE `permissions` SET `module_code`='reports', `resource_code`='report', `action_code`='view', `default_scope`='facility', `is_deprecated`=0 WHERE `permission_code`='reports.view' AND `module_code` IS NULL;
UPDATE `permissions` SET `module_code`='appointments', `resource_code`='appointment', `action_code`='manage', `default_scope`='facility', `is_deprecated`=0 WHERE `permission_code`='appointments.manage' AND `module_code` IS NULL;
UPDATE `permissions` SET `module_code`='finance', `resource_code`='invoice', `action_code`='manage', `default_scope`='facility', `is_deprecated`=0 WHERE `permission_code`='billing.manage' AND `module_code` IS NULL;
UPDATE `permissions` SET `module_code`='inpatient', `resource_code`='admission', `action_code`='manage', `default_scope`='facility', `is_deprecated`=0 WHERE `permission_code`='admissions.manage' AND `module_code` IS NULL;

INSERT INTO `permissions` (`permission_code`, `permission_name`, `module_name`, `description`, `module_code`, `resource_code`, `action_code`, `default_scope`, `is_deprecated`)
VALUES
  ('patients.export', 'Export Patient Summaries', 'Patients', 'Print and export patient demographic summaries and ID cards', 'patients', 'patient', 'export', 'facility', 0),
  ('patients.sensitive.view', 'View Sensitive Patient Records', 'Patients', 'Access restricted or confidential patient chart segments when authorized', 'patients', 'sensitive', 'view', 'facility', 0),
  ('appointments.view', 'View Appointments Schedule', 'Appointments', 'View outpatient and specialist appointment bookings', 'appointments', 'appointment', 'view', 'facility', 0),
  ('appointments.create', 'Create Appointments', 'Appointments', 'Book new patient appointments with departments and clinicians', 'appointments', 'appointment', 'create', 'facility', 0),
  ('appointments.update', 'Update Appointments', 'Appointments', 'Reschedule or confirm patient appointments', 'appointments', 'appointment', 'update', 'facility', 0),
  ('appointments.cancel', 'Cancel Appointments', 'Appointments', 'Cancel or void scheduled appointments', 'appointments', 'appointment', 'cancel', 'facility', 0),
  ('consultations.export', 'Export Clinical Summaries', 'Consultations', 'Print or export finalized consultation notes and clinical summaries', 'consultations', 'consultation', 'export', 'facility', 0),
  ('records.archive.manage', 'Manage Archive Records', 'Records & Archives', 'Classify, archive, and manage document confidentiality tiers', 'records', 'archive', 'manage', 'facility', 0),
  ('lab.cancel', 'Cancel Laboratory Orders', 'Laboratory', 'Cancel or mark unperformed laboratory orders with documented reasons', 'laboratory', 'laborder', 'cancel', 'facility', 0),
  ('lab.export', 'Export Laboratory Reports', 'Laboratory', 'Print or export verified and released laboratory reports', 'laboratory', 'labreport', 'export', 'facility', 0),
  ('bloodbank.view', 'View Blood Bank Registry', 'Blood Bank', 'View blood component stock levels and compatibility queue', 'bloodbank', 'bloodunit', 'view', 'department', 0),
  ('bloodbank.manage', 'Manage Blood Bank Screening', 'Blood Bank', 'Log donor screening, compatibility cross-match, and unit issue', 'bloodbank', 'bloodunit', 'manage', 'department', 0),
  ('bloodbank.approve', 'Approve Blood Bank Release', 'Blood Bank', 'Authorize compatible blood unit release or flagged unit disposal', 'bloodbank', 'bloodunit', 'approve', 'facility', 0),
  ('imaging.export', 'Export Imaging Reports', 'Imaging', 'Print or export verified diagnostic imaging reports', 'imaging', 'imagingreport', 'export', 'facility', 0),
  ('pharmacy.stock.manage', 'Manage Pharmacy Stock', 'Pharmacy', 'Maintain pharmacy drug batches, expiry dates, and quarantine holds', 'pharmacy', 'stock', 'manage', 'store', 0),
  ('admissions.view', 'View Inpatient Admissions', 'Inpatient', 'View hospital wards, bed occupancy, and active inpatient admissions', 'inpatient', 'admission', 'view', 'facility', 0),
  ('admissions.create', 'Create Admission Requests', 'Inpatient', 'Initiate inpatient admission requests and bed assignment bookings', 'inpatient', 'admission', 'create', 'facility', 0),
  ('admissions.update', 'Update Ward Bed Allocations', 'Inpatient', 'Allocate beds, update inpatient occupancy status, and process discharge', 'inpatient', 'admission', 'update', 'department', 0),
  ('finance.invoices.view', 'View Invoices & Bills', 'Finance', 'Inspect patient invoices, open balances, and payment status', 'finance', 'invoice', 'view', 'facility', 0),
  ('finance.invoices.create', 'Create Invoices & Bills', 'Finance', 'Generate billing line items and draft invoices', 'finance', 'invoice', 'create', 'facility', 0),
  ('finance.payments.collect', 'Collect Payments & Receipts', 'Finance', 'Record POS payments and issue official payment receipts', 'finance', 'payment', 'create', 'facility', 0),
  ('finance.expenses.manage', 'Manage Ledger & Reconciliations', 'Finance', 'Prepare general ledger entries, draft expenses, and reconciliations', 'finance', 'ledger', 'manage', 'facility', 0),
  ('finance.approve', 'Approve Financial Transactions', 'Finance', 'Approve high-tier expenses, write-offs, credit notes, and refunds', 'finance', 'approval', 'approve', 'facility', 0),
  ('finance.export', 'Export Financial Reports', 'Finance', 'Print or export financial statements, trial balances, and cash-up summaries', 'finance', 'report', 'export', 'facility', 0),
  ('insurance.view', 'View Insurance Policies & Claims', 'Insurance', 'View insurer contracts, tariff groups, and claim records', 'insurance', 'claim', 'view', 'facility', 0),
  ('insurance.claims.manage', 'Manage Insurance Claims', 'Insurance', 'Create and submit insurance pre-authorizations, claims, and appeals', 'insurance', 'claim', 'manage', 'facility', 0),
  ('insurance.claims.approve', 'Approve Claim Settlements', 'Insurance', 'Verify insurance coverage and approve claim settlements', 'insurance', 'claim', 'approve', 'facility', 0),
  ('inventory.view', 'View Inventory Stores', 'Inventory', 'View store stock balances, requisitions, and reorder thresholds', 'inventory', 'stock', 'view', 'store', 0),
  ('inventory.issue', 'Issue & Receive Store Stock', 'Inventory', 'Receive goods (GRN), transfer stock, and fulfil store requisitions', 'inventory', 'stock', 'issue', 'store', 0),
  ('inventory.adjust.approve', 'Approve Stock Adjustments', 'Inventory', 'Approve inventory reconciliations, damaged-stock adjustments, and write-offs', 'inventory', 'adjustment', 'approve', 'facility', 0),
  ('procurement.view', 'View Procurement Orders', 'Procurement', 'View suppliers, purchase requisitions, RFQs, and purchase orders', 'procurement', 'po', 'view', 'facility', 0),
  ('procurement.create', 'Create RFQs & Draft POs', 'Procurement', 'Register vendors, create RFQs/tenders, and draft purchase orders', 'procurement', 'po', 'create', 'facility', 0),
  ('procurement.approve', 'Approve Purchase Orders', 'Procurement', 'Approve institutional purchase requisitions and purchase orders', 'procurement', 'po', 'approve', 'facility', 0),
  ('assets.view', 'View Asset & Maintenance Registry', 'Assets & Maintenance', 'Inspect medical/IT equipment registry and maintenance work orders', 'assets', 'asset', 'view', 'facility', 0),
  ('assets.manage', 'Manage Assets & Work Orders', 'Assets & Maintenance', 'Log asset tags, calibration checks, and technical maintenance execution', 'assets', 'workorder', 'manage', 'facility', 0),
  ('assets.approve', 'Approve Work Orders & Disposals', 'Assets & Maintenance', 'Close supervisory work orders and authorize approved asset disposals', 'assets', 'disposal', 'approve', 'facility', 0),
  ('hr.staff.view', 'View HR Profiles & Rosters', 'Human Resources', 'View employee files, duty rosters, attendance, and leave requests', 'hr', 'staff', 'view', 'facility', 0),
  ('hr.staff.manage', 'Manage HR & Payroll Preparation', 'Human Resources', 'Manage staff contracts, rosters, and payroll preparation batches', 'hr', 'staff', 'manage', 'facility', 0),
  ('hr.approve', 'Approve Leave & Finalize Payroll', 'Human Resources', 'Approve leave policies/requests and authorize HR/payroll review', 'hr', 'payroll', 'approve', 'facility', 0),
  ('hmis.view', 'View HMIS Indicators', 'HMIS', 'Inspect aggregated institutional HMIS indicators and drill-down validations', 'hmis', 'report', 'view', 'facility', 0),
  ('hmis.export', 'Validate & Export HMIS Reports', 'HMIS', 'Validate and export official MINISANTE HMIS compliance reports', 'hmis', 'report', 'export', 'facility', 0),
  ('support.feedback.manage', 'Manage Feedback & Service Cases', 'Administration', 'Respond to, escalate, and close anonymized customer-care cases', 'support', 'feedback', 'manage', 'facility', 0),
  ('approvals.executive', 'Executive Approval Authority', 'Administration', 'Approve high-value CAPEX, policy escalations, and governance requests', 'approvals', 'executive', 'approve', 'org_wide', 0),
  ('audit.export', 'Export Audit Evidence', 'Administration', 'Export immutable audit trail evidence for compliance reviews', 'audit', 'auditlog', 'export', 'org_wide', 0)
ON DUPLICATE KEY UPDATE
  `permission_name` = VALUES(`permission_name`),
  `module_name` = VALUES(`module_name`),
  `description` = VALUES(`description`),
  `module_code` = VALUES(`module_code`),
  `resource_code` = VALUES(`resource_code`),
  `action_code` = VALUES(`action_code`),
  `default_scope` = VALUES(`default_scope`),
  `is_deprecated` = VALUES(`is_deprecated`);

-- ============================================================================
-- 3. Grant ALL permissions (including every newly added permission) to `admin`
--    Preserving migration 012 full-access policy for Administrator
-- ============================================================================
INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id
FROM `roles` r
CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'admin';

-- ============================================================================
-- 4. Seed least-privilege permissions on previously unmapped Guidebook roles
--    (Does NOT expand receptionist/nurse/doctor/lab/imaging/pharmacist/clinical_director unnecessarily)
-- ============================================================================
INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'cashier' AND p.permission_code IN ('finance.invoices.view', 'finance.payments.collect', 'finance.export');

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'managing_director' AND p.permission_code IN (
  'reports.view', 'approvals.executive', 'finance.invoices.view', 'finance.approve', 'finance.export',
  'procurement.view', 'procurement.approve', 'assets.view', 'assets.approve', 'hr.staff.view', 'hr.approve', 'hmis.view'
);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'director_of_finance' AND p.permission_code IN (
  'reports.view', 'finance.invoices.view', 'finance.approve', 'finance.export',
  'insurance.view', 'insurance.claims.approve', 'procurement.view', 'inventory.view', 'assets.view'
);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'auditor' AND p.permission_code IN (
  'audit.view', 'audit.export', 'reports.view', 'finance.invoices.view', 'procurement.view', 'inventory.view', 'assets.view', 'hmis.view'
);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'board_member' AND p.permission_code IN ('reports.view', 'finance.export', 'hmis.view');

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'department_head' AND p.permission_code IN (
  'reports.view', 'appointments.view', 'visits.view', 'admissions.view', 'inventory.view', 'hr.staff.view', 'support.feedback.manage'
);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'ward_staff' AND p.permission_code IN (
  'patients.view', 'visits.view', 'admissions.view', 'admissions.create', 'admissions.update', 'admissions.manage'
);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'blood_bank_staff' AND p.permission_code IN (
  'patients.view', 'lab.view', 'bloodbank.view', 'bloodbank.manage', 'bloodbank.approve'
);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'accountant' AND p.permission_code IN (
  'finance.invoices.view', 'finance.invoices.create', 'finance.expenses.manage', 'finance.export', 'billing.manage', 'reports.view'
);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'hr_officer' AND p.permission_code IN ('hr.staff.view', 'hr.staff.manage');

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'hr_manager' AND p.permission_code IN ('hr.staff.view', 'hr.staff.manage', 'hr.approve', 'reports.view');

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'inventory_manager' AND p.permission_code IN (
  'inventory.view', 'inventory.adjust.approve', 'procurement.view', 'procurement.create', 'reports.view'
);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'main_storekeeper' AND p.permission_code IN ('inventory.view', 'inventory.issue', 'procurement.view');

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'clinical_storekeeper' AND p.permission_code IN ('inventory.view', 'inventory.issue');

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'procurement_officer' AND p.permission_code IN ('procurement.view', 'procurement.create', 'inventory.view');

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'asset_officer' AND p.permission_code IN ('assets.view', 'assets.manage');

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'biomedical_engineer' AND p.permission_code IN ('assets.view', 'assets.manage');

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'maintenance_supervisor' AND p.permission_code IN ('assets.view', 'assets.manage', 'assets.approve');

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'it_officer' AND p.permission_code IN ('assets.view', 'assets.manage', 'audit.view');

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'records_officer' AND p.permission_code IN ('patients.view', 'patients.export', 'visits.view', 'records.archive.manage');

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'insurance_officer' AND p.permission_code IN (
  'patients.view', 'finance.invoices.view', 'insurance.view', 'insurance.claims.manage', 'insurance.claims.approve'
);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'customer_care_officer' AND p.permission_code IN ('appointments.view', 'support.feedback.manage', 'reports.view');

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'hmis_officer' AND p.permission_code IN ('reports.view', 'hmis.view', 'hmis.export');

-- ============================================================================
-- 5. Expand `user_roles` for multiple scoped role assignments, dates, status & audit metadata
--    Preserves existing (user_id, role_id) rows with facility_id=NULL, scope_type='unassigned', is_active=1
-- ============================================================================
ALTER TABLE `user_roles`
  ADD INDEX `idx_ur_user_role` (`user_id`, `role_id`);

ALTER TABLE `user_roles`
  DROP PRIMARY KEY,
  ADD COLUMN `id` INT(11) NOT NULL AUTO_INCREMENT FIRST,
  ADD COLUMN `facility_id` INT(11) NULL DEFAULT NULL AFTER `role_id`,
  ADD COLUMN `department_id` INT(11) NULL DEFAULT NULL AFTER `facility_id`,
  ADD COLUMN `scope_type` ENUM('unassigned','org_wide','facility','department') NOT NULL DEFAULT 'unassigned' AFTER `department_id`,
  ADD COLUMN `is_active` TINYINT(1) NOT NULL DEFAULT 1 AFTER `scope_type`,
  ADD COLUMN `starts_at` DATETIME NULL DEFAULT NULL AFTER `is_active`,
  ADD COLUMN `expires_at` DATETIME NULL DEFAULT NULL AFTER `starts_at`,
  ADD COLUMN `granted_by` INT(11) NULL DEFAULT NULL AFTER `expires_at`,
  ADD COLUMN `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP AFTER `granted_by`,
  ADD COLUMN `revoked_by` INT(11) NULL DEFAULT NULL AFTER `created_at`,
  ADD COLUMN `revoked_at` DATETIME NULL DEFAULT NULL AFTER `revoked_by`,
  ADD COLUMN `active_revoked_token` INT(11) NOT NULL DEFAULT 0 AFTER `revoked_at`,
  ADD PRIMARY KEY (`id`);

ALTER TABLE `user_roles`
  ADD COLUMN `scope_key` VARCHAR(64) AS (CONCAT(`scope_type`, ':', COALESCE(`facility_id`, 0), ':', COALESCE(`department_id`, 0), ':', `active_revoked_token`)) PERSISTENT AFTER `active_revoked_token`;

ALTER TABLE `user_roles`
  ADD UNIQUE KEY `uq_ur_active_assignment` (`user_id`, `role_id`, `scope_key`),
  ADD KEY `idx_ur_fac_active` (`facility_id`, `is_active`, `expires_at`),
  ADD KEY `idx_ur_dept_active` (`department_id`, `is_active`),
  ADD CONSTRAINT `fk_ur_facility` FOREIGN KEY (`facility_id`) REFERENCES `facilities` (`id`),
  ADD CONSTRAINT `fk_ur_department` FOREIGN KEY (`department_id`) REFERENCES `departments` (`id`),
  ADD CONSTRAINT `fk_ur_granted_by` FOREIGN KEY (`granted_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  ADD CONSTRAINT `fk_ur_revoked_by` FOREIGN KEY (`revoked_by`) REFERENCES `users` (`id`) ON DELETE SET NULL;

-- ============================================================================
-- 6. Seed Separation-of-Duties (SoD) role-pair rules in `sod_conflict_rules`
-- ============================================================================
INSERT INTO `sod_conflict_rules`
  (`rule_code`, `rule_type`, `left_role_id`, `right_role_id`, `scope_level`, `enforcement_mode`, `is_active`)
SELECT 'SOD_6D_AUDITOR_ACCOUNTANT', 'static_role_pair', l.id, r.id, 'global', 'block', 1
FROM `roles` l JOIN `roles` r ON LOWER(l.name)='auditor' AND LOWER(r.name)='accountant'
ON DUPLICATE KEY UPDATE `is_active` = 1;

INSERT INTO `sod_conflict_rules`
  (`rule_code`, `rule_type`, `left_role_id`, `right_role_id`, `scope_level`, `enforcement_mode`, `is_active`)
SELECT 'SOD_6D_AUDITOR_DOF', 'static_role_pair', l.id, r.id, 'global', 'block', 1
FROM `roles` l JOIN `roles` r ON LOWER(l.name)='auditor' AND LOWER(r.name)='director_of_finance'
ON DUPLICATE KEY UPDATE `is_active` = 1;

INSERT INTO `sod_conflict_rules`
  (`rule_code`, `rule_type`, `left_role_id`, `right_role_id`, `scope_level`, `enforcement_mode`, `is_active`)
SELECT 'SOD_6D_AUDITOR_CASHIER', 'static_role_pair', l.id, r.id, 'global', 'block', 1
FROM `roles` l JOIN `roles` r ON LOWER(l.name)='auditor' AND LOWER(r.name)='cashier'
ON DUPLICATE KEY UPDATE `is_active` = 1;

INSERT INTO `sod_conflict_rules`
  (`rule_code`, `rule_type`, `left_role_id`, `right_role_id`, `scope_level`, `enforcement_mode`, `is_active`)
SELECT 'SOD_6D_PROCUREMENT_MAIN_STORE', 'static_role_pair', l.id, r.id, 'global', 'block', 1
FROM `roles` l JOIN `roles` r ON LOWER(l.name)='procurement_officer' AND LOWER(r.name)='main_storekeeper'
ON DUPLICATE KEY UPDATE `is_active` = 1;

INSERT INTO `sod_conflict_rules`
  (`rule_code`, `rule_type`, `left_role_id`, `right_role_id`, `scope_level`, `enforcement_mode`, `is_active`)
SELECT 'SOD_6D_PROCUREMENT_DOF', 'static_role_pair', l.id, r.id, 'global', 'block', 1
FROM `roles` l JOIN `roles` r ON LOWER(l.name)='procurement_officer' AND LOWER(r.name)='director_of_finance'
ON DUPLICATE KEY UPDATE `is_active` = 1;

INSERT INTO `sod_conflict_rules`
  (`rule_code`, `rule_type`, `left_role_id`, `right_role_id`, `scope_level`, `enforcement_mode`, `is_active`)
SELECT 'SOD_6D_HR_PREP_APPROVE', 'static_role_pair', l.id, r.id, 'global', 'block', 1
FROM `roles` l JOIN `roles` r ON LOWER(l.name)='hr_officer' AND LOWER(r.name)='hr_manager'
ON DUPLICATE KEY UPDATE `is_active` = 1;

INSERT INTO `sod_conflict_rules`
  (`rule_code`, `rule_type`, `left_role_id`, `right_role_id`, `scope_level`, `enforcement_mode`, `is_active`)
SELECT CONCAT('SOD_6D_PORTAL_STAFF_', UPPER(r.name)), 'static_role_pair', l.id, r.id, 'global', 'block', 1
FROM `roles` l JOIN `roles` r ON LOWER(l.name)='patient' AND LOWER(r.name) IN ('admin', 'doctor', 'nurse', 'pharmacist', 'cashier', 'accountant')
ON DUPLICATE KEY UPDATE `is_active` = 1;
