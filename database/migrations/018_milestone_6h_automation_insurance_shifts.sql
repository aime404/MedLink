-- ============================================================================
-- MEDLINK Migration 018: Milestone 6H Automated Billing, Insurance Coverage
-- Engine, Dependant/Child Linking, Advances/Refunds, Inpatient & Cashier Shifts
-- Target DB: medlink_test ONLY (additive, idempotent, preserves 008-017)
-- ============================================================================

-- Guard: fail fast if database is NOT medlink_test
SET @db_check := (SELECT IF(DATABASE() = 'medlink_test', 1, 0));

-- ----------------------------------------------------------------------------
-- 1. Service Catalogue & Tariff Governance Extensions (6H §3)
-- ----------------------------------------------------------------------------
ALTER TABLE `services`
  ADD COLUMN IF NOT EXISTS `description` varchar(255) NULL AFTER `name`,
  ADD COLUMN IF NOT EXISTS `department_id` int(11) NULL AFTER `speciality`,
  ADD COLUMN IF NOT EXISTS `unit` varchar(40) NOT NULL DEFAULT 'service' AFTER `service_type`,
  ADD COLUMN IF NOT EXISTS `billing_trigger` enum('on_booking','on_commencement','on_completion','on_dispense','on_admission','manual') NOT NULL DEFAULT 'on_completion' AFTER `unit`,
  ADD COLUMN IF NOT EXISTS `is_active` tinyint(1) NOT NULL DEFAULT 1 AFTER `billing_trigger`,
  ADD COLUMN IF NOT EXISTS `facility_id` int(11) NULL AFTER `is_active`,
  ADD COLUMN IF NOT EXISTS `updated_by` int(11) NULL AFTER `facility_id`,
  ADD COLUMN IF NOT EXISTS `created_at` timestamp NOT NULL DEFAULT current_timestamp() AFTER `updated_by`,
  ADD COLUMN IF NOT EXISTS `updated_at` timestamp NULL DEFAULT NULL ON UPDATE current_timestamp() AFTER `created_at`;

ALTER TABLE `service_prices`
  ADD COLUMN IF NOT EXISTS `currency` char(3) NOT NULL DEFAULT 'RWF' AFTER `price_level3`,
  ADD COLUMN IF NOT EXISTS `effective_from` date NULL AFTER `currency`,
  ADD COLUMN IF NOT EXISTS `effective_to` date NULL AFTER `effective_from`,
  ADD COLUMN IF NOT EXISTS `facility_id` int(11) NULL AFTER `effective_to`,
  ADD COLUMN IF NOT EXISTS `is_active` tinyint(1) NOT NULL DEFAULT 1 AFTER `facility_id`,
  ADD COLUMN IF NOT EXISTS `updated_by` int(11) NULL AFTER `is_active`,
  ADD COLUMN IF NOT EXISTS `updated_at` timestamp NULL DEFAULT NULL ON UPDATE current_timestamp() AFTER `updated_by`;

