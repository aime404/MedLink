-- MEDLINK Milestone 6E — Patient Registration, Appointments, Visit Intake & Nursing Triage
-- Target: medlink_test ONLY (isolated staging/test database)
-- Additive & reversible migration. Preserves existing migrations 001–013, existing patients/visits/appointments,
-- existing role assignments, and full Admin access (migration 012/013).
--
-- Reversible rollback summary (if ever needed):
-- 1) Remove 014 role_permissions grants on receptionist (appointments.view/create/update/cancel) and doctor (appointments.view).
-- 2) ALTER TABLE triage DROP FOREIGN KEY fk_triage_ref_dept, DROP COLUMN referred_department_id,
--    DROP COLUMN urgency_category, DROP COLUMN presenting_symptoms, DROP COLUMN pain_score;
-- 3) ALTER TABLE visit_queues DROP FOREIGN KEY fk_vq_assigned_by, DROP COLUMN received_by_doctor_at,
--    DROP COLUMN assigned_at, DROP COLUMN assigned_by, DROP COLUMN handoff_notes;
-- 4) ALTER TABLE visits DROP FOREIGN KEY fk_visits_service, DROP COLUMN payer_type, DROP COLUMN service_id;
-- 5) ALTER TABLE appointments DROP FOREIGN KEY fk_appt_patient, DROP FOREIGN KEY fk_appt_dept,
--    DROP FOREIGN KEY fk_appt_doctor, DROP FOREIGN KEY fk_appt_service, DROP FOREIGN KEY fk_appt_created_by, DROP FOREIGN KEY fk_appt_updated_by,
--    DROP INDEX uq_appt_no, DROP INDEX idx_appt_patient, DROP INDEX idx_appt_doc_slot,
--    DROP COLUMN updated_at, DROP COLUMN updated_by, DROP COLUMN created_by, DROP COLUMN cancellation_reason,
--    DROP COLUMN notes, DROP COLUMN reason, DROP COLUMN service_id, DROP COLUMN appointment_time, DROP COLUMN appointment_no;

-- ============================================================================
-- 1. Enhance `appointments` for booking reference, time slot, service & audit metadata
-- ============================================================================
ALTER TABLE `appointments`
  ADD COLUMN IF NOT EXISTS `appointment_no` VARCHAR(24) NULL DEFAULT NULL AFTER `id`,
  ADD COLUMN IF NOT EXISTS `appointment_time` TIME NULL DEFAULT NULL AFTER `appointment_date`,
  ADD COLUMN IF NOT EXISTS `service_id` INT(11) NULL DEFAULT NULL AFTER `doctor_id`,
  ADD COLUMN IF NOT EXISTS `reason` VARCHAR(255) NULL DEFAULT NULL AFTER `status`,
  ADD COLUMN IF NOT EXISTS `notes` TEXT NULL DEFAULT NULL AFTER `reason`,
  ADD COLUMN IF NOT EXISTS `cancellation_reason` VARCHAR(255) NULL DEFAULT NULL AFTER `notes`,
  ADD COLUMN IF NOT EXISTS `created_by` INT(11) NULL DEFAULT NULL AFTER `facility_id`,
  ADD COLUMN IF NOT EXISTS `updated_by` INT(11) NULL DEFAULT NULL AFTER `created_by`,
  ADD COLUMN IF NOT EXISTS `updated_at` TIMESTAMP NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP AFTER `created_at`;

UPDATE `appointments`
SET `appointment_no` = CONCAT('APT-BASE-', LPAD(`id`, 4, '0'))
WHERE `appointment_no` IS NULL;

ALTER TABLE `appointments`
  ADD UNIQUE INDEX IF NOT EXISTS `uq_appt_no` (`appointment_no`),
  ADD INDEX IF NOT EXISTS `idx_appt_patient` (`patient_id`, `appointment_date`),
  ADD INDEX IF NOT EXISTS `idx_appt_doc_slot` (`doctor_id`, `appointment_date`, `appointment_time`, `status`);

