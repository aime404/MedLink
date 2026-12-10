const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');

// Eight legacy protected roles + six OD-1 approved protected roles (14 total)
const PROTECTED_SYSTEM_ROLE_NAMES = new Set([
  'admin',
  'receptionist',
  'nurse',
  'doctor',
  'lab',
  'imaging',
  'pharmacist',
  'cashier',
  'managing_director',
  'clinical_director',
  'director_of_finance',
  'auditor',
  'patient',
  'guardian',
]);

// Nineteen OD-1 approved editable system templates
const EDITABLE_TEMPLATE_ROLE_NAMES = new Set([
  'board_member',
  'department_head',
  'ward_staff',
  'blood_bank_staff',
  'accountant',
  'hr_officer',
  'hr_manager',
  'inventory_manager',
  'main_storekeeper',
  'clinical_storekeeper',
  'procurement_officer',
  'asset_officer',
  'biomedical_engineer',
  'maintenance_supervisor',
  'it_officer',
  'records_officer',
  'insurance_officer',
  'customer_care_officer',
  'hmis_officer',
]);

const VALID_ROLE_CATEGORIES = new Set([
  'system',
  'executive',
  'clinical',
  'finance',
  'hr',
  'inventory',
  'assets',
  'admin_ops',
  'audit',
  'portal',
]);

// All 7 verified Administration permissions from medlink.permissions that must never be removed from 'admin'
const PROTECTED_ADMIN_CORE_PERMISSIONS = [
  'users.view',
  'users.create',
  'users.update',
  'users.deactivate',
  'roles.manage',
  'permissions.manage',
  'audit.view',
];

const PROTECTED_ADMIN_CORE_SET = new Set(PROTECTED_ADMIN_CORE_PERMISSIONS);

function normalizeRoleNameValue(roleOrName) {
  if (!roleOrName) return '';
  if (typeof roleOrName === 'string') {
    return roleOrName.trim().toLowerCase();
  }
  return String(roleOrName.name || '').trim().toLowerCase();
}

function isProtectedSystemRole(roleOrName) {
  const normalized = normalizeRoleNameValue(roleOrName);
  if (PROTECTED_SYSTEM_ROLE_NAMES.has(normalized)) {
    return true;
  }
  if (roleOrName && typeof roleOrName === 'object') {
    return Number(roleOrName.is_system) === 1;
  }
  return false;
}

function isEditableTemplateRole(roleOrName) {
  if (isProtectedSystemRole(roleOrName)) {
    return false;
  }
  return EDITABLE_TEMPLATE_ROLE_NAMES.has(normalizeRoleNameValue(roleOrName));
}

function isReservedSystemCatalogName(roleName) {
  const normalized = normalizeRoleNameValue(roleName);
  return PROTECTED_SYSTEM_ROLE_NAMES.has(normalized) || EDITABLE_TEMPLATE_ROLE_NAMES.has(normalized);
}

function classifyRole(roleOrName) {
  if (isProtectedSystemRole(roleOrName)) {
    return 'protected_system';
  }
  if (isEditableTemplateRole(roleOrName)) {
    return 'editable_template';
  }
  return 'custom';
}

function formatRoleSummary(row) {
  const roleClassification = classifyRole(row);
  return {
    id: row.id,
    name: row.name,
    display_name: row.display_name || null,
    description: row.description || null,
    role_category: row.role_category || null,
    is_system: Number(row.is_system) === 1 || roleClassification === 'protected_system',
    facility_id: row.facility_id ?? null,
    role_scope:
      row.facility_id !== null && row.facility_id !== undefined
        ? 'facility'
        : roleClassification === 'custom'
        ? 'unassigned'
        : 'system_catalog',
    role_classification: roleClassification,
    is_protected: roleClassification === 'protected_system',
    is_template: roleClassification === 'editable_template',
    ...(row.user_count !== undefined ? { user_count: Number(row.user_count) } : {}),
    ...(row.permission_count !== undefined ? { permission_count: Number(row.permission_count) } : {}),
  };
}