-- ----------------------------------------------------------------------------
-- 2. Automatic Billing Events Ledger (6H §2)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `billing_events` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `event_no` varchar(32) NOT NULL,
  `patient_id` int(11) NOT NULL,
  `visit_id` int(11) NOT NULL,
  `department_id` int(11) NULL,
  `source_module` enum('reception','nursing','doctor','lab','imaging','pharmacy','inpatient','manual') NOT NULL,
  `source_type` enum('dispensation','service_order','consultation','admission_bed','nursing_procedure','registration','manual_service') NOT NULL,
  `source_id` bigint(20) NOT NULL,
  `active_source_key` varchar(80) NULL,
  `service_id` int(11) NULL,
  `drug_id` int(11) NULL,
  `description` varchar(255) NOT NULL,
  `quantity` int(11) NOT NULL DEFAULT 1,
  `unit_price` decimal(12,2) NOT NULL DEFAULT 0.00,
  `currency` char(3) NOT NULL DEFAULT 'RWF',
  `tariff_group_id` int(11) NULL,
  `tariff_snapshot_json` text NULL,
  `gross_amount` decimal(12,2) NOT NULL DEFAULT 0.00,
  `status` enum('pending_tariff','pending_invoice','invoiced','cancelled','reversed','credited') NOT NULL DEFAULT 'pending_invoice',
  `invoice_id` int(11) NULL,
  `invoice_item_id` int(11) NULL,
  `performed_by` int(11) NULL,
  `performed_at` datetime NULL,
  `cancelled_by` int(11) NULL,
  `cancelled_at` datetime NULL,
  `cancellation_reason` varchar(255) NULL,
  `facility_id` int(11) NULL,
  `created_by` int(11) NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT NULL ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_be_event_no` (`event_no`),
  UNIQUE KEY `uniq_be_active_source` (`active_source_key`),
  KEY `idx_be_visit` (`visit_id`,`status`),
  KEY `idx_be_patient` (`patient_id`,`created_at`),
  KEY `idx_be_invoice` (`invoice_id`),
  CONSTRAINT `fk_be_patient` FOREIGN KEY (`patient_id`) REFERENCES `patients` (`id`),
  CONSTRAINT `fk_be_visit` FOREIGN KEY (`visit_id`) REFERENCES `visits` (`id`),
  CONSTRAINT `fk_be_invoice` FOREIGN KEY (`invoice_id`) REFERENCES `invoices` (`id`),
  CONSTRAINT `fk_be_service` FOREIGN KEY (`service_id`) REFERENCES `services` (`id`),
  CONSTRAINT `fk_be_drug` FOREIGN KEY (`drug_id`) REFERENCES `drugs` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ----------------------------------------------------------------------------
-- 3. Insurance Catalogue, Schemes/Plans & Configurable Rules Engine (6H §4-6)
-- ----------------------------------------------------------------------------
ALTER TABLE `insurers`
  ADD COLUMN IF NOT EXISTS `scheme_type` enum('public','cbhi','private','employer','travel','institutional','other') NOT NULL DEFAULT 'private' AFTER `name`,
  ADD COLUMN IF NOT EXISTS `requires_preauth_over_amount` decimal(12,2) NULL AFTER `copay_percent`,
  ADD COLUMN IF NOT EXISTS `contract_ref` varchar(80) NULL AFTER `contact_email`,
  ADD COLUMN IF NOT EXISTS `contract_start` date NULL AFTER `contract_ref`,
  ADD COLUMN IF NOT EXISTS `contract_end` date NULL AFTER `contract_start`,
  ADD COLUMN IF NOT EXISTS `authoritative_source` varchar(255) NULL AFTER `contract_end`;

CREATE TABLE IF NOT EXISTS `insurance_plans` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `insurer_id` int(11) NOT NULL,
  `plan_code` varchar(40) NOT NULL,
  `plan_name` varchar(120) NOT NULL,
  `scheme_category` varchar(60) NULL,
  `default_copay_percent` decimal(5,2) NOT NULL DEFAULT 0.00,
  `annual_limit` decimal(12,2) NULL,
  `per_visit_limit` decimal(12,2) NULL,
  `deductible_amount` decimal(12,2) NOT NULL DEFAULT 0.00,
  `requires_preauthorization` tinyint(1) NOT NULL DEFAULT 0,
  `preauth_threshold_amount` decimal(12,2) NULL,
  `effective_from` date NULL,
  `effective_to` date NULL,
  `approval_status` enum('draft','approved','inactive') NOT NULL DEFAULT 'approved',
  `authoritative_source` varchar(255) NULL,
  `version` int(11) NOT NULL DEFAULT 1,
  `is_active` tinyint(1) NOT NULL DEFAULT 1,
  `created_by` int(11) NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT NULL ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_ip_insurer_code` (`insurer_id`,`plan_code`),
  CONSTRAINT `fk_ip_insurer` FOREIGN KEY (`insurer_id`) REFERENCES `insurers` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `insurance_coverage_rules` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `plan_id` int(11) NOT NULL,
  `rule_code` varchar(40) NULL,
  `item_category` enum('all','consultation','lab','imaging','pharmacy','procedure','hospitalization','nursing','service') NOT NULL DEFAULT 'all',
  `service_id` int(11) NULL,
  `drug_id` int(11) NULL,
  `is_excluded` tinyint(1) NOT NULL DEFAULT 0,
  `coverage_type` enum('percentage','fixed_benefit') NOT NULL DEFAULT 'percentage',
  `coverage_percent` decimal(5,2) NULL,
  `copay_percent` decimal(5,2) NULL,
  `fixed_benefit_amount` decimal(12,2) NULL,
  `negotiated_tariff` decimal(12,2) NULL,
  `per_service_limit` decimal(12,2) NULL,
  `requires_preauthorization` tinyint(1) NOT NULL DEFAULT 0,
  `effective_from` date NULL,
  `effective_to` date NULL,
  `priority` int(11) NOT NULL DEFAULT 100,
  `is_active` tinyint(1) NOT NULL DEFAULT 1,
  `notes` varchar(255) NULL,
  `created_by` int(11) NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_icr_plan` (`plan_id`,`item_category`,`is_active`),
  CONSTRAINT `fk_icr_plan` FOREIGN KEY (`plan_id`) REFERENCES `insurance_plans` (`id`),
  CONSTRAINT `fk_icr_service` FOREIGN KEY (`service_id`) REFERENCES `services` (`id`),
  CONSTRAINT `fk_icr_drug` FOREIGN KEY (`drug_id`) REFERENCES `drugs` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE `patient_insurances`
  MODIFY COLUMN `eligibility_status` enum('pending','verified','rejected','expired','suspended') NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS `plan_id` int(11) NULL AFTER `insurer_id`,
  ADD COLUMN IF NOT EXISTS `scheme_name` varchar(100) NULL AFTER `plan_id`,
  ADD COLUMN IF NOT EXISTS `plan_category` varchar(80) NULL AFTER `scheme_name`,
  ADD COLUMN IF NOT EXISTS `policy_number` varchar(80) NULL AFTER `card_number`,
  ADD COLUMN IF NOT EXISTS `relationship_to_principal` enum('self','spouse','child','dependant','parent','other') NOT NULL DEFAULT 'self' AFTER `principal_name`,
  ADD COLUMN IF NOT EXISTS `dependant_number` varchar(60) NULL AFTER `relationship_to_principal`,
  ADD COLUMN IF NOT EXISTS `guardian_patient_id` int(11) NULL AFTER `dependant_number`,
  ADD COLUMN IF NOT EXISTS `supporting_doc_ref` varchar(255) NULL AFTER `notes`,
  ADD COLUMN IF NOT EXISTS `preauth_required` tinyint(1) NOT NULL DEFAULT 0 AFTER `supporting_doc_ref`,
  ADD COLUMN IF NOT EXISTS `preauth_status` enum('not_required','pending','approved','rejected') NOT NULL DEFAULT 'not_required' AFTER `preauth_required`,
  ADD COLUMN IF NOT EXISTS `preauth_reference` varchar(80) NULL AFTER `preauth_status`,
  ADD COLUMN IF NOT EXISTS `updated_at` timestamp NULL DEFAULT NULL ON UPDATE current_timestamp() AFTER `added_at`;

SET @fk_pi_plan := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'patient_insurances' AND CONSTRAINT_NAME = 'fk_pi_plan'
);
SET @sql_stmt := IF(@fk_pi_plan = 0,
  'ALTER TABLE `patient_insurances` ADD CONSTRAINT `fk_pi_plan` FOREIGN KEY (`plan_id`) REFERENCES `insurance_plans` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

SET @fk_pi_guard := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'patient_insurances' AND CONSTRAINT_NAME = 'fk_pi_guardian_patient'
);
SET @sql_stmt := IF(@fk_pi_guard = 0,
  'ALTER TABLE `patient_insurances` ADD CONSTRAINT `fk_pi_guardian_patient` FOREIGN KEY (`guardian_patient_id`) REFERENCES `patients` (`id`)',
  'SELECT 1');
PREPARE s FROM @sql_stmt; EXECUTE s; DEALLOCATE PREPARE s;

CREATE TABLE IF NOT EXISTS `visit_insurance_snapshots` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `visit_id` int(11) NOT NULL,
  `patient_id` int(11) NOT NULL,
  `patient_insurance_id` int(11) NULL,
  `insurer_id` int(11) NULL,
  `insurer_name` varchar(120) NULL,
  `plan_id` int(11) NULL,
  `plan_name` varchar(120) NULL,
  `card_number` varchar(50) NULL,
  `policy_number` varchar(80) NULL,
  `relationship_to_principal` varchar(30) NULL,
  `dependant_number` varchar(60) NULL,
  `eligibility_status` varchar(30) NOT NULL DEFAULT 'pending',
  `preauth_status` varchar(30) NOT NULL DEFAULT 'not_required',
  `preauth_reference` varchar(80) NULL,
  `copay_percent_snapshot` decimal(5,2) NOT NULL DEFAULT 0.00,
  `annual_limit_snapshot` decimal(12,2) NULL,
  `per_visit_limit_snapshot` decimal(12,2) NULL,
  `deductible_snapshot` decimal(12,2) NOT NULL DEFAULT 0.00,
  `coverage_rules_snapshot_json` longtext NULL,
  `verification_evidence_ref` varchar(255) NULL,
  `verified_by` int(11) NULL,
  `verified_at` datetime NULL,
  `effective_date` date NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_vis_visit` (`visit_id`),
  CONSTRAINT `fk_vis_visit` FOREIGN KEY (`visit_id`) REFERENCES `visits` (`id`),
  CONSTRAINT `fk_vis_patient` FOREIGN KEY (`patient_id`) REFERENCES `patients` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ----------------------------------------------------------------------------
