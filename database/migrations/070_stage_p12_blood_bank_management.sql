-- Stage P12: Module 3 Blood Bank Management (M03-R01, M03-R02, M03-R03, M03-R04)
-- Target DB: medlink_test ONLY

CREATE TABLE IF NOT EXISTS blood_bank_protocols (
  id INT(11) NOT NULL AUTO_INCREMENT,
  facility_id INT(11) NOT NULL,
  protocol_name VARCHAR(150) NOT NULL,
  required_screening_tests_json LONGTEXT NOT NULL,
  component_rules_json LONGTEXT NULL,
  allow_emergency_release TINYINT(1) NOT NULL DEFAULT 0,
  emergency_policy_notes VARCHAR(255) NULL,
  is_approved TINYINT(1) NOT NULL DEFAULT 0,
  created_by INT(11) NOT NULL,
  approved_by INT(11) NULL,
  approved_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_bbp_fac (facility_id, is_approved),
  CONSTRAINT fk_bbp_fac FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_bbp_cre FOREIGN KEY (created_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS blood_storage_units (
  id INT(11) NOT NULL AUTO_INCREMENT,
  facility_id INT(11) NOT NULL,
  unit_code VARCHAR(40) NOT NULL,
  name VARCHAR(120) NOT NULL,
  storage_type ENUM('refrigerator','freezer','platelet_agitator','quarantine_unit') NOT NULL DEFAULT 'refrigerator',
  min_temp_c DECIMAL(5,2) NOT NULL,
  max_temp_c DECIMAL(5,2) NOT NULL,
  current_temp_c DECIMAL(5,2) NULL,
  last_reading_at DATETIME NULL,
  iot_sensor_id VARCHAR(64) NULL,
  status ENUM('active','maintenance','offline') NOT NULL DEFAULT 'active',
  created_by INT(11) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_bsu_fac_code (facility_id, unit_code),
  CONSTRAINT fk_bsu_fac FOREIGN KEY (facility_id) REFERENCES facilities (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS blood_storage_temp_logs (
  id INT(11) NOT NULL AUTO_INCREMENT,
  storage_unit_id INT(11) NOT NULL,
  facility_id INT(11) NOT NULL,
  temperature_c DECIMAL(5,2) NOT NULL,
  source ENUM('manual','iot_sensor') NOT NULL DEFAULT 'manual',
  is_out_of_range TINYINT(1) NOT NULL DEFAULT 0,
  notes VARCHAR(255) NULL,
  recorded_by INT(11) NULL,
  recorded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_bstl_unit (storage_unit_id, recorded_at),
  CONSTRAINT fk_bstl_unit FOREIGN KEY (storage_unit_id) REFERENCES blood_storage_units (id),
  CONSTRAINT fk_bstl_fac FOREIGN KEY (facility_id) REFERENCES facilities (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS blood_donors (
  id INT(11) NOT NULL AUTO_INCREMENT,
  facility_id INT(11) NOT NULL,
  donor_no VARCHAR(40) NOT NULL,
  full_name VARCHAR(150) NOT NULL,
  date_of_birth DATE NOT NULL,
  sex ENUM('M','F','O') NOT NULL,
  phone VARCHAR(40) NOT NULL,
  email VARCHAR(120) NULL,
  national_id_ref VARCHAR(64) NULL,
  blood_group ENUM('A','B','AB','O','unknown') NOT NULL DEFAULT 'unknown',
  rh_factor ENUM('positive','negative','unknown') NOT NULL DEFAULT 'unknown',
  consent_signed TINYINT(1) NOT NULL DEFAULT 0,
  consent_signed_at DATETIME NULL,
  eligibility_status ENUM('eligible','temporarily_deferred','permanently_deferred') NOT NULL DEFAULT 'eligible',
  deferral_reason VARCHAR(255) NULL,
  deferral_until DATE NULL,
  reviewed_by INT(11) NULL,
  reviewed_at DATETIME NULL,
  created_by INT(11) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_bd_donor_no (donor_no),
  UNIQUE KEY uq_bd_fac_phone (facility_id, phone),
  KEY idx_bd_fac_elig (facility_id, eligibility_status),
  CONSTRAINT fk_bd_fac FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_bd_cre FOREIGN KEY (created_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS blood_donor_screenings (
  id INT(11) NOT NULL AUTO_INCREMENT,
  donor_id INT(11) NOT NULL,
  facility_id INT(11) NOT NULL,
  hemoglobin_g_dl DECIMAL(5,2) NULL,
  weight_kg DECIMAL(5,2) NULL,
  bp_systolic INT(11) NULL,
  bp_diastolic INT(11) NULL,
  pulse_bpm INT(11) NULL,
  temperature_c DECIMAL(4,2) NULL,
  outcome ENUM('eligible','deferred') NOT NULL,
  deferral_reason VARCHAR(255) NULL,
  screened_by INT(11) NOT NULL,
  screened_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_bds_donor (donor_id),
  CONSTRAINT fk_bds_donor FOREIGN KEY (donor_id) REFERENCES blood_donors (id),
  CONSTRAINT fk_bds_fac FOREIGN KEY (facility_id) REFERENCES facilities (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS blood_units (
  id INT(11) NOT NULL AUTO_INCREMENT,
  facility_id INT(11) NOT NULL,
  unit_no VARCHAR(40) NOT NULL,
  qr_token VARCHAR(128) NOT NULL,
  donor_id INT(11) NOT NULL,
  collection_date DATE NOT NULL,
  collection_site VARCHAR(120) NULL,
  donation_type ENUM('whole_blood','apheresis','directed','autologous') NOT NULL DEFAULT 'whole_blood',
  component_type ENUM('whole_blood','packed_rbc','platelets','ffp','cryoprecipitate') NOT NULL DEFAULT 'whole_blood',
  volume_ml INT(11) NOT NULL DEFAULT 450,
  abo_group ENUM('A','B','AB','O','unknown') NOT NULL DEFAULT 'unknown',
  rh_factor ENUM('positive','negative','unknown') NOT NULL DEFAULT 'unknown',
  storage_unit_id INT(11) NULL,
  expiry_date DATE NOT NULL,
  status ENUM('collected_quarantine','under_testing','available','reserved','issued','transfused','returned_quarantine','expired','recalled','discarded') NOT NULL DEFAULT 'collected_quarantine',
  collected_by INT(11) NOT NULL,
  validated_by INT(11) NULL,
  validated_at DATETIME NULL,
  quarantine_reason VARCHAR(255) NULL,
  disposal_reason VARCHAR(255) NULL,
  disposed_by INT(11) NULL,
  disposed_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_bu_unit_no (unit_no),
  KEY idx_bu_fac_stat (facility_id, status, component_type, abo_group, rh_factor, expiry_date),
  CONSTRAINT fk_bu_fac FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_bu_donor FOREIGN KEY (donor_id) REFERENCES blood_donors (id),
  CONSTRAINT fk_bu_stor FOREIGN KEY (storage_unit_id) REFERENCES blood_storage_units (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS blood_unit_tests (
  id INT(11) NOT NULL AUTO_INCREMENT,
  blood_unit_id INT(11) NOT NULL,
  facility_id INT(11) NOT NULL,
  test_category ENUM('abo_rh_grouping','infectious_screening','confirmatory') NOT NULL,
  test_name VARCHAR(100) NOT NULL,
  result ENUM('pending','non_reactive','negative','reactive','positive','inconclusive','confirmed') NOT NULL DEFAULT 'pending',
  abo_result ENUM('A','B','AB','O') NULL,
  rh_result ENUM('positive','negative') NULL,
  notes VARCHAR(255) NULL,
  performed_by INT(11) NOT NULL,
  performed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  verified_by INT(11) NULL,
  verified_at DATETIME NULL,
  PRIMARY KEY (id),
  KEY idx_but_unit (blood_unit_id, test_category),
  CONSTRAINT fk_but_unit FOREIGN KEY (blood_unit_id) REFERENCES blood_units (id),
  CONSTRAINT fk_but_fac FOREIGN KEY (facility_id) REFERENCES facilities (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS blood_requests (
  id INT(11) NOT NULL AUTO_INCREMENT,
  request_no VARCHAR(40) NOT NULL,
  facility_id INT(11) NOT NULL,
  patient_id INT(11) NOT NULL,
  visit_id INT(11) NOT NULL,
  admission_id INT(11) NULL,
  department_id INT(11) NULL,
  clinical_indication VARCHAR(255) NOT NULL,
  requested_component ENUM('whole_blood','packed_rbc','platelets','ffp','cryoprecipitate') NOT NULL,
  requested_abo ENUM('A','B','AB','O','any') NOT NULL DEFAULT 'any',
  requested_rh ENUM('positive','negative','any') NOT NULL DEFAULT 'any',
  quantity_units INT(11) NOT NULL DEFAULT 1,
  fulfilled_units INT(11) NOT NULL DEFAULT 0,
  priority ENUM('routine','urgent','emergency') NOT NULL DEFAULT 'routine',
  emergency_override_reason VARCHAR(255) NULL,
  status ENUM('submitted','pending_approval','under_testing','reserved','partially_fulfilled','fulfilled','rejected','cancelled') NOT NULL DEFAULT 'submitted',
  requested_by INT(11) NOT NULL,
  approved_by INT(11) NULL,
  approved_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_br_req_no (request_no),
  KEY idx_br_fac_stat (facility_id, status, priority),
  CONSTRAINT fk_br_fac FOREIGN KEY (facility_id) REFERENCES facilities (id),
  CONSTRAINT fk_br_pat FOREIGN KEY (patient_id) REFERENCES patients (id),
  CONSTRAINT fk_br_vis FOREIGN KEY (visit_id) REFERENCES visits (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS blood_crossmatches (
  id INT(11) NOT NULL AUTO_INCREMENT,
  request_id INT(11) NOT NULL,
  blood_unit_id INT(11) NOT NULL,
  facility_id INT(11) NOT NULL,
  patient_id INT(11) NOT NULL,
  patient_sample_ref VARCHAR(64) NOT NULL,
  method VARCHAR(64) NOT NULL DEFAULT 'serologic_crossmatch',
  compatibility_result ENUM('pending','compatible','incompatible') NOT NULL DEFAULT 'pending',
  is_reserved TINYINT(1) NOT NULL DEFAULT 0,
  reserved_at DATETIME NULL,
  tested_by INT(11) NOT NULL,
  tested_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  verified_by INT(11) NULL,
  verified_at DATETIME NULL,
  notes VARCHAR(255) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_bc_req_unit (request_id, blood_unit_id),
  KEY idx_bc_unit (blood_unit_id, is_reserved),
  CONSTRAINT fk_bc_req FOREIGN KEY (request_id) REFERENCES blood_requests (id),
  CONSTRAINT fk_bc_unit FOREIGN KEY (blood_unit_id) REFERENCES blood_units (id),
  CONSTRAINT fk_bc_fac FOREIGN KEY (facility_id) REFERENCES facilities (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS blood_issues (
  id INT(11) NOT NULL AUTO_INCREMENT,
  issue_no VARCHAR(40) NOT NULL,
  request_id INT(11) NOT NULL,
  blood_unit_id INT(11) NOT NULL,
  crossmatch_id INT(11) NULL,
  facility_id INT(11) NOT NULL,
  patient_id INT(11) NOT NULL,
  issued_by INT(11) NOT NULL,
  issued_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  received_by INT(11) NULL,
  received_at DATETIME NULL,
  transport_condition VARCHAR(120) NULL,
  is_emergency_release TINYINT(1) NOT NULL DEFAULT 0,
  emergency_clinician_id INT(11) NULL,
  emergency_reason VARCHAR(255) NULL,
  status ENUM('issued','returned_unused','transfused') NOT NULL DEFAULT 'issued',
  PRIMARY KEY (id),
  UNIQUE KEY uq_bi_issue_no (issue_no),
  UNIQUE KEY uq_bi_unit_active (blood_unit_id),
  CONSTRAINT fk_bi_req FOREIGN KEY (request_id) REFERENCES blood_requests (id),
  CONSTRAINT fk_bi_unit FOREIGN KEY (blood_unit_id) REFERENCES blood_units (id),
  CONSTRAINT fk_bi_fac FOREIGN KEY (facility_id) REFERENCES facilities (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS blood_transfusions (
  id INT(11) NOT NULL AUTO_INCREMENT,
  issue_id INT(11) NOT NULL,
  blood_unit_id INT(11) NOT NULL,
  patient_id INT(11) NOT NULL,
  visit_id INT(11) NOT NULL,
  facility_id INT(11) NOT NULL,
  started_at DATETIME NOT NULL,
  ended_at DATETIME NULL,
  outcome ENUM('in_progress','completed','stopped_reaction','partially_administered') NOT NULL DEFAULT 'in_progress',
  pre_vitals_json LONGTEXT NULL,
  post_vitals_json LONGTEXT NULL,
  adverse_reaction TINYINT(1) NOT NULL DEFAULT 0,
  reaction_severity ENUM('none','mild','moderate','severe','life_threatening') NOT NULL DEFAULT 'none',
  reaction_notes VARCHAR(500) NULL,
  intervention_notes VARCHAR(500) NULL,
  administered_by INT(11) NOT NULL,
  supervised_by INT(11) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_bt_pat (patient_id, created_at),
  CONSTRAINT fk_bt_issue FOREIGN KEY (issue_id) REFERENCES blood_issues (id),
  CONSTRAINT fk_bt_unit FOREIGN KEY (blood_unit_id) REFERENCES blood_units (id),
  CONSTRAINT fk_bt_fac FOREIGN KEY (facility_id) REFERENCES facilities (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS blood_recalls (
  id INT(11) NOT NULL AUTO_INCREMENT,
  recall_no VARCHAR(40) NOT NULL,
  facility_id INT(11) NOT NULL,
  blood_unit_id INT(11) NOT NULL,
  recall_reason VARCHAR(255) NOT NULL,
  severity ENUM('high','critical') NOT NULL DEFAULT 'high',
  status ENUM('open','investigating','disposed','closed') NOT NULL DEFAULT 'open',
  initiated_by INT(11) NOT NULL,
  resolved_by INT(11) NULL,
  resolved_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_brec_no (recall_no),
  CONSTRAINT fk_brec_unit FOREIGN KEY (blood_unit_id) REFERENCES blood_units (id),
  CONSTRAINT fk_brec_fac FOREIGN KEY (facility_id) REFERENCES facilities (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Seed granular Blood Bank permissions alongside existing bloodbank.view/manage/approve
INSERT IGNORE INTO permissions (permission_code, permission_name, module_name, description) VALUES
  ('bloodbank.request', 'Request Blood Products', 'Blood Bank', 'Submit clinical blood requests for patients'),
  ('bloodbank.transfuse', 'Record Blood Transfusion', 'Blood Bank', 'Document blood transfusion & adverse reactions');

-- Grant bloodbank.request to doctor & clinical_director; bloodbank.transfuse to nurse & doctor; bloodbank.view/manage/approve to blood_bank_staff
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.permission_code IN ('bloodbank.view', 'bloodbank.manage', 'bloodbank.approve', 'bloodbank.request', 'bloodbank.transfuse')
WHERE r.name = 'blood_bank_staff';

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.permission_code IN ('bloodbank.view', 'bloodbank.request', 'bloodbank.transfuse')
WHERE r.name IN ('doctor', 'clinical_director');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.permission_code IN ('bloodbank.view', 'bloodbank.transfuse')
WHERE r.name = 'nurse';

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.permission_code IN ('bloodbank.view', 'bloodbank.manage')
WHERE r.name = 'lab';
