-- Migration 056: Google Calendar OAuth State Nonce Replay Protection
-- Additive, idempotent migration for medlink_test

CREATE TABLE IF NOT EXISTS google_oauth_consumed_nonces (
  nonce_hash CHAR(64) PRIMARY KEY,
  user_id INT NOT NULL,
  facility_id INT NOT NULL,
  expires_at DATETIME NOT NULL,
  consumed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_gcal_nonce_expires (expires_at),
  INDEX idx_gcal_nonce_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
