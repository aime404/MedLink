-- MEDLINK Migration 001: Backward-compatible admin dashboard extensions
-- Target database: medlink (MariaDB 10.4+ / MySQL 8.0+)
-- Safely adds departments.is_active TINYINT(1) NOT NULL DEFAULT 1 only when missing.
-- Does not drop, truncate, or modify existing records or other tables.

SET @col_exists := (
  SELECT COUNT(*)
  FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'departments'
    AND COLUMN_NAME = 'is_active'
);

SET @ddl := IF(
  @col_exists = 0,
  'ALTER TABLE departments ADD COLUMN is_active TINYINT(1) NOT NULL DEFAULT 1 AFTER type',
  'SELECT ''departments.is_active already exists — skipping'' AS migration_status'
);

PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
