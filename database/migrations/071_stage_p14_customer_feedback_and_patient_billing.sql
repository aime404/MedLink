-- Stage P14: Customer Feedback (M19-R01) & Patient Billing Self-Service (M18-R02)
-- Target DB: medlink_test ONLY

CREATE TABLE IF NOT EXISTS patient_billing_inquiries (
  id INT(11) NOT NULL AUTO_INCREMENT,
  inquiry_no VARCHAR(40) NOT NULL,
  facility_id INT(11) NOT NULL,
  patient_id INT(11) NOT NULL,
  invoice_id INT(11) NULL,
  subject VARCHAR(150) NOT NULL,
  message TEXT NOT NULL,
  client_request_id VARCHAR(64) NULL,
  status ENUM('open','under_review','resolved','closed') NOT NULL DEFAULT 'open',
  staff_response TEXT NULL,
  responded_by INT(11) NULL,
  responded_at DATETIME NULL,
  created_by INT(11) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_pbi_no (inquiry_no),
  UNIQUE KEY uq_pbi_client_req (patient_id, client_request_id),
  KEY idx_pbi_pat (patient_id, status),
  CONSTRAINT fk_pbi_fac FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_pbi_pat FOREIGN KEY (patient_id) REFERENCES patients (id),
  CONSTRAINT fk_pbi_inv FOREIGN KEY (invoice_id) REFERENCES invoices (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS customer_feedback (
  id INT(11) NOT NULL AUTO_INCREMENT,
  reference_no VARCHAR(40) NOT NULL,
  facility_id INT(11) NOT NULL,
  department_id INT(11) NULL,
  visit_id INT(11) NULL,
  is_anonymous TINYINT(1) NOT NULL DEFAULT 0,
  patient_id INT(11) NULL,
  submitted_by_user_id INT(11) NULL,
  client_request_id VARCHAR(64) NULL,
  service_category VARCHAR(80) NOT NULL DEFAULT 'other',
  rating ENUM('Excellent','Good','Poor') NOT NULL,
  problem_description TEXT NULL,
  comments TEXT NULL,
  suggestions TEXT NULL,
  evidence_filename VARCHAR(255) NULL,
  evidence_mime_type VARCHAR(100) NULL,
  evidence_base64 LONGTEXT NULL,
  contact_consent TINYINT(1) NOT NULL DEFAULT 0,
  contact_info VARCHAR(150) NULL,
  is_confidential TINYINT(1) NOT NULL DEFAULT 0,
  status ENUM('New','Under Review','Action Required','Resolved','Closed') NOT NULL DEFAULT 'New',
  assigned_to INT(11) NULL,
  assigned_at DATETIME NULL,
  investigation_notes TEXT NULL,
  corrective_action TEXT NULL,
  resolution_reason VARCHAR(255) NULL,
  escalated_by INT(11) NULL,
  escalated_at DATETIME NULL,
  resolved_by INT(11) NULL,
  resolved_at DATETIME NULL,
  closed_by INT(11) NULL,
  closed_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_cf_ref (reference_no),
  UNIQUE KEY uq_cf_client_req (facility_id, client_request_id),
  KEY idx_cf_fac_stat (facility_id, status, rating, is_confidential),
  KEY idx_cf_pat (patient_id),
  CONSTRAINT fk_cf_fac FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_cf_pat FOREIGN KEY (patient_id) REFERENCES patients (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS customer_feedback_events (
  id INT(11) NOT NULL AUTO_INCREMENT,
  feedback_id INT(11) NOT NULL,
  event_type ENUM('submitted','reviewed','assigned','responded','escalated','resolved','closed') NOT NULL,
  actor_id INT(11) NULL,
  notes VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_cfe_fb (feedback_id),
  CONSTRAINT fk_cfe_fb FOREIGN KEY (feedback_id) REFERENCES customer_feedback (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO permissions (permission_code, permission_name, module_name, description) VALUES
  ('support.feedback.confidential', 'View Confidential Customer Feedback', 'Quality & Safety', 'Access confidential customer complaints');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.permission_code IN ('support.feedback.manage', 'support.feedback.confidential')
WHERE r.name IN ('customer_care_officer', 'clinical_director', 'managing_director', 'admin');
