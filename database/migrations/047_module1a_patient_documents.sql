-- MEDLINK Module 1A: Patient Documents & Clinical Attachments
-- Target database: medlink_test ONLY

INSERT IGNORE INTO permissions (permission_code, permission_name, module_name, description, module_code, resource_code, action_code, default_scope)
VALUES
  ('documents.view', 'View & Download Patient Documents', 'Clinical', 'View and download authorized patient clinical documents and radiology attachments', 'clinical', 'documents', 'view', 'facility'),
  ('documents.upload', 'Upload Patient Documents & Clinical Attachments', 'Clinical', 'Upload radiology images, lab reports, dental X-rays, consents, and referrals', 'clinical', 'documents', 'upload', 'facility');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.name IN ('doctor', 'nurse', 'lab_tech', 'pharmacist', 'receptionist', 'clinical_director')
  AND p.permission_code IN ('documents.view', 'documents.upload');

ALTER TABLE patient_documents
  MODIFY COLUMN doc_type ENUM(
    'consent',
    'refusal',
    'acceptance_letter',
    'xray_image',
    'radiology_image',
    'radiology_report',
    'lab_report',
    'dental_xray',
    'referral',
    'clinical_attachment',
    'other'
  ) NOT NULL,
  ADD COLUMN IF NOT EXISTS service_order_id INT NULL AFTER visit_id,
  ADD COLUMN IF NOT EXISTS title VARCHAR(180) NULL AFTER doc_type,
  ADD COLUMN IF NOT EXISTS description VARCHAR(500) NULL AFTER title,
  ADD COLUMN IF NOT EXISTS original_filename VARCHAR(255) NULL AFTER file_path,
  ADD COLUMN IF NOT EXISTS mime_type VARCHAR(100) NULL AFTER original_filename,
  ADD COLUMN IF NOT EXISTS file_size_bytes BIGINT NULL AFTER mime_type,
  ADD COLUMN IF NOT EXISTS sha256_hash CHAR(64) NULL AFTER file_size_bytes,
  ADD COLUMN IF NOT EXISTS is_archived TINYINT(1) NOT NULL DEFAULT 0 AFTER confidentiality_level,
  ADD INDEX IF NOT EXISTS idx_pd_order (service_order_id),
  ADD INDEX IF NOT EXISTS idx_pd_hash (patient_id, sha256_hash);

ALTER TABLE services
  ADD COLUMN IF NOT EXISTS requires_dental_xray TINYINT(1) NOT NULL DEFAULT 0 AFTER billing_trigger;
