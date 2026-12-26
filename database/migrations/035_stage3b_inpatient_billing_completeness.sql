-- ============================================================================
-- Migration 035: Stage 3B — Inpatient Billing Completeness
-- Target: medlink_test ONLY (additive & idempotent on MariaDB 10.4.28)
-- ============================================================================

-- 1. Extend services.service_type to include 'consumable'
ALTER TABLE `services`
  MODIFY COLUMN `service_type` ENUM('consultation', 'lab', 'imaging', 'procedure', 'nursing', 'hospitalization', 'consumable', 'other') NULL DEFAULT 'other';

-- 2. Link beds explicitly to a configured hospitalization service (no guessed bed rates)
ALTER TABLE `beds`
  ADD COLUMN IF NOT EXISTS `hospitalization_service_id` INT(11) NULL DEFAULT NULL AFTER `daily_rate`;

ALTER TABLE `beds`
  ADD INDEX IF NOT EXISTS `idx_beds_hosp_service` (`hospitalization_service_id`);

SET @fk_beds_hsrv := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'beds' AND CONSTRAINT_NAME = 'fk_beds_hosp_service'
);
SET @sql_beds_hsrv := IF(@fk_beds_hsrv = 0,
  'ALTER TABLE `beds` ADD CONSTRAINT `fk_beds_hosp_service` FOREIGN KEY (`hospitalization_service_id`) REFERENCES `services` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT',
  'SELECT 1');
PREPARE s_bh FROM @sql_beds_hsrv; EXECUTE s_bh; DEALLOCATE PREPARE s_bh;

-- 3. Non-drug medical supplies & consumables catalog (separate from pharmacy `drugs`)
CREATE TABLE IF NOT EXISTS `consumable_items` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `store_id` INT(11) NULL DEFAULT NULL,
  `service_id` INT(11) NOT NULL,
  `item_code` VARCHAR(40) NOT NULL,
  `name` VARCHAR(150) NOT NULL,
  `unit_of_measure` VARCHAR(32) NOT NULL DEFAULT 'unit',
  `stock_qty` INT(11) NOT NULL DEFAULT 0,
  `reserved_qty` INT(11) NOT NULL DEFAULT 0,
  `reorder_level` INT(11) NOT NULL DEFAULT 5,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_ci_item_code` (`item_code`),
  KEY `idx_ci_service` (`service_id`),
  KEY `idx_ci_store` (`store_id`),
  CONSTRAINT `fk_ci_service` FOREIGN KEY (`service_id`) REFERENCES `services` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_ci_store` FOREIGN KEY (`store_id`) REFERENCES `stores` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `chk_ci_stock` CHECK (`stock_qty` >= 0 AND `reserved_qty` >= 0 AND `reserved_qty` <= `stock_qty`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `consumable_stock_movements` (
  `id` BIGINT(20) NOT NULL AUTO_INCREMENT,
  `consumable_item_id` INT(11) NOT NULL,
  `store_id` INT(11) NULL DEFAULT NULL,
  `movement_type` ENUM('restock', 'reserve', 'release', 'issue', 'return', 'adjustment') NOT NULL,
  `quantity_delta` INT(11) NOT NULL DEFAULT 0,
  `reserved_delta` INT(11) NOT NULL DEFAULT 0,
  `balance_after` INT(11) NOT NULL,
  `reserved_after` INT(11) NOT NULL,
  `reference_type` VARCHAR(40) NULL DEFAULT NULL,
  `reference_id` BIGINT(20) NULL DEFAULT NULL,
  `reason` VARCHAR(255) NULL DEFAULT NULL,
  `performed_by` INT(11) NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_csm_item` (`consumable_item_id`, `created_at`),
  KEY `idx_csm_ref` (`reference_type`, `reference_id`),
  CONSTRAINT `fk_csm_item` FOREIGN KEY (`consumable_item_id`) REFERENCES `consumable_items` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_csm_user` FOREIGN KEY (`performed_by`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Extend service_orders for admission linkage, consumable fulfillment & retry idempotency
ALTER TABLE `service_orders`
  ADD COLUMN IF NOT EXISTS `admission_id` INT(11) NULL DEFAULT NULL AFTER `visit_id`,
  ADD COLUMN IF NOT EXISTS `consumable_item_id` INT(11) NULL DEFAULT NULL AFTER `service_id`,
  ADD COLUMN IF NOT EXISTS `fulfilled_quantity` INT(11) NOT NULL DEFAULT 0 AFTER `quantity`,
  ADD COLUMN IF NOT EXISTS `client_request_id` VARCHAR(64) NULL DEFAULT NULL AFTER `clinical_notes`;

ALTER TABLE `service_orders`
  ADD INDEX IF NOT EXISTS `idx_so_admission` (`admission_id`),
  ADD UNIQUE INDEX IF NOT EXISTS `uq_so_client_request_id` (`client_request_id`);

SET @fk_so_adm := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'service_orders' AND CONSTRAINT_NAME = 'fk_so_admission'
);
SET @sql_so_adm := IF(@fk_so_adm = 0,
  'ALTER TABLE `service_orders` ADD CONSTRAINT `fk_so_admission` FOREIGN KEY (`admission_id`) REFERENCES `admissions` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT',
  'SELECT 1');
PREPARE s_sa FROM @sql_so_adm; EXECUTE s_sa; DEALLOCATE PREPARE s_sa;

SET @fk_so_con := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'service_orders' AND CONSTRAINT_NAME = 'fk_so_consumable'
);
SET @sql_so_con := IF(@fk_so_con = 0,
  'ALTER TABLE `service_orders` ADD CONSTRAINT `fk_so_consumable` FOREIGN KEY (`consumable_item_id`) REFERENCES `consumable_items` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT',
  'SELECT 1');
PREPARE s_sc FROM @sql_so_con; EXECUTE s_sc; DEALLOCATE PREPARE s_sc;

-- 5. Extend billing_events with optional admission_id for direct inpatient aggregation
ALTER TABLE `billing_events`
  ADD COLUMN IF NOT EXISTS `admission_id` INT(11) NULL DEFAULT NULL AFTER `visit_id`;

ALTER TABLE `billing_events`
  ADD INDEX IF NOT EXISTS `idx_be_admission` (`admission_id`);