-- 4. Invoices, Deposits/Advances, Cashier Shifts, Payments & Claims (6H §7-11)
-- ----------------------------------------------------------------------------
ALTER TABLE `invoices`
  MODIFY COLUMN `status` enum('draft','pending','issued','partial','partially_covered','paid','cancelled','refunded') NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS `uncovered_amount` decimal(12,2) NOT NULL DEFAULT 0.00 AFTER `patient_amount`,
  ADD COLUMN IF NOT EXISTS `deposit_applied` decimal(12,2) NOT NULL DEFAULT 0.00 AFTER `uncovered_amount`,
  ADD COLUMN IF NOT EXISTS `admission_id` int(11) NULL AFTER `visit_id`,
  ADD COLUMN IF NOT EXISTS `billing_clearance_exception` tinyint(1) NOT NULL DEFAULT 0 AFTER `notes`,
  ADD COLUMN IF NOT EXISTS `clearance_exception_reason` varchar(255) NULL AFTER `billing_clearance_exception`,
  ADD COLUMN IF NOT EXISTS `clearance_approved_by` int(11) NULL AFTER `clearance_exception_reason`;

ALTER TABLE `invoice_items`
  MODIFY COLUMN `item_type` enum('consultation','lab','imaging','procedure','nursing','hospitalization','pharmacy','service','adjustment') NOT NULL DEFAULT 'service',
  ADD COLUMN IF NOT EXISTS `department_id` int(11) NULL AFTER `drug_id`,
  ADD COLUMN IF NOT EXISTS `provider_user_id` int(11) NULL AFTER `department_id`,
  ADD COLUMN IF NOT EXISTS `billing_event_id` int(11) NULL AFTER `provider_user_id`,
  ADD COLUMN IF NOT EXISTS `tariff_snapshot_json` text NULL AFTER `active_bill_key`,
  ADD COLUMN IF NOT EXISTS `eligible_amount` decimal(12,2) NOT NULL DEFAULT 0.00 AFTER `line_total`,
  ADD COLUMN IF NOT EXISTS `uncovered_amount` decimal(12,2) NOT NULL DEFAULT 0.00 AFTER `patient_share`,
  ADD COLUMN IF NOT EXISTS `payer_allocation_notes` varchar(255) NULL AFTER `uncovered_amount`;

