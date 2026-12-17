-- MEDLINK Migration 022: R1 Two-Person Executive Approval for Director MFA Reset
-- Target: medlink_test only. Never apply to production `medlink`.
-- Additive migration: creates `mfa_reset_requests` for independent executive approval
-- before any Director of Finance MFA credential can be reset.
-- Rollback (if needed in test): DROP TABLE IF EXISTS mfa_reset_requests;

DELIMITER //
BEGIN NOT ATOMIC
  IF BINARY COALESCE(DATABASE(), '') <> BINARY 'medlink_test' THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 022 refused: active database must be medlink_test';
  END IF;

  CREATE TABLE IF NOT EXISTS mfa_reset_requests (
    id BIGINT(20) NOT NULL AUTO_INCREMENT,
    request_no VARCHAR(32) NOT NULL,
    target_user_id INT(11) NOT NULL,
    requested_by INT(11) NOT NULL,
    reason VARCHAR(255) NOT NULL,
    status ENUM('pending','approved','rejected','executed','cancelled') NOT NULL DEFAULT 'pending',
    approved_by INT(11) DEFAULT NULL,
    approved_at DATETIME DEFAULT NULL,
    decision_reason VARCHAR(500) DEFAULT NULL,
    expires_at DATETIME NOT NULL,
    executed_by INT(11) DEFAULT NULL,
    executed_at DATETIME DEFAULT NULL,
    cancelled_by INT(11) DEFAULT NULL,
    cancelled_at DATETIME DEFAULT NULL,
    cancellation_reason VARCHAR(255) DEFAULT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_mrr_request_no (request_no),
    KEY idx_mrr_target_status (target_user_id, status),
    KEY idx_mrr_status_created (status, created_at),
    CONSTRAINT fk_mrr_target FOREIGN KEY (target_user_id) REFERENCES users (id),
    CONSTRAINT fk_mrr_requester FOREIGN KEY (requested_by) REFERENCES users (id),
    CONSTRAINT fk_mrr_approver FOREIGN KEY (approved_by) REFERENCES users (id),
    CONSTRAINT fk_mrr_executor FOREIGN KEY (executed_by) REFERENCES users (id),
    CONSTRAINT fk_mrr_canceller FOREIGN KEY (cancelled_by) REFERENCES users (id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

  INSERT INTO schema_migrations (version, name, checksum)
  SELECT '022', 'r1_mfa_reset_two_person', COALESCE(@m022_source_sha256, SHA2('022_r1_mfa_reset_two_person', 256))
  WHERE NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '022');
END//
DELIMITER ;
