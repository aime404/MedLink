-- Migration 059: Module 7B — Remote Patient Monitoring (RPM) Foundation
-- Additive, idempotent migration for medlink_test ONLY

-- 1. RPM Enrollments
CREATE TABLE IF NOT EXISTS rpm_enrollments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  enrollment_no VARCHAR(32) NOT NULL UNIQUE,
  patient_id INT NOT NULL,
  facility_id INT NOT NULL,
  department_id INT NULL,
  clinician_user_id INT NOT NULL,
  condition_name VARCHAR(180) NOT NULL,
  condition_code VARCHAR(40) NULL,
  status ENUM('draft', 'active', 'suspended', 'completed', 'withdrawn') NOT NULL DEFAULT 'draft',
  enrolled_by INT NOT NULL,
  enrolled_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  activated_at DATETIME NULL,
  suspended_at DATETIME NULL,
  completed_at DATETIME NULL,
  withdrawn_at DATETIME NULL,
  status_reason VARCHAR(500) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_rpme_patient_status (patient_id, status),
  INDEX idx_rpme_fac_status (facility_id, status),
  INDEX idx_rpme_clinician (clinician_user_id, status),
  CONSTRAINT fk_rpme_patient FOREIGN KEY (patient_id) REFERENCES patients (id),
  CONSTRAINT fk_rpme_facility FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_rpme_dept FOREIGN KEY (department_id) REFERENCES departments (id),
  CONSTRAINT fk_rpme_clinician FOREIGN KEY (clinician_user_id) REFERENCES users (id),
  CONSTRAINT fk_rpme_enrolled_by FOREIGN KEY (enrolled_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. RPM Care Team Assignments (Nurse / Monitoring Officer / Covering Clinician)
CREATE TABLE IF NOT EXISTS rpm_staff_assignments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  enrollment_id INT NOT NULL,
  user_id INT NOT NULL,
  facility_id INT NOT NULL,
  assignment_role ENUM('clinician', 'nurse', 'monitoring_officer') NOT NULL DEFAULT 'nurse',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  assigned_by INT NOT NULL,
  assigned_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at DATETIME NULL,
  UNIQUE KEY uq_rpmsa_enr_user (enrollment_id, user_id),
  INDEX idx_rpmsa_user_active (user_id, is_active),
  CONSTRAINT fk_rpmsa_enrollment FOREIGN KEY (enrollment_id) REFERENCES rpm_enrollments (id),
  CONSTRAINT fk_rpmsa_user FOREIGN KEY (user_id) REFERENCES users (id),
  CONSTRAINT fk_rpmsa_facility FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_rpmsa_assigned_by FOREIGN KEY (assigned_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. RPM Monitoring Plans
CREATE TABLE IF NOT EXISTS rpm_monitoring_plans (
  id INT AUTO_INCREMENT PRIMARY KEY,
  enrollment_id INT NOT NULL,
  facility_id INT NOT NULL,
  plan_name VARCHAR(180) NOT NULL,
  measurement_frequency ENUM('continuous', 'hourly', 'twice_daily', 'daily', 'weekly', 'custom') NOT NULL DEFAULT 'daily',
  duration_days INT NOT NULL DEFAULT 30,
  expected_interval_minutes INT NOT NULL DEFAULT 1440,
  monitored_parameters_json TEXT NOT NULL,
  clinical_notes TEXT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  version INT NOT NULL DEFAULT 1,
  created_by INT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_rpmp_enr_active (enrollment_id, is_active),
  CONSTRAINT fk_rpmp_enrollment FOREIGN KEY (enrollment_id) REFERENCES rpm_enrollments (id),
  CONSTRAINT fk_rpmp_facility FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_rpmp_created_by FOREIGN KEY (created_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Clinician-Configured Thresholds
CREATE TABLE IF NOT EXISTS rpm_thresholds (
  id INT AUTO_INCREMENT PRIMARY KEY,
  plan_id INT NOT NULL,
  enrollment_id INT NOT NULL,
  facility_id INT NOT NULL,
  parameter_type ENUM(
    'heart_rate',
    'blood_pressure_systolic',
    'blood_pressure_diastolic',
    'spo2',
    'temperature',
    'blood_glucose',
    'respiratory_rate',
    'physical_activity',
    'sleep_duration',
    'fall_inactivity',
    'stress_estimate'
  ) NOT NULL,
  unit VARCHAR(32) NOT NULL,
  low_warning DECIMAL(10,2) NULL,
  low_critical DECIMAL(10,2) NULL,
  high_warning DECIMAL(10,2) NULL,
  high_critical DECIMAL(10,2) NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  configured_by INT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_rpmt_plan_param (plan_id, parameter_type),
  INDEX idx_rpmt_enr (enrollment_id, parameter_type),
  CONSTRAINT fk_rpmt_plan FOREIGN KEY (plan_id) REFERENCES rpm_monitoring_plans (id),
  CONSTRAINT fk_rpmt_enrollment FOREIGN KEY (enrollment_id) REFERENCES rpm_enrollments (id),
  CONSTRAINT fk_rpmt_facility FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_rpmt_configured_by FOREIGN KEY (configured_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Device Integration Provider Registry (Technical Configuration — no clinical readings)
CREATE TABLE IF NOT EXISTS rpm_provider_configs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  facility_id INT NULL,
  provider_code ENUM('manual', 'apple_health', 'google_health_connect', 'fitbit', 'garmin', 'bluetooth_bp', 'cgm_glucose') NOT NULL,
  display_name VARCHAR(120) NOT NULL,
  readiness_status ENUM('manual_ready', 'credential_dependent', 'unsupported') NOT NULL DEFAULT 'unsupported',
  is_enabled TINYINT(1) NOT NULL DEFAULT 0,
  is_configured TINYINT(1) NOT NULL DEFAULT 0,
  config_json TEXT NULL,
  updated_by INT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_rpmpc_fac_prov (facility_id, provider_code),
  CONSTRAINT fk_rpmpc_facility FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_rpmpc_updated_by FOREIGN KEY (updated_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Device Registry & Patient-Device Assignments
CREATE TABLE IF NOT EXISTS rpm_devices (
  id INT AUTO_INCREMENT PRIMARY KEY,
  facility_id INT NOT NULL,
  patient_id INT NULL,
  enrollment_id INT NULL,
  device_code VARCHAR(40) NOT NULL UNIQUE,
  device_name VARCHAR(150) NOT NULL,
  device_category ENUM('smartwatch', 'bp_monitor', 'glucose_meter', 'cgm', 'pulse_oximeter', 'thermometer', 'wearable', 'manual_entry') NOT NULL,
  provider_code ENUM('manual', 'apple_health', 'google_health_connect', 'fitbit', 'garmin', 'bluetooth_bp', 'cgm_glucose') NOT NULL DEFAULT 'manual',
  manufacturer VARCHAR(120) NULL,
  model VARCHAR(120) NULL,
  serial_number VARCHAR(120) NULL,
  clinically_validated TINYINT(1) NOT NULL DEFAULT 0,
  supports_gps TINYINT(1) NOT NULL DEFAULT 0,
  connection_status ENUM('registered', 'connected', 'disconnected', 'revoked') NOT NULL DEFAULT 'registered',
  device_token_hash CHAR(64) NULL UNIQUE,
  last_sync_at DATETIME NULL,
  linked_by INT NULL,
  linked_at DATETIME NULL,
  unlinked_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_rpmd_pat (patient_id, connection_status),
  INDEX idx_rpmd_enr (enrollment_id, connection_status),
  INDEX idx_rpmd_fac (facility_id, connection_status),
  CONSTRAINT fk_rpmd_facility FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_rpmd_patient FOREIGN KEY (patient_id) REFERENCES patients (id),
  CONSTRAINT fk_rpmd_enrollment FOREIGN KEY (enrollment_id) REFERENCES rpm_enrollments (id),
  CONSTRAINT fk_rpmd_linked_by FOREIGN KEY (linked_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. RPM Consent & Withdrawal History (with separate optional GPS emergency consent)
CREATE TABLE IF NOT EXISTS rpm_consents (
  id INT AUTO_INCREMENT PRIMARY KEY,
  enrollment_id INT NOT NULL,
  patient_id INT NOT NULL,
  facility_id INT NOT NULL,
  consent_version VARCHAR(32) NOT NULL DEFAULT 'v1.0',
  consent_status ENUM('consented', 'refused', 'withdrawn') NOT NULL,
  gps_emergency_consented TINYINT(1) NOT NULL DEFAULT 0,
  gps_emergency_purpose VARCHAR(255) NULL,
  consented_by_user_id INT NOT NULL,
  relationship ENUM('self', 'guardian', 'clinician_witnessed') NOT NULL DEFAULT 'self',
  explanation_summary TEXT NULL,
  withdrawal_reason VARCHAR(500) NULL,
  consented_at DATETIME NULL,
  withdrawn_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_rpmc_enr_status (enrollment_id, consent_status, id),
  INDEX idx_rpmc_pat (patient_id, consent_status),
  CONSTRAINT fk_rpmc_enrollment FOREIGN KEY (enrollment_id) REFERENCES rpm_enrollments (id),
  CONSTRAINT fk_rpmc_patient FOREIGN KEY (patient_id) REFERENCES patients (id),
  CONSTRAINT fk_rpmc_facility FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_rpmc_user FOREIGN KEY (consented_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. Ingested Monitoring Readings (Provenance, Timestamps, Quality & Replay Guard)
CREATE TABLE IF NOT EXISTS rpm_readings (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  enrollment_id INT NOT NULL,
  patient_id INT NOT NULL,
  facility_id INT NOT NULL,
  device_id INT NULL,
  source_type ENUM('manual', 'device', 'provider_sync') NOT NULL,
  parameter_type ENUM(
    'heart_rate',
    'blood_pressure',
    'spo2',
    'temperature',
    'blood_glucose',
    'respiratory_rate',
    'physical_activity',
    'sleep',
    'fall_inactivity',
    'stress_estimate',
    'gps_location'
  ) NOT NULL,
  numeric_value DECIMAL(12,3) NULL,
  secondary_value DECIMAL(12,3) NULL,
  structured_json TEXT NULL,
  unit VARCHAR(32) NOT NULL,
  measured_at DATETIME NOT NULL,
  received_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  is_delayed TINYINT(1) NOT NULL DEFAULT 0,
  is_out_of_order TINYINT(1) NOT NULL DEFAULT 0,
  quality_status ENUM('valid', 'unreliable', 'quarantined') NOT NULL DEFAULT 'valid',
  quality_reason VARCHAR(255) NULL,
  clinically_validated TINYINT(1) NOT NULL DEFAULT 1,
  is_diagnostic TINYINT(1) NOT NULL DEFAULT 0,
  device_metadata_json TEXT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  submitted_by_user_id INT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_rpmr_enr_idem (enrollment_id, idempotency_key),
  INDEX idx_rpmr_pat_param_time (patient_id, parameter_type, measured_at),
  INDEX idx_rpmr_enr_recv (enrollment_id, received_at),
  CONSTRAINT fk_rpmr_enrollment FOREIGN KEY (enrollment_id) REFERENCES rpm_enrollments (id),
  CONSTRAINT fk_rpmr_patient FOREIGN KEY (patient_id) REFERENCES patients (id),
  CONSTRAINT fk_rpmr_facility FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_rpmr_device FOREIGN KEY (device_id) REFERENCES rpm_devices (id),
  CONSTRAINT fk_rpmr_submitted_by FOREIGN KEY (submitted_by_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 9. Seed Default Global Provider Registry Entries (safe, credential-free)
INSERT IGNORE INTO rpm_provider_configs (facility_id, provider_code, display_name, readiness_status, is_enabled, is_configured, config_json)
VALUES
  (NULL, 'manual', 'Manual Patient/Clinician Entry', 'manual_ready', 1, 1, '{"requires_credentials":false}'),
  (NULL, 'apple_health', 'Apple Health / HealthKit', 'credential_dependent', 0, 0, '{"requires_ios_companion":true}'),
  (NULL, 'google_health_connect', 'Android Health Connect', 'credential_dependent', 0, 0, '{"requires_android_companion":true}'),
  (NULL, 'fitbit', 'Fitbit Web API', 'credential_dependent', 0, 0, '{"requires_oauth_credentials":true}'),
  (NULL, 'garmin', 'Garmin Health API', 'credential_dependent', 0, 0, '{"requires_partner_credentials":true}'),
  (NULL, 'bluetooth_bp', 'Bluetooth Blood Pressure Monitors', 'credential_dependent', 0, 0, '{"requires_gateway_or_web_ble":true}'),
  (NULL, 'cgm_glucose', 'Glucose Meters & CGM Platforms', 'credential_dependent', 0, 0, '{"requires_vendor_credentials":true}');

-- 10. Permissions (strict separation: Admin manages technical integrations without unrestricted clinical access)
INSERT IGNORE INTO permissions (permission_code, permission_name, module_name, description, module_code, resource_code, action_code, default_scope)
VALUES
  ('rpm.enrollments.view', 'View RPM Enrollments', 'Clinical', 'View assigned/facility RPM enrollments and plans', 'rpm', 'enrollment', 'view', 'facility'),
  ('rpm.enrollments.manage', 'Manage RPM Enrollments & Plans', 'Clinical', 'Create/update RPM enrollments, plans, and thresholds', 'rpm', 'enrollment', 'manage', 'facility'),
  ('rpm.readings.view', 'View RPM Readings', 'Clinical', 'View patient RPM readings and history', 'rpm', 'reading', 'view', 'facility'),
  ('rpm.readings.record', 'Record Manual RPM Readings', 'Clinical', 'Record authenticated manual RPM readings', 'rpm', 'reading', 'create', 'facility'),
  ('rpm.integrations.manage', 'Manage RPM Integrations & Devices', 'Administration', 'Manage RPM provider configurations and device registry', 'rpm', 'integration', 'manage', 'facility'),
  ('rpm.self.view', 'View Own RPM Records', 'Portal', 'Patient/guardian view of authorized RPM records and consent', 'rpm', 'self', 'view', 'self');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code IN ('rpm.enrollments.view', 'rpm.enrollments.manage', 'rpm.readings.view', 'rpm.readings.record')
WHERE r.name IN ('doctor', 'clinical_director');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code IN ('rpm.enrollments.view', 'rpm.readings.view', 'rpm.readings.record')
WHERE r.name IN ('nurse');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code = 'rpm.integrations.manage'
WHERE r.name IN ('admin', 'it_officer', 'biomedical_engineer');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code = 'rpm.self.view'
WHERE r.name IN ('patient', 'guardian');
