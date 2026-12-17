-- MEDLINK Migration 020: R1 Refund Requests & Director-of-Finance-Only Approval
-- Target: medlink_test only. Never apply to production `medlink`.
-- Additive migration:
--   1. Creates `refund_requests` for two-stage refund submission, Finance Manager review,
--      Director of Finance independent approval/rejection, and locked execution.
--   2. Seeds dedicated `finance_manager` role with minimum review/reporting permissions
--      (no `finance.approve`, no `finance.refunds.manage`, no executive privileges).
--   3. Uses nullable `facility_id` because `facilities` currently has 0 rows.

DELIMITER //
BEGIN NOT ATOMIC
  IF BINARY COALESCE(DATABASE(), '') <> BINARY 'medlink_test' THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 020 refused: active database must be medlink_test';
  END IF;

  CREATE TABLE IF NOT EXISTS refund_requests (
    id BIGINT(20) NOT NULL AUTO_INCREMENT,
    request_no VARCHAR(32) NOT NULL,
    payment_id INT(11) NOT NULL,
    invoice_id INT(11) NOT NULL,
    patient_id INT(11) NOT NULL,
    facility_id INT(11) DEFAULT NULL,
    requested_amount DECIMAL(12,2) NOT NULL,
    refund_method ENUM('cash','momo','airtel','card','bank') NOT NULL DEFAULT 'cash',
    reason VARCHAR(255) NOT NULL,
    supporting_info TEXT DEFAULT NULL,
    is_exceptional TINYINT(1) NOT NULL DEFAULT 0,
    client_request_id VARCHAR(64) DEFAULT NULL,
    status ENUM('pending_approval','approved','rejected','executed','cancelled') NOT NULL DEFAULT 'pending_approval',
    requested_by INT(11) NOT NULL,
    requested_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    reviewed_by INT(11) DEFAULT NULL,
    reviewed_at DATETIME DEFAULT NULL,
    review_notes VARCHAR(500) DEFAULT NULL,
    approved_by INT(11) DEFAULT NULL,
    approved_at DATETIME DEFAULT NULL,
    decision_reason VARCHAR(500) DEFAULT NULL,
    executed_by INT(11) DEFAULT NULL,
    executed_at DATETIME DEFAULT NULL,
    executed_payment_id INT(11) DEFAULT NULL,
    cancelled_by INT(11) DEFAULT NULL,
    cancelled_at DATETIME DEFAULT NULL,
    cancellation_reason VARCHAR(255) DEFAULT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_rr_request_no (request_no),
    UNIQUE KEY uq_rr_client_request (client_request_id),
    UNIQUE KEY uq_rr_executed_payment (executed_payment_id),
    KEY idx_rr_status_req (status, requested_at),
    KEY idx_rr_payment (payment_id, status),
    KEY idx_rr_invoice (invoice_id),
    KEY idx_rr_patient (patient_id),
    KEY idx_rr_facility (facility_id),
    KEY idx_rr_requester (requested_by),
    CONSTRAINT fk_rr_payment FOREIGN KEY (payment_id) REFERENCES payments (id),
    CONSTRAINT fk_rr_invoice FOREIGN KEY (invoice_id) REFERENCES invoices (id),
    CONSTRAINT fk_rr_patient FOREIGN KEY (patient_id) REFERENCES patients (id),
    CONSTRAINT fk_rr_facility FOREIGN KEY (facility_id) REFERENCES facilities (id),
    CONSTRAINT fk_rr_requester FOREIGN KEY (requested_by) REFERENCES users (id),
    CONSTRAINT fk_rr_reviewer FOREIGN KEY (reviewed_by) REFERENCES users (id),
    CONSTRAINT fk_rr_approver FOREIGN KEY (approved_by) REFERENCES users (id),
    CONSTRAINT fk_rr_executor FOREIGN KEY (executed_by) REFERENCES users (id),
    CONSTRAINT fk_rr_exec_payment FOREIGN KEY (executed_payment_id) REFERENCES payments (id),
    CONSTRAINT fk_rr_canceller FOREIGN KEY (cancelled_by) REFERENCES users (id),
    CONSTRAINT chk_rr_amount_pos CHECK (requested_amount > 0)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

  INSERT IGNORE INTO roles (name, display_name, description, role_category, is_system, facility_id)
  VALUES (
    'finance_manager',
    'Finance Manager',
    'Reviews and prepares refund requests and financial reconciliations without Director approval or executive authority.',
    'finance',
    0,
    NULL
  );

  INSERT IGNORE INTO role_permissions (role_id, permission_id)
  SELECT r.id, p.id
  FROM roles r
  JOIN permissions p ON p.permission_code IN (
    'finance.invoices.view',
    'finance.export',
    'finance.shifts.manage',
    'insurance.view',
    'reports.view'
  )
  WHERE r.name = 'finance_manager';

  INSERT INTO schema_migrations (version, name, checksum)
  SELECT '020', 'r1_refund_requests_director_approval', COALESCE(@m020_source_sha256, SHA2('020_r1_refund_requests_director_approval', 256))
  WHERE NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '020');
END//
DELIMITER ;
