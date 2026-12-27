-- Stage P3: Add nurse handover acknowledgement columns to admission_nurse_assignments

ALTER TABLE admission_nurse_assignments
  ADD COLUMN IF NOT EXISTS acknowledged_by INT NULL AFTER is_active,
  ADD COLUMN IF NOT EXISTS acknowledged_at DATETIME NULL AFTER acknowledged_by,
  ADD COLUMN IF NOT EXISTS acknowledgement_notes VARCHAR(500) NULL AFTER acknowledged_at;
