-- Migration 060: Module 7C — RPM Alerts, Clinical Interventions, Missing-Reading Jobs & Reminders
-- Additive, idempotent migration for medlink_test ONLY

-- 1. Extend rpm_thresholds with effective dates, severity & persistence rules
ALTER TABLE rpm_thresholds
  ADD COLUMN IF NOT EXISTS effective_from DATETIME NULL AFTER is_active,
  ADD COLUMN IF NOT EXISTS effective_to DATETIME NULL AFTER effective_from,
  ADD COLUMN IF NOT EXISTS severity ENUM('low', 'medium', 'high', 'critical') NOT NULL DEFAULT 'high' AFTER effective_to,
  ADD COLUMN IF NOT EXISTS min_persistence_readings INT NOT NULL DEFAULT 1 AFTER severity,
  ADD COLUMN IF NOT EXISTS min_persistence_minutes INT NOT NULL DEFAULT 0 AFTER min_persistence_readings;

-- 2. RPM Clinical Alerts
CREATE TABLE IF NOT EXISTS rpm_alerts (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  alert_no VARCHAR(32) NOT NULL UNIQUE,
  enrollment_id INT NOT NULL,
  patient_id INT NOT NULL,
  facility_id INT NOT NULL,
  department_id INT NULL,
  reading_id BIGINT NULL,
  threshold_id INT NULL,
  operational_alert_id BIGINT NULL,
  alert_kind ENUM('threshold_breach', 'missing_reading', 'delayed_sync', 'device_disconnected', 'data_quality_review') NOT NULL,
  parameter_type VARCHAR(40) NULL,
  severity ENUM('low', 'medium', 'high', 'critical') NOT NULL DEFAULT 'high',
  status ENUM('open', 'acknowledged', 'under_review', 'action_recorded', 'resolved', 'dismissed') NOT NULL DEFAULT 'open',
  title VARCHAR(180) NOT NULL,
  summary VARCHAR(500) NOT NULL,
  measured_at DATETIME NULL,
  detected_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  is_unvalidated_device TINYINT(1) NOT NULL DEFAULT 0,
  is_diagnostic TINYINT(1) NOT NULL DEFAULT 0,
  dedup_key VARCHAR(160) NULL,
  unresolved_dedup_key VARCHAR(160) GENERATED ALWAYS AS (
    CASE WHEN status IN ('open', 'acknowledged', 'under_review', 'action_recorded') THEN dedup_key ELSE NULL END
  ) VIRTUAL,
  responsible_user_id INT NULL,
  acknowledged_by INT NULL,
  acknowledged_at DATETIME NULL,
  reviewed_by INT NULL,
  reviewed_at DATETIME NULL,
  resolved_by INT NULL,
  resolved_at DATETIME NULL,
  resolution_reason VARCHAR(500) NULL,
  escalation_level INT NOT NULL DEFAULT 0,
  escalated_to_user_id INT NULL,
  overdue_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_rpma_unresolved_dedup (unresolved_dedup_key),
  INDEX idx_rpma_enr_status (enrollment_id, status),
  INDEX idx_rpma_fac_status (facility_id, status, severity),
  INDEX idx_rpma_resp (responsible_user_id, status),
  CONSTRAINT fk_rpma_enrollment FOREIGN KEY (enrollment_id) REFERENCES rpm_enrollments (id),
  CONSTRAINT fk_rpma_patient FOREIGN KEY (patient_id) REFERENCES patients (id),
  CONSTRAINT fk_rpma_facility FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_rpma_reading FOREIGN KEY (reading_id) REFERENCES rpm_readings (id),
  CONSTRAINT fk_rpma_threshold FOREIGN KEY (threshold_id) REFERENCES rpm_thresholds (id),
  CONSTRAINT fk_rpma_op_alert FOREIGN KEY (operational_alert_id) REFERENCES operational_alerts (id),
  CONSTRAINT fk_rpma_resp FOREIGN KEY (responsible_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Immutable Alert Transition History
CREATE TABLE IF NOT EXISTS rpm_alert_events (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  alert_id BIGINT NOT NULL,
  previous_status VARCHAR(32) NULL,
  new_status VARCHAR(32) NOT NULL,
  actor_user_id INT NULL,
  actor_type ENUM('clinician', 'nurse', 'automation', 'system') NOT NULL DEFAULT 'clinician',
  note VARCHAR(500) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_rpmae_alert (alert_id, id),
  CONSTRAINT fk_rpmae_alert FOREIGN KEY (alert_id) REFERENCES rpm_alerts (id),
  CONSTRAINT fk_rpmae_actor FOREIGN KEY (actor_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Clinical Interventions & Follow-Up
CREATE TABLE IF NOT EXISTS rpm_interventions (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  alert_id BIGINT NOT NULL,
  enrollment_id INT NOT NULL,
  patient_id INT NOT NULL,
  facility_id INT NOT NULL,
  reading_id BIGINT NULL,
  intervention_type ENUM(
    'alert_review',
    'patient_contact',
    'clinical_assessment',
    'treatment_adjustment',
    'referral',
    'follow_up_appointment',
    'plan_adjustment',
    'escalation',
    'resolution'
  ) NOT NULL,
  contact_outcome VARCHAR(120) NULL,
  clinical_assessment TEXT NOT NULL,
  action_taken TEXT NULL,
  follow_up_appointment_id INT NULL,
  prescription_id INT NULL,
  referral_id INT NULL,
  escalated_to_user_id INT NULL,
  recorded_by INT NOT NULL,
  recorded_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_rpmi_alert (alert_id, recorded_at),
  INDEX idx_rpmi_enr (enrollment_id, recorded_at),
  CONSTRAINT fk_rpmi_alert FOREIGN KEY (alert_id) REFERENCES rpm_alerts (id),
  CONSTRAINT fk_rpmi_enrollment FOREIGN KEY (enrollment_id) REFERENCES rpm_enrollments (id),
  CONSTRAINT fk_rpmi_patient FOREIGN KEY (patient_id) REFERENCES patients (id),
  CONSTRAINT fk_rpmi_facility FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_rpmi_reading FOREIGN KEY (reading_id) REFERENCES rpm_readings (id),
  CONSTRAINT fk_rpmi_recorded_by FOREIGN KEY (recorded_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Medication & Appointment Reminders
CREATE TABLE IF NOT EXISTS rpm_reminders (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  enrollment_id INT NOT NULL,
  patient_id INT NOT NULL,
  facility_id INT NOT NULL,
  reminder_type ENUM('medication', 'appointment') NOT NULL,
  prescription_id INT NULL,
  appointment_id INT NULL,
  title VARCHAR(180) NOT NULL,
  instructions VARCHAR(500) NULL,
  scheduled_for DATETIME NOT NULL,
  status ENUM('scheduled', 'sent', 'delivered', 'acknowledged', 'patient_reported_taken', 'missed', 'overdue', 'cancelled') NOT NULL DEFAULT 'scheduled',
  notification_id BIGINT NULL,
  sent_at DATETIME NULL,
  delivered_at DATETIME NULL,
  acknowledged_at DATETIME NULL,
  acknowledged_by_user_id INT NULL,
  patient_reported_note VARCHAR(255) NULL,
  created_by INT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_rpmrem_enr_status (enrollment_id, status, scheduled_for),
  INDEX idx_rpmrem_pat_status (patient_id, status, scheduled_for),
  CONSTRAINT fk_rpmrem_enrollment FOREIGN KEY (enrollment_id) REFERENCES rpm_enrollments (id),
  CONSTRAINT fk_rpmrem_patient FOREIGN KEY (patient_id) REFERENCES patients (id),
  CONSTRAINT fk_rpmrem_facility FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_rpmrem_rx FOREIGN KEY (prescription_id) REFERENCES prescriptions (id),
  CONSTRAINT fk_rpmrem_appt FOREIGN KEY (appointment_id) REFERENCES appointments (id),
  CONSTRAINT fk_rpmrem_notif FOREIGN KEY (notification_id) REFERENCES notifications (id),
  CONSTRAINT fk_rpmrem_created_by FOREIGN KEY (created_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Register RPM Missing-Reading & Reminder Scheduler Job
INSERT IGNORE INTO automation_jobs (job_code, job_name, is_enabled, interval_minutes, status, next_run_at)
VALUES ('rpm_missing_readings_check', 'RPM Missing Readings & Overdue Reminders Check', 1, 30, 'idle', NOW());

-- 7. Granular Alert Resolution Permission (Clinicians only; nurses can acknowledge/review but not resolve/dismiss clinical alerts)
INSERT IGNORE INTO permissions (permission_code, permission_name, module_name, description, module_code, resource_code, action_code, default_scope)
VALUES ('rpm.alerts.resolve', 'Resolve or Dismiss RPM Clinical Alerts', 'Clinical', 'Resolve or dismiss RPM clinical alerts after review', 'rpm', 'alert', 'resolve', 'facility');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code = 'rpm.alerts.resolve'
WHERE r.name IN ('doctor', 'clinical_director');