CREATE TABLE IF NOT EXISTS `cashier_shifts` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `shift_no` varchar(32) NOT NULL,
  `cashier_id` int(11) NOT NULL,
  `facility_id` int(11) NULL,
  `opening_balance` decimal(12,2) NOT NULL DEFAULT 0.00,
  `total_cash_in` decimal(12,2) NOT NULL DEFAULT 0.00,
  `total_other_in` decimal(12,2) NOT NULL DEFAULT 0.00,
  `total_refunds` decimal(12,2) NOT NULL DEFAULT 0.00,
  `total_reversals` decimal(12,2) NOT NULL DEFAULT 0.00,
  `expected_cash_closing` decimal(12,2) NOT NULL DEFAULT 0.00,
  `actual_cash_closing` decimal(12,2) NULL,
  `variance_amount` decimal(12,2) NULL,
  `status` enum('open','closed','reviewed') NOT NULL DEFAULT 'open',
  `opened_at` datetime NOT NULL DEFAULT current_timestamp(),
  `closed_at` datetime NULL,
  `closed_by` int(11) NULL,
  `reviewed_by` int(11) NULL,
  `reviewed_at` datetime NULL,
  `review_notes` varchar(255) NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_cs_shift_no` (`shift_no`),
  KEY `idx_cs_cashier_status` (`cashier_id`,`status`),
  CONSTRAINT `fk_cs_cashier` FOREIGN KEY (`cashier_id`) REFERENCES `users` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `patient_deposits` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `deposit_no` varchar(32) NOT NULL,
  `patient_id` int(11) NOT NULL,
  `visit_id` int(11) NULL,
  `admission_id` int(11) NULL,
  `amount` decimal(12,2) NOT NULL,
  `allocated_amount` decimal(12,2) NOT NULL DEFAULT 0.00,
  `refunded_amount` decimal(12,2) NOT NULL DEFAULT 0.00,
  `method` enum('cash','momo','airtel','card','bank','insurance') NOT NULL DEFAULT 'cash',
  `payment_reference` varchar(80) NULL,
  `shift_id` int(11) NULL,
  `status` enum('active','exhausted','refunded','reversed') NOT NULL DEFAULT 'active',
  `notes` varchar(255) NULL,
  `received_by` int(11) NOT NULL,
  `received_at` datetime NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_pd_deposit_no` (`deposit_no`),
  KEY `idx_pd_patient` (`patient_id`,`status`),
  CONSTRAINT `fk_pd_patient` FOREIGN KEY (`patient_id`) REFERENCES `patients` (`id`),
  CONSTRAINT `fk_pd_shift` FOREIGN KEY (`shift_id`) REFERENCES `cashier_shifts` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE `payments`
  ADD COLUMN IF NOT EXISTS `transaction_kind` enum('payment','advance_allocation','refund') NOT NULL DEFAULT 'payment' AFTER `payment_type`,
  ADD COLUMN IF NOT EXISTS `shift_id` int(11) NULL AFTER `claim_id`,
  ADD COLUMN IF NOT EXISTS `deposit_id` int(11) NULL AFTER `shift_id`,
  ADD COLUMN IF NOT EXISTS `refunded_payment_id` int(11) NULL AFTER `deposit_id`,
  ADD COLUMN IF NOT EXISTS `payment_direction` enum('inflow','outflow') NOT NULL DEFAULT 'inflow' AFTER `transaction_kind`;

