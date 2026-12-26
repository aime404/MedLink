-- MEDLINK Module 1F: Google Calendar Appointment Synchronization
-- Target database: medlink_test ONLY

INSERT IGNORE INTO permissions (permission_code, permission_name, module_name, description, module_code, resource_code, action_code, default_scope)
VALUES
  ('calendar.google.connect', 'Connect Google Calendar', 'Appointments', 'Connect, refresh, and disconnect Google Calendar OAuth integration', 'calendar', 'google', 'connect', 'facility'),
  ('calendar.google.sync', 'Sync Google Calendar Appointments', 'Appointments', 'Synchronize MEDLINK appointments with connected Google Calendar and view sync status', 'calendar', 'google', 'sync', 'facility');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.name IN ('doctor', 'clinical_director', 'admin')
  AND p.permission_code = 'calendar.google.connect';

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.name IN ('doctor', 'clinical_director', 'receptionist', 'admin')
  AND p.permission_code = 'calendar.google.sync';

CREATE TABLE IF NOT EXISTS google_calendar_connections (
  id INT(11) NOT NULL AUTO_INCREMENT PRIMARY KEY,
  facility_id INT(11) NOT NULL,
  user_id INT(11) NOT NULL,
  google_account_email VARCHAR(255) NULL,
  calendar_id VARCHAR(255) NOT NULL DEFAULT 'primary',
  oauth_scope VARCHAR(500) NOT NULL DEFAULT 'https://www.googleapis.com/auth/calendar.events',
  access_token_enc TEXT NOT NULL,
  refresh_token_enc TEXT NULL,
  token_expires_at DATETIME NULL,
  status ENUM('connected', 'expired', 'revoked', 'disconnected') NOT NULL DEFAULT 'connected',
  last_error VARCHAR(500) NULL,
  connected_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  disconnected_at DATETIME NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_gcc_user_fac (user_id, facility_id),
  INDEX idx_gcc_fac_status (facility_id, status),
  CONSTRAINT fk_gcc_facility FOREIGN KEY (facility_id) REFERENCES facilities(id) ON DELETE RESTRICT,
  CONSTRAINT fk_gcc_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS appointment_calendar_syncs (
  id INT(11) NOT NULL AUTO_INCREMENT PRIMARY KEY,
  appointment_id INT(11) NOT NULL,
  connection_id INT(11) NULL,
  facility_id INT(11) NOT NULL,
  google_event_id VARCHAR(255) NULL,
  sync_status ENUM('pending', 'synced', 'failed', 'cancelled', 'skipped_unconfigured') NOT NULL DEFAULT 'pending',
  retry_count INT(11) NOT NULL DEFAULT 0,
  last_attempt_at DATETIME NULL,
  last_synced_at DATETIME NULL,
  next_retry_at DATETIME NULL,
  last_error VARCHAR(500) NULL,
  payload_hash CHAR(64) NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_acs_appointment (appointment_id),
  INDEX idx_acs_fac_status (facility_id, sync_status),
  CONSTRAINT fk_acs_appointment FOREIGN KEY (appointment_id) REFERENCES appointments(id) ON DELETE RESTRICT,
  CONSTRAINT fk_acs_connection FOREIGN KEY (connection_id) REFERENCES google_calendar_connections(id) ON DELETE SET NULL,
  CONSTRAINT fk_acs_facility FOREIGN KEY (facility_id) REFERENCES facilities(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