async function listRoles() {
  const [rows] = await pool.execute(
    `SELECT
       r.id,
       r.name,
       r.display_name,
       r.description,
       r.role_category,
       r.is_system,
       r.facility_id,
       COALESCE(u_counts.user_count, 0) AS user_count,
       COALESCE(p_counts.permission_count, 0) AS permission_count
     FROM roles r
     LEFT JOIN (
       SELECT role_id, COUNT(DISTINCT user_id) AS user_count
       FROM user_roles
       WHERE is_active = 1
         AND (starts_at IS NULL OR starts_at <= NOW())
         AND (expires_at IS NULL OR expires_at > NOW())
       GROUP BY role_id
     ) u_counts ON u_counts.role_id = r.id
     LEFT JOIN (
       SELECT role_id, COUNT(*) AS permission_count
       FROM role_permissions
       GROUP BY role_id
     ) p_counts ON p_counts.role_id = r.id
     ORDER BY r.id ASC`
  );

  return rows.map((row) => formatRoleSummary(row));
}

async function getRoleById(roleId, { includeUsers = false } = {}) {
  const [roleRows] = await pool.execute(
    `SELECT id, name, display_name, description, role_category, is_system, facility_id FROM roles WHERE id = ? LIMIT 1`,
    [roleId]
  );

  if (roleRows.length === 0) {
    throw new AppError(404, 'Role not found.', 'ROLE_NOT_FOUND');
  }

  const role = roleRows[0];

  const [permRows] = await pool.execute(
    `SELECT p.id, p.permission_code, p.permission_name, p.module_name, p.description,
            p.module_code, p.resource_code, p.action_code, p.default_scope
     FROM role_permissions rp
     INNER JOIN permissions p ON p.id = rp.permission_id
     WHERE rp.role_id = ?
     ORDER BY p.module_name ASC, p.id ASC`,
    [roleId]
  );

  const [[userCountRow]] = await pool.execute(
    `SELECT COUNT(DISTINCT user_id) AS user_count
     FROM user_roles
     WHERE role_id = ?
       AND is_active = 1
       AND (starts_at IS NULL OR starts_at <= NOW())
       AND (expires_at IS NULL OR expires_at > NOW())`,
    [roleId]
  );

  const result = {
    ...formatRoleSummary({
      ...role,
      user_count: userCountRow.user_count,
      permission_count: permRows.length,
    }),
    permissions: permRows.map((p) => ({
      id: p.id,
      permission_code: p.permission_code,
      permission_name: p.permission_name,
      module_name: p.module_name,
      description: p.description || null,
      module_code: p.module_code || null,
      resource_code: p.resource_code || null,
      action_code: p.action_code || null,
      default_scope: p.default_scope || null,
    })),
  };

  if (includeUsers) {
    result.users = await getRoleUsers(roleId);
  }

  return result;
}

async function getRoleUsers(roleId) {
  const [roleRows] = await pool.execute(
    `SELECT id, name FROM roles WHERE id = ? LIMIT 1`,
    [roleId]
  );

  if (roleRows.length === 0) {
    throw new AppError(404, 'Role not found.', 'ROLE_NOT_FOUND');
  }

  // Never select or return password_hash
  const [rows] = await pool.execute(
    `SELECT
       ur.id AS assignment_id,
       u.id,
       u.full_name,
       u.email,
       u.department_id,
       d.name AS department_name,
       ur.facility_id AS assignment_facility_id,
       af.name AS assignment_facility_name,
       ur.department_id AS assignment_department_id,
       ad.name AS assignment_department_name,
       ur.scope_type,
       ur.is_active AS assignment_is_active,
       ur.starts_at,
       ur.expires_at,
       gb.full_name AS granted_by_name,
       u.license_no,
       u.is_active,
       u.created_at
     FROM user_roles ur
     INNER JOIN users u ON u.id = ur.user_id
     LEFT JOIN departments d ON d.id = u.department_id
     LEFT JOIN facilities af ON af.id = ur.facility_id
     LEFT JOIN departments ad ON ad.id = ur.department_id
     LEFT JOIN users gb ON gb.id = ur.granted_by
     WHERE ur.role_id = ?
     ORDER BY u.full_name ASC, ur.id ASC`,
    [roleId]
  );

  return rows.map((u) => {
    const now = Date.now();
    const startsAtMs = u.starts_at ? new Date(u.starts_at).getTime() : null;
    const expiresAtMs = u.expires_at ? new Date(u.expires_at).getTime() : null;
    const isEffective =
      Number(u.assignment_is_active ?? 1) === 1 &&
      (!startsAtMs || startsAtMs <= now) &&
      (!expiresAtMs || expiresAtMs > now);
    return {
      assignment_id: u.assignment_id ?? null,
      id: u.id,
      full_name: u.full_name,
      email: u.email,
      department_id: u.department_id,
      department_name: u.department_name || null,
      assignment_facility_id: u.assignment_facility_id ?? null,
      assignment_facility_name: u.assignment_facility_name || null,
      assignment_department_id: u.assignment_department_id ?? null,
      assignment_department_name: u.assignment_department_name || null,
      scope_type: u.scope_type || 'unassigned',
      assignment_is_active: u.assignment_is_active !== undefined ? Boolean(u.assignment_is_active) : true,
      is_currently_effective: isEffective,
      starts_at: u.starts_at || null,
      expires_at: u.expires_at || null,
      granted_by_name: u.granted_by_name || null,
      license_no: u.license_no || null,
      is_active: Boolean(u.is_active),
      created_at: u.created_at,
    };
  });
}

