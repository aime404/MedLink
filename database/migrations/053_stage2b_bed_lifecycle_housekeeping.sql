-- MEDLINK Stage 2B: Bed Lifecycle, Housekeeping & Inpatient Route Consolidation
-- Target database: medlink_test ONLY

INSERT IGNORE INTO permissions (permission_code, permission_name, module_name, description, module_code, resource_code, action_code, default_scope)
VALUES
  ('beds.status.view', 'View Bed Lifecycle & Housekeeping', 'Inpatient', 'View bed statuses, housekeeping tasks, maintenance tickets, reservations, and status history', 'beds', 'status', 'view', 'facility'),
  ('beds.cleaning.manage', 'Manage Bed Cleaning Tasks', 'Inpatient', 'Create, assign, start, and complete bed cleaning tasks', 'beds', 'cleaning', 'manage', 'facility'),
  ('beds.cleaning.verify', 'Verify Bed Cleaning Completion', 'Inpatient', 'Verify completed bed cleaning and return bed to available status', 'beds', 'cleaning', 'verify', 'facility'),
  ('beds.maintenance.manage', 'Manage Bed Maintenance', 'Inpatient', 'Report, assign, start, and complete bed maintenance issues', 'beds', 'maintenance', 'manage', 'facility'),
  ('beds.reservations.manage', 'Manage Bed Reservations', 'Inpatient', 'Create and release inpatient bed reservations', 'beds', 'reservations', 'manage', 'facility');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.name IN ('ward_staff', 'nurse', 'doctor', 'clinical_director', 'maintenance_supervisor', 'receptionist', 'admin')
  AND p.permission_code = 'beds.status.view';

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.name IN ('ward_staff', 'nurse', 'clinical_director')
  AND p.permission_code IN ('beds.cleaning.manage', 'beds.cleaning.verify');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.name IN ('ward_staff', 'maintenance_supervisor', 'biomedical_engineer', 'clinical_director')
  AND p.permission_code = 'beds.maintenance.manage';

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.name IN ('ward_staff', 'doctor', 'clinical_director')
  AND p.permission_code = 'beds.reservations.manage';

