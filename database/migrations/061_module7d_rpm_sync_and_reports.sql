-- Migration 061: Module 7D — RPM Provider Sync History, Indexes & Management Reporting Permissions
-- Additive, idempotent migration for medlink_test ONLY

ALTER TABLE rpm_provider_configs
  ADD COLUMN IF NOT EXISTS last_sync_attempt_at DATETIME NULL AFTER is_configured,
  ADD COLUMN IF NOT EXISTS last_sync_success_at DATETIME NULL AFTER last_sync_attempt_at,
  ADD COLUMN IF NOT EXISTS last_sync_error VARCHAR(255) NULL AFTER last_sync_success_at;

CREATE TABLE IF NOT EXISTS rpm_provider_sync_logs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  provider_code ENUM('manual', 'apple_health', 'google_health_connect', 'fitbit', 'garmin', 'bluetooth_bp', 'cgm_glucose') NOT NULL,
  facility_id INT NULL,
  enrollment_id INT NULL,
  status ENUM('success', 'failed', 'rejected') NOT NULL,
  records_ingested INT NOT NULL DEFAULT 0,
  records_deduplicated INT NOT NULL DEFAULT 0,
  error_message VARCHAR(255) NULL,
  actor_user_id INT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_rpmpsl_prov_time (provider_code, created_at),
  INDEX idx_rpmpsl_fac (facility_id, created_at),
  CONSTRAINT fk_rpmpsl_facility FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_rpmpsl_enrollment FOREIGN KEY (enrollment_id) REFERENCES rpm_enrollments (id),
  CONSTRAINT fk_rpmpsl_actor FOREIGN KEY (actor_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX IF NOT EXISTS idx_rpmr_enr_param_time ON rpm_readings (enrollment_id, parameter_type, measured_at);

-- Management / Aggregate Reporting Permission (separate from unrestricted patient-level access)
INSERT IGNORE INTO permissions (permission_code, permission_name, module_name, description, module_code, resource_code, action_code, default_scope)
VALUES ('rpm.reports.view', 'View Aggregate RPM Management Reports', 'Reporting', 'View facility-level aggregate RPM performance reports and export summaries', 'rpm', 'report', 'view', 'facility');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code = 'rpm.reports.view'
WHERE r.name IN ('managing_director', 'clinical_director', 'department_head', 'hmis_officer', 'board_member', 'auditor', 'doctor');
