-- MEDLINK Milestone 6H — Billing, Payments, Insurance & Financial Reconciliation
-- Target: medlink_test ONLY (isolated staging/test database)
-- Additive & repeatable migration. Preserves migrations 001–016 and existing financial data.
--
-- Reversible rollback summary (if ever needed):
-- 1) DELETE rp FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
--    WHERE r.name = 'auditor' AND p.permission_code = 'insurance.view';
-- 2) ALTER TABLE payments DROP FOREIGN KEY fk_pay_claim, DROP FOREIGN KEY fk_pay_reversed_by, ...;
-- 3) DROP TABLE IF EXISTS invoice_adjustments, insurance_claims;
-- 4) Revert added columns on patient_insurances, insurers, invoice_items, invoices.

-- ============================================================================
-- 1. Insurer Directory & Patient Insurance Membership Enhancements
-- ============================================================================
ALTER TABLE `insurers`
  ADD COLUMN IF NOT EXISTS `code` VARCHAR(30) NULL DEFAULT NULL AFTER `id`,
  ADD COLUMN IF NOT EXISTS `contact_phone` VARCHAR(40) NULL DEFAULT NULL AFTER `copay_percent`,
  ADD COLUMN IF NOT EXISTS `contact_email` VARCHAR(120) NULL DEFAULT NULL AFTER `contact_phone`,
  ADD COLUMN IF NOT EXISTS `is_active` TINYINT(1) NOT NULL DEFAULT 1 AFTER `contact_email`,
  ADD COLUMN IF NOT EXISTS `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP AFTER `is_active`;

ALTER TABLE `insurers`
  ADD UNIQUE INDEX IF NOT EXISTS `uniq_insurer_code` (`code`);

ALTER TABLE `patient_insurances`
  ADD COLUMN IF NOT EXISTS `valid_from` DATE NULL DEFAULT NULL AFTER `amount_limit`,
  ADD COLUMN IF NOT EXISTS `valid_to` DATE NULL DEFAULT NULL AFTER `valid_from`,
  ADD COLUMN IF NOT EXISTS `eligibility_status` ENUM('pending', 'verified', 'expired', 'suspended') NOT NULL DEFAULT 'verified' AFTER `valid_to`,
  ADD COLUMN IF NOT EXISTS `notes` VARCHAR(255) NULL DEFAULT NULL AFTER `eligibility_status`,
  ADD COLUMN IF NOT EXISTS `verified_by` INT(11) NULL DEFAULT NULL AFTER `notes`,
  ADD COLUMN IF NOT EXISTS `verified_at` DATETIME NULL DEFAULT NULL AFTER `verified_by`,
  ADD COLUMN IF NOT EXISTS `created_by` INT(11) NULL DEFAULT NULL AFTER `verified_at`;

SET @fk_pi_ver := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'patient_insurances' AND CONSTRAINT_NAME = 'fk_pi_verified_by'
);
SET @sql_stmt := IF(@fk_pi_ver = 0,
  'ALTER TABLE `patient_insurances` ADD CONSTRAINT `fk_pi_verified_by` FOREIGN KEY (`verified_by`) REFERENCES `users` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

-- ============================================================================
-- 2. Invoices Lifecycle, Payer Split, Adjustments & Cancellation Accountability
-- ============================================================================
ALTER TABLE `invoices`
  MODIFY COLUMN `invoice_no` VARCHAR(32) NOT NULL,
  MODIFY COLUMN `status` ENUM('draft', 'pending', 'issued', 'partial', 'paid', 'cancelled') NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS `patient_id` INT(11) NULL DEFAULT NULL AFTER `visit_id`,
  ADD COLUMN IF NOT EXISTS `payer_type` ENUM('self_pay', 'insurance', 'shared_payment', 'institutional_sponsor', 'approved_credit') NOT NULL DEFAULT 'self_pay' AFTER `patient_id`,
  ADD COLUMN IF NOT EXISTS `patient_insurance_id` INT(11) NULL DEFAULT NULL AFTER `payer_type`,
  ADD COLUMN IF NOT EXISTS `insurer_id` INT(11) NULL DEFAULT NULL AFTER `patient_insurance_id`,
  ADD COLUMN IF NOT EXISTS `subtotal_amount` DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER `insurer_id`,
  ADD COLUMN IF NOT EXISTS `discount_amount` DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER `subtotal_amount`,
  ADD COLUMN IF NOT EXISTS `adjustment_amount` DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER `discount_amount`,
  ADD COLUMN IF NOT EXISTS `due_date` DATE NULL DEFAULT NULL AFTER `status`,
  ADD COLUMN IF NOT EXISTS `issued_by` INT(11) NULL DEFAULT NULL AFTER `created_at`,
  ADD COLUMN IF NOT EXISTS `issued_at` DATETIME NULL DEFAULT NULL AFTER `issued_by`,
  ADD COLUMN IF NOT EXISTS `cancelled_by` INT(11) NULL DEFAULT NULL AFTER `issued_at`,
  ADD COLUMN IF NOT EXISTS `cancelled_at` DATETIME NULL DEFAULT NULL AFTER `cancelled_by`,
  ADD COLUMN IF NOT EXISTS `cancellation_reason` VARCHAR(255) NULL DEFAULT NULL AFTER `cancelled_at`,
  ADD COLUMN IF NOT EXISTS `notes` VARCHAR(500) NULL DEFAULT NULL AFTER `cancellation_reason`,
  ADD COLUMN IF NOT EXISTS `created_by` INT(11) NULL DEFAULT NULL AFTER `notes`;

UPDATE `invoices` i
INNER JOIN `visits` v ON v.id = i.visit_id
SET i.patient_id = v.patient_id,
    i.subtotal_amount = CASE WHEN i.subtotal_amount = 0.00 AND i.total_amount > 0.00 THEN i.total_amount ELSE i.subtotal_amount END
WHERE i.patient_id IS NULL;

ALTER TABLE `invoices`
  ADD INDEX IF NOT EXISTS `idx_inv_patient_status` (`patient_id`, `status`);

SET @fk_inv_pat := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'invoices' AND CONSTRAINT_NAME = 'fk_inv_patient'
);
SET @sql_stmt := IF(@fk_inv_pat = 0,
  'ALTER TABLE `invoices` ADD CONSTRAINT `fk_inv_patient` FOREIGN KEY (`patient_id`) REFERENCES `patients` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

SET @fk_inv_pi := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'invoices' AND CONSTRAINT_NAME = 'fk_inv_patient_insurance'
);
SET @sql_stmt := IF(@fk_inv_pi = 0,
  'ALTER TABLE `invoices` ADD CONSTRAINT `fk_inv_patient_insurance` FOREIGN KEY (`patient_insurance_id`) REFERENCES `patient_insurances` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

SET @fk_inv_ins := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'invoices' AND CONSTRAINT_NAME = 'fk_inv_insurer'
);
SET @sql_stmt := IF(@fk_inv_ins = 0,
  'ALTER TABLE `invoices` ADD CONSTRAINT `fk_inv_insurer` FOREIGN KEY (`insurer_id`) REFERENCES `insurers` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

SET @fk_inv_iss := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'invoices' AND CONSTRAINT_NAME = 'fk_inv_issued_by'
);
SET @sql_stmt := IF(@fk_inv_iss = 0,
  'ALTER TABLE `invoices` ADD CONSTRAINT `fk_inv_issued_by` FOREIGN KEY (`issued_by`) REFERENCES `users` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

SET @fk_inv_can := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'invoices' AND CONSTRAINT_NAME = 'fk_inv_cancelled_by'
);
SET @sql_stmt := IF(@fk_inv_can = 0,
  'ALTER TABLE `invoices` ADD CONSTRAINT `fk_inv_cancelled_by` FOREIGN KEY (`cancelled_by`) REFERENCES `users` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

-- ============================================================================
-- 3. Invoice Items Traceability & Duplicate Charge Guard (`active_bill_key`)
-- ============================================================================
ALTER TABLE `invoice_items`
  ADD COLUMN IF NOT EXISTS `item_type` ENUM('consultation', 'lab', 'imaging', 'procedure', 'pharmacy', 'service', 'adjustment') NOT NULL DEFAULT 'service' AFTER `invoice_id`,
  ADD COLUMN IF NOT EXISTS `dispensation_id` INT(11) NULL DEFAULT NULL AFTER `prescription_id`,
  ADD COLUMN IF NOT EXISTS `consultation_id` INT(11) NULL DEFAULT NULL AFTER `dispensation_id`,
  ADD COLUMN IF NOT EXISTS `service_id` INT(11) NULL DEFAULT NULL AFTER `consultation_id`,
  ADD COLUMN IF NOT EXISTS `drug_id` INT(11) NULL DEFAULT NULL AFTER `service_id`,
  ADD COLUMN IF NOT EXISTS `active_bill_key` VARCHAR(80) NULL DEFAULT NULL AFTER `drug_id`,
  ADD COLUMN IF NOT EXISTS `discount_amount` DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER `unit_price`,
  ADD COLUMN IF NOT EXISTS `insurance_share` DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER `line_total`,
  ADD COLUMN IF NOT EXISTS `patient_share` DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER `insurance_share`,
  ADD COLUMN IF NOT EXISTS `created_by` INT(11) NULL DEFAULT NULL AFTER `patient_share`,
  ADD COLUMN IF NOT EXISTS `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP AFTER `created_by`;

