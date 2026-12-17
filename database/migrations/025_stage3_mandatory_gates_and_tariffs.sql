-- MEDLINK Migration 025: Mandatory Payment Gates & Auditable Tariff Imports
-- Target: medlink_test only. Never apply to production `medlink`.

DELIMITER //
BEGIN NOT ATOMIC
  IF BINARY COALESCE(DATABASE(), '') <> BINARY 'medlink_test' THEN
    SIGNAL SQLSTATE '45000'
      SET MESSAGE_TEXT = 'Migration 025 refused: active database must be medlink_test';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'medlink_test' AND table_name = 'visits' AND column_name = 'payment_gate_enforced'
  ) THEN
    ALTER TABLE visits
      MODIFY COLUMN payment_gate_enforced TINYINT(1) NOT NULL DEFAULT 1;
  END IF;

  CREATE TABLE IF NOT EXISTS tariff_imports (
    id BIGINT(20) NOT NULL AUTO_INCREMENT,
    import_no VARCHAR(32) NOT NULL,
    filename VARCHAR(255) NOT NULL,
    file_sha256 CHAR(64) NOT NULL,
    sheets_processed INT(11) NOT NULL DEFAULT 0,
    services_inserted INT(11) NOT NULL DEFAULT 0,
    services_updated INT(11) NOT NULL DEFAULT 0,
    prices_upserted INT(11) NOT NULL DEFAULT 0,
    skipped_rows INT(11) NOT NULL DEFAULT 0,
    notes VARCHAR(500) DEFAULT NULL,
    imported_by INT(11) DEFAULT NULL,
    imported_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_ti_import_no (import_no),
    KEY idx_ti_sha (file_sha256),
    CONSTRAINT fk_ti_imported_by FOREIGN KEY (imported_by) REFERENCES users (id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

  INSERT INTO schema_migrations (version, name, checksum)
  SELECT '025', 'stage3_mandatory_gates_and_tariffs', SHA2('025_stage3_mandatory_gates_and_tariffs', 256)
  WHERE NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = '025');
END//
DELIMITER ;
