-- MEDLINK Migration 026: Stage 4 Complete Hospital Operations & Workflow Integration
-- Target: medlink_test ONLY (additive & idempotent on MariaDB 10.4.28)

-- 1. Admissions clinical & discharge extensions
ALTER TABLE admissions
  ADD COLUMN IF NOT EXISTS admitting_doctor_id INT NULL AFTER visit_id,
  ADD COLUMN IF NOT EXISTS admission_reason VARCHAR(255) NULL AFTER daily_bed_rate,
  ADD COLUMN IF NOT EXISTS admission_diagnosis VARCHAR(255) NULL AFTER admission_reason,
  ADD COLUMN IF NOT EXISTS admission_notes TEXT NULL AFTER admission_diagnosis,
  ADD COLUMN IF NOT EXISTS discharge_doctor_id INT NULL AFTER discharged_at,
  ADD COLUMN IF NOT EXISTS discharge_diagnosis VARCHAR(255) NULL AFTER discharge_doctor_id,
  ADD COLUMN IF NOT EXISTS discharge_summary TEXT NULL AFTER discharge_diagnosis,
  ADD COLUMN IF NOT EXISTS discharge_instructions TEXT NULL AFTER discharge_summary;

-- 2. Daily inpatient clinical notes & nursing observations
CREATE TABLE IF NOT EXISTS admission_notes (
  id INT AUTO_INCREMENT PRIMARY KEY,
  admission_id INT NOT NULL,
  patient_id INT NOT NULL,
  visit_id INT NOT NULL,
  note_type ENUM('daily_round','nursing_observation','progress','discharge_plan') NOT NULL DEFAULT 'daily_round',
  clinical_note TEXT NOT NULL,
  vitals_snapshot JSON NULL,
  recorded_by INT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_adm_notes_adm (admission_id),
  INDEX idx_adm_notes_patient (patient_id),
  CONSTRAINT fk_adm_notes_adm FOREIGN KEY (admission_id) REFERENCES admissions(id),
  CONSTRAINT fk_adm_notes_patient FOREIGN KEY (patient_id) REFERENCES patients(id),
  CONSTRAINT fk_adm_notes_visit FOREIGN KEY (visit_id) REFERENCES visits(id),
  CONSTRAINT fk_adm_notes_user FOREIGN KEY (recorded_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 3. Inpatient bed transfer audit history
CREATE TABLE IF NOT EXISTS bed_transfers (
  id INT AUTO_INCREMENT PRIMARY KEY,
  admission_id INT NOT NULL,
  patient_id INT NOT NULL,
  visit_id INT NOT NULL,
  from_bed_id INT NOT NULL,
  to_bed_id INT NOT NULL,
  transfer_reason VARCHAR(255) NOT NULL,
  transferred_by INT NOT NULL,
  transferred_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_bed_trf_adm (admission_id),
  CONSTRAINT fk_bed_trf_adm FOREIGN KEY (admission_id) REFERENCES admissions(id),
  CONSTRAINT fk_bed_trf_from FOREIGN KEY (from_bed_id) REFERENCES beds(id),
  CONSTRAINT fk_bed_trf_to FOREIGN KEY (to_bed_id) REFERENCES beds(id),
  CONSTRAINT fk_bed_trf_user FOREIGN KEY (transferred_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 4. Medication Administration Records (MAR)
CREATE TABLE IF NOT EXISTS medication_administrations (
  id INT AUTO_INCREMENT PRIMARY KEY,
  patient_id INT NOT NULL,
  visit_id INT NOT NULL,
  admission_id INT NULL,
  prescription_id INT NULL,
  drug_id INT NOT NULL,
  dose_given VARCHAR(100) NOT NULL,
  route VARCHAR(50) NOT NULL DEFAULT 'oral',
  administration_status ENUM('administered','held','refused','missed') NOT NULL DEFAULT 'administered',
  notes VARCHAR(255) NULL,
  administered_by INT NOT NULL,
  administered_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_mar_patient (patient_id),
  INDEX idx_mar_visit (visit_id),
  CONSTRAINT fk_mar_patient FOREIGN KEY (patient_id) REFERENCES patients(id),
  CONSTRAINT fk_mar_visit FOREIGN KEY (visit_id) REFERENCES visits(id),
  CONSTRAINT fk_mar_drug FOREIGN KEY (drug_id) REFERENCES drugs(id),
  CONSTRAINT fk_mar_user FOREIGN KEY (administered_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 5. Nursing assessments & wound care
CREATE TABLE IF NOT EXISTS nursing_assessments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  patient_id INT NOT NULL,
  visit_id INT NOT NULL,
  admission_id INT NULL,
  assessment_type ENUM('initial_nursing','wound_care','vital_observation','escalation','general') NOT NULL DEFAULT 'general',
  findings TEXT NOT NULL,
  wound_site VARCHAR(120) NULL,
  care_provided TEXT NULL,
  escalation_required TINYINT(1) NOT NULL DEFAULT 0,
  assessed_by INT NOT NULL,
  assessed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_nurs_assess_patient (patient_id),
  INDEX idx_nurs_assess_visit (visit_id),
  CONSTRAINT fk_nurs_assess_patient FOREIGN KEY (patient_id) REFERENCES patients(id),
  CONSTRAINT fk_nurs_assess_visit FOREIGN KEY (visit_id) REFERENCES visits(id),
  CONSTRAINT fk_nurs_assess_user FOREIGN KEY (assessed_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 6. Extend transfers for internal & external referrals
ALTER TABLE transfers
  ADD COLUMN IF NOT EXISTS referral_scope ENUM('internal','external') NOT NULL DEFAULT 'external' AFTER visit_id,
  ADD COLUMN IF NOT EXISTS patient_id INT NULL AFTER visit_id,
  ADD COLUMN IF NOT EXISTS from_department_id INT NULL AFTER referral_scope,
  ADD COLUMN IF NOT EXISTS to_department_id INT NULL AFTER from_department_id,
  ADD COLUMN IF NOT EXISTS urgency ENUM('routine','urgent','emergency') NOT NULL DEFAULT 'routine' AFTER transfer_type;

-- 7. Patient informed consent & refusal records
CREATE TABLE IF NOT EXISTS patient_consents (
  id INT AUTO_INCREMENT PRIMARY KEY,
  consent_no VARCHAR(32) NOT NULL UNIQUE,
  patient_id INT NOT NULL,
  visit_id INT NULL,
  service_order_id INT NULL,
  procedure_name VARCHAR(200) NOT NULL,
  consent_status ENUM('consented','refused','withdrawn') NOT NULL,
  explanation_summary TEXT NULL,
  refusal_reason TEXT NULL,
  patient_or_guardian_name VARCHAR(150) NOT NULL,
  signature_method ENUM('digital','physical_on_file','verbal_witnessed') NOT NULL DEFAULT 'digital',
  witness_name VARCHAR(150) NULL,
  recorded_by INT NOT NULL,
  recorded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_consent_patient (patient_id),
  INDEX idx_consent_visit (visit_id),
  CONSTRAINT fk_consent_patient FOREIGN KEY (patient_id) REFERENCES patients(id),
  CONSTRAINT fk_consent_user FOREIGN KEY (recorded_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 8. Clinical incident reporting & restricted investigation
CREATE TABLE IF NOT EXISTS clinical_incidents (
  id INT AUTO_INCREMENT PRIMARY KEY,
  incident_no VARCHAR(32) NOT NULL UNIQUE,
  patient_id INT NULL,
  visit_id INT NULL,
  department_id INT NULL,
  incident_type VARCHAR(80) NOT NULL,
  severity ENUM('low','moderate','high','critical') NOT NULL DEFAULT 'moderate',
  description TEXT NOT NULL,
  immediate_action TEXT NULL,
  reported_by INT NOT NULL,
  reported_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  investigation_status ENUM('reported','under_investigation','resolved','closed') NOT NULL DEFAULT 'reported',
  investigator_id INT NULL,
  investigation_findings TEXT NULL,
  corrective_action TEXT NULL,
  resolved_at DATETIME NULL,
  INDEX idx_incident_patient (patient_id),
  INDEX idx_incident_status (investigation_status),
  CONSTRAINT fk_incident_reporter FOREIGN KEY (reported_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 9. Pharmacy stock tracking, expiry, batch & substitutions
ALTER TABLE drugs
  ADD COLUMN IF NOT EXISTS batch_number VARCHAR(64) NULL AFTER stock_qty,
  ADD COLUMN IF NOT EXISTS expiry_date DATE NULL AFTER batch_number,
  ADD COLUMN IF NOT EXISTS reorder_level INT NOT NULL DEFAULT 10 AFTER expiry_date,
  ADD COLUMN IF NOT EXISTS is_active TINYINT(1) NOT NULL DEFAULT 1 AFTER reorder_level;

CREATE TABLE IF NOT EXISTS drug_stock_movements (
  id INT AUTO_INCREMENT PRIMARY KEY,
  drug_id INT NOT NULL,
  movement_type ENUM('dispense','reversal','restock','return','adjustment','substitution_out') NOT NULL,
  quantity_delta INT NOT NULL,
  balance_after INT NOT NULL,
  batch_number VARCHAR(64) NULL,
  expiry_date DATE NULL,
  reference_type VARCHAR(40) NULL,
  reference_id INT NULL,
  reason VARCHAR(255) NULL,
  performed_by INT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_dsm_drug (drug_id),
  CONSTRAINT fk_dsm_drug FOREIGN KEY (drug_id) REFERENCES drugs(id),
  CONSTRAINT fk_dsm_user FOREIGN KEY (performed_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS prescription_substitutions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  prescription_id INT NOT NULL,
  original_drug_id INT NOT NULL,
  substitute_drug_id INT NOT NULL,
  reason VARCHAR(255) NOT NULL,
  protocol_ref VARCHAR(80) NULL,
  substituted_by INT NOT NULL,
  substituted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_psub_rx (prescription_id),
  CONSTRAINT fk_psub_rx FOREIGN KEY (prescription_id) REFERENCES prescriptions(id),
  CONSTRAINT fk_psub_orig FOREIGN KEY (original_drug_id) REFERENCES drugs(id),
  CONSTRAINT fk_psub_sub FOREIGN KEY (substitute_drug_id) REFERENCES drugs(id),
  CONSTRAINT fk_psub_user FOREIGN KEY (substituted_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 10. Critical lab/imaging result notification & clinician acknowledgement
ALTER TABLE diagnostic_reports
  ADD COLUMN IF NOT EXISTS critical_notified_at DATETIME NULL AFTER released_at,
  ADD COLUMN IF NOT EXISTS critical_acknowledged_by INT NULL AFTER critical_notified_at,
  ADD COLUMN IF NOT EXISTS critical_acknowledged_at DATETIME NULL AFTER critical_acknowledged_by,
  ADD COLUMN IF NOT EXISTS critical_escalation_notes VARCHAR(255) NULL AFTER critical_acknowledged_at;

-- 11. Stage 4 Permissions & Least-Privilege Role Assignments
INSERT IGNORE INTO permissions (permission_code, permission_name, module_name, module_code, resource_code, action_code, default_scope, description) VALUES
  ('referrals.view', 'View Internal & External Referrals', 'Clinical Operations', 'clinical_ops', 'referrals', 'view', 'department', 'View patient referrals and transfer summaries'),
  ('referrals.manage', 'Create & Update Referrals', 'Clinical Operations', 'clinical_ops', 'referrals', 'manage', 'department', 'Initiate and update internal/external patient referrals'),
  ('consents.manage', 'Record Patient Consents & Refusals', 'Clinical Operations', 'clinical_ops', 'consents', 'manage', 'department', 'Document informed consent and procedure refusals'),
  ('incidents.report', 'Report Clinical Incidents', 'Quality & Safety', 'incidents', 'incidents', 'create', 'facility', 'Submit clinical safety incident reports'),
  ('incidents.investigate', 'Investigate & Resolve Incidents', 'Quality & Safety', 'incidents', 'incidents', 'approve', 'facility', 'Conduct restricted incident investigations and corrective actions'),
  ('certificates.issue', 'Issue Medical Certificates', 'Clinical Operations', 'clinical_ops', 'certificates', 'create', 'department', 'Issue authorized medical leave, fitness, and dietary certificates'),
  ('clinical.mar.record', 'Record Medication Administration (MAR)', 'Nursing & Inpatient', 'nursing', 'mar', 'create', 'department', 'Record inpatient/outpatient medication administration and nursing assessments');

-- Grant all Stage 4 permissions to Admin automatically
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code IN (
  'referrals.view','referrals.manage','consents.manage','incidents.report','incidents.investigate','certificates.issue','clinical.mar.record'
)
WHERE r.name = 'admin';

-- Least-privilege grants to Doctor
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code IN (
  'admissions.view','admissions.create','admissions.update','referrals.view','referrals.manage','consents.manage','incidents.report','certificates.issue'
)
WHERE r.name = 'doctor';

-- Least-privilege grants to Nurse & Ward Staff
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code IN (
  'admissions.view','admissions.update','referrals.view','consents.manage','incidents.report','clinical.mar.record'
)
WHERE r.name IN ('nurse', 'ward_staff');

-- Least-privilege grants to Clinical Director & Auditor & Managing Director
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code IN (
  'admissions.view','referrals.view','incidents.report','incidents.investigate','reports.view'
)
WHERE r.name IN ('clinical_director', 'managing_director');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code IN ('referrals.view','incidents.investigate','reports.view','audit.view')
WHERE r.name = 'auditor';
