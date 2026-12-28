-- Stage P11: Official MINISANTE HMIS Reporting, Immunizations, e-Rx QR/Signature & Hourly Inpatient Billing
-- Target DB: medlink_test ONLY

CREATE TABLE IF NOT EXISTS hmis_reports (
  id INT(11) NOT NULL AUTO_INCREMENT,
  report_no VARCHAR(40) NOT NULL,
  facility_id INT(11) NOT NULL,
  period_type ENUM('monthly','quarterly','custom') NOT NULL DEFAULT 'monthly',
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  status ENUM('draft','reviewed','approved','exported') NOT NULL DEFAULT 'draft',
  completeness_score DECIMAL(5,2) NOT NULL DEFAULT 100.00,
  validation_warnings_json LONGTEXT NULL,
  summary_json LONGTEXT NULL,
  prepared_by INT(11) NOT NULL,
  reviewed_by INT(11) NULL,
  reviewed_at DATETIME NULL,
  approved_by INT(11) NULL,
  approved_at DATETIME NULL,
  submission_channel ENUM('manual_export_only','external_api_unconfigured') NOT NULL DEFAULT 'manual_export_only',
  notes VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_hmis_report_no (report_no),
  KEY idx_hmis_fac_period (facility_id, period_start, period_end, status),
  CONSTRAINT fk_hmis_fac FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_hmis_prep FOREIGN KEY (prepared_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS hmis_report_indicators (
  id INT(11) NOT NULL AUTO_INCREMENT,
  hmis_report_id INT(11) NOT NULL,
  indicator_code VARCHAR(40) NOT NULL,
  category VARCHAR(64) NOT NULL,
  indicator_name VARCHAR(180) NOT NULL,
  numerator DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  denominator DECIMAL(14,2) NULL,
  calculated_result DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  unit VARCHAR(32) NOT NULL DEFAULT 'count',
  breakdown_json LONGTEXT NULL,
  PRIMARY KEY (id),
  KEY idx_hri_report (hmis_report_id),
  CONSTRAINT fk_hri_report FOREIGN KEY (hmis_report_id) REFERENCES hmis_reports (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS hmis_report_events (
  id INT(11) NOT NULL AUTO_INCREMENT,
  hmis_report_id INT(11) NOT NULL,
  event_type ENUM('generated','reviewed','approved','reopened','exported') NOT NULL,
  actor_id INT(11) NOT NULL,
  reason VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_hre_report (hmis_report_id),
  CONSTRAINT fk_hre_report FOREIGN KEY (hmis_report_id) REFERENCES hmis_reports (id) ON DELETE CASCADE,
  CONSTRAINT fk_hre_actor FOREIGN KEY (actor_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS patient_immunizations (
  id INT(11) NOT NULL AUTO_INCREMENT,
  patient_id INT(11) NOT NULL,
  facility_id INT(11) NOT NULL,
  visit_id INT(11) NULL,
  vaccine_name VARCHAR(150) NOT NULL,
  vaccine_code VARCHAR(40) NULL,
  dose_number INT(11) NOT NULL DEFAULT 1,
  lot_number VARCHAR(64) NULL,
  administered_date DATE NOT NULL,
  site VARCHAR(64) NULL,
  route VARCHAR(64) NULL,
  next_due_date DATE NULL,
  administered_by INT(11) NOT NULL,
  status ENUM('administered','cancelled') NOT NULL DEFAULT 'administered',
  cancellation_reason VARCHAR(255) NULL,
  notes VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_pi_pat (patient_id, status),
  KEY idx_pi_fac (facility_id, administered_date),
  CONSTRAINT fk_pi_pat FOREIGN KEY (patient_id) REFERENCES patients (id),
  CONSTRAINT fk_pi_fac FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_pi_admin FOREIGN KEY (administered_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE prescriptions
  ADD COLUMN IF NOT EXISTS prescription_no VARCHAR(40) NULL,
  ADD COLUMN IF NOT EXISTS qr_verification_token VARCHAR(128) NULL,
  ADD COLUMN IF NOT EXISTS digital_signature_hash VARCHAR(128) NULL,
  ADD COLUMN IF NOT EXISTS signed_by INT(11) NULL,
  ADD COLUMN IF NOT EXISTS signed_at DATETIME NULL,
  ADD COLUMN IF NOT EXISTS prescriber_name_snapshot VARCHAR(150) NULL,
  ADD COLUMN IF NOT EXISTS prescriber_license_snapshot VARCHAR(64) NULL;

ALTER TABLE wards
  ADD COLUMN IF NOT EXISTS hourly_rate DECIMAL(12,2) NULL;

ALTER TABLE admissions
  ADD COLUMN IF NOT EXISTS billing_basis ENUM('daily','hourly') NOT NULL DEFAULT 'daily',
  ADD COLUMN IF NOT EXISTS hours_billed INT(11) NOT NULL DEFAULT 0;
