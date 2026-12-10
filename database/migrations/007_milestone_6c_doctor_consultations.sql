-- MEDLINK Milestone 6C — Phase C: Doctor Consultation, Diagnosis & Clinical Orders Permissions
-- Target: medlink_test ONLY (isolated staging/test database)
-- Non-destructive & idempotent: adds granular `consultations.*`, `prescriptions.create`, and `orders.create`
-- permissions and applies additive INSERT IGNORE grants for Receptionist, Nurse, Doctor, and Admin
-- without removing or altering any existing role_permissions rows.

INSERT INTO `permissions`
  (`permission_code`, `permission_name`, `module_name`, `description`, `module_code`, `resource_code`, `action_code`, `default_scope`, `is_deprecated`)
VALUES
  ('consultations.view', 'View Consultations', 'Consultations', 'View doctor consultations, diagnoses, prescriptions, and clinical orders', 'consultations', 'consultation', 'view', 'facility', 0),
  ('consultations.create', 'Create Consultations', 'Consultations', 'Open doctor consultations, record clinical notes, and attach diagnoses', 'consultations', 'consultation', 'create', 'facility', 0),
  ('consultations.update', 'Update & Complete Consultations', 'Consultations', 'Update own active consultations and complete doctor consultation visits', 'consultations', 'consultation', 'update', 'facility', 0),
  ('prescriptions.create', 'Create Prescriptions', 'Pharmacy', 'Create medication prescriptions for active patient visits', 'pharmacy', 'prescription', 'create', 'facility', 0),
  ('orders.create', 'Create Lab & Imaging Orders', 'Clinical Orders', 'Order laboratory tests, imaging exams, and clinical procedures on active visits', 'orders', 'service_order', 'create', 'facility', 0)
ON DUPLICATE KEY UPDATE
  `permission_name` = VALUES(`permission_name`),
  `module_name` = VALUES(`module_name`),
  `description` = VALUES(`description`),
  `module_code` = VALUES(`module_code`),
  `resource_code` = VALUES(`resource_code`),
  `action_code` = VALUES(`action_code`),
  `default_scope` = VALUES(`default_scope`),
  `is_deprecated` = VALUES(`is_deprecated`);

-- 1. Admin: add Phase C permissions
INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id
FROM `roles` r
CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'admin'
  AND p.permission_code IN (
    'consultations.view',
    'consultations.create',
    'consultations.update',
    'prescriptions.create',
    'orders.create'
  );

-- 2. Receptionist: patient registration + reception queue permissions (no triage/consultation/orders)
INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id
FROM `roles` r
CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'receptionist'
  AND p.permission_code IN (
    'patients.view',
    'patients.create',
    'patients.update',
    'visits.view',
    'visits.create',
    'visits.manage_queue'
  );

-- 3. Nurse: patient/visit read + nursing triage + read-only consultation view
INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id
FROM `roles` r
CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'nurse'
  AND p.permission_code IN (
    'patients.view',
    'visits.view',
    'triage.view',
    'triage.record',
    'consultations.view'
  );

-- 4. Doctor: patient/visit/triage read + consultation, diagnosis, prescriptions & service orders
INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id
FROM `roles` r
CROSS JOIN `permissions` p
WHERE LOWER(r.name) = 'doctor'
  AND p.permission_code IN (
    'patients.view',
    'visits.view',
    'triage.view',
    'consultations.view',
    'consultations.create',
    'consultations.update',
    'prescriptions.create',
    'orders.create'
  );
