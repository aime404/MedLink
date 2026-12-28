-- Stage P8: Facility & Hospital Operational Readiness
-- Additive, backward-compatible schema extensions for:
-- 1. Departmental hierarchy (parent_department_id, code)
-- 2. Ward rooms & bed-to-room capacity linking
-- 3. Hospital equipment registry & maintenance history
-- 4. Staff absence / leave availability records

ALTER TABLE departments
  ADD COLUMN IF NOT EXISTS code VARCHAR(32) NULL AFTER facility_id,
  ADD COLUMN IF NOT EXISTS parent_department_id INT NULL AFTER type;

SET @fk_dept_parent := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'departments' AND CONSTRAINT_NAME = 'fk_departments_parent'
);
SET @sql_dept_parent := IF(@fk_dept_parent = 0,
  'ALTER TABLE departments ADD CONSTRAINT fk_departments_parent FOREIGN KEY (parent_department_id) REFERENCES departments(id) ON DELETE SET NULL',
  'SELECT 1'
);
PREPARE stmt_dp FROM @sql_dept_parent;
EXECUTE stmt_dp;
DEALLOCATE PREPARE stmt_dp;

CREATE TABLE IF NOT EXISTS ward_rooms (
  id INT NOT NULL AUTO_INCREMENT,
  facility_id INT NULL,
  ward_id INT NOT NULL,
  room_number VARCHAR(40) NOT NULL,
  room_name VARCHAR(120) NULL,
  room_type ENUM('general','private','semi_private','icu','isolation','maternity','pediatric','emergency') NOT NULL DEFAULT 'general',
  bed_capacity INT NOT NULL DEFAULT 1,
  operational_status ENUM('active','maintenance','closed') NOT NULL DEFAULT 'active',
  notes VARCHAR(255) NULL,
  created_by INT NULL,
  updated_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_ward_room_number (ward_id, room_number),
  KEY idx_ward_rooms_facility (facility_id),
  CONSTRAINT fk_ward_rooms_facility FOREIGN KEY (facility_id) REFERENCES facilities(id) ON DELETE SET NULL,
  CONSTRAINT fk_ward_rooms_ward FOREIGN KEY (ward_id) REFERENCES wards(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE beds
  ADD COLUMN IF NOT EXISTS room_id INT NULL AFTER ward_id;

SET @fk_bed_room := (
  SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'beds' AND CONSTRAINT_NAME = 'fk_beds_room'
);
SET @sql_bed_room := IF(@fk_bed_room = 0,
  'ALTER TABLE beds ADD CONSTRAINT fk_beds_room FOREIGN KEY (room_id) REFERENCES ward_rooms(id) ON DELETE SET NULL',
  'SELECT 1'
);
PREPARE stmt_br FROM @sql_bed_room;
EXECUTE stmt_br;
DEALLOCATE PREPARE stmt_br;

CREATE TABLE IF NOT EXISTS facility_equipment (
  id INT NOT NULL AUTO_INCREMENT,
  facility_id INT NOT NULL,
  department_id INT NULL,
  location_id INT NULL,
  equipment_code VARCHAR(64) NOT NULL,
  name VARCHAR(150) NOT NULL,
  equipment_type VARCHAR(80) NOT NULL DEFAULT 'clinical',
  serial_number VARCHAR(100) NULL,
  manufacturer VARCHAR(120) NULL,
  model VARCHAR(120) NULL,
  operational_status ENUM('available','in_use','maintenance','unavailable','retired') NOT NULL DEFAULT 'available',
  last_maintenance_at DATETIME NULL,
  next_maintenance_due_at DATETIME NULL,
  notes VARCHAR(255) NULL,
  created_by INT NULL,
  updated_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_facility_equipment_code (facility_id, equipment_code),
  KEY idx_fe_dept (department_id),
  KEY idx_fe_loc (location_id),
  KEY idx_fe_status (operational_status),
  CONSTRAINT fk_fe_facility FOREIGN KEY (facility_id) REFERENCES facilities(id) ON DELETE CASCADE,
  CONSTRAINT fk_fe_dept FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL,
  CONSTRAINT fk_fe_loc FOREIGN KEY (location_id) REFERENCES facility_locations(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS equipment_maintenance_logs (
  id INT NOT NULL AUTO_INCREMENT,
  equipment_id INT NOT NULL,
  facility_id INT NOT NULL,
  maintenance_type ENUM('preventive','corrective','calibration','inspection') NOT NULL DEFAULT 'inspection',
  description VARCHAR(255) NOT NULL,
  performed_by VARCHAR(120) NULL,
  performed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  next_due_at DATETIME NULL,
  outcome_status ENUM('passed','needs_repair','out_of_service') NOT NULL DEFAULT 'passed',
  notes VARCHAR(255) NULL,
  created_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_eml_equipment (equipment_id),
  KEY idx_eml_facility (facility_id),
  CONSTRAINT fk_eml_equipment FOREIGN KEY (equipment_id) REFERENCES facility_equipment(id) ON DELETE CASCADE,
  CONSTRAINT fk_eml_facility FOREIGN KEY (facility_id) REFERENCES facilities(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS staff_absences (
  id INT NOT NULL AUTO_INCREMENT,
  facility_id INT NOT NULL,
  user_id INT NOT NULL,
  department_id INT NULL,
  absence_type ENUM('leave','sick','training','off_duty','other') NOT NULL DEFAULT 'leave',
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  status ENUM('approved','pending','cancelled') NOT NULL DEFAULT 'approved',
  reason VARCHAR(255) NULL,
  approved_by INT NULL,
  created_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_sa_facility (facility_id),
  KEY idx_sa_user_dates (user_id, start_date, end_date),
  CONSTRAINT fk_staff_abs_facility FOREIGN KEY (facility_id) REFERENCES facilities(id) ON DELETE CASCADE,
  CONSTRAINT fk_staff_abs_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_staff_abs_dept FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
