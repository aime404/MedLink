-- MEDLINK Milestone 6C — Patient Management Additive Schema & Permissions
-- Target: medlink_test ONLY (isolated staging/test database)
-- Non-destructive & idempotent: adds `patient_emergency_contacts` (walk-in Next-of-Kin / Emergency Contacts,
-- distinct from portal `patient_guardians` which requires a portal user account) and `patients.*` permissions.
-- Preserves all existing tables, rows, and existing role_permissions assignments.

CREATE TABLE IF NOT EXISTS `patient_emergency_contacts` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `patient_id` int(11) NOT NULL,
  `full_name` varchar(150) NOT NULL,
  `relationship` varchar(60) NOT NULL,
  `phone` varchar(25) NOT NULL,
  `alt_phone` varchar(25) DEFAULT NULL,
  `address` varchar(150) DEFAULT NULL,
  `is_primary` tinyint(1) NOT NULL DEFAULT 0,
  `notes` varchar(255) DEFAULT NULL,
  `created_by` int(11) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT NULL ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_pec_patient_primary` (`patient_id`, `is_primary`, `id`),
  KEY `idx_pec_created_by` (`created_by`),
  CONSTRAINT `fk_pec_patient` FOREIGN KEY (`patient_id`) REFERENCES `patients` (`id`),
  CONSTRAINT `fk_pec_created_by` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO `permissions`
  (`permission_code`, `permission_name`, `module_name`, `description`, `module_code`, `resource_code`, `action_code`, `default_scope`, `is_deprecated`)
VALUES
  ('patients.view', 'View Patients', 'Patients', 'Search patients and view demographics, emergency contacts, and clinical history', 'patients', 'patient', 'view', 'facility', 0),
  ('patients.create', 'Register Patients', 'Patients', 'Register new patient master records and initial emergency contacts', 'patients', 'patient', 'create', 'facility', 0),
  ('patients.update', 'Update Patients', 'Patients', 'Update authorized patient demographics and manage emergency contacts', 'patients', 'patient', 'update', 'facility', 0)
ON DUPLICATE KEY UPDATE
  `permission_name` = VALUES(`permission_name`),
  `module_name` = VALUES(`module_name`),
  `description` = VALUES(`description`),
  `module_code` = VALUES(`module_code`),
  `resource_code` = VALUES(`resource_code`),
  `action_code` = VALUES(`action_code`),
  `default_scope` = VALUES(`default_scope`),
  `is_deprecated` = VALUES(`is_deprecated`);

-- Grant new Patients module permissions ONLY to existing 'admin' role (preserving all other roles unchanged)
INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id
FROM `roles` r
CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'admin'
  AND p.permission_code IN ('patients.view', 'patients.create', 'patients.update');
