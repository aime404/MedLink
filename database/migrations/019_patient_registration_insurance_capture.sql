-- MEDLINK Migration 019: Patient Registration Insurance Capture
-- Target: medlink_test only. Run as medlink_tester; never against production `medlink`.
-- This migration is additive. It does not update insurance policy rows or verification grants.
-- The runner must set @m019_source_sha256 to the lowercase SHA-256 of this exact file.
-- Its migration ledger insert is last and intentionally has no duplicate-key update.
--
-- Historical ledger entries are immutable. Migration 017 currently uses a content checksum;
-- migration 018 retains its legacy name checksum. Neither value is changed here.
-- Prerequisites and historical checksums must be checked by the runner before execution.
--
-- Existing member-number columns are accepted only when they already have the exact expected
-- nullable VARCHAR(80) definition. A conflicting definition aborts for manual review.

DELIMITER //
BEGIN NOT ATOMIC
  DECLARE v_count INT DEFAULT 0;

  IF BINARY COALESCE(DATABASE(), '') <> BINARY 'medlink_test' THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 019 refused: database must be medlink_test';
  END IF;

  IF BINARY SUBSTRING_INDEX(CURRENT_USER(), '@', 1) <> BINARY 'medlink_tester' THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 019 refused: restricted medlink_tester account required';
  END IF;

  IF COALESCE(@m019_source_sha256, '') NOT REGEXP '^[0-9a-f]{64}$' THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 019 refused: exact-file SHA-256 was not supplied';
  END IF;

  SELECT COUNT(*) INTO v_count
  FROM information_schema.TABLES
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME IN (
      'patient_insurances', 'visit_insurance_snapshots', 'permissions',
      'roles', 'role_permissions', 'schema_migrations'
    );
  IF v_count <> 6 THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 019 refused: required tables are missing';
  END IF;

  SELECT COUNT(*) INTO v_count
  FROM schema_migrations
  WHERE version = '017'
    AND name = 'milestone_6h_billing_payments_insurance'
    AND checksum = '9721b9f00de3cd8e39cd4bdc8bc6f4c9e3c827761ea1d8ea0d7f66125932c80f';
  IF v_count <> 1 THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 019 refused: migration 017 ledger entry differs from the verified baseline';
  END IF;

  SELECT COUNT(*) INTO v_count
  FROM schema_migrations
  WHERE version = '018'
    AND name = 'milestone_6h_automation_insurance_shifts'
    AND checksum = '3ba6354b7f1a40a89c0586542e2dfee64f01828bc95bb129bd0cc8ef0df0a499';
  IF v_count <> 1 THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 019 refused: migration 018 ledger entry differs from the verified baseline';
  END IF;

  SELECT COUNT(*) INTO v_count
  FROM schema_migrations
  WHERE version = '019';
  IF v_count <> 0 THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 019 refused: version already exists; its checksum will not be overwritten';
  END IF;

  SELECT COUNT(*) INTO v_count
  FROM roles
  WHERE LOWER(name) IN ('admin', 'receptionist');
  IF v_count <> 2 THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 019 refused: expected exactly admin and receptionist roles';
  END IF;

  SELECT COUNT(*) INTO v_count
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND (
      (TABLE_NAME = 'patient_insurances' AND COLUMN_NAME = 'principal_name')
      OR (TABLE_NAME = 'visit_insurance_snapshots' AND COLUMN_NAME = 'policy_number')
    );
  IF v_count <> 2 THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 019 refused: expected insurance anchor columns are missing';
  END IF;

  SELECT COUNT(*) INTO v_count
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'permissions'
    AND COLUMN_NAME IN (
      'permission_code', 'permission_name', 'module_name', 'description',
      'module_code', 'resource_code', 'action_code', 'default_scope', 'is_deprecated'
    );
  IF v_count <> 9 THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 019 refused: permissions schema is not at the expected level';
  END IF;

  SELECT COUNT(*) INTO v_count
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND (
      (TABLE_NAME = 'patient_insurances'
       AND COLUMN_NAME = 'principal_member_number'
       AND NOT (DATA_TYPE = 'varchar' AND CHARACTER_MAXIMUM_LENGTH = 80
                AND IS_NULLABLE = 'YES'))
      OR
      (TABLE_NAME = 'visit_insurance_snapshots'
       AND COLUMN_NAME = 'principal_member_number'
       AND NOT (DATA_TYPE = 'varchar' AND CHARACTER_MAXIMUM_LENGTH = 80
                AND IS_NULLABLE = 'YES'))
    );
  IF v_count <> 0 THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 019 refused: principal_member_number has an unexpected definition';
  END IF;

  SELECT COUNT(*) INTO v_count
  FROM permissions
  WHERE permission_code = 'patients.insurance.manage'
    AND NOT (
      permission_name <=> 'Manage Patient Insurance Registration'
      AND module_name <=> 'Patients'
      AND description <=> 'Capture and update patient insurance membership details during registration and updates; does not grant eligibility verification or claims adjudication.'
      AND module_code <=> 'patients'
      AND resource_code <=> 'insurance'
      AND action_code <=> 'manage'
      AND default_scope <=> 'facility'
      AND is_deprecated <=> 0
    );
  IF v_count <> 0 THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 019 refused: existing permission metadata differs';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM role_permissions rp
    JOIN roles r ON r.id = rp.role_id
    JOIN permissions p ON p.id = rp.permission_id
    WHERE p.permission_code = 'patients.insurance.manage'
      AND LOWER(r.name) NOT IN ('admin', 'receptionist')
  ) THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 019 refused: unexpected role already has this permission';
  END IF;

  ALTER TABLE patient_insurances
    ADD COLUMN IF NOT EXISTS principal_member_number varchar(80) NULL
      AFTER principal_name;

  ALTER TABLE visit_insurance_snapshots
    ADD COLUMN IF NOT EXISTS principal_member_number varchar(80) NULL
      AFTER policy_number;

  INSERT INTO permissions
    (permission_code, permission_name, module_name, description,
     module_code, resource_code, action_code, default_scope, is_deprecated)
  SELECT
    'patients.insurance.manage',
    'Manage Patient Insurance Registration',
    'Patients',
    'Capture and update patient insurance membership details during registration and updates; does not grant eligibility verification or claims adjudication.',
    'patients', 'insurance', 'manage', 'facility', 0
  WHERE NOT EXISTS (
    SELECT 1
    FROM permissions
    WHERE permission_code = 'patients.insurance.manage'
  );

  INSERT INTO role_permissions (role_id, permission_id)
  SELECT r.id, p.id
  FROM roles r
  JOIN permissions p
    ON p.permission_code = 'patients.insurance.manage'
  WHERE LOWER(r.name) IN ('admin', 'receptionist')
    AND NOT EXISTS (
      SELECT 1
      FROM role_permissions rp
      WHERE rp.role_id = r.id AND rp.permission_id = p.id
    );

  SELECT COUNT(*) INTO v_count
  FROM role_permissions rp
  JOIN roles r ON r.id = rp.role_id
  JOIN permissions p ON p.id = rp.permission_id
  WHERE p.permission_code = 'patients.insurance.manage'
    AND LOWER(r.name) IN ('admin', 'receptionist');
  IF v_count <> 2 THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 019 refused: expected grants to admin and receptionist only';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM role_permissions rp
    JOIN roles r ON r.id = rp.role_id
    JOIN permissions p ON p.id = rp.permission_id
    WHERE p.permission_code = 'patients.insurance.manage'
      AND LOWER(r.name) NOT IN ('admin', 'receptionist')
  ) THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 019 refused: unexpected role grant detected';
  END IF;

  INSERT INTO schema_migrations (version, name, checksum)
  VALUES ('019', 'patient_registration_insurance_capture', @m019_source_sha256);
END//
DELIMITER ;