ALTER TABLE `invoice_items`
  ADD UNIQUE INDEX IF NOT EXISTS `uniq_ii_active_bill_key` (`active_bill_key`);

SET @fk_ii_disp := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'invoice_items' AND CONSTRAINT_NAME = 'fk_ii_dispensation'
);
SET @sql_stmt := IF(@fk_ii_disp = 0,
  'ALTER TABLE `invoice_items` ADD CONSTRAINT `fk_ii_dispensation` FOREIGN KEY (`dispensation_id`) REFERENCES `prescription_dispensations` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

SET @fk_ii_con := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'invoice_items' AND CONSTRAINT_NAME = 'fk_ii_consultation'
);
SET @sql_stmt := IF(@fk_ii_con = 0,
  'ALTER TABLE `invoice_items` ADD CONSTRAINT `fk_ii_consultation` FOREIGN KEY (`consultation_id`) REFERENCES `consultations` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

SET @fk_ii_srv := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'invoice_items' AND CONSTRAINT_NAME = 'fk_ii_service'
);
SET @sql_stmt := IF(@fk_ii_srv = 0,
  'ALTER TABLE `invoice_items` ADD CONSTRAINT `fk_ii_service` FOREIGN KEY (`service_id`) REFERENCES `services` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

SET @fk_ii_drg := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'invoice_items' AND CONSTRAINT_NAME = 'fk_ii_drug'
);
SET @sql_stmt := IF(@fk_ii_drg = 0,
  'ALTER TABLE `invoice_items` ADD CONSTRAINT `fk_ii_drug` FOREIGN KEY (`drug_id`) REFERENCES `drugs` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

-- ============================================================================
-- 4. Insurance Claims & Invoice Credit/Debit Adjustments Tables
-- ============================================================================
CREATE TABLE IF NOT EXISTS `insurance_claims` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `claim_no` VARCHAR(32) NOT NULL,
  `invoice_id` INT(11) NOT NULL,
  `visit_id` INT(11) NOT NULL,
  `patient_id` INT(11) NOT NULL,
  `insurer_id` INT(11) NOT NULL,
  `patient_insurance_id` INT(11) NULL DEFAULT NULL,
  `claim_reference` VARCHAR(80) NULL DEFAULT NULL,
  `claimed_amount` DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `approved_amount` DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `paid_amount` DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  `status` ENUM('draft', 'submitted', 'under_review', 'approved', 'partially_approved', 'rejected', 'partially_settled', 'settled', 'cancelled') NOT NULL DEFAULT 'submitted',
  `active_claim_key` VARCHAR(64) NULL DEFAULT NULL,
  `submission_notes` VARCHAR(255) NULL DEFAULT NULL,
  `decision_reason` VARCHAR(255) NULL DEFAULT NULL,
  `submitted_by` INT(11) NULL DEFAULT NULL,
  `submitted_at` DATETIME NULL DEFAULT NULL,
  `reviewed_by` INT(11) NULL DEFAULT NULL,
  `reviewed_at` DATETIME NULL DEFAULT NULL,
  `created_by` INT(11) NULL DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` TIMESTAMP NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  `facility_id` INT(11) NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ic_claim_no` (`claim_no`),
  UNIQUE KEY `uniq_ic_active_claim_key` (`active_claim_key`),
  KEY `idx_ic_invoice` (`invoice_id`),
  KEY `idx_ic_insurer_status` (`insurer_id`, `status`),
  KEY `idx_ic_patient` (`patient_id`),
  CONSTRAINT `fk_ic_invoice` FOREIGN KEY (`invoice_id`) REFERENCES `invoices` (`id`),
  CONSTRAINT `fk_ic_visit` FOREIGN KEY (`visit_id`) REFERENCES `visits` (`id`),
  CONSTRAINT `fk_ic_patient` FOREIGN KEY (`patient_id`) REFERENCES `patients` (`id`),
  CONSTRAINT `fk_ic_insurer` FOREIGN KEY (`insurer_id`) REFERENCES `insurers` (`id`),
  CONSTRAINT `fk_ic_patient_insurance` FOREIGN KEY (`patient_insurance_id`) REFERENCES `patient_insurances` (`id`),
  CONSTRAINT `fk_ic_submitted_by` FOREIGN KEY (`submitted_by`) REFERENCES `users` (`id`),
  CONSTRAINT `fk_ic_reviewed_by` FOREIGN KEY (`reviewed_by`) REFERENCES `users` (`id`),
  CONSTRAINT `fk_ic_created_by` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`),
  CONSTRAINT `fk_ic_facility` FOREIGN KEY (`facility_id`) REFERENCES `facilities` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `invoice_adjustments` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `adjustment_no` VARCHAR(32) NOT NULL,
  `invoice_id` INT(11) NOT NULL,
  `adjustment_type` ENUM('credit_note', 'debit_adjustment', 'discount') NOT NULL,
  `amount` DECIMAL(12,2) NOT NULL,
  `reason` VARCHAR(255) NOT NULL,
  `created_by` INT(11) NOT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ia_adjustment_no` (`adjustment_no`),
  KEY `idx_ia_invoice` (`invoice_id`, `created_at`),
  CONSTRAINT `fk_ia_invoice` FOREIGN KEY (`invoice_id`) REFERENCES `invoices` (`id`),
  CONSTRAINT `fk_ia_created_by` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================================
-- 5. Payments Idempotency, Insurance Claim Settlement & Immutable Reversal
-- ============================================================================
ALTER TABLE `payments`
  MODIFY COLUMN `receipt_no` VARCHAR(32) NULL DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS `payment_type` ENUM('patient', 'insurance', 'sponsor') NOT NULL DEFAULT 'patient' AFTER `invoice_id`,
  ADD COLUMN IF NOT EXISTS `claim_id` INT(11) NULL DEFAULT NULL AFTER `payment_type`,
  ADD COLUMN IF NOT EXISTS `payment_reference` VARCHAR(80) NULL DEFAULT NULL AFTER `method`,
  ADD COLUMN IF NOT EXISTS `notes` VARCHAR(255) NULL DEFAULT NULL AFTER `payment_reference`,
  ADD COLUMN IF NOT EXISTS `client_request_id` VARCHAR(64) NULL DEFAULT NULL AFTER `notes`,
  ADD COLUMN IF NOT EXISTS `status` ENUM('recorded', 'reversed') NOT NULL DEFAULT 'recorded' AFTER `receipt_no`,
  ADD COLUMN IF NOT EXISTS `reversed_by` INT(11) NULL DEFAULT NULL AFTER `facility_id`,
  ADD COLUMN IF NOT EXISTS `reversed_at` DATETIME NULL DEFAULT NULL AFTER `reversed_by`,
  ADD COLUMN IF NOT EXISTS `reversal_reason` VARCHAR(255) NULL DEFAULT NULL AFTER `reversed_at`;

ALTER TABLE `payments`
  ADD UNIQUE INDEX IF NOT EXISTS `uniq_pay_client_request` (`client_request_id`);

SET @fk_pay_claim := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'payments' AND CONSTRAINT_NAME = 'fk_pay_claim'
);
SET @sql_stmt := IF(@fk_pay_claim = 0,
  'ALTER TABLE `payments` ADD CONSTRAINT `fk_pay_claim` FOREIGN KEY (`claim_id`) REFERENCES `insurance_claims` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

SET @fk_pay_rev := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'payments' AND CONSTRAINT_NAME = 'fk_pay_reversed_by'
);
SET @sql_stmt := IF(@fk_pay_rev = 0,
  'ALTER TABLE `payments` ADD CONSTRAINT `fk_pay_reversed_by` FOREIGN KEY (`reversed_by`) REFERENCES `users` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

-- ============================================================================
-- 6. Auditor Read-Only Insurance Visibility + Admin Coverage Check
-- ============================================================================
INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id
FROM `roles` r
JOIN `permissions` p ON p.permission_code = 'insurance.view'
WHERE r.name IN ('auditor', 'admin');

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id
FROM `roles` r
CROSS JOIN `permissions` p
WHERE r.name = 'admin'
  AND COALESCE(p.is_deprecated, 0) = 0;
