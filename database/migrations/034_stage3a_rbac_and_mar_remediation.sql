-- ============================================================================
-- Migration 034: Stage 3A Final Remediation — Discharge RBAC & MAR Security
-- Target: medlink_test ONLY (idempotent on MariaDB 10.4.28)
-- ============================================================================

-- 1. Revoke billing.clearance.approve from accountant and admin
DELETE rp
FROM `role_permissions` rp
INNER JOIN `roles` r ON r.id = rp.role_id
INNER JOIN `permissions` p ON p.id = rp.permission_id
WHERE p.permission_code = 'billing.clearance.approve'
  AND LOWER(r.name) IN ('accountant', 'admin');

-- 2. Grant billing.clearance.approve to finance_manager (subject to mandatory
--    service-layer payment_approval_limits enforcement; fail-closed if unconfigured)
INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id
FROM `roles` r
INNER JOIN `permissions` p ON p.permission_code = 'billing.clearance.approve'
WHERE LOWER(r.name) IN ('finance_manager', 'director_of_finance');
