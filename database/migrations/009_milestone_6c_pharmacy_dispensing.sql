-- MEDLINK Milestone 6C — Pharmacy Management & Medication Dispensing
-- Target: medlink_test ONLY (isolated staging/test database)
-- Non-destructive & idempotent: extends prescription workflow statuses, tracks cumulative dispensed quantity,
-- creates `prescription_dispensations` audit-grade transaction table, and adds least-privilege `pharmacy.*` RBAC.

-- 1. Extend prescriptions table for partial & full dispensing tracking
ALTER TABLE `prescriptions`
  MODIFY COLUMN `status` ENUM('prescribed', 'paid', 'partially_dispensed', 'dispensed', 'cancelled') DEFAULT 'prescribed';

ALTER TABLE `prescriptions`
  ADD COLUMN IF NOT EXISTS `dispensed_quantity` INT(11) NOT NULL DEFAULT 0 AFTER `quantity`;

-- 2. Create immutable/reversible dispensing transaction log table
CREATE TABLE IF NOT EXISTS `prescription_dispensations` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `prescription_id` INT(11) NOT NULL,
  `visit_id` INT(11) NOT NULL,
  `drug_id` INT(11) NOT NULL,
  `dispensed_by` INT(11) NOT NULL,
  `quantity_dispensed` INT(11) NOT NULL,
  `dispense_type` ENUM('partial', 'full') NOT NULL,
  `status` ENUM('recorded', 'reversed') NOT NULL DEFAULT 'recorded',
  `batch_number` VARCHAR(64) DEFAULT NULL,
  `notes` VARCHAR(255) DEFAULT NULL,
  `client_request_id` VARCHAR(64) DEFAULT NULL,
  `dispensed_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP(),
  `reversed_by` INT(11) DEFAULT NULL,
  `reversed_at` DATETIME DEFAULT NULL,
  `reversal_reason` VARCHAR(255) DEFAULT NULL,
  `facility_id` INT(11) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_disp_rx_req` (`prescription_id`, `client_request_id`),
  KEY `idx_pd_visit` (`visit_id`),
  KEY `idx_pd_drug` (`drug_id`),
  KEY `idx_pd_dispensed_by` (`dispensed_by`),
  KEY `idx_pd_status_date` (`status`, `dispensed_at`),
  CONSTRAINT `fk_pd_prescription` FOREIGN KEY (`prescription_id`) REFERENCES `prescriptions` (`id`),
  CONSTRAINT `fk_pd_visit` FOREIGN KEY (`visit_id`) REFERENCES `visits` (`id`),
  CONSTRAINT `fk_pd_drug` FOREIGN KEY (`drug_id`) REFERENCES `drugs` (`id`),
  CONSTRAINT `fk_pd_user` FOREIGN KEY (`dispensed_by`) REFERENCES `users` (`id`),
  CONSTRAINT `fk_pd_reversed_by` FOREIGN KEY (`reversed_by`) REFERENCES `users` (`id`),
  CONSTRAINT `fk_pd_facility` FOREIGN KEY (`facility_id`) REFERENCES `facilities` (`id`),
  CONSTRAINT `chk_pd_qty_pos` CHECK (`quantity_dispensed` > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Add granular Pharmacy permissions (no auto-grant to receptionist, nurse, doctor, or admin)
INSERT INTO `permissions`
  (`permission_code`, `permission_name`, `module_name`, `description`, `module_code`, `resource_code`, `action_code`, `default_scope`, `is_deprecated`)
VALUES
  ('pharmacy.view', 'View Pharmacy Queue & Dispensing', 'Pharmacy', 'View pharmacy prescription queue, medication stock, and dispensing history', 'pharmacy', 'prescription', 'view', 'facility', 0),
  ('pharmacy.dispense', 'Dispense Prescribed Medications', 'Pharmacy', 'Record full or partial medication dispensing and reverse erroneous dispensations', 'pharmacy', 'prescription', 'dispense', 'facility', 0)
ON DUPLICATE KEY UPDATE
  `permission_name` = VALUES(`permission_name`),
  `module_name` = VALUES(`module_name`),
  `description` = VALUES(`description`),
  `module_code` = VALUES(`module_code`),
  `resource_code` = VALUES(`resource_code`),
  `action_code` = VALUES(`action_code`),
  `default_scope` = VALUES(`default_scope`),
  `is_deprecated` = VALUES(`is_deprecated`);

-- 4. Least-privilege grants strictly for Pharmacist role only
INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id
FROM `roles` r
CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'pharmacist'
  AND p.permission_code IN (
    'patients.view',
    'visits.view',
    'pharmacy.view',
    'pharmacy.dispense'
  );
