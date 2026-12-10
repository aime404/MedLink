-- MEDLINK Migration 019: Patient Registration Insurance Capture
-- Target: medlink_test ONLY; never execute against production `medlink`.
-- Additive and repeatable: adds optional identifiers and a narrowly scoped permission.
-- Prerequisites: migrations 001-018 are applied and their schema_migrations checksums
-- are verified; patient_insurances, visit_insurance_snapshots, permissions, roles,
-- role_permissions, and schema_migrations exist.
--
-- Rollback implications (manual, only before relying applications are deployed):
-- 1) Remove only the `patients.insurance.manage` grants created for admin/receptionist,
--    then remove that permission if it has no other role grants.
-- 2) Dropping principal_member_number from either table permanently discards values
--    captured there, including values in historical visit snapshots. Back up and
--    explicitly preserve/export those values before any such destructive rollback.
-- 3) Do not drop either column after patient or visit insurance data has been captured
--    unless that data loss is explicitly accepted and the application is rolled back.
--
-- The ADD COLUMN IF NOT EXISTS syntax follows the existing MariaDB migrations. Before
-- applying to medlink_test, confirm the live column definitions and back up that database.

ALTER TABLE `patient_insurances`
  ADD COLUMN IF NOT EXISTS `principal_member_number` varchar(80) NULL AFTER `principal_name`;

ALTER TABLE `visit_insurance_snapshots`
  ADD COLUMN IF NOT EXISTS `principal_member_number` varchar(80) NULL AFTER `policy_number`;

INSERT INTO `permissions`
  (`permission_code`, `permission_name`, `module_name`, `description`, `module_code`, `resource_code`, `action_code`, `default_scope`, `is_deprecated`)
VALUES
  ('patients.insurance.manage', 'Manage Patient Insurance Registration', 'Patients', 'Capture and confirm patient insurance membership details during patient registration and updates; does not grant claims adjudication.', 'patients', 'insurance', 'manage', 'facility', 0)
ON DUPLICATE KEY UPDATE
  `permission_name` = VALUES(`permission_name`),
  `module_name` = VALUES(`module_name`),
  `description` = VALUES(`description`),
  `module_code` = VALUES(`module_code`),
  `resource_code` = VALUES(`resource_code`),
  `action_code` = VALUES(`action_code`),
  `default_scope` = VALUES(`default_scope`),
  `is_deprecated` = VALUES(`is_deprecated`);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id
FROM `roles` r
JOIN `permissions` p ON p.permission_code = 'patients.insurance.manage'
WHERE LOWER(r.name) IN ('admin', 'receptionist');

INSERT INTO `schema_migrations` (`version`, `name`, `checksum`)
VALUES (
  '019',
  'patient_registration_insurance_capture',
  SHA2('019_patient_registration_insurance_capture', 256)
)
ON DUPLICATE KEY UPDATE `checksum` = VALUES(`checksum`);
