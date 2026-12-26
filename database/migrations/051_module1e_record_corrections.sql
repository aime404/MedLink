-- MEDLINK Module 1E: Clinical Record Correction & Deletion Approval
-- Target database: medlink_test ONLY

INSERT IGNORE INTO permissions (permission_code, permission_name, module_name, description, module_code, resource_code, action_code, default_scope)
VALUES
  ('records.correction.view', 'View Record Correction Requests', 'Clinical', 'View clinical record correction, archival, and amendment requests', 'records', 'correction', 'view', 'facility'),
  ('records.correction.request', 'Request Record Correction', 'Clinical', 'Submit clinical record correction, soft-archival, or duplicate merge requests', 'records', 'correction', 'request', 'facility'),
  ('records.correction.approve', 'Approve Record Correction', 'Clinical', 'Approve or reject clinical record correction and archival requests', 'records', 'correction', 'approve', 'facility'),
  ('records.sealed.override', 'Review Sealed Record Corrections', 'Clinical', 'Review correction or archival requests on restricted, confidential, or sealed records', 'records', 'sealed', 'override', 'facility');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.name IN ('doctor', 'nurse', 'records_officer', 'clinical_director', 'medical_director', 'admin')
  AND p.permission_code = 'records.correction.view';

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.name IN ('doctor', 'nurse', 'receptionist', 'records_officer', 'clinical_director')
  AND p.permission_code = 'records.correction.request';

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.name IN ('clinical_director', 'medical_director', 'records_officer')
  AND p.permission_code = 'records.correction.approve';

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.name IN ('clinical_director', 'medical_director')
  AND p.permission_code = 'records.sealed.override';

ALTER TABLE patients
  ADD COLUMN IF NOT EXISTS is_archived TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS archived_at DATETIME NULL,
  ADD COLUMN IF NOT EXISTS merged_into_patient_id INT(11) NULL;

CREATE TABLE IF NOT EXISTS clinical_retention_policies (
  id INT(11) NOT NULL AUTO_INCREMENT PRIMARY KEY,
  facility_id INT(11) NULL,
  record_type VARCHAR(40) NOT NULL,
  retention_years INT(11) NULL COMMENT 'NULL = configurable legal policy not yet specified',
  allow_soft_delete TINYINT(1) NOT NULL DEFAULT 1,
  allow_physical_delete TINYINT(1) NOT NULL DEFAULT 0,
  require_sealed_override TINYINT(1) NOT NULL DEFAULT 1,
  updated_by INT(11) NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_crp_fac_type (facility_id, record_type),
  CONSTRAINT fk_crp_facility FOREIGN KEY (facility_id) REFERENCES facilities(id) ON DELETE RESTRICT,
  CONSTRAINT fk_crp_user FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO clinical_retention_policies (facility_id, record_type, retention_years, allow_soft_delete, allow_physical_delete, require_sealed_override)
VALUES
  (NULL, 'patient_profile', NULL, 1, 0, 1),
  (NULL, 'consultation', NULL, 0, 0, 1),
  (NULL, 'diagnosis', NULL, 0, 0, 1),
  (NULL, 'prescription', NULL, 0, 0, 1),
  (NULL, 'triage', NULL, 0, 0, 1),
  (NULL, 'diagnostic_report', NULL, 0, 0, 1),
  (NULL, 'patient_document', NULL, 1, 0, 1),
  (NULL, 'duplicate_patient', NULL, 1, 0, 1);

CREATE TABLE IF NOT EXISTS clinical_record_correction_requests (
  id INT(11) NOT NULL AUTO_INCREMENT PRIMARY KEY,
  patient_id INT(11) NOT NULL,
  facility_id INT(11) NOT NULL,
  department_id INT(11) NULL,
  record_type ENUM('patient_profile', 'consultation', 'diagnosis', 'prescription', 'triage', 'diagnostic_report', 'patient_document', 'duplicate_patient') NOT NULL,
  record_id INT(11) NOT NULL,
  action_type ENUM('amend', 'soft_delete', 'merge_duplicate') NOT NULL DEFAULT 'amend',
  original_snapshot_json LONGTEXT NOT NULL,
  original_snapshot_hash CHAR(64) NOT NULL,
  proposed_changes_json LONGTEXT NOT NULL,
  reason VARCHAR(1000) NOT NULL,
  confidentiality_level ENUM('standard', 'restricted', 'confidential', 'sealed') NOT NULL DEFAULT 'standard',
  status ENUM('pending', 'approved', 'rejected', 'cancelled') NOT NULL DEFAULT 'pending',
  requested_by INT(11) NOT NULL,
  requested_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reviewed_by INT(11) NULL,
  reviewed_at DATETIME NULL,
  review_notes VARCHAR(1000) NULL,
  applied_at DATETIME NULL,
  applied_result_json LONGTEXT NULL,
  INDEX idx_crcr_patient_status (patient_id, status),
  INDEX idx_crcr_facility_dept (facility_id, department_id, status),
  INDEX idx_crcr_record (record_type, record_id),
  CONSTRAINT fk_crcr_patient FOREIGN KEY (patient_id) REFERENCES patients(id) ON DELETE RESTRICT,
  CONSTRAINT fk_crcr_facility FOREIGN KEY (facility_id) REFERENCES facilities(id) ON DELETE RESTRICT,
  CONSTRAINT fk_crcr_department FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE RESTRICT,
  CONSTRAINT fk_crcr_requester FOREIGN KEY (requested_by) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_crcr_reviewer FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