CREATE TABLE IF NOT EXISTS bed_cleaning_tasks (
  id INT(11) NOT NULL AUTO_INCREMENT PRIMARY KEY,
  bed_id INT(11) NOT NULL,
  ward_id INT(11) NOT NULL,
  facility_id INT(11) NOT NULL,
  admission_id INT(11) NULL,
  trigger_source ENUM('discharge', 'transfer', 'manual') NOT NULL DEFAULT 'discharge',
  status ENUM('pending', 'in_progress', 'completed', 'verified', 'cancelled') NOT NULL DEFAULT 'pending',
  assigned_to INT(11) NULL,
  requested_by INT(11) NULL,
  started_by INT(11) NULL,
  started_at DATETIME NULL,
  completed_by INT(11) NULL,
  completed_at DATETIME NULL,
  verified_by INT(11) NULL,
  verified_at DATETIME NULL,
  notes VARCHAR(500) NULL,
  verification_notes VARCHAR(500) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_bct_fac_status (facility_id, status),
  INDEX idx_bct_bed_status (bed_id, status),
  CONSTRAINT fk_bct_bed FOREIGN KEY (bed_id) REFERENCES beds(id) ON DELETE RESTRICT,
  CONSTRAINT fk_bct_ward FOREIGN KEY (ward_id) REFERENCES wards(id) ON DELETE RESTRICT,
  CONSTRAINT fk_bct_facility FOREIGN KEY (facility_id) REFERENCES facilities(id) ON DELETE RESTRICT,
  CONSTRAINT fk_bct_admission FOREIGN KEY (admission_id) REFERENCES admissions(id) ON DELETE SET NULL,
  CONSTRAINT fk_bct_assigned FOREIGN KEY (assigned_to) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_bct_requester FOREIGN KEY (requested_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_bct_starter FOREIGN KEY (started_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_bct_completer FOREIGN KEY (completed_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_bct_verifier FOREIGN KEY (verified_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bed_maintenance_tickets (
  id INT(11) NOT NULL AUTO_INCREMENT PRIMARY KEY,
  bed_id INT(11) NOT NULL,
  ward_id INT(11) NOT NULL,
  facility_id INT(11) NOT NULL,
  priority ENUM('low', 'medium', 'high', 'critical') NOT NULL DEFAULT 'medium',
  issue_description VARCHAR(500) NOT NULL,
  status ENUM('pending', 'in_progress', 'completed', 'cancelled') NOT NULL DEFAULT 'pending',
  reported_by INT(11) NOT NULL,
  reported_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  assigned_to INT(11) NULL,
  started_at DATETIME NULL,
  completed_by INT(11) NULL,
  completed_at DATETIME NULL,
  resolution_notes VARCHAR(500) NULL,
  INDEX idx_bmt_fac_status (facility_id, status),
  INDEX idx_bmt_bed_status (bed_id, status),
  CONSTRAINT fk_bmt_bed FOREIGN KEY (bed_id) REFERENCES beds(id) ON DELETE RESTRICT,
  CONSTRAINT fk_bmt_ward FOREIGN KEY (ward_id) REFERENCES wards(id) ON DELETE RESTRICT,
  CONSTRAINT fk_bmt_facility FOREIGN KEY (facility_id) REFERENCES facilities(id) ON DELETE RESTRICT,
  CONSTRAINT fk_bmt_reporter FOREIGN KEY (reported_by) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_bmt_assigned FOREIGN KEY (assigned_to) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_bmt_completer FOREIGN KEY (completed_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bed_reservations (
  id INT(11) NOT NULL AUTO_INCREMENT PRIMARY KEY,
  bed_id INT(11) NOT NULL,
  ward_id INT(11) NOT NULL,
  facility_id INT(11) NOT NULL,
  patient_id INT(11) NULL,
  admission_request_id INT(11) NULL,
  reason VARCHAR(500) NOT NULL,
  status ENUM('active', 'fulfilled', 'released', 'expired') NOT NULL DEFAULT 'active',
  reserved_by INT(11) NOT NULL,
  reserved_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME NULL,
  released_by INT(11) NULL,
  released_at DATETIME NULL,
  release_reason VARCHAR(500) NULL,
  INDEX idx_br_fac_status (facility_id, status),
  INDEX idx_br_bed_status (bed_id, status),
  CONSTRAINT fk_br_bed FOREIGN KEY (bed_id) REFERENCES beds(id) ON DELETE RESTRICT,
  CONSTRAINT fk_br_ward FOREIGN KEY (ward_id) REFERENCES wards(id) ON DELETE RESTRICT,
  CONSTRAINT fk_br_facility FOREIGN KEY (facility_id) REFERENCES facilities(id) ON DELETE RESTRICT,
  CONSTRAINT fk_br_patient FOREIGN KEY (patient_id) REFERENCES patients(id) ON DELETE SET NULL,
  CONSTRAINT fk_br_adm_req FOREIGN KEY (admission_request_id) REFERENCES admission_requests(id) ON DELETE SET NULL,
  CONSTRAINT fk_br_reserver FOREIGN KEY (reserved_by) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_br_releaser FOREIGN KEY (released_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bed_status_history (
  id INT(11) NOT NULL AUTO_INCREMENT PRIMARY KEY,
  bed_id INT(11) NOT NULL,
  facility_id INT(11) NOT NULL,
  from_status VARCHAR(30) NULL,
  to_status VARCHAR(30) NOT NULL,
  reason VARCHAR(500) NULL,
  reference_table VARCHAR(60) NULL,
  reference_id INT(11) NULL,
  changed_by INT(11) NULL,
  changed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_bsh_bed_time (bed_id, changed_at),
  CONSTRAINT fk_bsh_bed FOREIGN KEY (bed_id) REFERENCES beds(id) ON DELETE RESTRICT,
  CONSTRAINT fk_bsh_facility FOREIGN KEY (facility_id) REFERENCES facilities(id) ON DELETE RESTRICT,
  CONSTRAINT fk_bsh_user FOREIGN KEY (changed_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