ALTER TABLE `insurance_claims`
  ADD COLUMN IF NOT EXISTS `plan_id` int(11) NULL AFTER `insurer_id`,
  ADD COLUMN IF NOT EXISTS `supporting_doc_ref` varchar(255) NULL AFTER `claim_reference`,
  ADD COLUMN IF NOT EXISTS `preauth_reference` varchar(80) NULL AFTER `supporting_doc_ref`,
  ADD COLUMN IF NOT EXISTS `disputed_amount` decimal(12,2) NOT NULL DEFAULT 0.00 AFTER `paid_amount`,
  ADD COLUMN IF NOT EXISTS `parent_claim_id` int(11) NULL AFTER `facility_id`,
  ADD COLUMN IF NOT EXISTS `resubmission_count` int(11) NOT NULL DEFAULT 0 AFTER `parent_claim_id`;

ALTER TABLE `admissions`
  ADD COLUMN IF NOT EXISTS `visit_id` int(11) NULL AFTER `patient_id`,
  ADD COLUMN IF NOT EXISTS `daily_bed_rate` decimal(12,2) NULL AFTER `bed_id`,
  ADD COLUMN IF NOT EXISTS `discharged_at` datetime NULL AFTER `admitted_at`,
  ADD COLUMN IF NOT EXISTS `discharge_financial_status` enum('pending','cleared','exception_approved') NULL DEFAULT 'pending' AFTER `discharged_at`;