async function listFacilities({ activeOnly = true } = {}) {
  const [rows] = await pool.execute(
    activeOnly
      ? `SELECT id, code, name, facility_type, is_active FROM facilities WHERE is_active = 1 ORDER BY id ASC`
      : `SELECT id, code, name, facility_type, is_active FROM facilities ORDER BY id ASC`
  );
  return {
    facilities: rows.map((f) => ({
      id: Number(f.id),
      code: f.code,
      name: f.name,
      facility_type: f.facility_type,
      is_active: Boolean(f.is_active),
    })),
    resolved: rows.length > 0,
  };
}

function assertValidRoleCategory(roleCategory) {
  if (roleCategory === undefined || roleCategory === null || roleCategory === '') {
    return null;
  }
  const normalizedCategory = String(roleCategory).trim().toLowerCase();
  if (!VALID_ROLE_CATEGORIES.has(normalizedCategory)) {
    throw new AppError(
      400,
      `Invalid role_category "${roleCategory}".`,
      'VALIDATION_ERROR'
    );
  }
  return normalizedCategory;
}

async function isActiveAdministrator(conn, actorId) {
  const numericActorId = Number(actorId);
  if (!Number.isInteger(numericActorId) || numericActorId <= 0) {
    return false;
  }
  const [actorUsers] = await conn.execute(
    `SELECT id, is_active FROM users WHERE id = ? FOR UPDATE`,
    [numericActorId]
  );
  if (actorUsers.length === 0 || Number(actorUsers[0].is_active) !== 1) {
    throw new AppError(401, 'Account is inactive or no longer exists.', 'ACCOUNT_INACTIVE');
  }
  const [actorRoleRows] = await conn.execute(
    `SELECT ur.role_id, r.name
     FROM user_roles ur
     INNER JOIN roles r ON r.id = ur.role_id
     WHERE ur.user_id = ?
       AND ur.is_active = 1
       AND (ur.starts_at IS NULL OR ur.starts_at <= NOW())
       AND (ur.expires_at IS NULL OR ur.expires_at > NOW())
     ORDER BY ur.role_id ASC
     FOR UPDATE`,
    [numericActorId]
  );
  return actorRoleRows.some((r) => String(r.name || '').trim().toLowerCase() === 'admin');
}

/**
 * Prevents facility-custom roles (is_system = 0) from accidentally being created
 * as globally shared roles (facility_id = NULL) while Facility #1 is unresolved.
 * Administrators may explicitly opt into creating an unassigned custom role
 * (`allowUnassignedScope = true`) when no active facility has been configured yet.
 */
async function resolveCustomRoleFacilityId(
  conn,
  requestedFacilityId = null,
  { allowUnassignedScope = false, actorIsAdmin = false } = {}
) {
  if (requestedFacilityId !== undefined && requestedFacilityId !== null) {
    const parsed = Number(requestedFacilityId);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      throw new AppError(400, 'Invalid facility_id.', 'VALIDATION_ERROR');
    }
    const [facRows] = await conn.execute(
      `SELECT id, code, name, is_active FROM facilities WHERE id = ? LIMIT 1`,
      [parsed]
    );
    if (facRows.length === 0) {
      throw new AppError(404, 'Facility not found.', 'FACILITY_NOT_FOUND');
    }
    if (Number(facRows[0].is_active) !== 1) {
      throw new AppError(400, 'Cannot scope custom role to an inactive facility.', 'FACILITY_INACTIVE');
    }
    return Number(facRows[0].id);
  }

  const [activeFacilities] = await conn.execute(
    `SELECT id FROM facilities WHERE is_active = 1 ORDER BY id ASC LIMIT 2`
  );
  if (activeFacilities.length === 0) {
    if (allowUnassignedScope) {
      if (!actorIsAdmin) {
        throw new AppError(
          403,
          'Only administrators can create or clone explicitly unassigned custom roles while facility identity is pending.',
          'ADMIN_REQUIRED'
        );
      }
      return null;
    }
    throw new AppError(
      409,
      'Custom roles cannot be created as globally shared roles while facility_id is unresolved (Decision OD-3 pending). Configure an active facility or explicitly opt into an unassigned custom role as Administrator.',
      'FACILITY_SCOPE_REQUIRED'
    );
  }
  if (activeFacilities.length > 1) {
    throw new AppError(
      400,
      'Multiple active facilities exist; specify facility_id when creating a facility-scoped custom role.',
      'FACILITY_SCOPE_REQUIRED'
    );
  }
  return Number(activeFacilities[0].id);
}

