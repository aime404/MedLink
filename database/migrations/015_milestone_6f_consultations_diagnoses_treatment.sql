-- MEDLINK Milestone 6F — Clinical Consultation, Diagnosis & Treatment Planning
-- Target: medlink_test ONLY (isolated staging/test database)
-- Additive & reversible migration. Preserves migrations 001–014 and all existing data.
--
-- Reversible rollback summary (if ever needed):
-- 1) ALTER TABLE service_orders DROP FOREIGN KEY fk_so_consultation, DROP COLUMN clinical_notes, DROP COLUMN consultation_id;
-- 2) ALTER TABLE prescriptions DROP FOREIGN KEY fk_rx_consultation, DROP COLUMN instructions, DROP COLUMN consultation_id;
-- 3) ALTER TABLE consultation_diagnoses DROP FOREIGN KEY fk_cd_added_by, DROP COLUMN created_at, DROP COLUMN added_by, DROP COLUMN notes, DROP COLUMN diagnosis_type;
-- 4) DROP TABLE IF EXISTS consultation_amendments;
-- 5) ALTER TABLE consultations DROP FOREIGN KEY fk_cons_finalized_by, DROP FOREIGN KEY fk_cons_updated_by, DROP FOREIGN KEY fk_cons_last_amended_by,
--    DROP INDEX idx_cons_visit_status, DROP COLUMN last_amended_at, DROP COLUMN last_amended_by, DROP COLUMN amendment_count,
--    DROP COLUMN updated_at, DROP COLUMN updated_by, DROP COLUMN finalized_at, DROP COLUMN finalized_by, DROP COLUMN status,
--    DROP COLUMN followup_instructions, DROP COLUMN assessment, DROP COLUMN clinical_findings, DROP COLUMN current_medications,
--    DROP COLUMN family_history, DROP COLUMN surgical_history, DROP COLUMN medical_history, DROP COLUMN history_of_present_illness;

-- ============================================================================
-- 1. Structured Clinical Documentation & Finalization State on `consultations`
-- ============================================================================
ALTER TABLE `consultations`
  ADD COLUMN IF NOT EXISTS `history_of_present_illness` TEXT NULL DEFAULT NULL AFTER `complaints`,
  ADD COLUMN IF NOT EXISTS `medical_history` TEXT NULL DEFAULT NULL AFTER `history_of_present_illness`,
  ADD COLUMN IF NOT EXISTS `surgical_history` TEXT NULL DEFAULT NULL AFTER `medical_history`,
  ADD COLUMN IF NOT EXISTS `family_history` TEXT NULL DEFAULT NULL AFTER `surgical_history`,
  ADD COLUMN IF NOT EXISTS `current_medications` TEXT NULL DEFAULT NULL AFTER `family_history`,
  ADD COLUMN IF NOT EXISTS `clinical_findings` TEXT NULL DEFAULT NULL AFTER `physical_exam`,
  ADD COLUMN IF NOT EXISTS `assessment` TEXT NULL DEFAULT NULL AFTER `clinical_notes`,
  ADD COLUMN IF NOT EXISTS `followup_instructions` TEXT NULL DEFAULT NULL AFTER `treatment_plan`,
  ADD COLUMN IF NOT EXISTS `status` ENUM('draft', 'finalized', 'amended') NOT NULL DEFAULT 'draft' AFTER `followup_instructions`,
  ADD COLUMN IF NOT EXISTS `finalized_by` INT(11) NULL DEFAULT NULL AFTER `status`,
  ADD COLUMN IF NOT EXISTS `finalized_at` DATETIME NULL DEFAULT NULL AFTER `finalized_by`,
  ADD COLUMN IF NOT EXISTS `updated_by` INT(11) NULL DEFAULT NULL AFTER `finalized_at`,
  ADD COLUMN IF NOT EXISTS `amendment_count` INT(11) NOT NULL DEFAULT 0 AFTER `updated_by`,
  ADD COLUMN IF NOT EXISTS `last_amended_by` INT(11) NULL DEFAULT NULL AFTER `amendment_count`,
  ADD COLUMN IF NOT EXISTS `last_amended_at` DATETIME NULL DEFAULT NULL AFTER `last_amended_by`,
  ADD COLUMN IF NOT EXISTS `updated_at` TIMESTAMP NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP AFTER `created_at`;

ALTER TABLE `consultations`
  ADD INDEX IF NOT EXISTS `idx_cons_visit_status` (`visit_id`, `status`);

