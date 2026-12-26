-- ============================================================================
-- Migration 031: Phase 1 — Universal Payment Authorization & Financial Controls
-- Target: medlink_test (run preflight SQL & backup before applying)
-- ============================================================================

-- 1. Extend payments for finance approval, GL idempotency, and rejected-cash resolution
ALTER TABLE `payments`
  ADD COLUMN IF NOT EXISTS `approval_status` ENUM('pending_approval', 'approved', 'rejected', 'legacy_unverified') NOT NULL DEFAULT 'pending_approval' AFTER `status`,
  ADD COLUMN IF NOT EXISTS `approved_by` INT(11) NULL DEFAULT NULL AFTER `approval_status`,
  ADD COLUMN IF NOT EXISTS `approved_at` DATETIME NULL DEFAULT NULL AFTER `approved_by`,
  ADD COLUMN IF NOT EXISTS `rejected_by` INT(11) NULL DEFAULT NULL AFTER `approved_at`,
  ADD COLUMN IF NOT EXISTS `rejected_at` DATETIME NULL DEFAULT NULL AFTER `rejected_by`,
  ADD COLUMN IF NOT EXISTS `rejection_reason` VARCHAR(255) NULL DEFAULT NULL AFTER `rejected_at`,
  ADD COLUMN IF NOT EXISTS `gl_journal_entry_id` BIGINT(20) NULL DEFAULT NULL AFTER `rejection_reason`,
  ADD COLUMN IF NOT EXISTS `cash_resolution_status` ENUM('not_applicable', 'held_in_drawer', 'returned_to_patient', 'under_investigation', 'resolved') NOT NULL DEFAULT 'not_applicable' AFTER `gl_journal_entry_id`,
  ADD COLUMN IF NOT EXISTS `cash_resolved_by` INT(11) NULL DEFAULT NULL AFTER `cash_resolution_status`,
  ADD COLUMN IF NOT EXISTS `cash_resolved_at` DATETIME NULL DEFAULT NULL AFTER `cash_resolved_by`,
  ADD COLUMN IF NOT EXISTS `cash_resolution_notes` VARCHAR(255) NULL DEFAULT NULL AFTER `cash_resolved_at`,
  ADD COLUMN IF NOT EXISTS `service_reference_type` VARCHAR(40) NULL DEFAULT NULL AFTER `cash_resolution_notes`,
  ADD COLUMN IF NOT EXISTS `service_reference_id` BIGINT(20) NULL DEFAULT NULL AFTER `service_reference_type`;

ALTER TABLE `payments`
  ADD INDEX IF NOT EXISTS `idx_pay_approval_status` (`approval_status`, `status`, `paid_at`),
  ADD INDEX IF NOT EXISTS `idx_pay_cash_res` (`cash_resolution_status`, `received_by`);