async function createRole({
  name,
  displayName = null,
  description = null,
  roleCategory = 'admin_ops',
  facilityId = null,
  allowUnassignedScope = false,
  actorId,
  requestMeta = {},
}) {
  const normalizedName = name.trim().toLowerCase();
  const normalizedDisplayName = displayName ? String(displayName).trim() : null;
  const normalizedDescription = description ? String(description).trim() : null;
  const normalizedCategory = assertValidRoleCategory(roleCategory) || 'admin_ops';

  if (isProtectedSystemRole(normalizedName)) {
    throw new AppError(
      409,
      `Role name "${normalizedName}" is reserved for a protected system role.`,
      'DUPLICATE_ENTRY'
    );
  }

  if (isEditableTemplateRole(normalizedName)) {
    throw new AppError(
      409,
      `Role name "${normalizedName}" is reserved for a system role template.`,
      'DUPLICATE_ENTRY'
    );
  }

  return withTransaction(async (conn) => {
    const actorIsAdmin = allowUnassignedScope
      ? await isActiveAdministrator(conn, actorId)
      : false;
    const resolvedFacilityId = await resolveCustomRoleFacilityId(conn, facilityId, {
      allowUnassignedScope: Boolean(allowUnassignedScope),
      actorIsAdmin,
    });

    const [existing] = await conn.execute(
      `SELECT id FROM roles WHERE LOWER(name) = ? LIMIT 1`,
      [normalizedName]
    );
    if (existing.length > 0) {
      throw new AppError(409, 'A role with this name already exists.', 'DUPLICATE_ENTRY');
    }

    const [result] = await conn.execute(
      `INSERT INTO roles (name, display_name, description, role_category, is_system, facility_id) VALUES (?, ?, ?, ?, 0, ?)`,
      [normalizedName, normalizedDisplayName, normalizedDescription, normalizedCategory, resolvedFacilityId]
    );

    const createdId = result.insertId;

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'roles',
        recordId: createdId,
        newValue: {
          id: createdId,
          name: normalizedName,
          display_name: normalizedDisplayName,
          description: normalizedDescription,
          role_category: normalizedCategory,
          is_system: false,
          facility_id: resolvedFacilityId,
          scope_mode: resolvedFacilityId ? 'facility' : 'unassigned',
          allow_unassigned_scope: Boolean(!resolvedFacilityId && allowUnassignedScope),
          ...requestMeta,
        },
        reason: resolvedFacilityId
          ? 'Facility-scoped custom role created'
          : 'Explicitly unassigned custom role created while facility identity is pending (Decision OD-3)',
      },
      conn
    );

    return formatRoleSummary({
      id: createdId,
      name: normalizedName,
      display_name: normalizedDisplayName,
      description: normalizedDescription,
      role_category: normalizedCategory,
      is_system: 0,
      facility_id: resolvedFacilityId,
      user_count: 0,
      permission_count: 0,
    });
  });
}

