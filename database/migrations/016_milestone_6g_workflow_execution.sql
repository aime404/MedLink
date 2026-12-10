-- MEDLINK Milestone 6G — Pharmacy, Laboratory & Imaging Workflow Execution
-- Target: medlink_test ONLY (isolated staging/test database)
-- Additive & reversible migration. Preserves migrations 001–015 and all existing data.
--
-- Reversible rollback summary (if ever needed):
-- 1) DELETE rp FROM role_permissions rp
--    JOIN roles r ON r.id = rp.role_id
--    JOIN permissions p ON p.id = rp.permission_id
--    WHERE p.permission_code = 'lab.cancel' AND r.name IN ('lab', 'clinical_director');
-- 2) ALTER TABLE service_orders
--    DROP FOREIGN KEY fk_so_cancelled_by,
--    DROP COLUMN cancelled_at,
--    DROP COLUMN cancelled_by;
-- 3) ALTER TABLE prescriptions
--    DROP FOREIGN KEY fk_rx_cancelled_by,
--    DROP COLUMN cancelled_at,
--    DROP COLUMN cancelled_by,
--    DROP COLUMN status_reason;

-- ============================================================================
-- 1. Prescription Cancellation & Reason Accountability (`prescriptions`)
-- ============================================================================
ALTER TABLE `prescriptions`
  ADD COLUMN IF NOT EXISTS `status_reason` VARCHAR(255) NULL DEFAULT NULL AFTER `status`,
  ADD COLUMN IF NOT EXISTS `cancelled_by` INT(11) NULL DEFAULT NULL AFTER `dispensed_at`,
  ADD COLUMN IF NOT EXISTS `cancelled_at` DATETIME NULL DEFAULT NULL AFTER `cancelled_by`;

SET @fk_rx_can := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'prescriptions' AND CONSTRAINT_NAME = 'fk_rx_cancelled_by'
);
SET @sql_stmt := IF(@fk_rx_can = 0,
  'ALTER TABLE `prescriptions` ADD CONSTRAINT `fk_rx_cancelled_by` FOREIGN KEY (`cancelled_by`) REFERENCES `users` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

-- ============================================================================
-- 2. Diagnostic Order Cancellation Attribution (`service_orders`)
-- ============================================================================
ALTER TABLE `service_orders`
  ADD COLUMN IF NOT EXISTS `cancelled_by` INT(11) NULL DEFAULT NULL AFTER `result_at`,
  ADD COLUMN IF NOT EXISTS `cancelled_at` DATETIME NULL DEFAULT NULL AFTER `cancelled_by`;

SET @fk_so_can := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'service_orders' AND CONSTRAINT_NAME = 'fk_so_cancelled_by'
);
SET @sql_stmt := IF(@fk_so_can = 0,
  'ALTER TABLE `service_orders` ADD CONSTRAINT `fk_so_cancelled_by` FOREIGN KEY (`cancelled_by`) REFERENCES `users` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

-- ============================================================================
-- 3. Specialist Least-Privilege Lab Cancellation Grant (`lab.cancel`)
--    - Keeps lab.verify / lab.release restricted to clinical_director & admin
--    - Ensures admin retains full coverage across all active permissions
-- ============================================================================
INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id
FROM `roles` r
JOIN `permissions` p ON p.permission_code = 'lab.cancel'
WHERE r.name IN ('lab', 'clinical_director', 'admin');

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id
FROM `roles` r
CROSS JOIN `permissions` p
WHERE r.name = 'admin'
  AND COALESCE(p.is_deprecated, 0) = 0;
