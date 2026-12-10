-- MEDLINK Milestone 6C — Laboratory & Imaging Management
-- Target: medlink_test ONLY (isolated staging/test database)
-- Non-destructive & idempotent: extends `service_orders` with `priority` and `workflow_stage`,
-- adds `lab_specimens` and `diagnostic_reports`, and applies least-privilege `lab.*` & `imaging.*` RBAC.

-- 1. Extend service_orders cleanly without altering existing status ENUM values
ALTER TABLE `service_orders`
  ADD COLUMN IF NOT EXISTS `priority` ENUM('routine', 'urgent', 'stat') NOT NULL DEFAULT 'routine' AFTER `status`,
  ADD COLUMN IF NOT EXISTS `workflow_stage` ENUM(
    'pending',
    'specimen_collected',
    'specimen_rejected',
    'scheduled',
    'in_progress',
    'draft_result',
    'verified',
    'released',
    'cancelled',
    'not_performed'
  ) NOT NULL DEFAULT 'pending' AFTER `priority`;

-- 2. Create laboratory specimen tracking table
CREATE TABLE IF NOT EXISTS `lab_specimens` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `service_order_id` INT(11) NOT NULL,
  `accession_no` VARCHAR(40) NOT NULL,
  `specimen_type` VARCHAR(80) NOT NULL,
  `collection_status` ENUM('collected', 'rejected') NOT NULL DEFAULT 'collected',
  `collected_by` INT(11) NOT NULL,
  `collected_at` DATETIME NOT NULL,
  `container_code` VARCHAR(64) DEFAULT NULL,
  `rejection_reason` VARCHAR(255) DEFAULT NULL,
  `rejected_by` INT(11) DEFAULT NULL,
  `rejected_at` DATETIME DEFAULT NULL,
  `notes` VARCHAR(255) DEFAULT NULL,
  `facility_id` INT(11) DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_specimen_accession` (`accession_no`),
  KEY `idx_ls_order` (`service_order_id`),
  KEY `idx_ls_status` (`collection_status`, `collected_at`),
  CONSTRAINT `fk_ls_order` FOREIGN KEY (`service_order_id`) REFERENCES `service_orders` (`id`),
  CONSTRAINT `fk_ls_collected_by` FOREIGN KEY (`collected_by`) REFERENCES `users` (`id`),
  CONSTRAINT `fk_ls_rejected_by` FOREIGN KEY (`rejected_by`) REFERENCES `users` (`id`),
  CONSTRAINT `fk_ls_facility` FOREIGN KEY (`facility_id`) REFERENCES `facilities` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Create structured diagnostic reports table (covers Lab results & Imaging findings through draft -> verified -> released)
CREATE TABLE IF NOT EXISTS `diagnostic_reports` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `service_order_id` INT(11) NOT NULL,
  `modality` ENUM('lab', 'imaging') NOT NULL,
  `specimen_id` INT(11) DEFAULT NULL,
  `result_status` ENUM('draft', 'verified', 'released') NOT NULL DEFAULT 'draft',
  `numeric_value` DECIMAL(14,4) DEFAULT NULL,
  `unit` VARCHAR(40) DEFAULT NULL,
  `reference_range` VARCHAR(100) DEFAULT NULL,
  `abnormal_flag` ENUM('normal', 'low', 'high', 'critical', 'abnormal') NOT NULL DEFAULT 'normal',
  `result_text` TEXT NOT NULL,
  `impression` TEXT DEFAULT NULL,
  `scheduled_for` DATETIME DEFAULT NULL,
  `result_notes` TEXT DEFAULT NULL,
  `entered_by` INT(11) NOT NULL,
  `entered_at` DATETIME NOT NULL,
  `verified_by` INT(11) DEFAULT NULL,
  `verified_at` DATETIME DEFAULT NULL,
  `verification_notes` VARCHAR(255) DEFAULT NULL,
  `released_by` INT(11) DEFAULT NULL,
  `released_at` DATETIME DEFAULT NULL,
  `facility_id` INT(11) DEFAULT NULL,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP() ON UPDATE CURRENT_TIMESTAMP(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_dr_order` (`service_order_id`),
  KEY `idx_dr_status` (`modality`, `result_status`),
  CONSTRAINT `fk_dr_order` FOREIGN KEY (`service_order_id`) REFERENCES `service_orders` (`id`),
  CONSTRAINT `fk_dr_specimen` FOREIGN KEY (`specimen_id`) REFERENCES `lab_specimens` (`id`),
  CONSTRAINT `fk_dr_entered_by` FOREIGN KEY (`entered_by`) REFERENCES `users` (`id`),
  CONSTRAINT `fk_dr_verified_by` FOREIGN KEY (`verified_by`) REFERENCES `users` (`id`),
  CONSTRAINT `fk_dr_released_by` FOREIGN KEY (`released_by`) REFERENCES `users` (`id`),
  CONSTRAINT `fk_dr_facility` FOREIGN KEY (`facility_id`) REFERENCES `facilities` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Add granular Laboratory and Imaging permissions
