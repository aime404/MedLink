-- MEDLINK Module 1B: Patient-Facing Portal
-- Target database: medlink_test ONLY

INSERT IGNORE INTO permissions (permission_code, permission_name, module_name, description, module_code, resource_code, action_code, default_scope)
VALUES
  ('portal.self.view', 'Patient Portal Self-Service View', 'Portal', 'View own or authorized dependent clinical summaries, results, invoices, and documents', 'portal', 'self', 'view', 'own'),
  ('portal.appointments.manage', 'Patient Portal Appointment Booking', 'Portal', 'Request, reschedule, or cancel own or authorized dependent appointments', 'portal', 'appointments', 'manage', 'own'),
  ('portal.accounts.manage', 'Manage Patient Portal Accounts', 'Portal', 'Activate, verify KYC, suspend, or revoke patient portal accounts', 'portal', 'accounts', 'manage', 'facility');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.name = 'patient'
  AND p.permission_code IN ('portal.self.view', 'portal.appointments.manage');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p
WHERE r.name IN ('receptionist', 'admin')
  AND p.permission_code = 'portal.accounts.manage';

ALTER TABLE patient_portal_accounts
  ADD COLUMN IF NOT EXISTS suspended_at DATETIME NULL AFTER is_active,
  ADD COLUMN IF NOT EXISTS suspension_reason VARCHAR(255) NULL AFTER suspended_at;
