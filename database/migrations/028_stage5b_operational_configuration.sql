-- MEDLINK Migration 028: Stage 5B Complete Operational Configuration & Readiness
-- Target: medlink_test ONLY (additive & idempotent on MariaDB 10.4.28)

-- 1. Extend facility_locations with equipment reference & verification flag for Lab/Imaging readiness
ALTER TABLE facility_locations
  ADD COLUMN IF NOT EXISTS equipment_ref VARCHAR(120) NULL AFTER notes,
  ADD COLUMN IF NOT EXISTS equipment_verified TINYINT(1) NOT NULL DEFAULT 0 AFTER equipment_ref;

-- 2. Staff & department/location assignments
CREATE TABLE IF NOT EXISTS staff_assignments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  department_id INT NOT NULL,
  location_id INT NULL,
  assignment_role VARCHAR(80) NULL,
  is_primary TINYINT(1) NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  assigned_by INT NOT NULL,
  assigned_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NULL ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_sa_user (user_id),
  INDEX idx_sa_dept (department_id),
  CONSTRAINT fk_sa_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_sa_dept FOREIGN KEY (department_id) REFERENCES departments(id),
  CONSTRAINT fk_sa_loc FOREIGN KEY (location_id) REFERENCES facility_locations(id),
  CONSTRAINT fk_sa_assigned_by FOREIGN KEY (assigned_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 3. Staff working schedules with overlap detection
CREATE TABLE IF NOT EXISTS staff_schedules (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT NOT NULL,
  department_id INT NOT NULL,
  location_id INT NULL,
  day_of_week ENUM('MON','TUE','WED','THU','FRI','SAT','SUN') NOT NULL,
  shift_name VARCHAR(50) NOT NULL DEFAULT 'Day Shift',
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  break_start TIME NULL,
  break_end TIME NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by INT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_ss_user_day (user_id, day_of_week),
  CONSTRAINT fk_ss_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_ss_dept FOREIGN KEY (department_id) REFERENCES departments(id),
  CONSTRAINT fk_ss_loc FOREIGN KEY (location_id) REFERENCES facility_locations(id),
  CONSTRAINT fk_ss_creator FOREIGN KEY (created_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 4. Department & location service availability
CREATE TABLE IF NOT EXISTS department_services (
  id INT AUTO_INCREMENT PRIMARY KEY,
  department_id INT NOT NULL,
  service_id INT NOT NULL,
  location_id INT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  configured_by INT NOT NULL,
  configured_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_dept_srv (department_id, service_id),
  INDEX idx_ds_service (service_id),
  CONSTRAINT fk_ds_dept FOREIGN KEY (department_id) REFERENCES departments(id),
  CONSTRAINT fk_ds_srv FOREIGN KEY (service_id) REFERENCES services(id),
  CONSTRAINT fk_ds_loc FOREIGN KEY (location_id) REFERENCES facility_locations(id),
  CONSTRAINT fk_ds_user FOREIGN KEY (configured_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 5. Cashier & payment method configuration
CREATE TABLE IF NOT EXISTS payment_method_configs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  method_code ENUM('cash','momo','airtel','card','bank','insurance') NOT NULL UNIQUE,
  display_name VARCHAR(80) NOT NULL,
  location_id INT NULL,
  gl_account_code VARCHAR(20) NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  requires_reference TINYINT(1) NOT NULL DEFAULT 0,
  updated_by INT NULL,
  updated_at TIMESTAMP NULL ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_pmc_loc FOREIGN KEY (location_id) REFERENCES facility_locations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO payment_method_configs (method_code, display_name, gl_account_code, is_active, requires_reference) VALUES
  ('cash', 'Cash Counter', '1010', 1, 0),
  ('momo', 'MTN Mobile Money', '1020', 1, 1),
  ('airtel', 'Airtel Money', '1020', 1, 1),
  ('card', 'Bank Card / POS', '1020', 1, 1),
  ('bank', 'Bank Transfer', '1020', 1, 1),
  ('insurance', 'Insurer Settlement', '1120', 1, 1);
