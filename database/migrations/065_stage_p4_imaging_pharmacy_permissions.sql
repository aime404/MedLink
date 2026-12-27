-- Stage P4: Grant document attachment permissions to imaging role
-- and internal stock requisition permissions to pharmacist role.

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code IN ('documents.view', 'documents.upload')
WHERE r.name = 'imaging';

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.permission_code IN ('requests.view', 'requests.create')
WHERE r.name = 'pharmacist';