INSERT INTO `permissions`
  (`permission_code`, `permission_name`, `module_name`, `description`, `module_code`, `resource_code`, `action_code`, `default_scope`, `is_deprecated`)
VALUES
  ('lab.view', 'View Laboratory Queue & Results', 'Laboratory', 'View pending lab orders, specimens, and diagnostic reports', 'laboratory', 'lab_order', 'view', 'facility', 0),
  ('lab.specimen', 'Manage Laboratory Specimens', 'Laboratory', 'Register, collect, and reject laboratory specimens', 'laboratory', 'specimen', 'manage', 'facility', 0),
  ('lab.result', 'Enter Laboratory Results', 'Laboratory', 'Enter and edit draft laboratory results prior to verification', 'laboratory', 'lab_result', 'create', 'facility', 0),
  ('lab.verify', 'Verify Laboratory Results', 'Laboratory', 'Verify completed draft laboratory results prior to clinical release', 'laboratory', 'lab_result', 'verify', 'facility', 0),
  ('lab.release', 'Release Laboratory Results', 'Laboratory', 'Release verified laboratory results to doctors and patient history', 'laboratory', 'lab_result', 'release', 'facility', 0),
  ('imaging.view', 'View Imaging Queue & Reports', 'Imaging', 'View pending imaging orders and diagnostic imaging reports', 'imaging', 'imaging_order', 'view', 'facility', 0),
  ('imaging.report', 'Manage Imaging Schedule & Draft Reports', 'Imaging', 'Schedule imaging exams and enter draft radiology findings', 'imaging', 'imaging_report', 'create', 'facility', 0),
  ('imaging.verify', 'Verify & Release Imaging Reports', 'Imaging', 'Verify and release diagnostic imaging reports to clinical teams', 'imaging', 'imaging_report', 'verify', 'facility', 0)
ON DUPLICATE KEY UPDATE
  `permission_name` = VALUES(`permission_name`),
  `module_name` = VALUES(`module_name`),
  `description` = VALUES(`description`),
  `module_code` = VALUES(`module_code`),
  `resource_code` = VALUES(`resource_code`),
  `action_code` = VALUES(`action_code`),
  `default_scope` = VALUES(`default_scope`),
  `is_deprecated` = VALUES(`is_deprecated`);

-- 5. Least-privilege role grants
-- 5a. Lab Technician (`lab`): view lab queue, collect/reject specimens, enter draft results (no verify/release)
INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id
FROM `roles` r
CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'lab'
  AND p.permission_code IN ('patients.view', 'visits.view', 'lab.view', 'lab.specimen', 'lab.result');

-- 5b. Imaging / Radiology Staff (`imaging`): view imaging queue, schedule & draft reports, verify/release imaging
INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id
FROM `roles` r
CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'imaging'
  AND p.permission_code IN ('patients.view', 'visits.view', 'imaging.view', 'imaging.report', 'imaging.verify');

-- 5c. Clinical Director (`clinical_director`): clinical oversight + Lab result verification & release + Imaging verification
INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id
FROM `roles` r
CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'clinical_director'
  AND p.permission_code IN (
    'patients.view',
    'visits.view',
    'triage.view',
    'consultations.view',
    'lab.view',
    'lab.verify',
    'lab.release',
    'imaging.view',
    'imaging.verify'
  );

-- 5d. Admin (`admin`): read-only oversight (`lab.view`, `imaging.view`) without result-entry, verify, or release mutation rights
INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id
FROM `roles` r
CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'admin'
  AND p.permission_code IN ('lab.view', 'imaging.view');
