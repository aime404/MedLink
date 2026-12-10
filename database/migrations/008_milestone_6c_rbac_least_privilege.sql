-- MEDLINK Milestone 6C — Least-Privilege RBAC Reconciliation for Receptionist & Nurse
-- Target: medlink_test ONLY (isolated staging/test database)
-- Removes pre-6C legacy administrative/billing placeholder grants from `receptionist` and `nurse`
-- so clinical staff only hold role-appropriate operational permissions.
-- Does NOT modify `admin`, `doctor`, users, or clinical transaction tables.

-- 1. Scope Receptionist strictly to patient registration + visits & reception queue intake
DELETE rp
FROM `role_permissions` rp
INNER JOIN `roles` r ON r.id = rp.role_id
INNER JOIN `permissions` p ON p.id = rp.permission_id
WHERE LOWER(r.name) = 'receptionist'
  AND p.permission_code NOT IN (
    'patients.view',
    'patients.create',
    'patients.update',
    'visits.view',
    'visits.create',
    'visits.manage_queue'
  );

-- 2. Scope Nurse strictly to patient/visit read, nursing triage, and read-only consultation history view
DELETE rp
FROM `role_permissions` rp
INNER JOIN `roles` r ON r.id = rp.role_id
INNER JOIN `permissions` p ON p.id = rp.permission_id
WHERE LOWER(r.name) = 'nurse'
  AND p.permission_code NOT IN (
    'patients.view',
    'visits.view',
    'triage.view',
    'triage.record',
    'consultations.view'
  );