SET @fk_cons_fin := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'consultations' AND CONSTRAINT_NAME = 'fk_cons_finalized_by'
);
SET @sql_stmt := IF(@fk_cons_fin = 0,
  'ALTER TABLE `consultations` ADD CONSTRAINT `fk_cons_finalized_by` FOREIGN KEY (`finalized_by`) REFERENCES `users` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

SET @fk_cons_upd := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'consultations' AND CONSTRAINT_NAME = 'fk_cons_updated_by'
);
SET @sql_stmt := IF(@fk_cons_upd = 0,
  'ALTER TABLE `consultations` ADD CONSTRAINT `fk_cons_updated_by` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

SET @fk_cons_amd := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'consultations' AND CONSTRAINT_NAME = 'fk_cons_last_amended_by'
);
SET @sql_stmt := IF(@fk_cons_amd = 0,
  'ALTER TABLE `consultations` ADD CONSTRAINT `fk_cons_last_amended_by` FOREIGN KEY (`last_amended_by`) REFERENCES `users` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

-- ============================================================================
-- 2. Immutable Amendment Trail (`consultation_amendments`)
-- ============================================================================
CREATE TABLE IF NOT EXISTS `consultation_amendments` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `consultation_id` INT(11) NOT NULL,
  `amended_by` INT(11) NOT NULL,
  `reason` VARCHAR(500) NOT NULL,
  `previous_snapshot` LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL CHECK (json_valid(`previous_snapshot`)),
  `amended_fields` LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL CHECK (json_valid(`amended_fields`)),
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_ca_cons` (`consultation_id`, `created_at`),
  KEY `fk_ca_user` (`amended_by`),
  CONSTRAINT `fk_ca_consultation` FOREIGN KEY (`consultation_id`) REFERENCES `consultations` (`id`),
  CONSTRAINT `fk_ca_user` FOREIGN KEY (`amended_by`) REFERENCES `users` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================================
-- 3. Diagnosis Classification, Notes & Timestamp on `consultation_diagnoses`
-- ============================================================================
ALTER TABLE `consultation_diagnoses`
  ADD COLUMN IF NOT EXISTS `diagnosis_type` ENUM('provisional', 'differential', 'final') NOT NULL DEFAULT 'provisional' AFTER `is_primary`,
  ADD COLUMN IF NOT EXISTS `notes` VARCHAR(500) NULL DEFAULT NULL AFTER `diagnosis_type`,
  ADD COLUMN IF NOT EXISTS `added_by` INT(11) NULL DEFAULT NULL AFTER `notes`,
  ADD COLUMN IF NOT EXISTS `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP AFTER `added_by`;

SET @fk_cd_added := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'consultation_diagnoses' AND CONSTRAINT_NAME = 'fk_cd_added_by'
);
SET @sql_stmt := IF(@fk_cd_added = 0,
  'ALTER TABLE `consultation_diagnoses` ADD CONSTRAINT `fk_cd_added_by` FOREIGN KEY (`added_by`) REFERENCES `users` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

-- ============================================================================
-- 4. Treatment Plan Instructions & Consultation Link on `prescriptions` & `service_orders`
-- ============================================================================
ALTER TABLE `prescriptions`
  ADD COLUMN IF NOT EXISTS `consultation_id` INT(11) NULL DEFAULT NULL AFTER `visit_id`,
  ADD COLUMN IF NOT EXISTS `instructions` VARCHAR(500) NULL DEFAULT NULL AFTER `duration_days`;

SET @fk_rx_cons := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'prescriptions' AND CONSTRAINT_NAME = 'fk_rx_consultation'
);
SET @sql_stmt := IF(@fk_rx_cons = 0,
  'ALTER TABLE `prescriptions` ADD CONSTRAINT `fk_rx_consultation` FOREIGN KEY (`consultation_id`) REFERENCES `consultations` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

ALTER TABLE `service_orders`
  ADD COLUMN IF NOT EXISTS `consultation_id` INT(11) NULL DEFAULT NULL AFTER `visit_id`,
  ADD COLUMN IF NOT EXISTS `clinical_notes` VARCHAR(500) NULL DEFAULT NULL AFTER `priority`;

SET @fk_so_cons := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'service_orders' AND CONSTRAINT_NAME = 'fk_so_consultation'
);
SET @sql_stmt := IF(@fk_so_cons = 0,
  'ALTER TABLE `service_orders` ADD CONSTRAINT `fk_so_consultation` FOREIGN KEY (`consultation_id`) REFERENCES `consultations` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;
