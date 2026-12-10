-- ============================================================================
-- MEDLINK — Migration 002: Milestone 6 Stage C2B (Phase 1 Collation + Phase 2 DDL)
-- ============================================================================
-- Authoritative Specification: docs/MILESTONE_6B_ARCHITECTURE_PROPOSAL.md
-- Target Engine / Version:     InnoDB / MariaDB 10.4.28
-- Target Character Set:        utf8mb4 / utf8mb4_unicode_ci
-- Pre-Execution Baseline:      medlink_test (34 tables, 42 foreign keys)
-- Expected Post-C2B State:     medlink_test (48 tables, 106 foreign keys)
-- Preserved Rollback Backup:   database/backups/medlink_test_stage_c2a_20261208_110558.sql
--                              (SHA-256: 8546c3b61e248d8f9aff9c477a4627dccbb6cb5dfdb46da9749ce8bbfb4273bf)
--
-- SAFETY & TRANSACTION WARNING:
-- 1. GENERATE AND REVIEW ONLY — DO NOT EXECUTE WITHOUT EXPLICIT AUTHORIZATION.
-- 2. Execute ONLY against verified `medlink_test` (NEVER against production `medlink`).
-- 3. MariaDB 10.4.28 issues an IMPLICIT COMMIT before every DDL statement (`ALTER TABLE`,
--    `CREATE TABLE`). This migration is NOT transactionally atomic/reversible; mid-script
--    failure leaves preceding statements committed and requires restoring the C2A snapshot.
-- 4. Shorthand omissions in `MILESTONE_6B_ARCHITECTURE_PROPOSAL.md` Sec 1.1 (`B1-B14`
--    nullability on `stores`, `sod_conflict_rules`, `approval_*`, `patient_*`, `break_glass_overrides`,
--    and inline `CONSTRAINT` / `AUTO_INCREMENT` / backing FK index names) are explicitly flagged
--    where standardized from Sec 1.1 / `facilities` conventions so review confirms every detail.
-- ============================================================================


-- ============================================================================
-- GROUP A (A1–A6): Collation Harmonization (utf8mb4_general_ci -> utf8mb4_unicode_ci)
-- Parent-before-child ordering per Phase 1 specification (`L315`)
-- ============================================================================

-- A1: permissions (11 existing rows; parent of role_permissions)
ALTER TABLE `permissions`
  CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- A2: wards (0 existing rows; parent of beds)
ALTER TABLE `wards`
  CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- A3: beds (0 existing rows; child of wards via fk_beds_ward)
ALTER TABLE `beds`
  CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- A4: role_permissions (11 existing rows; child of roles & permissions)
ALTER TABLE `role_permissions`
  CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- A5: appointments (0 existing rows)
ALTER TABLE `appointments`
  CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- A6: admissions (0 existing rows)
ALTER TABLE `admissions`
  CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;


-- ============================================================================
-- GROUP B (B1–B14): New Tables (14 tables, 45 foreign keys)
-- Topological FK dependency order (`L316`); excludes C2A `schema_migrations` & `facilities`
-- ============================================================================

-- B1: stores (2 FKs; facility_id is NOT NULL so no partial-NULL CHECK is needed)
CREATE TABLE `stores` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `facility_id` INT(11) NOT NULL,
  `department_id` INT(11) NULL DEFAULT NULL,
  `code` VARCHAR(32) NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `store_type` ENUM('main','clinical','pharmacy','lab_reagent') NOT NULL,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_store_fac_code` (`facility_id`, `code`),
  UNIQUE KEY `uq_store_id_fac` (`id`, `facility_id`),
  KEY `idx_store_dept_fac` (`department_id`, `facility_id`),
  CONSTRAINT `fk_stores_facility` FOREIGN KEY (`facility_id`) REFERENCES `facilities` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_stores_dept_fac` FOREIGN KEY (`department_id`, `facility_id`) REFERENCES `departments` (`id`, `facility_id`) ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- B2: user_permission_denies (5 FKs, 2 CHECKs)