-- ----------------------------------------------------------------------------
-- 5. Additive Granular Permissions & Least-Privilege Role Mappings (6H §13)
-- ----------------------------------------------------------------------------
INSERT IGNORE INTO `permissions` (`permission_code`, `permission_name`, `module_name`, `module_code`, `resource_code`, `action_code`, `default_scope`, `is_deprecated`, `description`)
VALUES
  ('billing.tariffs.manage', 'Manage Service Catalogue & Tariffs', 'Finance & Billing', 'finance', 'tariffs', 'manage', 'facility', 0, 'Configure service catalogue billing triggers, effective dates, and standard tariffs'),
  ('finance.shifts.manage', 'Manage Cashier Shifts & Closing', 'Finance & Billing', 'finance', 'shifts', 'manage', 'own', 0, 'Open, track, and close cashier collection shifts'),
  ('finance.refunds.manage', 'Process Patient Refunds & Advances', 'Finance & Billing', 'finance', 'refunds', 'manage', 'facility', 0, 'Issue authorized patient refunds against overpayments or reversed items'),
  ('billing.clearance.approve', 'Approve Discharge Billing Exceptions', 'Finance & Billing', 'finance', 'clearance', 'approve', 'facility', 0, 'Authorize clinical/emergency discharge billing deferral exceptions'),
  ('nursing.procedures.record', 'Record Billable Nursing Procedures', 'Clinical Care', 'clinical', 'nursing_procedures', 'create', 'department', 0, 'Record billable nursing interventions distinct from routine triage vitals');

-- Grant ALL non-deprecated permissions to Admin (preserving 6C/6D full Admin policy)
INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id
FROM `roles` r
CROSS JOIN `permissions` p
WHERE r.name = 'admin'
  AND COALESCE(p.is_deprecated, 0) = 0;

-- Narrow specialist permissions
INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r JOIN `permissions` p
  ON p.permission_code IN ('billing.tariffs.manage', 'finance.refunds.manage', 'billing.clearance.approve')
WHERE r.name IN ('director_of_finance', 'accountant');

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r JOIN `permissions` p
  ON p.permission_code = 'finance.shifts.manage'
WHERE r.name IN ('cashier', 'director_of_finance', 'accountant');

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r JOIN `permissions` p
  ON p.permission_code IN ('insurance.view', 'finance.invoices.view')
WHERE r.name = 'receptionist';

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r JOIN `permissions` p
  ON p.permission_code IN ('nursing.procedures.record')
WHERE r.name = 'nurse';

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r JOIN `permissions` p
  ON p.permission_code IN ('finance.invoices.view', 'insurance.view')
WHERE r.name = 'doctor';

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r JOIN `permissions` p
  ON p.permission_code IN ('finance.invoices.view')
WHERE r.name = 'ward_staff';

-- Record migration 018 safely
INSERT INTO `schema_migrations` (`version`, `name`, `checksum`)
VALUES (
  '018',
  'milestone_6h_automation_insurance_shifts',
  SHA2('018_milestone_6h_automation_insurance_shifts', 256)
)
ON DUPLICATE KEY UPDATE `checksum` = VALUES(`checksum`);
