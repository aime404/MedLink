-- MEDLINK Migration 021: R1 TOTP MFA, Recovery Codes, Step-Up Challenges & Idle Session Tracking
-- Target: medlink_test only. Never apply to production `medlink`.
-- Additive migration:
--   1. `user_mfa_credentials`: AES-256-GCM encrypted TOTP secrets + replay-step tracking.
--   2. `user_mfa_recovery_codes`: single-use hashed recovery codes.
--   3. `mfa_challenges`: short-lived, single-use login & refund-approval step-up challenges.
--   4. `user_sessions`: backend-enforced idle session timeout & revocation tracking.
-- Rollback (if ever needed in test): DROP TABLE user_sessions, mfa_challenges, user_mfa_recovery_codes, user_mfa_credentials;

DELIMITER //
BEGIN NOT ATOMIC
  IF BINARY COALESCE(DATABASE(), '') <> BINARY 'medlink_test' THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 021 refused: active database must be medlink_test';
  END IF;

  CREATE TABLE IF NOT EXISTS user_mfa_credentials (
    id BIGINT(20) NOT NULL AUTO_INCREMENT,
    user_id INT(11) NOT NULL,
    method ENUM('totp') NOT NULL DEFAULT 'totp',
    secret_ciphertext VARBINARY(512) NOT NULL,
    secret_iv VARBINARY(32) NOT NULL,
    secret_auth_tag VARBINARY(32) NOT NULL,
    key_version INT(11) NOT NULL DEFAULT 1,
    status ENUM('pending_enrollment','enabled','disabled') NOT NULL DEFAULT 'pending_enrollment',
    last_verified_step BIGINT(20) DEFAULT NULL,
    enrolled_at DATETIME DEFAULT NULL,
    disabled_at DATETIME DEFAULT NULL,
    disabled_by INT(11) DEFAULT NULL,
    reset_reason VARCHAR(255) DEFAULT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_umc_user (user_id),
    KEY idx_umc_status (status),
    CONSTRAINT fk_umc_user FOREIGN KEY (user_id) REFERENCES users (id),
    CONSTRAINT fk_umc_disabled_by FOREIGN KEY (disabled_by) REFERENCES users (id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

  CREATE TABLE IF NOT EXISTS user_mfa_recovery_codes (
    id BIGINT(20) NOT NULL AUTO_INCREMENT,
    user_id INT(11) NOT NULL,
    code_hash CHAR(64) NOT NULL,
    used_at DATETIME DEFAULT NULL,
    used_ip VARCHAR(45) DEFAULT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_umrc_user_hash (user_id, code_hash),
    KEY idx_umrc_user_unused (user_id, used_at),
    CONSTRAINT fk_umrc_user FOREIGN KEY (user_id) REFERENCES users (id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

  CREATE TABLE IF NOT EXISTS mfa_challenges (
    id BIGINT(20) NOT NULL AUTO_INCREMENT,
    challenge_token CHAR(64) NOT NULL,
    user_id INT(11) NOT NULL,
    purpose ENUM('login','refund_approve','refund_reject','mfa_reset') NOT NULL,
    entity_table VARCHAR(64) DEFAULT NULL,
    entity_id BIGINT(20) DEFAULT NULL,
    intended_action VARCHAR(32) DEFAULT NULL,
    status ENUM('pending','verified','consumed','expired','failed') NOT NULL DEFAULT 'pending',
    attempts INT(11) NOT NULL DEFAULT 0,
    expires_at DATETIME NOT NULL,
    verified_at DATETIME DEFAULT NULL,
    consumed_at DATETIME DEFAULT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_mc_token (challenge_token),
    KEY idx_mc_user_purpose (user_id, purpose, status),
    KEY idx_mc_expires (expires_at),
    CONSTRAINT fk_mc_user FOREIGN KEY (user_id) REFERENCES users (id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

  CREATE TABLE IF NOT EXISTS user_sessions (
    jti CHAR(36) NOT NULL,
    user_id INT(11) NOT NULL,
    last_activity_at DATETIME NOT NULL,
    idle_expires_at DATETIME NOT NULL,
    absolute_expires_at DATETIME NOT NULL,
    status ENUM('active','expired_idle','revoked') NOT NULL DEFAULT 'active',
    revoked_at DATETIME DEFAULT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (jti),
    KEY idx_us_user_status (user_id, status),
    KEY idx_us_idle_exp (idle_expires_at),
    CONSTRAINT fk_us_user FOREIGN KEY (user_id) REFERENCES users (id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

  INSERT INTO schema_migrations (version, name, checksum)
  SELECT '021', 'r1_mfa_and_session_hardening', COALESCE(@m021_source_sha256, SHA2('021_r1_mfa_and_session_hardening', 256))
  WHERE NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '021');
END//
DELIMITER ;
