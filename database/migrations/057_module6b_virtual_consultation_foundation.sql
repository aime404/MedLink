-- Migration 057: Module 6B — Virtual Consultation Foundation, Rooms, Consent & Access Tokens
-- Additive, backward-compatible migration for medlink_test

-- 1. Extend appointments & visits with consultation_mode
ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS consultation_mode ENUM('in_person', 'virtual') NOT NULL DEFAULT 'in_person' AFTER service_id;

ALTER TABLE visits
  ADD COLUMN IF NOT EXISTS consultation_mode ENUM('in_person', 'virtual') NOT NULL DEFAULT 'in_person' AFTER visit_type;

-- 2. Virtual consultation rooms
CREATE TABLE IF NOT EXISTS virtual_consultation_rooms (
  id INT AUTO_INCREMENT PRIMARY KEY,
  room_code VARCHAR(40) NOT NULL UNIQUE,
  appointment_id INT NOT NULL,
  visit_id INT NULL,
  consultation_id INT NULL,
  patient_id INT NOT NULL,
  doctor_id INT NOT NULL,
  department_id INT NOT NULL,
  facility_id INT NOT NULL,
  service_id INT NOT NULL,
  status ENUM('scheduled', 'waiting', 'admitted', 'in_progress', 'completed', 'cancelled', 'expired', 'no_show') NOT NULL DEFAULT 'scheduled',
  active_appt_flag TINYINT(1) AS (
    CASE WHEN status IN ('scheduled', 'waiting', 'admitted', 'in_progress') THEN 1 ELSE NULL END
  ) VIRTUAL,
  waiting_entered_at DATETIME NULL,
  admitted_at DATETIME NULL,
  admitted_by INT NULL,
  started_at DATETIME NULL,
  started_by INT NULL,
  ended_at DATETIME NULL,
  ended_by INT NULL,
  cancelled_at DATETIME NULL,
  cancelled_by INT NULL,
  cancellation_reason VARCHAR(500) NULL,
  expired_at DATETIME NULL,
  preparation_instructions TEXT NULL,
  created_by INT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_vcr_active_appt (appointment_id, active_appt_flag),
  INDEX idx_vcr_fac_status (facility_id, status),
  INDEX idx_vcr_doc_status (doctor_id, status),
  INDEX idx_vcr_patient (patient_id),
  CONSTRAINT fk_vcr_appt FOREIGN KEY (appointment_id) REFERENCES appointments (id),
  CONSTRAINT fk_vcr_patient FOREIGN KEY (patient_id) REFERENCES patients (id),
  CONSTRAINT fk_vcr_doctor FOREIGN KEY (doctor_id) REFERENCES users (id),
  CONSTRAINT fk_vcr_dept FOREIGN KEY (department_id) REFERENCES departments (id),
  CONSTRAINT fk_vcr_facility FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_vcr_service FOREIGN KEY (service_id) REFERENCES services (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Explicit telehealth patient/guardian consent records
CREATE TABLE IF NOT EXISTS virtual_consultation_consents (
  id INT AUTO_INCREMENT PRIMARY KEY,
  room_id INT NOT NULL,
  appointment_id INT NOT NULL,
  patient_id INT NOT NULL,
  facility_id INT NOT NULL,
  patient_consent_id INT NULL,
  consent_version VARCHAR(40) NOT NULL DEFAULT 'v1.0',
  consent_text TEXT NOT NULL,
  consent_status ENUM('consented', 'withdrawn') NOT NULL DEFAULT 'consented',
  consented_by_user_id INT NOT NULL,
  consented_by_name VARCHAR(150) NOT NULL,
  relationship VARCHAR(60) NOT NULL DEFAULT 'self',
  consented_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  withdrawn_at DATETIME NULL,
  withdrawn_by INT NULL,
  withdrawal_reason VARCHAR(500) NULL,
  INDEX idx_vcc_room (room_id, consent_status),
  INDEX idx_vcc_appt (appointment_id),
  CONSTRAINT fk_vcc_room FOREIGN KEY (room_id) REFERENCES virtual_consultation_rooms (id),
  CONSTRAINT fk_vcc_appt FOREIGN KEY (appointment_id) REFERENCES appointments (id),
  CONSTRAINT fk_vcc_patient FOREIGN KEY (patient_id) REFERENCES patients (id),
  CONSTRAINT fk_vcc_facility FOREIGN KEY (facility_id) REFERENCES facilities (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Short-lived one-time join authorization tokens (no LiveKit media tokens yet)
CREATE TABLE IF NOT EXISTS virtual_consultation_access_tokens (
  id INT AUTO_INCREMENT PRIMARY KEY,
  room_id INT NOT NULL,
  user_id INT NOT NULL,
  role_type ENUM('patient', 'guardian', 'doctor') NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at DATETIME NOT NULL,
  consumed_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_vcat_room_user (room_id, user_id),
  CONSTRAINT fk_vcat_room FOREIGN KEY (room_id) REFERENCES virtual_consultation_rooms (id),
  CONSTRAINT fk_vcat_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Room lifecycle & access audit trail
CREATE TABLE IF NOT EXISTS virtual_consultation_access_logs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  room_id INT NOT NULL,
  actor_user_id INT NOT NULL,
  event_type VARCHAR(50) NOT NULL,
  details_json TEXT NULL,
  ip_address VARCHAR(64) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_vcal_room (room_id, created_at),
  CONSTRAINT fk_vcal_room FOREIGN KEY (room_id) REFERENCES virtual_consultation_rooms (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Permissions
INSERT IGNORE INTO permissions (permission_code, permission_name, module_name, description, module_code, resource_code, action_code, default_scope)
VALUES
  ('virtual_consultations.view', 'View Virtual Consultations', 'Clinical', 'View virtual consultation rooms and waiting queue', 'virtual_consultations', 'room', 'view', 'facility'),
  ('virtual_consultations.manage', 'Manage Virtual Consultations', 'Clinical', 'Admit, start, end, and cancel virtual consultation rooms', 'virtual_consultations', 'room', 'manage', 'facility');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code IN ('virtual_consultations.view', 'virtual_consultations.manage')
WHERE r.name IN ('doctor', 'clinical_director', 'admin');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code = 'virtual_consultations.view'
WHERE r.name IN ('receptionist', 'department_head');