CREATE TABLE `user_permission_denies` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `user_id` INT(11) NOT NULL,
  `permission_id` INT(11) NOT NULL,
  `facility_id` INT(11) NULL DEFAULT NULL,
  `scope_key` INT(11) AS (COALESCE(`facility_id`, 0)) PERSISTENT,
  `active_revoked_token` INT(11) NOT NULL DEFAULT 0,
  `reason` VARCHAR(255) NOT NULL,
  `valid_from` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `valid_until` DATETIME NULL DEFAULT NULL,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `created_by` INT(11) NOT NULL,
  `revoked_by` INT(11) NULL DEFAULT NULL,
  `revoked_at` DATETIME NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_upd_active` (`user_id`, `permission_id`, `scope_key`, `active_revoked_token`),
  KEY `idx_upd_lookup` (`user_id`, `is_active`),
  KEY `idx_upd_perm` (`permission_id`),
  KEY `idx_upd_fac` (`facility_id`),
  KEY `idx_upd_created_by` (`created_by`),
  KEY `idx_upd_revoked_by` (`revoked_by`),
  CONSTRAINT `chk_upd_valid` CHECK (`valid_until` IS NULL OR `valid_until` > `valid_from`),
  CONSTRAINT `chk_upd_revoked` CHECK ((`is_active` = 1 AND `active_revoked_token` = 0 AND `revoked_at` IS NULL) OR (`is_active` = 0 AND `active_revoked_token` > 0 AND `revoked_at` IS NOT NULL)),
  CONSTRAINT `fk_upd_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_upd_created_by` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_upd_revoked_by` FOREIGN KEY (`revoked_by`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_upd_permission` FOREIGN KEY (`permission_id`) REFERENCES `permissions` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_upd_facility` FOREIGN KEY (`facility_id`) REFERENCES `facilities` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- B3: revoked_tokens (1 FK)
CREATE TABLE `revoked_tokens` (
  `jti` CHAR(36) NOT NULL,
  `user_id` INT(11) NOT NULL,
  `expires_at` DATETIME NOT NULL,
  `revoked_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`jti`),
  KEY `idx_rt_exp` (`expires_at`),
  KEY `idx_rt_user` (`user_id`),
  CONSTRAINT `fk_rt_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- B4: sod_conflict_rules (2 FKs)
CREATE TABLE `sod_conflict_rules` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `rule_code` VARCHAR(64) NOT NULL,
  `rule_type` ENUM('static_role_pair','static_perm_pair','dynamic_tx_step') NOT NULL,
  `left_role_id` INT(11) NULL DEFAULT NULL,
  `right_role_id` INT(11) NULL DEFAULT NULL,
  `left_permission_code` VARCHAR(100) NULL DEFAULT NULL,
  `right_permission_code` VARCHAR(100) NULL DEFAULT NULL,
  `transaction_type` VARCHAR(64) NULL DEFAULT NULL,
  `scope_level` ENUM('global','facility','department') NOT NULL,
  `enforcement_mode` ENUM('block','warn_override') NOT NULL DEFAULT 'block',
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_scr_rule_code` (`rule_code`),
  KEY `idx_scr_active` (`rule_type`, `is_active`),
  KEY `idx_scr_left_role` (`left_role_id`),
  KEY `idx_scr_right_role` (`right_role_id`),
  CONSTRAINT `fk_scr_left_role` FOREIGN KEY (`left_role_id`) REFERENCES `roles` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_scr_right_role` FOREIGN KEY (`right_role_id`) REFERENCES `roles` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- B5: approval_workflows (2 FKs, 1 CHECK: chk_aw_fac_dept preserved)
CREATE TABLE `approval_workflows` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `workflow_family_id` INT(11) NOT NULL,
  `version_no` INT(11) NOT NULL DEFAULT 1,
  `facility_id` INT(11) NULL DEFAULT NULL,
  `department_id` INT(11) NULL DEFAULT NULL,
  `transaction_type` VARCHAR(64) NOT NULL,
  `min_amount` DECIMAL(18,2) NULL DEFAULT NULL,
  `max_amount` DECIMAL(18,2) NULL DEFAULT NULL,
  `currency` CHAR(3) NOT NULL DEFAULT 'RWF',
  `priority` INT(11) NOT NULL DEFAULT 100,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_aw_ver` (`workflow_family_id`, `version_no`),
  KEY `idx_aw_match` (`transaction_type`, `facility_id`, `is_active`, `priority`),
  KEY `idx_aw_fac` (`facility_id`),
  KEY `idx_aw_dept_fac` (`department_id`, `facility_id`),
  CONSTRAINT `chk_aw_fac_dept` CHECK (`facility_id` IS NOT NULL OR `department_id` IS NULL),
  CONSTRAINT `fk_aw_facility` FOREIGN KEY (`facility_id`) REFERENCES `facilities` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_aw_dept_fac` FOREIGN KEY (`department_id`, `facility_id`) REFERENCES `departments` (`id`, `facility_id`) ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- B6: approval_groups (1 FK)
CREATE TABLE `approval_groups` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `facility_id` INT(11) NULL DEFAULT NULL,
  `fac_key` INT(11) AS (COALESCE(`facility_id`, 0)) PERSISTENT,
  `code` VARCHAR(64) NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `min_quorum` INT(11) NOT NULL DEFAULT 1,
  `requires_coi_declaration` TINYINT(1) NOT NULL DEFAULT 0,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_ag_fac_code` (`fac_key`, `code`),
  KEY `idx_ag_fac` (`facility_id`),
  CONSTRAINT `fk_ag_facility` FOREIGN KEY (`facility_id`) REFERENCES `facilities` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- B7: approval_group_members (3 FKs, 2 CHECKs)
CREATE TABLE `approval_group_members` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `group_id` INT(11) NOT NULL,
  `user_id` INT(11) NOT NULL,
  `active_revoked_token` INT(11) NOT NULL DEFAULT 0,
  `valid_from` DATETIME NOT NULL,
  `valid_until` DATETIME NULL DEFAULT NULL,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `revoked_by` INT(11) NULL DEFAULT NULL,
  `revoked_at` DATETIME NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_agm_active` (`group_id`, `user_id`, `active_revoked_token`),
  KEY `idx_agm_user` (`user_id`, `is_active`),
  KEY `idx_agm_revoked_by` (`revoked_by`),
  CONSTRAINT `chk_agm_valid` CHECK (`valid_until` IS NULL OR `valid_until` > `valid_from`),
  CONSTRAINT `chk_agm_revoked` CHECK ((`is_active` = 1 AND `active_revoked_token` = 0 AND `revoked_at` IS NULL) OR (`is_active` = 0 AND `active_revoked_token` > 0 AND `revoked_at` IS NOT NULL)),
  CONSTRAINT `fk_agm_group` FOREIGN KEY (`group_id`) REFERENCES `approval_groups` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_agm_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_agm_revoked_by` FOREIGN KEY (`revoked_by`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- B8: approval_workflow_steps (3 FKs)
CREATE TABLE `approval_workflow_steps` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `workflow_id` INT(11) NOT NULL,
  `step_order` INT(11) NOT NULL,
  `approver_role_id` INT(11) NULL DEFAULT NULL,
  `approver_permission_code` VARCHAR(100) NULL DEFAULT NULL,
  `approval_group_id` INT(11) NULL DEFAULT NULL,
  `required_quorum` INT(11) NOT NULL DEFAULT 1,
  `scope_match` ENUM('same_department','same_facility','org_wide') NOT NULL,
  `sla_hours` INT(11) NULL DEFAULT NULL,
  `allow_self_approval` TINYINT(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_aws_step` (`workflow_id`, `step_order`),
  KEY `idx_aws_role` (`approver_role_id`),
  KEY `idx_aws_group` (`approval_group_id`),
  CONSTRAINT `fk_aws_workflow` FOREIGN KEY (`workflow_id`) REFERENCES `approval_workflows` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_aws_role` FOREIGN KEY (`approver_role_id`) REFERENCES `roles` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_aws_group` FOREIGN KEY (`approval_group_id`) REFERENCES `approval_groups` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- B9: approval_requests (4 FKs, 1 CHECK)
CREATE TABLE `approval_requests` (
  `id` BIGINT(20) NOT NULL AUTO_INCREMENT,
  `workflow_id` INT(11) NOT NULL,
  `workflow_snapshot_json` LONGTEXT NOT NULL,
  `facility_id` INT(11) NOT NULL,
  `department_id` INT(11) NULL DEFAULT NULL,
  `transaction_type` VARCHAR(64) NOT NULL,
  `entity_table` VARCHAR(64) NOT NULL,
  `entity_id` BIGINT(20) NOT NULL,
  `active_request_token` BIGINT(20) NOT NULL DEFAULT 0,
  `cycle_no` INT(11) NOT NULL DEFAULT 1,
  `initiator_user_id` INT(11) NOT NULL,
  `amount` DECIMAL(18,2) NULL DEFAULT NULL,
  `status` ENUM('pending','in_progress','approved','rejected','cancelled','expired') NOT NULL,
  `current_step_order` INT(11) NOT NULL DEFAULT 1,
  `decided_at` DATETIME NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_ar_active_entity` (`transaction_type`, `entity_table`, `entity_id`, `active_request_token`),
  KEY `idx_ar_fac_status` (`facility_id`, `status`, `current_step_order`),
  KEY `idx_ar_workflow` (`workflow_id`),
  KEY `idx_ar_dept_fac` (`department_id`, `facility_id`),
  KEY `idx_ar_initiator` (`initiator_user_id`),
  CONSTRAINT `chk_ar_snapshot_json` CHECK (json_valid(`workflow_snapshot_json`)),
  CONSTRAINT `fk_ar_workflow` FOREIGN KEY (`workflow_id`) REFERENCES `approval_workflows` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_ar_facility` FOREIGN KEY (`facility_id`) REFERENCES `facilities` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_ar_dept_fac` FOREIGN KEY (`department_id`, `facility_id`) REFERENCES `departments` (`id`, `facility_id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_ar_initiator` FOREIGN KEY (`initiator_user_id`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- B10: approval_actions (4 FKs)
CREATE TABLE `approval_actions` (
  `id` BIGINT(20) NOT NULL AUTO_INCREMENT,
  `request_id` BIGINT(20) NOT NULL,
  `cycle_no` INT(11) NOT NULL DEFAULT 1,
  `step_id` INT(11) NOT NULL,
  `actor_user_id` INT(11) NOT NULL,
  `delegated_from_user_id` INT(11) NULL DEFAULT NULL,
  `action` ENUM('approve','reject','return','escalate','coi_declare','coi_recuse') NOT NULL,
  `comment` VARCHAR(500) NULL DEFAULT NULL,
  `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_aa_actor_cycle` (`request_id`, `cycle_no`, `step_id`, `actor_user_id`, `action`),
  KEY `idx_aa_req_time` (`request_id`, `created_at`),
  KEY `idx_aa_step` (`step_id`),
  KEY `idx_aa_actor` (`actor_user_id`),
  KEY `idx_aa_delegated_from` (`delegated_from_user_id`),
  CONSTRAINT `fk_aa_request` FOREIGN KEY (`request_id`) REFERENCES `approval_requests` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_aa_step` FOREIGN KEY (`step_id`) REFERENCES `approval_workflow_steps` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_aa_actor` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_aa_delegated_from` FOREIGN KEY (`delegated_from_user_id`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- B11: approval_delegations (6 FKs, 1 CHECK)
CREATE TABLE `approval_delegations` (
  `id` BIGINT(20) NOT NULL AUTO_INCREMENT,
  `delegator_user_id` INT(11) NOT NULL,
  `delegate_user_id` INT(11) NOT NULL,
  `facility_id` INT(11) NOT NULL,
  `department_id` INT(11) NULL DEFAULT NULL,
  `role_id` INT(11) NULL DEFAULT NULL,
  `transaction_type` VARCHAR(64) NULL DEFAULT NULL,
  `valid_from` DATETIME NOT NULL,
  `valid_until` DATETIME NOT NULL,
  `approved_by` INT(11) NULL DEFAULT NULL,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  `revoked_at` DATETIME NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_ad_lookup` (`delegate_user_id`, `facility_id`, `is_active`, `valid_from`, `valid_until`),
  KEY `idx_ad_delegator` (`delegator_user_id`),
  KEY `idx_ad_fac` (`facility_id`),
  KEY `idx_ad_dept_fac` (`department_id`, `facility_id`),
  KEY `idx_ad_role` (`role_id`),
  KEY `idx_ad_approved_by` (`approved_by`),
  CONSTRAINT `chk_ad_self_dates` CHECK (`delegator_user_id` <> `delegate_user_id` AND `valid_until` > `valid_from`),
  CONSTRAINT `fk_ad_delegator` FOREIGN KEY (`delegator_user_id`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_ad_delegate` FOREIGN KEY (`delegate_user_id`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_ad_approved_by` FOREIGN KEY (`approved_by`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_ad_facility` FOREIGN KEY (`facility_id`) REFERENCES `facilities` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_ad_dept_fac` FOREIGN KEY (`department_id`, `facility_id`) REFERENCES `departments` (`id`, `facility_id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_ad_role` FOREIGN KEY (`role_id`) REFERENCES `roles` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- B12: patient_portal_accounts (3 FKs)
CREATE TABLE `patient_portal_accounts` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `user_id` INT(11) NOT NULL,
  `patient_id` INT(11) NOT NULL,
  `verification_method` ENUM('staff_kyc','nida_otp','upid_otp') NOT NULL,
  `verified_by` INT(11) NULL DEFAULT NULL,
  `verified_at` DATETIME NULL DEFAULT NULL,
  `is_active` TINYINT(1) NOT NULL DEFAULT 1,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_ppa_user` (`user_id`),
  UNIQUE KEY `uq_ppa_patient` (`patient_id`),
  KEY `idx_ppa_verified_by` (`verified_by`),
  CONSTRAINT `fk_ppa_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_ppa_patient` FOREIGN KEY (`patient_id`) REFERENCES `patients` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_ppa_verified_by` FOREIGN KEY (`verified_by`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- B13: patient_guardians (4 FKs, 3 CHECKs)
CREATE TABLE `patient_guardians` (
  `id` INT(11) NOT NULL AUTO_INCREMENT,
  `guardian_user_id` INT(11) NOT NULL,
  `patient_id` INT(11) NOT NULL,
  `relationship` ENUM('parent','legal_guardian','spouse','caregiver','emergency_proxy') NOT NULL,
  `legal_basis` ENUM('self_consent','parent_minor','court_legal_guardian','medical_power_of_attorney','emergency_designated') NOT NULL,
  `scope_mask` LONGTEXT NULL DEFAULT NULL,
  `consent_doc_path` VARCHAR(255) NULL DEFAULT NULL,
  `consent_status` ENUM('pending','active','revoked','expired') NOT NULL,
  `valid_from` DATETIME NOT NULL,
  `expires_at` DATETIME NULL DEFAULT NULL,
  `granted_by` INT(11) NULL DEFAULT NULL,
  `revoked_by` INT(11) NULL DEFAULT NULL,
  `revoked_at` DATETIME NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_pg_guardian` (`guardian_user_id`, `patient_id`, `consent_status`),
  KEY `idx_pg_patient` (`patient_id`, `consent_status`),
  KEY `idx_pg_granted_by` (`granted_by`),
  KEY `idx_pg_revoked_by` (`revoked_by`),
  CONSTRAINT `chk_pg_scope_json` CHECK (json_valid(`scope_mask`)),
  CONSTRAINT `chk_pg_active_scope` CHECK (`consent_status` <> 'active' OR `scope_mask` IS NOT NULL),
  CONSTRAINT `chk_pg_expires` CHECK (`expires_at` IS NULL OR `expires_at` > `valid_from`),
  CONSTRAINT `fk_pg_guardian` FOREIGN KEY (`guardian_user_id`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_pg_granted_by` FOREIGN KEY (`granted_by`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_pg_revoked_by` FOREIGN KEY (`revoked_by`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_pg_patient` FOREIGN KEY (`patient_id`) REFERENCES `patients` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- B14: break_glass_overrides (5 FKs, 1 CHECK)
CREATE TABLE `break_glass_overrides` (
  `id` BIGINT(20) NOT NULL AUTO_INCREMENT,
  `facility_id` INT(11) NOT NULL,
  `visit_id` INT(11) NULL DEFAULT NULL,
  `patient_id` INT(11) NOT NULL,
  `actor_user_id` INT(11) NOT NULL,
  `override_type` ENUM('emergency_billing','cross_dept_chart','cross_facility_chart') NOT NULL,
  `clinical_reason` VARCHAR(255) NOT NULL,
  `expires_at` DATETIME NOT NULL,
  `reviewed_by` INT(11) NULL DEFAULT NULL,
  `reviewed_at` DATETIME NULL DEFAULT NULL,
  `review_status` ENUM('pending','confirmed','flagged') NOT NULL DEFAULT 'pending',
  PRIMARY KEY (`id`),
  KEY `idx_bgo_review` (`facility_id`, `review_status`, `expires_at`),
  KEY `idx_bgo_visit` (`visit_id`),
  KEY `idx_bgo_patient` (`patient_id`),
  KEY `idx_bgo_actor` (`actor_user_id`),
  KEY `idx_bgo_reviewed_by` (`reviewed_by`),
  CONSTRAINT `chk_bgo_reviewer` CHECK (`reviewed_by` IS NULL OR `reviewed_by` <> `actor_user_id`),
  CONSTRAINT `fk_bgo_facility` FOREIGN KEY (`facility_id`) REFERENCES `facilities` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_bgo_visit` FOREIGN KEY (`visit_id`) REFERENCES `visits` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_bgo_patient` FOREIGN KEY (`patient_id`) REFERENCES `patients` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_bgo_actor` FOREIGN KEY (`actor_user_id`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  CONSTRAINT `fk_bgo_reviewed_by` FOREIGN KEY (`reviewed_by`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


-- ============================================================================
-- GROUP C (C1–C17): Existing Canonical Table Alterations (17 tables, 19 FKs, 1 CHECK)
-- All new columns nullable with DEFAULT NULL so MariaDB 10.4.28 leaves pre-existing
-- rows NULL until Phase 3 backfill; excludes C2A `departments` & Phase 4 `user_roles`.
-- ============================================================================

-- C1: users (1 existing row; 1 FK; token_version & sync CHECK deferred to Phase 3/4)
ALTER TABLE `users`
  ADD COLUMN `user_type` ENUM('staff','patient','guardian') NULL DEFAULT NULL,
  ADD COLUMN `primary_facility_id` INT(11) NULL DEFAULT NULL,
  ADD COLUMN `account_status` ENUM('active','inactive','suspended','expired') NULL DEFAULT NULL,
  ADD COLUMN `access_expires_at` DATETIME NULL DEFAULT NULL,
  ADD COLUMN `mfa_enabled` TINYINT(1) NULL DEFAULT NULL,
  ADD KEY `idx_users_prim_fac` (`primary_facility_id`),
  ADD KEY `idx_users_status` (`account_status`, `is_active`, `access_expires_at`),
  ADD CONSTRAINT `fk_users_primary_facility` FOREIGN KEY (`primary_facility_id`) REFERENCES `facilities` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT;

-- C2: roles (8 existing rows; 1 FK)
ALTER TABLE `roles`
  ADD COLUMN `display_name` VARCHAR(100) NULL DEFAULT NULL,
  ADD COLUMN `role_category` ENUM('system','executive','clinical','finance','hr','inventory','assets','admin_ops','audit','portal') NULL DEFAULT NULL,
  ADD COLUMN `is_system` TINYINT(1) NULL DEFAULT NULL,
  ADD COLUMN `facility_id` INT(11) NULL DEFAULT NULL,
  ADD KEY `idx_roles_sys_fac` (`is_system`, `facility_id`),
  ADD KEY `idx_roles_fac` (`facility_id`),
  ADD CONSTRAINT `fk_roles_facility` FOREIGN KEY (`facility_id`) REFERENCES `facilities` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT;

-- C3: permissions (11 existing rows; 0 FKs)
ALTER TABLE `permissions`
  ADD COLUMN `module_code` VARCHAR(50) NULL DEFAULT NULL,
  ADD COLUMN `resource_code` VARCHAR(60) NULL DEFAULT NULL,
  ADD COLUMN `action_code` VARCHAR(30) NULL DEFAULT NULL,
  ADD COLUMN `default_scope` ENUM('own','assigned','proxy','department','store','facility','org_wide') NULL DEFAULT NULL,
  ADD COLUMN `is_deprecated` TINYINT(1) NULL DEFAULT NULL,
  ADD KEY `idx_perm_mod_res` (`module_code`, `resource_code`, `action_code`);

-- C4: role_permissions (11 existing rows; 1 FK; TIMESTAMP NULL DEFAULT NULL preserves historical grants)
ALTER TABLE `role_permissions`
  ADD COLUMN `granted_by` INT(11) NULL DEFAULT NULL,
  ADD COLUMN `created_at` TIMESTAMP NULL DEFAULT NULL,
  ADD KEY `idx_rp_granted_by` (`granted_by`),
  ADD CONSTRAINT `fk_rp_granted_by` FOREIGN KEY (`granted_by`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT;

-- C5: wards (0 existing rows; 1 FK; composite dept FK deferred to Phase 3 post-backfill)
ALTER TABLE `wards`
  ADD COLUMN `facility_id` INT(11) NULL DEFAULT NULL,
  ADD KEY `idx_wards_fac` (`facility_id`),
  ADD CONSTRAINT `fk_wards_facility` FOREIGN KEY (`facility_id`) REFERENCES `facilities` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT;

-- C6: beds (0 existing rows; 1 FK; composite ward FK & RESTRICT tighten deferred to Phase 3)
ALTER TABLE `beds`
  ADD COLUMN `facility_id` INT(11) NULL DEFAULT NULL,
  ADD KEY `idx_beds_fac` (`facility_id`),
  ADD CONSTRAINT `fk_beds_facility` FOREIGN KEY (`facility_id`) REFERENCES `facilities` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT;

-- C7: patients (0 existing rows; 1 FK)
ALTER TABLE `patients`
  ADD COLUMN `registered_facility_id` INT(11) NULL DEFAULT NULL,
  ADD KEY `idx_patients_reg_fac` (`registered_facility_id`, `id`),
  ADD CONSTRAINT `fk_patients_reg_facility` FOREIGN KEY (`registered_facility_id`) REFERENCES `facilities` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT;

-- C8: patient_documents (0 existing rows; 1 FK; baseline uploaded_by FK deferred to Phase 3)
ALTER TABLE `patient_documents`
  ADD COLUMN `facility_id` INT(11) NULL DEFAULT NULL,
  ADD COLUMN `confidentiality_level` ENUM('standard','restricted','confidential','sealed') NULL DEFAULT NULL,
  ADD KEY `idx_pdoc_fac_conf` (`facility_id`, `confidentiality_level`, `patient_id`),
  ADD CONSTRAINT `fk_pdoc_facility` FOREIGN KEY (`facility_id`) REFERENCES `facilities` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT;

-- C9: visits (0 existing rows; 1 FK; baseline admitted_by FK deferred to Phase 3)
ALTER TABLE `visits`
  ADD COLUMN `facility_id` INT(11) NULL DEFAULT NULL,
  ADD KEY `idx_visits_fac_status` (`facility_id`, `status`, `created_at`),
  ADD CONSTRAINT `fk_visits_facility` FOREIGN KEY (`facility_id`) REFERENCES `facilities` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT;

-- C10: appointments (0 existing rows; 1 FK; baseline FKs & composite dept FK deferred to Phase 3)
ALTER TABLE `appointments`
  ADD COLUMN `facility_id` INT(11) NULL DEFAULT NULL,
  ADD KEY `idx_appt_fac_date_stat` (`facility_id`, `appointment_date`, `status`),
  ADD KEY `idx_appt_doc` (`doctor_id`, `appointment_date`),
  ADD CONSTRAINT `fk_appt_facility` FOREIGN KEY (`facility_id`) REFERENCES `facilities` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT;

-- C11: prescriptions (0 existing rows; 2 FKs, 1 CHECK: chk_rx_fac_store; baseline actor FKs deferred to Phase 3)
ALTER TABLE `prescriptions`
  ADD COLUMN `facility_id` INT(11) NULL DEFAULT NULL,
  ADD COLUMN `pharmacy_store_id` INT(11) NULL DEFAULT NULL,
  ADD KEY `idx_rx_fac_stat` (`facility_id`, `status`, `dispensed_at`),
  ADD KEY `idx_rx_store_fac` (`pharmacy_store_id`, `facility_id`),
  ADD CONSTRAINT `chk_rx_fac_store` CHECK (`facility_id` IS NOT NULL OR `pharmacy_store_id` IS NULL),
  ADD CONSTRAINT `fk_rx_facility` FOREIGN KEY (`facility_id`) REFERENCES `facilities` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  ADD CONSTRAINT `fk_rx_store_fac` FOREIGN KEY (`pharmacy_store_id`, `facility_id`) REFERENCES `stores` (`id`, `facility_id`) ON UPDATE RESTRICT ON DELETE RESTRICT;

-- C12: service_orders (0 existing rows; 1 FK; baseline result_by FK deferred to Phase 3)
ALTER TABLE `service_orders`
  ADD COLUMN `facility_id` INT(11) NULL DEFAULT NULL,
  ADD KEY `idx_so_fac_stat` (`facility_id`, `status`, `created_at`),
  ADD CONSTRAINT `fk_so_facility` FOREIGN KEY (`facility_id`) REFERENCES `facilities` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT;

-- C13: admissions (0 existing rows; 1 FK; baseline patient_id & composite bed_id FKs deferred to Phase 3)
ALTER TABLE `admissions`
  ADD COLUMN `facility_id` INT(11) NULL DEFAULT NULL,
  ADD KEY `idx_adm_fac_stat` (`facility_id`, `status`, `admitted_at`),
  ADD CONSTRAINT `fk_adm_facility` FOREIGN KEY (`facility_id`) REFERENCES `facilities` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT;

-- C14: transfers (0 existing rows; 3 FKs; baseline referred_by FK deferred to Phase 3)
ALTER TABLE `transfers`
  ADD COLUMN `facility_id` INT(11) NULL DEFAULT NULL,
  ADD COLUMN `transfer_status` ENUM('requested','approved','in_transit','received','cancelled') NULL DEFAULT NULL,
  ADD COLUMN `approved_by` INT(11) NULL DEFAULT NULL,
  ADD COLUMN `received_by` INT(11) NULL DEFAULT NULL,
  ADD COLUMN `received_at` DATETIME NULL DEFAULT NULL,
  ADD KEY `idx_tr_fac_stat` (`facility_id`, `transfer_status`, `decided_at`),
  ADD KEY `idx_tr_approved_by` (`approved_by`),
  ADD KEY `idx_tr_received_by` (`received_by`),
  ADD CONSTRAINT `fk_tr_facility` FOREIGN KEY (`facility_id`) REFERENCES `facilities` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  ADD CONSTRAINT `fk_tr_approved_by` FOREIGN KEY (`approved_by`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT,
  ADD CONSTRAINT `fk_tr_received_by` FOREIGN KEY (`received_by`) REFERENCES `users` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT;

-- C15: invoices (0 existing rows; 1 FK; unique uq_inv_fac_no swap deferred to Phase 3)
ALTER TABLE `invoices`
  ADD COLUMN `facility_id` INT(11) NULL DEFAULT NULL,
  ADD KEY `idx_inv_fac_stat` (`facility_id`, `status`, `created_at`),
  ADD CONSTRAINT `fk_inv_facility` FOREIGN KEY (`facility_id`) REFERENCES `facilities` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT;

-- C16: payments (0 existing rows; 1 FK; unique uq_pay_fac_rcpt swap deferred to Phase 3)
ALTER TABLE `payments`
  ADD COLUMN `facility_id` INT(11) NULL DEFAULT NULL,
  ADD KEY `idx_pay_fac_time` (`facility_id`, `paid_at`),
  ADD CONSTRAINT `fk_pay_facility` FOREIGN KEY (`facility_id`) REFERENCES `facilities` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT;

-- C17: audit_logs (8 existing rows; 1 FK; baseline user_id FK Phase 3; ENUM/hash Phase 4)
ALTER TABLE `audit_logs`
  ADD COLUMN `facility_id` INT(11) NULL DEFAULT NULL,
  ADD KEY `idx_al_fac_time` (`facility_id`, `created_at`),
  ADD KEY `idx_al_action_time` (`action`, `created_at`),
  ADD CONSTRAINT `fk_al_facility` FOREIGN KEY (`facility_id`) REFERENCES `facilities` (`id`) ON UPDATE RESTRICT ON DELETE RESTRICT;
