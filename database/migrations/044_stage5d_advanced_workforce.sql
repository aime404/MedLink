-- MEDLINK Stage 5D: Advanced HR & Workforce Management
-- Target database: medlink_test ONLY

-- 1. Permissions
INSERT IGNORE INTO permissions (permission_code, permission_name, module_name, description, module_code, resource_code, action_code, default_scope)
VALUES
  ('hr.shifts.view', 'View Staff Shifts & Coverage', 'HR', 'View shift schedules, coverage, and workforce alerts', 'hr', 'shifts', 'view', 'facility'),
  ('hr.shifts.manage', 'Manage Staff Shifts & Staffing Targets', 'HR', 'Create shift templates, assign/swap shifts, and configure staffing targets', 'hr', 'shifts', 'manage', 'facility'),
  ('hr.credentials.verify', 'Verify Staff Credentials & Licences', 'HR', 'Verify or reject staff qualifications and professional licences', 'hr', 'credentials', 'verify', 'facility'),
  ('hr.training.manage', 'Manage Training & Competency', 'HR', 'Manage training programmes, sessions, enrolments, and competency assessments', 'hr', 'training', 'manage', 'facility'),
  ('hr.performance.manage', 'Manage Performance Reviews', 'HR', 'Create and submit employee performance reviews', 'hr', 'performance', 'manage', 'facility');

-- Grant Stage 5D permissions to appropriate HR & management roles
INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.name = 'hr_manager'
  AND p.permission_code IN ('hr.shifts.view', 'hr.shifts.manage', 'hr.credentials.verify', 'hr.training.manage', 'hr.performance.manage');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.name IN ('hr_officer', 'department_head')
  AND p.permission_code IN ('hr.shifts.view', 'hr.shifts.manage', 'hr.training.manage', 'hr.performance.manage');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.name = 'auditor'
  AND p.permission_code IN ('hr.shifts.view');

