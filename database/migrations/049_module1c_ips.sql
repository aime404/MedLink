-- MEDLINK Module 1C: International Patient Summary (IPS)
-- Target database: medlink_test ONLY

INSERT IGNORE INTO permissions (permission_code, permission_name, module_name, description, module_code, resource_code, action_code, default_scope)
VALUES
  ('ips.view', 'View International Patient Summary', 'Clinical', 'View and export International Patient Summary records', 'ips', 'summary', 'view', 'facility'),
  ('ips.manage', 'Manage International Patient Summary', 'Clinical', 'Generate and update draft International Patient Summary versions', 'ips', 'summary', 'manage', 'facility'),
  ('ips.approve', 'Approve International Patient Summary', 'Clinical', 'Clinically review and approve International Patient Summary versions', 'ips', 'summary', 'approve', 'facility');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.name IN ('doctor', 'clinical_director', 'nurse', 'records_officer', 'admin')
  AND p.permission_code = 'ips.view';

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.name IN ('doctor', 'clinical_director')
  AND p.permission_code IN ('ips.manage', 'ips.approve');

CREATE TABLE IF NOT EXISTS patient_ips_versions (
  id INT(11) NOT NULL AUTO_INCREMENT PRIMARY KEY,
  patient_id INT(11) NOT NULL,
  facility_id INT(11) NOT NULL,
  version_no INT(11) NOT NULL,
  status ENUM('draft', 'approved', 'superseded', 'needs_re_review') NOT NULL DEFAULT 'draft',
  summary_json LONGTEXT NOT NULL,
  source_snapshot_hash CHAR(64) NOT NULL,
  missing_sections_json TEXT NULL,
  authored_by INT(11) NOT NULL,
  approved_by INT(11) NULL,
  approved_at DATETIME NULL,
  amendment_reason VARCHAR(500) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_ips_patient_version (patient_id, version_no),
  INDEX idx_ips_patient_status (patient_id, status),
  INDEX idx_ips_facility_created (facility_id, created_at),
  CONSTRAINT fk_ips_patient FOREIGN KEY (patient_id) REFERENCES patients(id) ON DELETE RESTRICT,
  CONSTRAINT fk_ips_facility FOREIGN KEY (facility_id) REFERENCES facilities(id) ON DELETE RESTRICT,
  CONSTRAINT fk_ips_author FOREIGN KEY (authored_by) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_ips_approver FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
