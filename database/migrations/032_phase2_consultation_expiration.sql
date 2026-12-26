-- ============================================================================
-- Migration 032: Phase 2 — Automatic 24-Hour Consultation Expiration
-- Target: medlink_test
-- ============================================================================

-- 1. Extend consultations for fixed 24h expiration & controlled reopening
ALTER TABLE `consultations`
  MODIFY COLUMN `status` ENUM('draft', 'finalized', 'amended', 'expired') NOT NULL DEFAULT 'draft',
  ADD COLUMN IF NOT EXISTS `expires_at` DATETIME NULL DEFAULT NULL AFTER `status`,
  ADD COLUMN IF NOT EXISTS `expired_at` DATETIME NULL DEFAULT NULL AFTER `expires_at`,
  ADD COLUMN IF NOT EXISTS `expiration_reason` VARCHAR(255) NULL DEFAULT NULL AFTER `expired_at`,
  ADD COLUMN IF NOT EXISTS `reopened_by` INT(11) NULL DEFAULT NULL AFTER `expiration_reason`,
  ADD COLUMN IF NOT EXISTS `reopened_at` DATETIME NULL DEFAULT NULL AFTER `reopened_by`,
  ADD COLUMN IF NOT EXISTS `reopen_reason` VARCHAR(500) NULL DEFAULT NULL AFTER `reopened_at`,
  ADD COLUMN IF NOT EXISTS `reopen_count` INT(11) NOT NULL DEFAULT 0 AFTER `reopen_reason`;

ALTER TABLE `consultations`
  ADD INDEX IF NOT EXISTS `idx_con_status_expires` (`status`, `expires_at`);

SET @fk_con_reopened := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'consultations' AND CONSTRAINT_NAME = 'fk_con_reopened_by'
);
SET @sql_stmt := IF(@fk_con_reopened = 0,
  'ALTER TABLE `consultations` ADD CONSTRAINT `fk_con_reopened_by` FOREIGN KEY (`reopened_by`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

-- Safe backfill using original creation timestamp (NEVER updated_at)
UPDATE `consultations`
SET `expires_at` = DATE_ADD(`created_at`, INTERVAL 24 HOUR)
WHERE `status` = 'draft' AND `expires_at` IS NULL;

-- 2. Extend visit_queues with clinical follow-up flag (distinct from queue_status)
ALTER TABLE `visit_queues`
  ADD COLUMN IF NOT EXISTS `requires_clinical_followup` TINYINT(1) NOT NULL DEFAULT 0 AFTER `queue_status`,
  ADD COLUMN IF NOT EXISTS `clinical_followup_flagged_at` DATETIME NULL DEFAULT NULL AFTER `requires_clinical_followup`,
  ADD COLUMN IF NOT EXISTS `clinical_followup_reason` VARCHAR(255) NULL DEFAULT NULL AFTER `clinical_followup_flagged_at`;

ALTER TABLE `visit_queues`
  ADD INDEX IF NOT EXISTS `idx_vq_followup` (`requires_clinical_followup`, `queue_status`);

-- 3. Append-only Consultation Lifecycle Events (preserves all expire/reopen cycles)
CREATE TABLE IF NOT EXISTS `consultation_lifecycle_events` (
  `id` BIGINT(20) NOT NULL AUTO_INCREMENT,
  `consultation_id` INT(11) NOT NULL,
  `visit_id` INT(11) NOT NULL,
  `event_type` ENUM('expired', 'reopened') NOT NULL,
  `previous_status` VARCHAR(32) NOT NULL,
  `new_status` VARCHAR(32) NOT NULL,
  `actor_id` INT(11) NULL DEFAULT NULL,
  `reason` VARCHAR(500) NOT NULL,
  `deadline_at` DATETIME NULL DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_cle_consultation` (`consultation_id`, `created_at`),
  KEY `idx_cle_visit` (`visit_id`),
  CONSTRAINT `fk_cle_consultation` FOREIGN KEY (`consultation_id`) REFERENCES `consultations` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_cle_visit` FOREIGN KEY (`visit_id`) REFERENCES `visits` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_cle_actor` FOREIGN KEY (`actor_id`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Dedicated permission: consultations.reopen (granted ONLY to doctor and clinical_director)
INSERT IGNORE INTO `permissions`
  (`permission_code`, `permission_name`, `module_name`, `description`, `module_code`, `resource_code`, `action_code`, `default_scope`, `is_deprecated`)
VALUES
  ('consultations.reopen', 'Reopen Expired Consultations', 'Consultations', 'Reopen an expired draft consultation with mandatory clinical reason', 'clinical', 'consultation', 'reopen', 'department', 0);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id
FROM `roles` r
JOIN `permissions` p ON p.permission_code = 'consultations.reopen'
WHERE LOWER(r.name) IN ('doctor', 'clinical_director');
