-- Migration 054: Stage 2D — Inpatient Transfers, Clinical Monitoring Alerts & Nurse Handover
-- Additive, idempotent migration for medlink_test

-- 1. Extend transfers table for full clinical transfer lifecycle, transport, handover & billing linkage
ALTER TABLE transfers
  ADD COLUMN IF NOT EXISTS admission_id INT NULL AFTER visit_id,
  ADD COLUMN IF NOT EXISTS approved_at DATETIME NULL AFTER approved_by,
  ADD COLUMN IF NOT EXISTS departure_at DATETIME NULL AFTER approved_at,
  ADD COLUMN IF NOT EXISTS transport_arrangements VARCHAR(255) NULL AFTER extra_cost,
  ADD COLUMN IF NOT EXISTS accompanying_staff VARCHAR(255) NULL AFTER transport_arrangements,
  ADD COLUMN IF NOT EXISTS handover_notes TEXT NULL AFTER accompanying_staff,
  ADD COLUMN IF NOT EXISTS transfer_service_id INT NULL AFTER handover_notes,
  ADD COLUMN IF NOT EXISTS billing_event_id INT NULL AFTER transfer_service_id,
  ADD COLUMN IF NOT EXISTS receiving_nurse_id INT NULL AFTER received_by,
  ADD COLUMN IF NOT EXISTS receiving_confirmed_at DATETIME NULL AFTER received_at,
  ADD COLUMN IF NOT EXISTS cancelled_by INT NULL AFTER followup_recorded_at,
  ADD COLUMN IF NOT EXISTS cancelled_at DATETIME NULL AFTER cancelled_by,
  ADD COLUMN IF NOT EXISTS cancellation_reason VARCHAR(500) NULL AFTER cancelled_at;

CREATE INDEX IF NOT EXISTS idx_transfers_admission_id ON transfers (admission_id);
CREATE INDEX IF NOT EXISTS idx_transfers_billing_event_id ON transfers (billing_event_id);
CREATE INDEX IF NOT EXISTS idx_transfers_receiving_nurse_id ON transfers (receiving_nurse_id);

-- 2. Extend admissions with current attending/responsible nurse
ALTER TABLE admissions
  ADD COLUMN IF NOT EXISTS attending_nurse_id INT NULL AFTER admitting_doctor_id;

CREATE INDEX IF NOT EXISTS idx_admissions_attending_nurse_id ON admissions (attending_nurse_id);

-- 3. Responsible nurse assignment & shift handover history table
CREATE TABLE IF NOT EXISTS admission_nurse_assignments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  admission_id INT NOT NULL,
  facility_id INT NOT NULL,
  nurse_id INT NOT NULL,
  assigned_by INT NOT NULL,
  assigned_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  unassigned_by INT NULL,
  unassigned_at DATETIME NULL,
  handover_notes TEXT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  INDEX idx_ana_admission_active (admission_id, is_active),
  INDEX idx_ana_nurse_active (nurse_id, is_active),
  INDEX idx_ana_facility (facility_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Stage 2D permissions
INSERT IGNORE INTO permissions (permission_code, permission_name, module_name, description, module_code, resource_code, action_code, default_scope)
VALUES
  ('admissions.nurse.assign', 'Assign Responsible Nurse', 'Inpatient', 'Assign or reassign responsible nurse and record handover for an inpatient admission', 'admissions', 'nurse', 'assign', 'facility'),
  ('clinical_alerts.deterioration.manage', 'Manage Deterioration Alerts', 'Clinical', 'Acknowledge, escalate, and resolve inpatient clinical deterioration alerts', 'clinical_alerts', 'deterioration', 'manage', 'facility');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code IN ('admissions.nurse.assign', 'clinical_alerts.deterioration.manage')
WHERE r.name IN ('nurse', 'doctor', 'ward_staff', 'clinical_director', 'department_head', 'admin');