-- 2. Module A — Shift Templates & Assignments
CREATE TABLE IF NOT EXISTS hr_shift_templates (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  facility_id INT NOT NULL,
  department_id INT NULL,
  template_code VARCHAR(40) NOT NULL,
  name VARCHAR(120) NOT NULL,
  shift_type ENUM('morning', 'afternoon', 'night', 'custom') NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  duration_minutes INT NOT NULL,
  min_rest_hours INT NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by INT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_hst_fac_code (facility_id, template_code),
  CONSTRAINT fk_hst_fac FOREIGN KEY (facility_id) REFERENCES facilities(id),
  CONSTRAINT fk_hst_dept FOREIGN KEY (department_id) REFERENCES departments(id),
  CONSTRAINT fk_hst_user FOREIGN KEY (created_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS hr_shift_assignments (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  facility_id INT NOT NULL,
  department_id INT NOT NULL,
  employee_id BIGINT NOT NULL,
  template_id BIGINT NOT NULL,
  shift_date DATE NOT NULL,
  start_datetime DATETIME NOT NULL,
  end_datetime DATETIME NOT NULL,
  status ENUM('assigned', 'confirmed', 'completed', 'missed', 'cancelled', 'swapped') NOT NULL DEFAULT 'assigned',
  recurring_group_code VARCHAR(50) NULL,
  notes VARCHAR(255) NULL,
  assigned_by INT NOT NULL,
  swapped_with_assignment_id BIGINT NULL,
  change_reason VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_hsa_emp_dt (employee_id, start_datetime, end_datetime),
  KEY idx_hsa_fac_dept_date (facility_id, department_id, shift_date),
  CONSTRAINT fk_hsa_fac FOREIGN KEY (facility_id) REFERENCES facilities(id),
  CONSTRAINT fk_hsa_dept FOREIGN KEY (department_id) REFERENCES departments(id),
  CONSTRAINT fk_hsa_emp FOREIGN KEY (employee_id) REFERENCES hr_employees(id),
  CONSTRAINT fk_hsa_tpl FOREIGN KEY (template_id) REFERENCES hr_shift_templates(id),
  CONSTRAINT fk_hsa_user FOREIGN KEY (assigned_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS hr_shift_audit_events (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  assignment_id BIGINT NOT NULL,
  action VARCHAR(40) NOT NULL,
  previous_status VARCHAR(30) NULL,
  new_status VARCHAR(30) NOT NULL,
  reason VARCHAR(255) NULL,
  actor_id INT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_hsae_asgn FOREIGN KEY (assignment_id) REFERENCES hr_shift_assignments(id),
  CONSTRAINT fk_hsae_user FOREIGN KEY (actor_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 3. Module B — Department Staffing Targets
CREATE TABLE IF NOT EXISTS hr_staffing_targets (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  facility_id INT NOT NULL,
  department_id INT NOT NULL,
  shift_type ENUM('morning', 'afternoon', 'night', 'custom') NOT NULL,
  required_role VARCHAR(80) NOT NULL,
  required_count INT NOT NULL,
  effective_from DATE NOT NULL,
  effective_to DATE NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  configured_by INT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_hstr_fac_dept (facility_id, department_id, shift_type),
  CONSTRAINT fk_hstr_fac FOREIGN KEY (facility_id) REFERENCES facilities(id),
  CONSTRAINT fk_hstr_dept FOREIGN KEY (department_id) REFERENCES departments(id),
  CONSTRAINT fk_hstr_user FOREIGN KEY (configured_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 4. Module C — Overtime Requests & Payroll Integration
CREATE TABLE IF NOT EXISTS hr_overtime_requests (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  facility_id INT NOT NULL,
  department_id INT NULL,
  employee_id BIGINT NOT NULL,
  shift_assignment_id BIGINT NULL,
  work_date DATE NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  requested_hours DECIMAL(6,2) NOT NULL,
  approved_hours DECIMAL(6,2) NULL,
  reason VARCHAR(255) NOT NULL,
  status ENUM('pending', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
  requested_by INT NOT NULL,
  reviewed_by INT NULL,
  reviewed_at DATETIME NULL,
  decision_reason VARCHAR(255) NULL,
  payroll_run_id BIGINT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_hot_emp_date (employee_id, work_date, status),
  CONSTRAINT fk_hot_fac FOREIGN KEY (facility_id) REFERENCES facilities(id),
  CONSTRAINT fk_hot_dept FOREIGN KEY (department_id) REFERENCES departments(id),
  CONSTRAINT fk_hot_emp FOREIGN KEY (employee_id) REFERENCES hr_employees(id),
  CONSTRAINT fk_hot_asgn FOREIGN KEY (shift_assignment_id) REFERENCES hr_shift_assignments(id),
  CONSTRAINT fk_hot_req_by FOREIGN KEY (requested_by) REFERENCES users(id),
  CONSTRAINT fk_hot_rev_by FOREIGN KEY (reviewed_by) REFERENCES users(id),
  CONSTRAINT fk_hot_prun FOREIGN KEY (payroll_run_id) REFERENCES payroll_runs(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 5. Module D — Staff Qualifications & Licences
CREATE TABLE IF NOT EXISTS hr_facility_credential_policies (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  facility_id INT NOT NULL,
  job_title_pattern VARCHAR(120) NOT NULL,
  requires_verified_licence TINYINT(1) NOT NULL DEFAULT 1,
  configured_by INT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_hfcp_fac_pat (facility_id, job_title_pattern),
  CONSTRAINT fk_hfcp_fac FOREIGN KEY (facility_id) REFERENCES facilities(id),
  CONSTRAINT fk_hfcp_user FOREIGN KEY (configured_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS hr_staff_credentials (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  employee_id BIGINT NOT NULL,
  facility_id INT NOT NULL,
  credential_type ENUM('licence', 'degree', 'diploma', 'certificate', 'other') NOT NULL,
  institution VARCHAR(150) NOT NULL,
  award_name VARCHAR(150) NOT NULL,
  licence_number VARCHAR(80) NULL,
  issue_date DATE NOT NULL,
  expiry_date DATE NULL,
  document_ref VARCHAR(255) NULL,
  verification_status ENUM('pending', 'verified', 'rejected', 'expired') NOT NULL DEFAULT 'pending',
  verified_by INT NULL,
  verified_at DATETIME NULL,
  verification_notes VARCHAR(255) NULL,
  created_by INT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_hsc_emp (employee_id, verification_status, expiry_date),
  CONSTRAINT fk_hsc_emp FOREIGN KEY (employee_id) REFERENCES hr_employees(id),
  CONSTRAINT fk_hsc_fac FOREIGN KEY (facility_id) REFERENCES facilities(id),
  CONSTRAINT fk_hsc_ver FOREIGN KEY (verified_by) REFERENCES users(id),
  CONSTRAINT fk_hsc_crt FOREIGN KEY (created_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 6. Module E — Training & Competency Management
CREATE TABLE IF NOT EXISTS hr_training_programmes (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  facility_id INT NOT NULL,
  code VARCHAR(40) NOT NULL,
  title VARCHAR(150) NOT NULL,
  required_job_title VARCHAR(120) NULL,
  refresher_months INT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by INT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_htp_fac_code (facility_id, code),
  CONSTRAINT fk_htp_fac FOREIGN KEY (facility_id) REFERENCES facilities(id),
  CONSTRAINT fk_htp_user FOREIGN KEY (created_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS hr_training_sessions (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  programme_id BIGINT NOT NULL,
  facility_id INT NOT NULL,
  session_date DATE NOT NULL,
  trainer_name VARCHAR(120) NOT NULL,
  location VARCHAR(120) NULL,
  created_by INT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_hts_prog FOREIGN KEY (programme_id) REFERENCES hr_training_programmes(id),
  CONSTRAINT fk_hts_fac FOREIGN KEY (facility_id) REFERENCES facilities(id),
  CONSTRAINT fk_hts_user FOREIGN KEY (created_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS hr_training_enrolments (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  session_id BIGINT NOT NULL,
  employee_id BIGINT NOT NULL,
  attendance_status ENUM('enrolled', 'attended', 'absent') NOT NULL DEFAULT 'enrolled',
  completion_status ENUM('in_progress', 'completed', 'failed') NOT NULL DEFAULT 'in_progress',
  certificate_ref VARCHAR(255) NULL,
  completed_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_hte_sess_emp (session_id, employee_id),
  CONSTRAINT fk_hte_sess FOREIGN KEY (session_id) REFERENCES hr_training_sessions(id),
  CONSTRAINT fk_hte_emp FOREIGN KEY (employee_id) REFERENCES hr_employees(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS hr_competency_assessments (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  programme_id BIGINT NOT NULL,
  employee_id BIGINT NOT NULL,
  assessed_by INT NOT NULL,
  assessment_date DATE NOT NULL,
  result ENUM('competent', 'needs_improvement', 'not_competent') NOT NULL,
  notes VARCHAR(255) NULL,
  next_review_date DATE NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_hca_prog FOREIGN KEY (programme_id) REFERENCES hr_training_programmes(id),
  CONSTRAINT fk_hca_emp FOREIGN KEY (employee_id) REFERENCES hr_employees(id),
  CONSTRAINT fk_hca_user FOREIGN KEY (assessed_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 7. Module F — Performance Management
CREATE TABLE IF NOT EXISTS hr_performance_reviews (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  facility_id INT NOT NULL,
  department_id INT NULL,
  employee_id BIGINT NOT NULL,
  reviewer_id INT NOT NULL,
  review_period_label VARCHAR(80) NOT NULL,
  review_date DATE NOT NULL,
  objectives_json LONGTEXT NULL,
  rating TINYINT NULL,
  feedback TEXT NULL,
  improvement_plan TEXT NULL,
  status ENUM('draft', 'submitted', 'acknowledged') NOT NULL DEFAULT 'draft',
  acknowledged_at DATETIME NULL,
  employee_comments TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_hpr_fac FOREIGN KEY (facility_id) REFERENCES facilities(id),
  CONSTRAINT fk_hpr_dept FOREIGN KEY (department_id) REFERENCES departments(id),
  CONSTRAINT fk_hpr_emp FOREIGN KEY (employee_id) REFERENCES hr_employees(id),
  CONSTRAINT fk_hpr_rev FOREIGN KEY (reviewer_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
