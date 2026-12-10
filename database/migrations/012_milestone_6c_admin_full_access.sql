-- MEDLINK Milestone 6C — Full Administrator Access Correction
-- Target: medlink_test ONLY (isolated staging/test database)
-- Additive & reversible: grants the `admin` role every permission in the
-- canonical `permissions` catalogue (adding `pharmacy.dispense`, `lab.specimen`,
-- `lab.result`, `lab.verify`, `lab.release`, `imaging.report`, `imaging.verify`)
-- while preserving strict least-privilege grants on all non-admin roles
-- (`receptionist`, `nurse`, `doctor`, `pharmacist`, `lab`, `imaging`,
-- `clinical_director`).
--
-- Reversible rollback statement (if ever needed):
-- DELETE rp FROM role_permissions rp
-- INNER JOIN roles r ON r.id = rp.role_id
-- INNER JOIN permissions p ON p.id = rp.permission_id
-- WHERE LOWER(r.name) = 'admin'
--   AND p.permission_code IN (
--     'pharmacy.dispense',
--     'lab.specimen',
--     'lab.result',
--     'lab.verify',
--     'lab.release',
--     'imaging.report',
--     'imaging.verify'
--   );

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id
FROM `roles` r
CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'admin';
