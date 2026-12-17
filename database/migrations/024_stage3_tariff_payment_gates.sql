-- MEDLINK Migration 024: Stage 3 Tariff-Based Patient Journey & Payment Gates
-- Target: medlink_test only. Never apply to production `medlink`.

DELIMITER //
BEGIN NOT ATOMIC
  IF BINARY COALESCE(DATABASE(), '') <> BINARY 'medlink_test' THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 024 refused: active database must be medlink_test';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'medlink_test' AND table_name = 'patients' AND column_name = 'tariff_group_id'
  ) THEN
    ALTER TABLE patients
      ADD COLUMN tariff_group_id INT(11) DEFAULT NULL AFTER nationality_group,
      ADD CONSTRAINT fk_pat_tariff_group FOREIGN KEY (tariff_group_id) REFERENCES tariff_groups (id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'medlink_test' AND table_name = 'visits' AND column_name = 'tariff_level'
  ) THEN
    ALTER TABLE visits
      ADD COLUMN tariff_level TINYINT(1) NOT NULL DEFAULT 1 AFTER payer_type,
      ADD COLUMN payment_gate_enforced TINYINT(1) NOT NULL DEFAULT 0 AFTER tariff_level,
      ADD COLUMN is_emergency_exception TINYINT(1) NOT NULL DEFAULT 0 AFTER payment_gate_enforced,
      ADD COLUMN emergency_authorized_by INT(11) DEFAULT NULL AFTER is_emergency_exception,
      ADD COLUMN emergency_authorized_at DATETIME DEFAULT NULL AFTER emergency_authorized_by,
      ADD COLUMN emergency_reason VARCHAR(255) DEFAULT NULL AFTER emergency_authorized_at,
      ADD CONSTRAINT fk_vis_emerg_auth_by FOREIGN KEY (emergency_authorized_by) REFERENCES users (id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'medlink_test' AND table_name = 'service_orders' AND column_name = 'payment_gate_status'
  ) THEN
    ALTER TABLE service_orders
      ADD COLUMN payment_gate_status ENUM(
        'awaiting_payment',
        'partially_paid',
        'payment_confirmed',
        'insurance_authorization_pending',
        'insurance_authorized',
        'released_for_service',
        'emergency_exception',
        'blocked'
      ) NOT NULL DEFAULT 'awaiting_payment' AFTER status,
      ADD COLUMN gate_cleared_by INT(11) DEFAULT NULL AFTER payment_gate_status,
      ADD COLUMN gate_cleared_at DATETIME DEFAULT NULL AFTER gate_cleared_by,
      ADD COLUMN gate_notes VARCHAR(255) DEFAULT NULL AFTER gate_cleared_at,
      ADD CONSTRAINT fk_so_gate_cleared_by FOREIGN KEY (gate_cleared_by) REFERENCES users (id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'medlink_test' AND table_name = 'prescriptions' AND column_name = 'payment_gate_status'
  ) THEN
    ALTER TABLE prescriptions
      ADD COLUMN payment_gate_status ENUM(
        'awaiting_payment',
        'partially_paid',
        'payment_confirmed',
        'insurance_authorization_pending',
        'insurance_authorized',
        'released_for_service',
        'emergency_exception',
        'blocked'
      ) NOT NULL DEFAULT 'awaiting_payment' AFTER status,
      ADD COLUMN gate_cleared_by INT(11) DEFAULT NULL AFTER payment_gate_status,
      ADD COLUMN gate_cleared_at DATETIME DEFAULT NULL AFTER gate_cleared_by,
      ADD COLUMN gate_notes VARCHAR(255) DEFAULT NULL AFTER gate_cleared_at,
      ADD CONSTRAINT fk_rx_gate_cleared_by FOREIGN KEY (gate_cleared_by) REFERENCES users (id);
  END IF;

  INSERT INTO schema_migrations (version, name, checksum)
  SELECT '024', 'stage3_tariff_payment_gates', SHA2('024_stage3_tariff_payment_gates', 256)
  WHERE NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '024');
END//
DELIMITER ;