SET @fk_pay_app := (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'payments' AND CONSTRAINT_NAME = 'fk_pay_approved_by');
SET @sql_stmt := IF(@fk_pay_app = 0, 'ALTER TABLE `payments` ADD CONSTRAINT `fk_pay_approved_by` FOREIGN KEY (`approved_by`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT', 'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

SET @fk_pay_rej := (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'payments' AND CONSTRAINT_NAME = 'fk_pay_rejected_by');
SET @sql_stmt := IF(@fk_pay_rej = 0, 'ALTER TABLE `payments` ADD CONSTRAINT `fk_pay_rejected_by` FOREIGN KEY (`rejected_by`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT', 'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

SET @fk_pay_je := (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'payments' AND CONSTRAINT_NAME = 'fk_pay_gl_je');
SET @sql_stmt := IF(@fk_pay_je = 0, 'ALTER TABLE `payments` ADD CONSTRAINT `fk_pay_gl_je` FOREIGN KEY (`gl_journal_entry_id`) REFERENCES `journal_entries` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT', 'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

SET @fk_pay_cr := (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'payments' AND CONSTRAINT_NAME = 'fk_pay_cash_resolved_by');
SET @sql_stmt := IF(@fk_pay_cr = 0, 'ALTER TABLE `payments` ADD CONSTRAINT `fk_pay_cash_resolved_by` FOREIGN KEY (`cash_resolved_by`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT', 'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

-- 2. Extend invoice_item_payment_allocations ENUM and uniqueness
ALTER TABLE `invoice_item_payment_allocations`
  MODIFY COLUMN `status` ENUM('pending_approval', 'active', 'rejected', 'reversed', 'refunded') NOT NULL DEFAULT 'pending_approval',
  ADD COLUMN IF NOT EXISTS `rejected_by` INT(11) NULL DEFAULT NULL AFTER `reversal_reason`,
  ADD COLUMN IF NOT EXISTS `rejected_at` DATETIME NULL DEFAULT NULL AFTER `rejected_by`,
  ADD COLUMN IF NOT EXISTS `rejection_reason` VARCHAR(255) NULL DEFAULT NULL AFTER `rejected_at`;

ALTER TABLE `invoice_item_payment_allocations`
  ADD UNIQUE INDEX IF NOT EXISTS `uq_iipa_payment_item` (`payment_id`, `invoice_item_id`);

-- 3. Database-level GL idempotency key on journal_entries for payment/deposit journals
SET @has_je_psk := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'journal_entries' AND COLUMN_NAME = 'payment_source_key'
);
SET @sql_stmt := IF(@has_je_psk = 0,
  "ALTER TABLE `journal_entries` ADD COLUMN `payment_source_key` VARCHAR(80) AS (CASE WHEN `source_type` IN ('payment_received','payment_reversed','patient_deposit','deposit_allocation') AND `source_id` IS NOT NULL THEN CONCAT(`source_type`, ':', `source_id`) ELSE NULL END) PERSISTENT AFTER `source_id`",
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

ALTER TABLE `journal_entries`
  ADD UNIQUE INDEX IF NOT EXISTS `uq_je_payment_source_key` (`payment_source_key`);

-- 4. Extend cashier_shifts for verification breakdown, post-closure adjustments, and exceptional sign-off
ALTER TABLE `cashier_shifts`
  ADD COLUMN IF NOT EXISTS `total_pending_approval` DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER `total_reversals`,
  ADD COLUMN IF NOT EXISTS `total_approved` DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER `total_pending_approval`,
  ADD COLUMN IF NOT EXISTS `total_rejected` DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER `total_approved`,
  ADD COLUMN IF NOT EXISTS `total_rejected_held` DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER `total_rejected`,
  ADD COLUMN IF NOT EXISTS `total_rejected_returned` DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER `total_rejected_held`,
  ADD COLUMN IF NOT EXISTS `post_closure_adjustment_count` INT(11) NOT NULL DEFAULT 0 AFTER `total_rejected_returned`,
  ADD COLUMN IF NOT EXISTS `post_closure_adjustment_amount` DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER `post_closure_adjustment_count`,
  ADD COLUMN IF NOT EXISTS `last_post_closure_adjustment_at` DATETIME NULL DEFAULT NULL AFTER `post_closure_adjustment_amount`,
  ADD COLUMN IF NOT EXISTS `pending_acknowledgement_notes` VARCHAR(500) NULL DEFAULT NULL AFTER `review_notes`,
  ADD COLUMN IF NOT EXISTS `investigation_acknowledgement_notes` VARCHAR(500) NULL DEFAULT NULL AFTER `pending_acknowledgement_notes`,
  ADD COLUMN IF NOT EXISTS `exceptional_signoff` TINYINT(1) NOT NULL DEFAULT 0 AFTER `investigation_acknowledgement_notes`,
  ADD COLUMN IF NOT EXISTS `exceptional_signoff_by` INT(11) NULL DEFAULT NULL AFTER `exceptional_signoff`,
  ADD COLUMN IF NOT EXISTS `exceptional_signoff_at` DATETIME NULL DEFAULT NULL AFTER `exceptional_signoff_by`,
  ADD COLUMN IF NOT EXISTS `exceptional_signoff_reason` VARCHAR(500) NULL DEFAULT NULL AFTER `exceptional_signoff_at`,
  ADD COLUMN IF NOT EXISTS `exceptional_outstanding_amount` DECIMAL(12,2) NULL DEFAULT NULL AFTER `exceptional_signoff_reason`;

SET @fk_cs_ex := (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'cashier_shifts' AND CONSTRAINT_NAME = 'fk_cs_exceptional_by');
SET @sql_stmt := IF(@fk_cs_ex = 0, 'ALTER TABLE `cashier_shifts` ADD CONSTRAINT `fk_cs_exceptional_by` FOREIGN KEY (`exceptional_signoff_by`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT', 'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

-- 5. Extend patient_deposits for finance approval before allocation
ALTER TABLE `patient_deposits`
  ADD COLUMN IF NOT EXISTS `approval_status` ENUM('pending_approval', 'approved', 'rejected', 'legacy_unverified') NOT NULL DEFAULT 'pending_approval' AFTER `status`,
  ADD COLUMN IF NOT EXISTS `approved_by` INT(11) NULL DEFAULT NULL AFTER `approval_status`,
  ADD COLUMN IF NOT EXISTS `approved_at` DATETIME NULL DEFAULT NULL AFTER `approved_by`,
  ADD COLUMN IF NOT EXISTS `rejected_by` INT(11) NULL DEFAULT NULL AFTER `approved_at`,
  ADD COLUMN IF NOT EXISTS `rejected_at` DATETIME NULL DEFAULT NULL AFTER `rejected_by`,
  ADD COLUMN IF NOT EXISTS `rejection_reason` VARCHAR(255) NULL DEFAULT NULL AFTER `rejected_at`,
  ADD COLUMN IF NOT EXISTS `gl_journal_entry_id` BIGINT(20) NULL DEFAULT NULL AFTER `rejection_reason`,
  ADD COLUMN IF NOT EXISTS `cash_resolution_status` ENUM('not_applicable', 'held_in_drawer', 'returned_to_patient', 'under_investigation', 'resolved') NOT NULL DEFAULT 'not_applicable' AFTER `gl_journal_entry_id`,
  ADD COLUMN IF NOT EXISTS `cash_resolved_by` INT(11) NULL DEFAULT NULL AFTER `cash_resolution_status`,
  ADD COLUMN IF NOT EXISTS `cash_resolved_at` DATETIME NULL DEFAULT NULL AFTER `cash_resolved_by`,
  ADD COLUMN IF NOT EXISTS `cash_resolution_notes` VARCHAR(255) NULL DEFAULT NULL AFTER `cash_resolved_at`;

-- 6. Hospital payment arrangements (required for any partial payment on non-insured invoices)
CREATE TABLE IF NOT EXISTS `hospital_payment_arrangements` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `arrangement_no` VARCHAR(32) NOT NULL,
  `patient_id` INT(11) NOT NULL,
  `visit_id` INT(11) NULL DEFAULT NULL,
  `invoice_id` INT(11) NULL DEFAULT NULL,
  `arrangement_type` ENUM('approved_installment', 'institutional_sponsor', 'approved_credit') NOT NULL,
  `scope_type` ENUM('visit', 'invoice') NOT NULL DEFAULT 'invoice',
  `max_arrangement_amount` DECIMAL(12,2) NOT NULL,
  `minimum_upfront_percent` DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  `minimum_upfront_amount` DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `reason` VARCHAR(255) NOT NULL,
  `conditions_notes` VARCHAR(500) NULL DEFAULT NULL,
  `status` ENUM('pending', 'approved', 'rejected', 'revoked', 'expired') NOT NULL DEFAULT 'pending',
  `requested_by` INT(11) NOT NULL,
  `approved_by` INT(11) NULL DEFAULT NULL,
  `approved_at` DATETIME NULL DEFAULT NULL,
  `rejected_by` INT(11) NULL DEFAULT NULL,
  `rejected_at` DATETIME NULL DEFAULT NULL,
  `rejection_reason` VARCHAR(255) NULL DEFAULT NULL,
  `valid_from` DATETIME NULL DEFAULT NULL,
  `valid_until` DATETIME NULL DEFAULT NULL,
  `revoked_by` INT(11) NULL DEFAULT NULL,
  `revoked_at` DATETIME NULL DEFAULT NULL,
  `revocation_reason` VARCHAR(255) NULL DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_hpa_arrangement_no` (`arrangement_no`),
  KEY `idx_hpa_patient_status` (`patient_id`, `status`),
  KEY `idx_hpa_invoice` (`invoice_id`),
  CONSTRAINT `chk_hpa_amounts` CHECK (`max_arrangement_amount` > 0 AND `minimum_upfront_percent` >= 0 AND `minimum_upfront_percent` <= 100 AND `minimum_upfront_amount` >= 0),
  CONSTRAINT `fk_hpa_patient` FOREIGN KEY (`patient_id`) REFERENCES `patients` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_hpa_visit` FOREIGN KEY (`visit_id`) REFERENCES `visits` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_hpa_invoice` FOREIGN KEY (`invoice_id`) REFERENCES `invoices` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_hpa_req_by` FOREIGN KEY (`requested_by`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_hpa_app_by` FOREIGN KEY (`approved_by`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE `invoices`
  ADD COLUMN IF NOT EXISTS `payment_arrangement_id` INT(11) NULL DEFAULT NULL AFTER `insurer_id`;

SET @fk_inv_pa := (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'invoices' AND CONSTRAINT_NAME = 'fk_inv_payment_arrangement');
SET @sql_stmt := IF(@fk_inv_pa = 0, 'ALTER TABLE `invoices` ADD CONSTRAINT `fk_inv_payment_arrangement` FOREIGN KEY (`payment_arrangement_id`) REFERENCES `hospital_payment_arrangements` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT', 'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

-- 7. Configurable payment approval limits (no invented RWF thresholds)
CREATE TABLE IF NOT EXISTS `payment_approval_limits` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `scope_type` ENUM('role', 'user') NOT NULL,
  `role_id` INT(11) NULL DEFAULT NULL,
  `user_id` INT(11) NULL DEFAULT NULL,
  `max_approval_amount` DECIMAL(14,2) NULL DEFAULT NULL,
  `is_unlimited` TINYINT(1) NOT NULL DEFAULT 0,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `notes` VARCHAR(255) NULL DEFAULT NULL,
  `configured_by` INT(11) NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_pal_role` (`scope_type`, `role_id`),
  UNIQUE KEY `uq_pal_user` (`scope_type`, `user_id`),
  CONSTRAINT `chk_pal_target` CHECK ((`scope_type` = 'role' AND `role_id` IS NOT NULL AND `user_id` IS NULL) OR (`scope_type` = 'user' AND `user_id` IS NOT NULL AND `role_id` IS NULL)),
  CONSTRAINT `chk_pal_limit` CHECK (`is_unlimited` = 1 OR (`max_approval_amount` IS NOT NULL AND `max_approval_amount` > 0)),
  CONSTRAINT `fk_pal_role` FOREIGN KEY (`role_id`) REFERENCES `roles` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_pal_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_pal_cfg_by` FOREIGN KEY (`configured_by`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. Dedicated Phase 1 Permissions (granted ONLY to director_of_finance by default)
INSERT IGNORE INTO `permissions`
  (`permission_code`, `permission_name`, `module_name`, `description`, `module_code`, `resource_code`, `action_code`, `default_scope`, `is_deprecated`)
VALUES
  ('finance.payments.approve', 'Verify & Approve Payments', 'Finance', 'Verify and approve or reject cashier-collected payments and deposits (SoD enforced)', 'finance', 'payment', 'approve', 'facility', 0),
  ('finance.cashier_shifts.exceptional_signoff', 'Exceptional Cashier Shift Sign-Off', 'Finance', 'Perform documented exceptional supervisor sign-off on shifts with unresolved rejected cash', 'finance', 'cashier_shift', 'exceptional_signoff', 'facility', 0);

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id
FROM `roles` r
JOIN `permissions` p ON p.permission_code IN ('finance.payments.approve', 'finance.cashier_shifts.exceptional_signoff')
WHERE LOWER(r.name) = 'director_of_finance';

-- 9. Historical Classification Backfill
UPDATE `payments` p
LEFT JOIN `journal_entries` je
  ON je.source_type = 'payment_received'
 AND je.source_id = p.id
 AND je.status = 'posted'
SET p.approval_status = CASE
      WHEN p.status = 'recorded' AND (je.id IS NOT NULL OR p.transaction_kind IN ('advance_allocation', 'refund')) THEN 'approved'
      WHEN p.status = 'reversed' AND je.id IS NOT NULL THEN 'approved'
      WHEN p.status = 'recorded' AND p.paid_at < '2026-12-09 00:00:00' THEN 'approved'
      ELSE 'legacy_unverified'
    END,
    p.gl_journal_entry_id = COALESCE(p.gl_journal_entry_id, je.id),
    p.approved_by = COALESCE(p.approved_by, CASE WHEN je.id IS NOT NULL OR p.transaction_kind IN ('advance_allocation', 'refund') THEN p.received_by ELSE NULL END),
    p.approved_at = COALESCE(p.approved_at, CASE WHEN je.id IS NOT NULL OR p.transaction_kind IN ('advance_allocation', 'refund') THEN p.paid_at ELSE NULL END);

UPDATE `patient_deposits` pd
LEFT JOIN `journal_entries` je
  ON je.source_type = 'patient_deposit'
 AND je.source_id = pd.id
 AND je.status = 'posted'
SET pd.approval_status = CASE
      WHEN pd.status IN ('active', 'exhausted', 'refunded') AND je.id IS NOT NULL THEN 'approved'
      WHEN pd.status IN ('active', 'exhausted', 'refunded') THEN 'approved'
      ELSE 'legacy_unverified'
    END,
    pd.gl_journal_entry_id = COALESCE(pd.gl_journal_entry_id, je.id),
    pd.approved_by = COALESCE(pd.approved_by, pd.received_by),
    pd.approved_at = COALESCE(pd.approved_at, pd.received_at);