async function renameRole({
  roleId,
  name,
  displayName = undefined,
  description = undefined,
  roleCategory = undefined,
  actorId,
  requestMeta = {},
}) {
  const hasName = typeof name === 'string' && name.trim().length > 0;
  const requestedName = hasName ? name.trim().toLowerCase() : null;
  const hasDisplayName = displayName !== undefined;
  const normalizedDisplayName = hasDisplayName
    ? (displayName === null || String(displayName).trim() === '' ? null : String(displayName).trim())
    : undefined;
  const hasDescription = description !== undefined;
  const normalizedDescription = hasDescription
    ? (description === null || String(description).trim() === '' ? null : String(description).trim())
    : undefined;
  const hasRoleCategory = roleCategory !== undefined;
  const normalizedCategory = hasRoleCategory ? assertValidRoleCategory(roleCategory) : undefined;

  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT id, name, display_name, description, role_category, is_system, facility_id FROM roles WHERE id = ? FOR UPDATE`,
      [roleId]
    );

    if (rows.length === 0) {
      throw new AppError(404, 'Role not found.', 'ROLE_NOT_FOUND');
    }

    const current = rows[0];
    const classification = classifyRole(current);
    const currentNameNormalized = current.name.trim().toLowerCase();

    if (classification === 'protected_system') {
      throw new AppError(
        403,
        `System role "${current.name}" is protected and cannot be renamed.`,
        'SYSTEM_ROLE_PROTECTED'
      );
    }

    const nextName = requestedName || current.name;
    const isChangingInternalName = Boolean(requestedName && requestedName !== currentNameNormalized);

    if (classification === 'editable_template') {
      // Editable templates allow updating display_name / description / role_category, never internal name
      if (isChangingInternalName || (!hasDisplayName && !hasDescription && !hasRoleCategory)) {
        throw new AppError(
          403,
          `System role template "${current.name}" has an immutable internal name and cannot be renamed.`,
          'SYSTEM_TEMPLATE_PROTECTED'
        );
      }
    } else if (isChangingInternalName) {
      if (isReservedSystemCatalogName(nextName)) {
        throw new AppError(
          409,
          `Role name "${nextName}" is reserved for a system role or template.`,
          'DUPLICATE_ENTRY'
        );
      }

      const [dup] = await conn.execute(
        `SELECT id FROM roles WHERE LOWER(name) = ? AND id <> ? LIMIT 1`,
        [nextName, roleId]
      );
      if (dup.length > 0) {
        throw new AppError(409, 'A role with this name already exists.', 'DUPLICATE_ENTRY');
      }
    }

    const nextDisplayName = hasDisplayName ? normalizedDisplayName : current.display_name || null;
    const nextDescription = hasDescription ? normalizedDescription : current.description || null;
    const nextCategory = hasRoleCategory ? normalizedCategory : current.role_category || null;

    await conn.execute(
      `UPDATE roles SET name = ?, display_name = ?, description = ?, role_category = ? WHERE id = ?`,
      [nextName, nextDisplayName, nextDescription, nextCategory, roleId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'roles',
        recordId: roleId,
        oldValue: {
          name: current.name,
          display_name: current.display_name || null,
          description: current.description || null,
          role_category: current.role_category || null,
        },
        newValue: {
          name: nextName,
          display_name: nextDisplayName,
          description: nextDescription,
          role_category: nextCategory,
          ...requestMeta,
        },
        reason:
          classification === 'editable_template'
            ? 'Editable system template metadata updated'
            : 'Custom role updated',
      },
      conn
    );

    return formatRoleSummary({
      id: current.id,
      name: nextName,
      display_name: nextDisplayName,
      description: nextDescription,
      role_category: nextCategory,
      is_system: current.is_system,
      facility_id: current.facility_id,
    });
  });
}

async function cloneRole({
  sourceRoleId,
  name,
  displayName = null,
  description = undefined,
  copyPermissions = true,
  facilityId = null,
  allowUnassignedScope = false,
  actorId,
  requestMeta = {},
}) {
  const normalizedName = name.trim().toLowerCase();
  const normalizedDisplayName = displayName ? String(displayName).trim() : null;
  const hasDescription = description !== undefined;
  const normalizedDescription = hasDescription
    ? (description === null || String(description).trim() === '' ? null : String(description).trim())
    : undefined;

  if (isReservedSystemCatalogName(normalizedName)) {
    throw new AppError(
      409,
      `Role name "${normalizedName}" is reserved for a system role or template.`,
      'DUPLICATE_ENTRY'
    );
  }

  return withTransaction(async (conn) => {
    const numericActorId = Number(actorId);
    const [actorUsers] = await conn.execute(
      `SELECT id, is_active FROM users WHERE id = ? FOR UPDATE`,
      [numericActorId]
    );
    if (actorUsers.length === 0 || Number(actorUsers[0].is_active) !== 1) {
      throw new AppError(401, 'Account is inactive or no longer exists.', 'ACCOUNT_INACTIVE');
    }

    const [actorRoleRows] = await conn.execute(
      `SELECT ur.role_id, r.name
       FROM user_roles ur
       INNER JOIN roles r ON r.id = ur.role_id
       WHERE ur.user_id = ?
         AND ur.is_active = 1
         AND (ur.starts_at IS NULL OR ur.starts_at <= NOW())
         AND (ur.expires_at IS NULL OR ur.expires_at > NOW())
       ORDER BY ur.role_id ASC
       FOR UPDATE`,
      [numericActorId]
    );

    const actorIsAdmin = actorRoleRows.some(
      (r) => String(r.name || '').trim().toLowerCase() === 'admin'
    );

    const resolvedFacilityId = await resolveCustomRoleFacilityId(conn, facilityId, {
      allowUnassignedScope: Boolean(allowUnassignedScope),
      actorIsAdmin,
    });

    const [sourceRows] = await conn.execute(
      `SELECT id, name, display_name, description, role_category, is_system, facility_id FROM roles WHERE id = ? FOR UPDATE`,
      [sourceRoleId]
    );
    if (sourceRows.length === 0) {
      throw new AppError(404, 'Role not found.', 'ROLE_NOT_FOUND');
    }
    const sourceRole = sourceRows[0];

    const [dup] = await conn.execute(
      `SELECT id FROM roles WHERE LOWER(name) = ? LIMIT 1`,
      [normalizedName]
    );
    if (dup.length > 0) {
      throw new AppError(409, 'A role with this name already exists.', 'DUPLICATE_ENTRY');
    }

    let sourcePermRows = [];
    if (copyPermissions) {
      const [perms] = await conn.execute(
        `SELECT p.id, p.permission_code
         FROM role_permissions rp
         INNER JOIN permissions p ON p.id = rp.permission_id
         WHERE rp.role_id = ?
         ORDER BY p.id ASC
         FOR UPDATE`,
        [sourceRoleId]
      );
      sourcePermRows = perms;
    }

    if (copyPermissions && sourcePermRows.length > 0) {
      const actorRoleIds = [...new Set(actorRoleRows.map((r) => Number(r.role_id)))].sort(
        (a, b) => a - b
      );
      let actorPermCodes = new Set();
      if (actorRoleIds.length > 0) {
        const placeholders = actorRoleIds.map(() => '?').join(', ');
        const [actorPermRows] = await conn.execute(
          `SELECT rp.role_id, rp.permission_id, p.permission_code
           FROM role_permissions rp
           INNER JOIN permissions p ON p.id = rp.permission_id
           WHERE rp.role_id IN (${placeholders})
           ORDER BY rp.role_id ASC, rp.permission_id ASC
           FOR UPDATE`,
          actorRoleIds
        );
        actorPermCodes = new Set(actorPermRows.map((p) => p.permission_code));
      }

      if (!actorPermCodes.has('permissions.manage') && !actorIsAdmin) {
        throw new AppError(
          403,
          'Copying role permissions during clone requires the permissions.manage permission.',
          'FORBIDDEN'
        );
      }

      if (!actorIsAdmin) {
        const unheld = sourcePermRows
          .filter((p) => !actorPermCodes.has(p.permission_code))
          .map((p) => p.permission_code);
        if (unheld.length > 0) {
          throw new AppError(
            403,
            `Cannot clone role permissions you do not hold: ${unheld.join(', ')}.`,
            'FORBIDDEN'
          );
        }

        const adminCoreRestricted = sourcePermRows
          .filter((p) => PROTECTED_ADMIN_CORE_SET.has(p.permission_code))
          .map((p) => p.permission_code);
        if (
          String(sourceRole.name || '').trim().toLowerCase() === 'admin' &&
          adminCoreRestricted.length > 0
        ) {
          throw new AppError(
            403,
            'Non-admin users cannot clone the protected admin role with core administration permissions.',
            'FORBIDDEN'
          );
        }
      }
    }

    const clonedCategory = sourceRole.role_category || 'admin_ops';
    const clonedDescription = hasDescription
      ? normalizedDescription
      : (sourceRole.description || `Cloned from ${sourceRole.display_name || sourceRole.name}`);
    const [insertResult] = await conn.execute(
      `INSERT INTO roles (name, display_name, description, role_category, is_system, facility_id) VALUES (?, ?, ?, ?, 0, ?)`,
      [normalizedName, normalizedDisplayName, clonedDescription, clonedCategory, resolvedFacilityId]
    );
    const clonedRoleId = insertResult.insertId;

    if (copyPermissions && sourcePermRows.length > 0) {
      for (const perm of sourcePermRows) {
        await conn.execute(
          `INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)`,
          [clonedRoleId, perm.id]
        );
      }
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'roles',
        recordId: clonedRoleId,
        newValue: {
          id: clonedRoleId,
          name: normalizedName,
          display_name: normalizedDisplayName,
          description: clonedDescription,
          role_category: clonedCategory,
          facility_id: resolvedFacilityId,
          scope_mode: resolvedFacilityId ? 'facility' : 'unassigned',
          allow_unassigned_scope: Boolean(!resolvedFacilityId && allowUnassignedScope),
          cloned_from_role_id: sourceRole.id,
          cloned_from_role_name: sourceRole.name,
          copied_permission_count: sourcePermRows.length,
          ...requestMeta,
        },
        reason: resolvedFacilityId
          ? 'Facility-scoped custom role cloned from existing role'
          : 'Explicitly unassigned custom role cloned while facility identity is pending (Decision OD-3)',
      },
      conn
    );

    return {
      ...formatRoleSummary({
        id: clonedRoleId,
        name: normalizedName,
        display_name: normalizedDisplayName,
        description: clonedDescription,
        role_category: clonedCategory,
        is_system: 0,
        facility_id: resolvedFacilityId,
        user_count: 0,
        permission_count: sourcePermRows.length,
      }),
      cloned_from_role_id: sourceRole.id,
    };
  });
}

async function deleteRole({ roleId, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT id, name, display_name, role_category, is_system, facility_id FROM roles WHERE id = ? FOR UPDATE`,
      [roleId]
    );

    if (rows.length === 0) {
      throw new AppError(404, 'Role not found.', 'ROLE_NOT_FOUND');
    }

    const current = rows[0];
    const classification = classifyRole(current);
    if (classification === 'protected_system') {
      throw new AppError(
        403,
        `System role "${current.name}" is protected and cannot be deleted.`,
        'SYSTEM_ROLE_PROTECTED'
      );
    }

    if (classification === 'editable_template') {
      throw new AppError(
        403,
        `System role template "${current.name}" is protected and cannot be deleted.`,
        'SYSTEM_TEMPLATE_PROTECTED'
      );
    }

    const [assignedUsers] = await conn.execute(
      `SELECT user_id FROM user_roles WHERE role_id = ? FOR UPDATE`,
      [roleId]
    );

    if (assignedUsers.length > 0) {
      throw new AppError(
        409,
        `Cannot delete role "${current.name}" because it is currently assigned to ${assignedUsers.length} user(s).`,
        'ROLE_IN_USE'
      );
    }

    const [assignedPerms] = await conn.execute(
      `SELECT p.permission_code
       FROM role_permissions rp
       INNER JOIN permissions p ON p.id = rp.permission_id
       WHERE rp.role_id = ?
       ORDER BY p.id ASC`,
      [roleId]
    );

    await conn.execute(`DELETE FROM role_permissions WHERE role_id = ?`, [roleId]);
    await conn.execute(`DELETE FROM roles WHERE id = ?`, [roleId]);

    await logAuditEvent(
      {
        userId: actorId,
        action: 'delete',
        tableName: 'roles',
        recordId: roleId,
        oldValue: {
          id: current.id,
          name: current.name,
          display_name: current.display_name || null,
          role_category: current.role_category || null,
          permissions: assignedPerms.map((p) => p.permission_code),
        },
        newValue: { deleted: true, ...requestMeta },
        reason: 'Unused custom role deleted',
      },
      conn
    );

    return {
      id: current.id,
      name: current.name,
      deleted: true,
    };
  });
}

module.exports = {
  PROTECTED_SYSTEM_ROLE_NAMES,
  EDITABLE_TEMPLATE_ROLE_NAMES,
  VALID_ROLE_CATEGORIES,
  PROTECTED_ADMIN_CORE_PERMISSIONS,
  PROTECTED_ADMIN_CORE_SET,
  isProtectedSystemRole,
  isEditableTemplateRole,
  isReservedSystemCatalogName,
  classifyRole,
  listRoles,
  listFacilities,
  getRoleById,
  getRoleUsers,
  createRole,
  renameRole,
  cloneRole,
  deleteRole,
};
