-- MEDLINK Milestone 6C — Admin Pharmacy Oversight Access (`pharmacy.view`)
-- Target: medlink_test ONLY (isolated staging/test database)
-- Additive & reversible: grants `pharmacy.view` (read-only oversight) to `admin`
-- while keeping `pharmacy.dispense` strictly limited to `pharmacist` (and NOT granting
-- any pharmacy permissions to receptionist, nurse, or doctor).
--
-- Reversible rollback statement (if ever needed):
-- DELETE rp FROM role_permissions rp
-- INNER JOIN roles r ON r.id = rp.role_id
-- INNER JOIN permissions p ON p.id = rp.permission_id
-- WHERE LOWER(r.name) = 'admin' AND p.permission_code = 'pharmacy.view';

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id
FROM `roles` r
CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'admin'
  AND p.permission_code = 'pharmacy.view';
