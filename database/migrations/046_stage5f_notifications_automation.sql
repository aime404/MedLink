-- MEDLINK Stage 5F: Hospital Operations Automation & Notifications
-- Target database: medlink_test ONLY

INSERT IGNORE INTO permissions (permission_code, permission_name, module_name, description, module_code, resource_code, action_code, default_scope)
VALUES
  ('notifications.manage', 'Manage Notification Providers & Deliveries', 'Notifications', 'Configure notification providers, inspect delivery queues, and retry failed deliveries', 'notifications', 'providers', 'manage', 'org_wide'),
  ('automation.manage', 'Manage Background Automation Jobs', 'Automation', 'View, trigger, and monitor scheduled automation jobs', 'automation', 'jobs', 'manage', 'org_wide');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.name IN ('admin', 'managing_director')
  AND p.permission_code IN ('notifications.manage', 'automation.manage');

CREATE TABLE IF NOT EXISTS notifications (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  facility_id INT NULL,
  department_id INT NULL,
  recipient_user_id INT NOT NULL,
  category ENUM('approvals', 'finance', 'hr', 'workforce', 'procurement', 'inventory', 'clinical', 'appointments', 'system') NOT NULL,
  severity ENUM('low', 'medium', 'high', 'critical') NOT NULL DEFAULT 'medium',
  title VARCHAR(180) NOT NULL,
  message VARCHAR(500) NOT NULL,
  source_module VARCHAR(60) NULL,
  source_table VARCHAR(80) NULL,
  source_id BIGINT NULL,
  action_url VARCHAR(255) NULL,
  event_key VARCHAR(160) NULL,
  is_mandatory TINYINT(1) NOT NULL DEFAULT 0,
  is_read TINYINT(1) NOT NULL DEFAULT 0,
  read_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_notif_recipient_event (recipient_user_id, event_key),
  KEY idx_notif_user_read (recipient_user_id, is_read, category),
  CONSTRAINT fk_notif_fac FOREIGN KEY (facility_id) REFERENCES facilities(id),
  CONSTRAINT fk_notif_dept FOREIGN KEY (department_id) REFERENCES departments(id),
  CONSTRAINT fk_notif_user FOREIGN KEY (recipient_user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS notification_preferences (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  category ENUM('approvals', 'finance', 'hr', 'workforce', 'procurement', 'inventory', 'clinical', 'appointments', 'system') NOT NULL,
  in_app_enabled TINYINT(1) NOT NULL DEFAULT 1,
  email_enabled TINYINT(1) NOT NULL DEFAULT 0,
  sms_enabled TINYINT(1) NOT NULL DEFAULT 0,
  reminder_hours_before INT NOT NULL DEFAULT 24,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_np_user_cat (user_id, category),
  CONSTRAINT fk_np_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS notification_provider_configs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  channel ENUM('email', 'sms') NOT NULL,
  provider_name VARCHAR(60) NOT NULL DEFAULT 'mock',
  is_enabled TINYINT(1) NOT NULL DEFAULT 0,
  is_configured TINYINT(1) NOT NULL DEFAULT 0,
  sender_identity VARCHAR(150) NULL,
  config_status_note VARCHAR(255) NULL,
  updated_by INT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_npc_channel (channel)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO notification_provider_configs (channel, provider_name, is_enabled, is_configured, sender_identity, config_status_note)
VALUES
  ('email', 'mock', 0, 0, NULL, 'Mock email provider only; external SMTP/API credentials are not configured.'),
  ('sms', 'mock', 0, 0, NULL, 'Mock SMS provider only; external SMS gateway credentials are not configured.');

CREATE TABLE IF NOT EXISTS notification_deliveries (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  notification_id BIGINT NOT NULL,
  facility_id INT NULL,
  channel ENUM('email', 'sms') NOT NULL,
  recipient_address VARCHAR(150) NOT NULL,
  provider_name VARCHAR(60) NOT NULL,
  status ENUM('pending', 'sent', 'failed', 'retrying', 'skipped') NOT NULL DEFAULT 'pending',
  attempt_count INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 3,
  next_retry_at DATETIME NULL,
  provider_message_id VARCHAR(120) NULL,
  last_error VARCHAR(255) NULL,
  sent_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_nd_notif_chan (notification_id, channel),
  KEY idx_nd_status_retry (status, next_retry_at),
  CONSTRAINT fk_nd_notif FOREIGN KEY (notification_id) REFERENCES notifications(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS automation_jobs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  job_code VARCHAR(60) NOT NULL,
  job_name VARCHAR(150) NOT NULL,
  is_enabled TINYINT(1) NOT NULL DEFAULT 1,
  interval_minutes INT NOT NULL DEFAULT 60,
  status ENUM('idle', 'running', 'failed') NOT NULL DEFAULT 'idle',
  locked_by VARCHAR(80) NULL,
  locked_at DATETIME NULL,
  last_run_at DATETIME NULL,
  last_success_at DATETIME NULL,
  next_run_at DATETIME NULL,
  last_error VARCHAR(255) NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_aj_code (job_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO automation_jobs (job_code, job_name, is_enabled, interval_minutes, status, next_run_at)
VALUES
  ('appointment_reminders', 'Upcoming Appointment Reminders', 1, 60, 'idle', NOW()),
  ('shift_reminders', 'Upcoming Workforce Shift Reminders', 1, 60, 'idle', NOW()),
  ('credential_expiry_reminders', 'Credential Expiration Reminders', 1, 1440, 'idle', NOW()),
  ('contract_expiry_reminders', 'Contract Expiration Reminders', 1, 1440, 'idle', NOW()),
  ('low_stock_alert_sync', 'Low-Stock & Operational Alert Sync', 1, 60, 'idle', NOW()),
  ('pending_approval_reminders', 'Pending Approval Reminders', 1, 240, 'idle', NOW()),
  ('operational_escalation_check', 'Operational Escalation Check', 1, 120, 'idle', NOW());

CREATE TABLE IF NOT EXISTS automation_job_runs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  job_id INT NOT NULL,
  status ENUM('running', 'completed', 'failed') NOT NULL DEFAULT 'running',
  started_at DATETIME NOT NULL,
  finished_at DATETIME NULL,
  items_processed INT NOT NULL DEFAULT 0,
  error_message VARCHAR(255) NULL,
  CONSTRAINT fk_ajr_job FOREIGN KEY (job_id) REFERENCES automation_jobs(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
