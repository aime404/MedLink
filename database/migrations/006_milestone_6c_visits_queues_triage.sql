-- MEDLINK Milestone 6C — Phase B: Visits, Queues & Nursing Triage Additive Schema & Permissions
-- Target: medlink_test ONLY (isolated staging/test database)
-- Non-destructive & idempotent: adds `visit_queues` (links visits 1-to-1 with optional appointments,
-- responsible department, and safe queue progression without modifying canonical `visits` or `triage` columns)
-- plus granular `visits.*` and `triage.*` permissions. Preserves all existing non-admin assignments.

CREATE TABLE IF NOT EXISTS `visit_queues` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `visit_id` int(11) NOT NULL,
  `patient_id` int(11) NOT NULL,
  `appointment_id` int(11) DEFAULT NULL,
  `department_id` int(11) DEFAULT NULL,
  `assigned_doctor_id` int(11) DEFAULT NULL,
  `visit_source` enum('walk_in','appointment') NOT NULL DEFAULT 'walk_in',
  `queue_number` varchar(24) NOT NULL,
  `queue_status` enum('waiting_reception','checked_in','waiting_triage','in_triage','awaiting_doctor','in_consultation','completed','cancelled') NOT NULL DEFAULT 'checked_in',
  `checked_in_at` datetime DEFAULT NULL,
  `triage_started_at` datetime DEFAULT NULL,
  `triaged_at` datetime DEFAULT NULL,
  `updated_by` int(11) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT NULL ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_vq_visit` (`visit_id`),
  UNIQUE KEY `uq_vq_appointment` (`appointment_id`),
  KEY `idx_vq_dept_status` (`department_id`, `queue_status`, `created_at`),
  KEY `idx_vq_patient` (`patient_id`, `queue_status`),
  KEY `idx_vq_doctor` (`assigned_doctor_id`),
  KEY `idx_vq_updated_by` (`updated_by`),
  CONSTRAINT `fk_vq_visit` FOREIGN KEY (`visit_id`) REFERENCES `visits` (`id`),
  CONSTRAINT `fk_vq_patient` FOREIGN KEY (`patient_id`) REFERENCES `patients` (`id`),
  CONSTRAINT `fk_vq_appointment` FOREIGN KEY (`appointment_id`) REFERENCES `appointments` (`id`),
  CONSTRAINT `fk_vq_department` FOREIGN KEY (`department_id`) REFERENCES `departments` (`id`),
  CONSTRAINT `fk_vq_doctor` FOREIGN KEY (`assigned_doctor_id`) REFERENCES `users` (`id`),
  CONSTRAINT `fk_vq_updated_by` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO `permissions`
  (`permission_code`, `permission_name`, `module_name`, `description`, `module_code`, `resource_code`, `action_code`, `default_scope`, `is_deprecated`)
VALUES
  ('visits.view', 'View Visits & Queues', 'Visits', 'View registered visits, reception queues, and visit details', 'visits', 'visit', 'view', 'facility', 0),
  ('visits.create', 'Open Patient Visits', 'Visits', 'Register walk-in and appointment-based patient visits', 'visits', 'visit', 'create', 'facility', 0),
  ('visits.manage_queue', 'Manage Reception Queue', 'Visits', 'Check in arrivals, assign departments, and update visit/queue status', 'visits', 'queue', 'manage', 'facility', 0),
  ('triage.view', 'View Nursing Triage', 'Triage', 'Inspect vital signs and historical nursing triage entries', 'triage', 'triage', 'view', 'facility', 0),
  ('triage.record', 'Record Nursing Triage', 'Triage', 'Capture vital signs, observations, urgent flag, and clinician routing', 'triage', 'triage', 'record', 'facility', 0)
ON DUPLICATE KEY UPDATE
  `permission_name` = VALUES(`permission_name`),
  `module_name` = VALUES(`module_name`),
  `description` = VALUES(`description`),
  `module_code` = VALUES(`module_code`),
  `resource_code` = VALUES(`resource_code`),
  `action_code` = VALUES(`action_code`),
  `default_scope` = VALUES(`default_scope`),
  `is_deprecated` = VALUES(`is_deprecated`);

-- Grant Phase B permissions ONLY to existing 'admin' role (preserving all non-admin role assignments intact)
INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id
FROM `roles` r
CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'admin'
  AND p.permission_code IN ('visits.view', 'visits.create', 'visits.manage_queue', 'triage.view', 'triage.record');