SET @fk_appt_patient := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'appointments' AND CONSTRAINT_NAME = 'fk_appt_patient'
);
SET @sql_stmt := IF(@fk_appt_patient = 0,
  'ALTER TABLE `appointments` ADD CONSTRAINT `fk_appt_patient` FOREIGN KEY (`patient_id`) REFERENCES `patients` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

SET @fk_appt_dept := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'appointments' AND CONSTRAINT_NAME = 'fk_appt_dept'
);
SET @sql_stmt := IF(@fk_appt_dept = 0,
  'ALTER TABLE `appointments` ADD CONSTRAINT `fk_appt_dept` FOREIGN KEY (`department_id`) REFERENCES `departments` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

SET @fk_appt_doctor := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'appointments' AND CONSTRAINT_NAME = 'fk_appt_doctor'
);
SET @sql_stmt := IF(@fk_appt_doctor = 0,
  'ALTER TABLE `appointments` ADD CONSTRAINT `fk_appt_doctor` FOREIGN KEY (`doctor_id`) REFERENCES `users` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

SET @fk_appt_service := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'appointments' AND CONSTRAINT_NAME = 'fk_appt_service'
);
SET @sql_stmt := IF(@fk_appt_service = 0,
  'ALTER TABLE `appointments` ADD CONSTRAINT `fk_appt_service` FOREIGN KEY (`service_id`) REFERENCES `services` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

SET @fk_appt_created := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'appointments' AND CONSTRAINT_NAME = 'fk_appt_created_by'
);
SET @sql_stmt := IF(@fk_appt_created = 0,
  'ALTER TABLE `appointments` ADD CONSTRAINT `fk_appt_created_by` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

SET @fk_appt_updated := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'appointments' AND CONSTRAINT_NAME = 'fk_appt_updated_by'
);
SET @sql_stmt := IF(@fk_appt_updated = 0,
  'ALTER TABLE `appointments` ADD CONSTRAINT `fk_appt_updated_by` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

-- ============================================================================
-- 2. Enhance `visits` and `visit_queues` for service, payer category & handoff traceability
-- ============================================================================
ALTER TABLE `visits`
  ADD COLUMN IF NOT EXISTS `service_id` INT(11) NULL DEFAULT NULL AFTER `patient_insurance_id`,
  ADD COLUMN IF NOT EXISTS `payer_type` ENUM('self_pay','insurance','shared_payment','institutional_sponsor','approved_credit') NOT NULL DEFAULT 'self_pay' AFTER `service_id`;

SET @fk_visits_service := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'visits' AND CONSTRAINT_NAME = 'fk_visits_service'
);
SET @sql_stmt := IF(@fk_visits_service = 0,
  'ALTER TABLE `visits` ADD CONSTRAINT `fk_visits_service` FOREIGN KEY (`service_id`) REFERENCES `services` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

ALTER TABLE `visit_queues`
  ADD COLUMN IF NOT EXISTS `handoff_notes` VARCHAR(255) NULL DEFAULT NULL AFTER `assigned_doctor_id`,
  ADD COLUMN IF NOT EXISTS `assigned_by` INT(11) NULL DEFAULT NULL AFTER `handoff_notes`,
  ADD COLUMN IF NOT EXISTS `assigned_at` DATETIME NULL DEFAULT NULL AFTER `assigned_by`,
  ADD COLUMN IF NOT EXISTS `received_by_doctor_at` DATETIME NULL DEFAULT NULL AFTER `triaged_at`;

SET @fk_vq_assigned_by := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'visit_queues' AND CONSTRAINT_NAME = 'fk_vq_assigned_by'
);
SET @sql_stmt := IF(@fk_vq_assigned_by = 0,
  'ALTER TABLE `visit_queues` ADD CONSTRAINT `fk_vq_assigned_by` FOREIGN KEY (`assigned_by`) REFERENCES `users` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

-- ============================================================================
-- 3. Enhance `triage` with Guidebook pain score, symptoms, urgency categories & dept handoff
-- ============================================================================
ALTER TABLE `triage`
  ADD COLUMN IF NOT EXISTS `pain_score` TINYINT(3) UNSIGNED NULL DEFAULT NULL AFTER `height_cm`,
  ADD COLUMN IF NOT EXISTS `presenting_symptoms` TEXT NULL DEFAULT NULL AFTER `pain_score`,
  ADD COLUMN IF NOT EXISTS `urgency_category` ENUM('emergency','urgent','routine') NOT NULL DEFAULT 'routine' AFTER `urgent`,
  ADD COLUMN IF NOT EXISTS `referred_department_id` INT(11) NULL DEFAULT NULL AFTER `sent_to_doctor_id`;

UPDATE `triage`
SET `urgency_category` = 'urgent'
WHERE `urgent` = 1 AND `urgency_category` = 'routine';

SET @chk_triage_pain := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'triage' AND CONSTRAINT_NAME = 'chk_triage_pain_score'
);
SET @sql_stmt := IF(@chk_triage_pain = 0,
  'ALTER TABLE `triage` ADD CONSTRAINT `chk_triage_pain_score` CHECK (`pain_score` IS NULL OR (`pain_score` >= 0 AND `pain_score` <= 10))',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

SET @fk_triage_ref_dept := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'triage' AND CONSTRAINT_NAME = 'fk_triage_ref_dept'
);
SET @sql_stmt := IF(@fk_triage_ref_dept = 0,
  'ALTER TABLE `triage` ADD CONSTRAINT `fk_triage_ref_dept` FOREIGN KEY (`referred_department_id`) REFERENCES `departments` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

-- ============================================================================
-- 4. Least-privilege RBAC grants for Appointments (Receptionist & Doctor)
--    Admin already holds all 78 permissions from migrations 012/013.
--    Nurse, Lab, Imaging, Pharmacist, Cashier, Patient & Guardian remain unchanged.
-- ============================================================================
INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id
FROM `roles` r
CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'receptionist'
  AND p.permission_code IN (
    'appointments.view',
    'appointments.create',
    'appointments.update',
    'appointments.cancel'
  );

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id
FROM `roles` r
CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'doctor'
  AND p.permission_code IN ('appointments.view');
