-- MEDLINK Module 1D: Repeated-Diagnosis Clinical Alerts
-- Target database: medlink_test ONLY

INSERT IGNORE INTO permissions (permission_code, permission_name, module_name, description, module_code, resource_code, action_code, default_scope)
VALUES
  ('clinical_alerts.view', 'View Repeated-Diagnosis Clinical Alerts', 'Clinical', 'View repeated-diagnosis clinical alerts for authorized patients and facilities', 'clinical_alerts', 'alert', 'view', 'facility'),
  ('clinical_alerts.acknowledge', 'Acknowledge Repeated-Diagnosis Clinical Alerts', 'Clinical', 'Acknowledge repeated-diagnosis clinical alerts and document clinical follow-up plans', 'clinical_alerts', 'alert', 'acknowledge', 'facility');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.name IN ('doctor', 'clinical_director', 'nurse', 'admin')
  AND p.permission_code = 'clinical_alerts.view';

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.name IN ('doctor', 'clinical_director')
  AND p.permission_code = 'clinical_alerts.acknowledge';

CREATE TABLE IF NOT EXISTS clinical_repeated_diagnosis_alerts (
  id INT(11) NOT NULL AUTO_INCREMENT PRIMARY KEY,
  patient_id INT(11) NOT NULL,
  facility_id INT(11) NOT NULL,
  consultation_id INT(11) NOT NULL,
  visit_id INT(11) NOT NULL,
  diagnosis_id INT(11) NOT NULL,
  normalized_diag_key VARCHAR(64) NOT NULL,
  diagnosis_name VARCHAR(255) NOT NULL,
  icd11_code VARCHAR(20) NULL,
  occurrence_count INT(11) NOT NULL,
  threshold_count INT(11) NOT NULL DEFAULT 4,
  previous_records_json TEXT NOT NULL,
  status ENUM('open', 'acknowledged') NOT NULL DEFAULT 'open',
  acknowledged_by INT(11) NULL,
  acknowledged_at DATETIME NULL,
  acknowledgement_notes VARCHAR(1000) NULL,
  follow_up_plan VARCHAR(1000) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_rda_patient_diag (patient_id, normalized_diag_key),
  INDEX idx_rda_patient_status (patient_id, status),
  INDEX idx_rda_facility_status (facility_id, status),
  INDEX idx_rda_consultation (consultation_id),
  CONSTRAINT fk_rda_patient FOREIGN KEY (patient_id) REFERENCES patients(id) ON DELETE RESTRICT,
  CONSTRAINT fk_rda_facility FOREIGN KEY (facility_id) REFERENCES facilities(id) ON DELETE RESTRICT,
  CONSTRAINT fk_rda_consultation FOREIGN KEY (consultation_id) REFERENCES consultations(id) ON DELETE RESTRICT,
  CONSTRAINT fk_rda_visit FOREIGN KEY (visit_id) REFERENCES visits(id) ON DELETE RESTRICT,
  CONSTRAINT fk_rda_diagnosis FOREIGN KEY (diagnosis_id) REFERENCES diagnoses(id) ON DELETE RESTRICT,
  CONSTRAINT fk_rda_acknowledger FOREIGN KEY (acknowledged_by) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
