-- Stage P2: Grant Patient Portal permissions to the guardian role
-- Allows authenticated guardians with active patient_guardians consent to view
-- and manage appointments/portal records for their authorized dependants.

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code IN ('portal.self.view', 'portal.appointments.manage')
WHERE r.name = 'guardian';
