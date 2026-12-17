-- MEDLINK Migration 027: Stage 5 Facility Configuration & Operational Readiness
-- Target: medlink_test ONLY (additive & idempotent on MariaDB 10.4.28)

-- 1. Extend facilities for registration, contact & operational settings
ALTER TABLE facilities
  ADD COLUMN IF NOT EXISTS registration_no VARCHAR(64) NULL AFTER facility_type,
  ADD COLUMN IF NOT EXISTS phone VARCHAR(40) NULL AFTER registration_no,
  ADD COLUMN IF NOT EXISTS email VARCHAR(120) NULL AFTER phone,
  ADD COLUMN IF NOT EXISTS address VARCHAR(255) NULL AFTER email,
  ADD COLUMN IF NOT EXISTS province VARCHAR(80) NULL AFTER address,
  ADD COLUMN IF NOT EXISTS district VARCHAR(80) NULL AFTER province,
  ADD COLUMN IF NOT EXISTS default_tariff_level TINYINT NOT NULL DEFAULT 1 AFTER district,
  ADD COLUMN IF NOT EXISTS operating_status ENUM('open','restricted','emergency_only','closed') NOT NULL DEFAULT 'open' AFTER default_tariff_level,
  ADD COLUMN IF NOT EXISTS operating_hours VARCHAR(120) NULL AFTER operating_status,
  ADD COLUMN IF NOT EXISTS updated_by INT NULL AFTER operating_hours,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP NULL ON UPDATE CURRENT_TIMESTAMP AFTER updated_by;

-- 2. Extend beds with bed_type, cleaning status, daily_rate, notes & unique (ward_id, bed_number)
ALTER TABLE beds
  MODIFY COLUMN status ENUM('available','occupied','maintenance','reserved','cleaning') NOT NULL DEFAULT 'available',
  ADD COLUMN IF NOT EXISTS bed_type ENUM('standard','icu','pediatric','maternity','isolation','emergency') NOT NULL DEFAULT 'standard' AFTER bed_number,
  ADD COLUMN IF NOT EXISTS daily_rate DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER status,
  ADD COLUMN IF NOT EXISTS notes VARCHAR(255) NULL AFTER daily_rate;

ALTER TABLE beds
  ADD UNIQUE INDEX IF NOT EXISTS uq_beds_ward_number (ward_id, bed_number);

-- 3. Service locations (consultation rooms, lab sections, imaging rooms, pharmacy locations, OR/procedure rooms)
CREATE TABLE IF NOT EXISTS facility_locations (
  id INT AUTO_INCREMENT PRIMARY KEY,
  location_code VARCHAR(32) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  location_type ENUM('consultation_room','lab_section','imaging_room','pharmacy_location','operating_room','procedure_room','triage_station','other') NOT NULL,
  department_id INT NULL,
  room_number VARCHAR(40) NULL,
  operational_status ENUM('active','maintenance','closed') NOT NULL DEFAULT 'active',
  capacity INT NOT NULL DEFAULT 1,
  notes VARCHAR(255) NULL,
  facility_id INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NULL ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_fac_loc_type (location_type),
  INDEX idx_fac_loc_dept (department_id),
  CONSTRAINT fk_fac_loc_dept FOREIGN KEY (department_id) REFERENCES departments(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 4. Permission for facility configuration
INSERT IGNORE INTO permissions (permission_code, permission_name, module_name, module_code, resource_code, action_code, default_scope, description) VALUES
  ('facility.manage', 'Configure Facility, Locations & Readiness', 'Administration', 'admin', 'facility', 'manage', 'facility', 'Configure facility profile, service rooms/locations, and operational readiness settings');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code = 'facility.manage'
WHERE r.name IN ('admin', 'managing_director');
