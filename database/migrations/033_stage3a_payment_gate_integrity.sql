-- ============================================================================
-- Migration 033: Stage 3A — Payment Gate Integrity & Arrangement Credit Ledger
-- Target: medlink_test ONLY (additive & idempotent on MariaDB 10.4.28)
-- ============================================================================

-- 1. Extend hospital_payment_arrangements with admission linkage, utilization tracking,
--    explicit service-category scope, and discharge-only scope isolation
ALTER TABLE `hospital_payment_arrangements`
  ADD COLUMN IF NOT EXISTS `admission_id` INT(11) NULL DEFAULT NULL AFTER `visit_id`,
  ADD COLUMN IF NOT EXISTS `utilized_amount` DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER `max_arrangement_amount`,
  ADD COLUMN IF NOT EXISTS `allow_all_services` TINYINT(1) NOT NULL DEFAULT 0 AFTER `conditions_notes`,
  ADD COLUMN IF NOT EXISTS `allowed_service_categories` VARCHAR(255) NULL DEFAULT NULL AFTER `allow_all_services`,
  ADD COLUMN IF NOT EXISTS `is_discharge_scope` TINYINT(1) NOT NULL DEFAULT 0 AFTER `allowed_service_categories`;

ALTER TABLE `hospital_payment_arrangements`
  ADD INDEX IF NOT EXISTS `idx_hpa_admission` (`admission_id`);

SET @fk_hpa_adm := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE()
    AND TABLE_NAME = 'hospital_payment_arrangements'
    AND CONSTRAINT_NAME = 'fk_hpa_admission'
);
SET @sql_hpa_adm := IF(@fk_hpa_adm = 0,
  'ALTER TABLE `hospital_payment_arrangements` ADD CONSTRAINT `fk_hpa_admission` FOREIGN KEY (`admission_id`) REFERENCES `admissions` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT',
  'SELECT 1');
PREPARE s_hpa FROM @sql_hpa_adm; EXECUTE s_hpa; DEALLOCATE PREPARE s_hpa;

-- 2. Auditable, idempotent per-service credit reservation & settlement ledger
CREATE TABLE IF NOT EXISTS `payment_arrangement_usages` (
  `id` BIGINT(20) NOT NULL AUTO_INCREMENT,
  `arrangement_id` INT(11) NOT NULL,
  `patient_id` INT(11) NOT NULL,
  `visit_id` INT(11) NOT NULL,
  `admission_id` INT(11) NULL DEFAULT NULL,
  `source_type` ENUM('service_order', 'prescription', 'consultation', 'admission', 'bed_transfer', 'discharge') NOT NULL,
  `source_id` BIGINT(20) NOT NULL,
  `service_category` VARCHAR(50) NULL DEFAULT NULL,
  `reserved_amount` DECIMAL(12,2) NOT NULL,
  `settled_amount` DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `status` ENUM('reserved', 'partially_settled', 'settled', 'released', 'reversed') NOT NULL DEFAULT 'reserved',
  `notes` VARCHAR(255) NULL DEFAULT NULL,
  `created_by` INT(11) NULL DEFAULT NULL,
  `released_by` INT(11) NULL DEFAULT NULL,
  `released_at` DATETIME NULL DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_pau_source` (`arrangement_id`, `source_type`, `source_id`),
  KEY `idx_pau_visit_status` (`visit_id`, `status`),
  KEY `idx_pau_patient` (`patient_id`),
  CONSTRAINT `fk_pau_arrangement` FOREIGN KEY (`arrangement_id`) REFERENCES `hospital_payment_arrangements` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_pau_patient` FOREIGN KEY (`patient_id`) REFERENCES `patients` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_pau_visit` FOREIGN KEY (`visit_id`) REFERENCES `visits` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_pau_admission` FOREIGN KEY (`admission_id`) REFERENCES `admissions` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
