-- MEDLINK Migration 029: Stage 9 Complete Hospital Operations & Clinical Workflows
-- Target: medlink_test ONLY (additive & idempotent on MariaDB 10.4.28)

-- 1. Doctor inpatient admission requests & authorized ward review / bed allocation
CREATE TABLE IF NOT EXISTS admission_requests (
  id INT AUTO_INCREMENT PRIMARY KEY,
  request_no VARCHAR(32) NOT NULL UNIQUE,
  visit_id INT NOT NULL,
  patient_id INT NOT NULL,
  consultation_id INT NULL,
  requested_by INT NOT NULL,
  preferred_ward_id INT NULL,
  urgency ENUM('routine','urgent','emergency') NOT NULL DEFAULT 'routine',
  admission_reason VARCHAR(255) NOT NULL,
  provisional_diagnosis VARCHAR(255) NULL,
  clinical_notes TEXT NULL,
  status ENUM('requested','admitted','rejected','cancelled') NOT NULL DEFAULT 'requested',
  reviewed_by INT NULL,
  reviewed_at DATETIME NULL,
  review_notes VARCHAR(255) NULL,
  admission_id INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_adm_req_visit (visit_id),
  INDEX idx_adm_req_patient (patient_id),
  INDEX idx_adm_req_status (status),
  CONSTRAINT fk_adm_req_visit FOREIGN KEY (visit_id) REFERENCES visits(id),
  CONSTRAINT fk_adm_req_patient FOREIGN KEY (patient_id) REFERENCES patients(id),
  CONSTRAINT fk_adm_req_user FOREIGN KEY (requested_by) REFERENCES users(id),
  CONSTRAINT fk_adm_req_ward FOREIGN KEY (preferred_ward_id) REFERENCES wards(id),
  CONSTRAINT fk_adm_req_reviewer FOREIGN KEY (reviewed_by) REFERENCES users(id),
  CONSTRAINT fk_adm_req_admission FOREIGN KEY (admission_id) REFERENCES admissions(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 2. Clinician discharge request tracking on admissions
ALTER TABLE admissions
  ADD COLUMN IF NOT EXISTS discharge_requested_by INT NULL AFTER admitted_at,
  ADD COLUMN IF NOT EXISTS discharge_requested_at DATETIME NULL AFTER discharge_requested_by,
  ADD COLUMN IF NOT EXISTS discharge_request_notes VARCHAR(255) NULL AFTER discharge_requested_at;

-- 3. Nursing care plans, targeted clinician escalation & shift handover documentation
ALTER TABLE nursing_assessments
  MODIFY COLUMN assessment_type ENUM('initial_nursing','wound_care','vital_observation','escalation','care_plan','shift_handover','general') NOT NULL DEFAULT 'general',
  ADD COLUMN IF NOT EXISTS care_plan TEXT NULL AFTER care_provided,
  ADD COLUMN IF NOT EXISTS escalated_to_doctor_id INT NULL AFTER escalation_required,
  ADD COLUMN IF NOT EXISTS handover_to_user_id INT NULL AFTER escalated_to_doctor_id;

-- 4. Imaging preparation/safety checklist, exam completion stage & formal diagnostic report amendments
ALTER TABLE service_orders
  MODIFY COLUMN workflow_stage ENUM('pending','specimen_collected','specimen_rejected','scheduled','in_progress','exam_completed','draft_result','verified','released','cancelled','not_performed') NOT NULL DEFAULT 'pending';

ALTER TABLE diagnostic_reports
  ADD COLUMN IF NOT EXISTS patient_identity_verified TINYINT(1) NOT NULL DEFAULT 0 AFTER scheduled_for,
  ADD COLUMN IF NOT EXISTS prep_safety_checklist TEXT NULL AFTER patient_identity_verified,
  ADD COLUMN IF NOT EXISTS exam_started_at DATETIME NULL AFTER prep_safety_checklist,
  ADD COLUMN IF NOT EXISTS exam_completed_at DATETIME NULL AFTER exam_started_at,
  ADD COLUMN IF NOT EXISTS exam_completed_by INT NULL AFTER exam_completed_at,
  ADD COLUMN IF NOT EXISTS amendment_count INT NOT NULL DEFAULT 0 AFTER critical_escalation_notes,
  ADD COLUMN IF NOT EXISTS last_amended_by INT NULL AFTER amendment_count,
  ADD COLUMN IF NOT EXISTS last_amended_at DATETIME NULL AFTER last_amended_by;

CREATE TABLE IF NOT EXISTS diagnostic_report_amendments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  report_id INT NOT NULL,
  service_order_id INT NOT NULL,
  previous_result_text TEXT NULL,
  previous_impression TEXT NULL,
  previous_numeric_value DECIMAL(14,4) NULL,
  previous_abnormal_flag VARCHAR(32) NULL,
  new_result_text TEXT NULL,
  new_impression TEXT NULL,
  new_numeric_value DECIMAL(14,4) NULL,
  new_abnormal_flag VARCHAR(32) NULL,
  amendment_reason VARCHAR(500) NOT NULL,
  amended_by INT NOT NULL,
  amended_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_dra_report (report_id),
  INDEX idx_dra_order (service_order_id),
  CONSTRAINT fk_dra_report FOREIGN KEY (report_id) REFERENCES diagnostic_reports(id),
  CONSTRAINT fk_dra_order FOREIGN KEY (service_order_id) REFERENCES service_orders(id),
  CONSTRAINT fk_dra_user FOREIGN KEY (amended_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 5. Referral follow-up documentation
ALTER TABLE transfers
  ADD COLUMN IF NOT EXISTS followup_notes TEXT NULL AFTER received_at,
  ADD COLUMN IF NOT EXISTS followup_recorded_by INT NULL AFTER followup_notes,
  ADD COLUMN IF NOT EXISTS followup_recorded_at DATETIME NULL AFTER followup_recorded_by;
