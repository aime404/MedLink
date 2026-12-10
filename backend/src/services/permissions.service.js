const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { escapeLikePattern } = require('../utils/validation');
const { logAuditEvent } = require('./audit.service');
const {
  PROTECTED_ADMIN_CORE_PERMISSIONS,
  PROTECTED_ADMIN_CORE_SET,
  isProtectedSystemRole,
  classifyRole,
} = require('./roles.service');

/**
 * Shared InnoDB Role & Actor Locking Protocol (Stage 2C).
 * Enforces minimal row-level locking without locking unrelated roles:
 *   1. `roles` (`WHERE id = ? FOR UPDATE`, type: const on PRIMARY) — locks target role row only
 *   2. `users` (`WHERE id = ? FOR UPDATE`, type: const on PRIMARY) — locks actor account status
 *   3. `user_roles` (`ORDER BY role_id ASC FOR UPDATE`, type: range on PRIMARY) — fresh actor roles
 *   4. `role_permissions` (`WHERE rp.role_id IN (...) ORDER BY rp.role_id ASC, rp.permission_id ASC FOR UPDATE`, type: range on PRIMARY) — locks actor + target role permissions cleanly in ascending role_id order
 */
async function lockRoleAndActorContext(conn, { actorId, roleId, requestMeta = {} }) {
  const [roleRows] = await conn.execute(
    `SELECT id, name, display_name, role_category, is_system, facility_id FROM roles WHERE id = ? FOR UPDATE`,
    [roleId]
  );

  const numericActorId = Number(actorId);
  const [actorUsers] = await conn.execute(
    `SELECT id, is_active FROM users WHERE id = ? FOR UPDATE`,
    [numericActorId]
  );
  if (actorUsers.length === 0 || Number(actorUsers[0].is_active) !== 1) {
    const err = new AppError(401, 'Account is inactive or no longer exists.', 'ACCOUNT_INACTIVE');
    err.blockedAudit = {
      userId: actorId,
      action: 'update',
      tableName: 'role_permissions',
      recordId: roleId,
      newValue: {
        outcome: 'blocked',
        actor_inactive: true,
        ...requestMeta,
      },
      reason: 'Blocked role-permission action by inactive or missing account',
    };
    throw err;
  }

  const [roleAssignments] = await conn.execute(
    `SELECT ur.role_id
     FROM user_roles ur
     WHERE ur.user_id = ?
     ORDER BY ur.role_id ASC
     FOR UPDATE`,
    [numericActorId]
  );

  const actorRoleIds = roleAssignments.map((r) => Number(r.role_id));
  const actorRoleIdSet = new Set(actorRoleIds);
  let actorIsAdmin = false;
  if (actorRoleIds.length > 0) {
    const arPlaceholders = actorRoleIds.map(() => '?').join(', ');
    const [actorRoleRows] = await conn.execute(
      `SELECT id, LOWER(name) AS role_name FROM roles WHERE id IN (${arPlaceholders})`,
      actorRoleIds
    );
    actorIsAdmin = actorRoleRows.some((r) => r.role_name === 'admin');
  }

  const permLookupRoleIds = Array.from(
    new Set([Number(roleId), ...actorRoleIds].filter((id) => Number.isInteger(id) && id > 0))
  ).sort((a, b) => a - b);

  const actorPermissionCodes = new Set();
  if (permLookupRoleIds.length > 0) {
    const placeholders = permLookupRoleIds.map(() => '?').join(', ');
    const [lockedRpRows] = await conn.execute(
      `SELECT rp.role_id, rp.permission_id
       FROM role_permissions rp
       WHERE rp.role_id IN (${placeholders})
       ORDER BY rp.role_id ASC, rp.permission_id ASC
       FOR UPDATE`,
      permLookupRoleIds
    );
    const neededPermIds = Array.from(
      new Set(
        lockedRpRows
          .filter((rp) => actorRoleIdSet.has(Number(rp.role_id)))
          .map((rp) => Number(rp.permission_id))
      )
    );
    if (neededPermIds.length > 0) {
      const pPlaceholders = neededPermIds.map(() => '?').join(', ');
      const [permCatalogRows] = await conn.execute(
        `SELECT id, permission_code FROM permissions WHERE id IN (${pPlaceholders})`,
        neededPermIds
      );
      for (const p of permCatalogRows) {
        actorPermissionCodes.add(p.permission_code);
      }
    }
  }

  if (!actorPermissionCodes.has('permissions.manage')) {
    const err = new AppError(403, 'You do not have permission to perform this action.', 'FORBIDDEN');
    err.blockedAudit = {
      userId: actorId,
      action: 'update',
      tableName: 'role_permissions',
      recordId: roleId,
      newValue: {
        outcome: 'blocked',
        missing_permissions: ['permissions.manage'],
        ...requestMeta,
      },
      reason: 'Blocked role-permission action after acting user privileges were revoked',
    };
    throw err;
  }

  if (roleRows.length === 0) {
    throw new AppError(404, 'Role not found.', 'ROLE_NOT_FOUND');
  }

  const targetRole = roleRows[0];
  return {
    role: targetRole,
    isAdminRole: targetRole.name.trim().toLowerCase() === 'admin',
    actor: {
      isAdmin: actorIsAdmin,
      permissionCodes: actorPermissionCodes,
    },
  };
}

async function listPermissions({ moduleName = null, search = null } = {}) {
  const conditions = [];
  const params = [];

  if (moduleName) {
    conditions.push('LOWER(p.module_name) = LOWER(?)');
    params.push(moduleName);
  }
  if (search) {
    conditions.push(
      "(p.permission_code LIKE ? ESCAPE '\\\\' OR p.permission_name LIKE ? ESCAPE '\\\\' OR p.module_name LIKE ? ESCAPE '\\\\')"
    );
    const pattern = `%${escapeLikePattern(search)}%`;
    params.push(pattern, pattern, pattern);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const [permRows] = await pool.execute(
    `SELECT p.id, p.permission_code, p.permission_name, p.module_name, p.description,
            p.module_code, p.resource_code, p.action_code, p.default_scope, p.is_deprecated,
            p.created_at
     FROM permissions p
     ${whereClause}
     ORDER BY p.module_name ASC, p.id ASC`,
    params
  );

  const [mappingRows] = await pool.execute(
    `SELECT rp.permission_id, r.id AS role_id, r.name AS role_name
     FROM role_permissions rp
     INNER JOIN roles r ON r.id = rp.role_id
     ORDER BY r.id ASC`
  );

  const rolesByPermId = new Map();
  for (const row of mappingRows) {
    if (!rolesByPermId.has(row.permission_id)) {
      rolesByPermId.set(row.permission_id, []);
    }
    rolesByPermId.get(row.permission_id).push({
      id: row.role_id,
      name: row.role_name,
    });
  }

  const permissions = permRows.map((p) => ({
    id: p.id,
    permission_code: p.permission_code,
    permission_name: p.permission_name,
    module_name: p.module_name,
    description: p.description || null,
    module_code: p.module_code || null,
    resource_code: p.resource_code || null,
    action_code: p.action_code || null,
    default_scope: p.default_scope || null,
    is_deprecated: Boolean(p.is_deprecated),
    is_protected_core: PROTECTED_ADMIN_CORE_SET.has(p.permission_code),
    created_at: p.created_at,
    roles: rolesByPermId.get(p.id) || [],
  }));

  const moduleMap = new Map();
  for (const perm of permissions) {
    if (!moduleMap.has(perm.module_name)) {
      moduleMap.set(perm.module_name, []);
    }
    moduleMap.get(perm.module_name).push(perm);
  }

  const by_module = Array.from(moduleMap.entries()).map(([module_name, items]) => ({
    module_name,
    count: items.length,
    permissions: items,
  }));

  return {
    permissions,
    by_module,
    total: permissions.length,
  };
}

async function getRolePermissions(roleId) {
  const [roleRows] = await pool.execute(
    `SELECT id, name FROM roles WHERE id = ? LIMIT 1`,
    [roleId]
  );

  if (roleRows.length === 0) {
    throw new AppError(404, 'Role not found.', 'ROLE_NOT_FOUND');
  }

  const role = roleRows[0];
  const isAdminRole = role.name.trim().toLowerCase() === 'admin';

  const [permRows] = await pool.execute(
    `SELECT p.id, p.permission_code, p.permission_name, p.module_name, p.description,
            p.module_code, p.resource_code, p.action_code, p.default_scope, p.is_deprecated
     FROM role_permissions rp
     INNER JOIN permissions p ON p.id = rp.permission_id
     WHERE rp.role_id = ?
     ORDER BY p.module_name ASC, p.id ASC`,
    [roleId]
  );

  return {
    role: {
      id: role.id,
      name: role.name,
      is_protected: isProtectedSystemRole(role.name),
    },
    protected_permission_codes: isAdminRole ? [...PROTECTED_ADMIN_CORE_PERMISSIONS] : [],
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
      is_deprecated: Boolean(p.is_deprecated),
      is_protected_core: PROTECTED_ADMIN_CORE_SET.has(p.permission_code),
    })),
    total: permRows.length,
  };
}

async function validatePermissionIdsExist(conn, permissionIds) {
  if (permissionIds.length === 0) {
    return [];
  }
  const placeholders = permissionIds.map(() => '?').join(', ');
  const [rows] = await conn.execute(
    `SELECT id, permission_code, permission_name, module_name
     FROM permissions
     WHERE id IN (${placeholders})`,
    permissionIds
  );

  if (rows.length !== permissionIds.length) {
    const foundIds = new Set(rows.map((r) => r.id));
    const missingIds = permissionIds.filter((id) => !foundIds.has(id));
    throw new AppError(
      400,
      `Invalid permission ID(s): ${missingIds.join(', ')}.`,
      'INVALID_PERMISSION_IDS'
    );
  }
  return rows;
}

async function replaceRolePermissions({
  roleId,
  permissionIds,
  reason = null,
  actorId,
  requestMeta = {},
}) {
  let blockedAudit = null;

  try {
    return await withTransaction(async (conn) => {
      const { role, isAdminRole, actor } = await lockRoleAndActorContext(conn, {
        actorId,
        roleId,
        requestMeta,
      });

      if (isAdminRole && !actor.isAdmin) {
        blockedAudit = {
          userId: actorId,
          action: 'update',
          tableName: 'role_permissions',
          recordId: roleId,
          newValue: {
            outcome: 'blocked',
            role_name: role.name,
            attempted_permission_ids: permissionIds,
            ...requestMeta,
          },
          reason: 'Blocked non-admin attempt to modify admin role permissions',
        };
        throw new AppError(
          403,
          'Only administrators can modify permissions of the admin role.',
          'ADMIN_REQUIRED'
        );
      }

      const targetPerms = await validatePermissionIdsExist(conn, permissionIds);

      if (isAdminRole) {
        const targetCodes = new Set(targetPerms.map((p) => p.permission_code));
        const missingCore = PROTECTED_ADMIN_CORE_PERMISSIONS.filter(
          (code) => !targetCodes.has(code)
        );
        if (missingCore.length > 0) {
          blockedAudit = {
            userId: actorId,
            action: 'update',
            tableName: 'role_permissions',
            recordId: roleId,
            newValue: {
              outcome: 'blocked',
              attempted_removal: missingCore,
              ...requestMeta,
            },
            reason: 'Blocked attempt to remove protected admin core permissions',
          };
          throw new AppError(
            400,
            `Cannot remove essential Administration permissions from the admin role: ${missingCore.join(', ')}.`,
            'ADMIN_CORE_PERMISSIONS_REQUIRED'
          );
        }
      }

      const [currentRpRows] = await conn.execute(
        `SELECT rp.permission_id
         FROM role_permissions rp
         WHERE rp.role_id = ?
         ORDER BY rp.permission_id ASC
         FOR UPDATE`,
        [roleId]
      );
      const currentRows = await validatePermissionIdsExist(
        conn,
        currentRpRows.map((r) => r.permission_id)
      );

      const currentIds = new Set(currentRows.map((r) => r.id));
      const nextIds = new Set(permissionIds);

      const toRemovePerms = currentRows.filter((r) => !nextIds.has(r.id));
      const toRemove = toRemovePerms.map((r) => r.id);
      const toAdd = permissionIds.filter((id) => !currentIds.has(id));
      const toAddSet = new Set(toAdd);
      const toAddPerms = targetPerms.filter((p) => toAddSet.has(p.id));

      if (!actor.isAdmin && toAddPerms.length > 0) {
        const escalatingPerms = toAddPerms.filter(
          (p) =>
            PROTECTED_ADMIN_CORE_SET.has(p.permission_code) ||
            !actor.permissionCodes.has(p.permission_code)
        );
        if (escalatingPerms.length > 0) {
          blockedAudit = {
            userId: actorId,
            action: 'update',
            tableName: 'role_permissions',
            recordId: roleId,
            newValue: {
              outcome: 'blocked',
              role_name: role.name,
              attempted_assignment: escalatingPerms.map((p) => p.permission_code),
              ...requestMeta,
            },
            reason: 'Blocked non-admin attempt to assign protected or unheld permissions',
          };
          throw new AppError(
            403,
            'Only administrators can assign protected or unheld permissions.',
            'FORBIDDEN'
          );
        }
      }

      if (!actor.isAdmin && toRemovePerms.length > 0) {
        const restrictedRemovals = toRemovePerms.filter(
          (p) =>
            PROTECTED_ADMIN_CORE_SET.has(p.permission_code) ||
            !actor.permissionCodes.has(p.permission_code)
        );
        if (restrictedRemovals.length > 0) {
          blockedAudit = {
            userId: actorId,
            action: 'update',
            tableName: 'role_permissions',
            recordId: roleId,
            newValue: {
              outcome: 'blocked',
              role_name: role.name,
              attempted_removal: restrictedRemovals.map((p) => p.permission_code),
              ...requestMeta,
            },
            reason: 'Blocked non-admin attempt to remove protected or unheld permissions',
          };
          throw new AppError(
            403,
            'Only administrators can remove protected core permissions or permissions you do not hold.',
            'FORBIDDEN'
          );
        }
      }

      if (toRemove.length > 0) {
        const placeholders = toRemove.map(() => '?').join(', ');
        await conn.execute(
          `DELETE FROM role_permissions WHERE role_id = ? AND permission_id IN (${placeholders})`,
          [roleId, ...toRemove]
        );
      }

      for (const permId of toAdd) {
        await conn.execute(
          `INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)`,
          [roleId, permId]
        );
      }

      await logAuditEvent(
        {
          userId: actorId,
          action: 'update',
          tableName: 'role_permissions',
          recordId: roleId,
          oldValue: {
            role_name: role.name,
            permission_codes: currentRows.map((r) => r.permission_code),
          },
          newValue: {
            role_name: role.name,
            permission_codes: targetPerms.map((p) => p.permission_code).sort(),
            added_count: toAdd.length,
            removed_count: toRemove.length,
            ...requestMeta,
          },
          reason: reason || `Role permissions updated for "${role.name}"`,
        },
        conn
      );

      return {
        role: {
          id: role.id,
          name: role.name,
          is_protected: isProtectedSystemRole(role.name),
        },
        added_count: toAdd.length,
        removed_count: toRemove.length,
        permissions: targetPerms
          .sort((a, b) => a.id - b.id)
          .map((p) => ({
            id: p.id,
            permission_code: p.permission_code,
            permission_name: p.permission_name,
            module_name: p.module_name,
          })),
      };
    });
  } catch (err) {
    const auditToWrite = blockedAudit || err.blockedAudit;
    if (auditToWrite) {
      await logAuditEvent(auditToWrite);
    }
    throw err;
  }
}

async function assignRolePermissions({
  roleId,
  permissionIds,
  reason = null,
  actorId,
  requestMeta = {},
}) {
  let blockedAudit = null;

  try {
    return await withTransaction(async (conn) => {
      const { role, isAdminRole, actor } = await lockRoleAndActorContext(conn, {
        actorId,
        roleId,
        requestMeta,
      });

      if (isAdminRole && !actor.isAdmin) {
        blockedAudit = {
          userId: actorId,
          action: 'update',
          tableName: 'role_permissions',
          recordId: roleId,
          newValue: {
            outcome: 'blocked',
            role_name: role.name,
            attempted_permission_ids: permissionIds,
            ...requestMeta,
          },
          reason: 'Blocked non-admin attempt to modify admin role permissions',
        };
        throw new AppError(
          403,
          'Only administrators can modify permissions of the admin role.',
          'ADMIN_REQUIRED'
        );
      }

      const requestedPerms = await validatePermissionIdsExist(conn, permissionIds);

      const [currentRpRows] = await conn.execute(
        `SELECT rp.permission_id
         FROM role_permissions rp
         WHERE rp.role_id = ?
         ORDER BY rp.permission_id ASC
         FOR UPDATE`,
        [roleId]
      );
      const currentRows = await validatePermissionIdsExist(
        conn,
        currentRpRows.map((r) => r.permission_id)
      );

      const currentIds = new Set(currentRows.map((r) => r.id));
      const toAdd = requestedPerms.filter((p) => !currentIds.has(p.id));

      if (!actor.isAdmin && toAdd.length > 0) {
        const escalatingPerms = toAdd.filter(
          (p) =>
            PROTECTED_ADMIN_CORE_SET.has(p.permission_code) ||
            !actor.permissionCodes.has(p.permission_code)
        );
        if (escalatingPerms.length > 0) {
          blockedAudit = {
            userId: actorId,
            action: 'update',
            tableName: 'role_permissions',
            recordId: roleId,
            newValue: {
              outcome: 'blocked',
              role_name: role.name,
              attempted_assignment: escalatingPerms.map((p) => p.permission_code),
              ...requestMeta,
            },
            reason: 'Blocked non-admin attempt to assign protected or unheld permissions',
          };
          throw new AppError(
            403,
            'Only administrators can assign protected or unheld permissions.',
            'FORBIDDEN'
          );
        }
      }

      for (const perm of toAdd) {
        await conn.execute(
          `INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)`,
          [roleId, perm.id]
        );
      }

      await logAuditEvent(
        {
          userId: actorId,
          action: 'update',
          tableName: 'role_permissions',
          recordId: roleId,
          oldValue: {
            role_name: role.name,
            permission_codes: currentRows.map((r) => r.permission_code),
          },
          newValue: {
            role_name: role.name,
            assigned_codes: toAdd.map((p) => p.permission_code),
            ...requestMeta,
          },
          reason: reason || `Permissions assigned to role "${role.name}"`,
        },
        conn
      );

      return {
        role: {
          id: role.id,
          name: role.name,
          is_protected: isProtectedSystemRole(role.name),
        },
        assigned_count: toAdd.length,
        assigned_permissions: toAdd.map((p) => ({
          id: p.id,
          permission_code: p.permission_code,
          permission_name: p.permission_name,
          module_name: p.module_name,
        })),
      };
    });
  } catch (err) {
    const auditToWrite = blockedAudit || err.blockedAudit;
    if (auditToWrite) {
      await logAuditEvent(auditToWrite);
    }
    throw err;
  }
}

async function removeRolePermission({
  roleId,
  permissionId,
  reason = null,
  actorId,
  requestMeta = {},
}) {
  let blockedAudit = null;

  try {
    return await withTransaction(async (conn) => {
      const { role, isAdminRole, actor } = await lockRoleAndActorContext(conn, {
        actorId,
        roleId,
        requestMeta,
      });

      if (isAdminRole && !actor.isAdmin) {
        blockedAudit = {
          userId: actorId,
          action: 'update',
          tableName: 'role_permissions',
          recordId: roleId,
          newValue: {
            outcome: 'blocked',
            role_name: role.name,
            attempted_removed_permission_id: permissionId,
            ...requestMeta,
          },
          reason: 'Blocked non-admin attempt to remove permission from admin role',
        };
        throw new AppError(
          403,
          'Only administrators can modify permissions of the admin role.',
          'ADMIN_REQUIRED'
        );
      }

      const [permRows] = await conn.execute(
        `SELECT id, permission_code, permission_name, module_name
         FROM permissions
         WHERE id = ?
         LIMIT 1`,
        [permissionId]
      );

      if (permRows.length === 0) {
        throw new AppError(404, 'Permission not found.', 'PERMISSION_NOT_FOUND');
      }

      const perm = permRows[0];

      if (isAdminRole && PROTECTED_ADMIN_CORE_SET.has(perm.permission_code)) {
        blockedAudit = {
          userId: actorId,
          action: 'update',
          tableName: 'role_permissions',
          recordId: roleId,
          newValue: {
            outcome: 'blocked',
            attempted_removal: [perm.permission_code],
            ...requestMeta,
          },
          reason: `Blocked attempt to remove protected admin permission "${perm.permission_code}"`,
        };
        throw new AppError(
          400,
          `Cannot remove essential Administration permission "${perm.permission_code}" from the admin role.`,
          'ADMIN_CORE_PERMISSIONS_REQUIRED'
        );
      }

      if (
        !actor.isAdmin &&
        (PROTECTED_ADMIN_CORE_SET.has(perm.permission_code) ||
          !actor.permissionCodes.has(perm.permission_code))
      ) {
        blockedAudit = {
          userId: actorId,
          action: 'update',
          tableName: 'role_permissions',
          recordId: roleId,
          newValue: {
            outcome: 'blocked',
            role_name: role.name,
            attempted_removal: [perm.permission_code],
            ...requestMeta,
          },
          reason: 'Blocked non-admin attempt to remove protected or unheld permission',
        };
        throw new AppError(
          403,
          'Only administrators can remove protected core permissions or permissions you do not hold.',
          'FORBIDDEN'
        );
      }

      const [existingLink] = await conn.execute(
        `SELECT role_id, permission_id
         FROM role_permissions
         WHERE role_id = ? AND permission_id = ?
         LIMIT 1
         FOR UPDATE`,
        [roleId, permissionId]
      );

      if (existingLink.length === 0) {
        throw new AppError(
          404,
          `Permission "${perm.permission_code}" is not assigned to role "${role.name}".`,
          'ROLE_PERMISSION_NOT_FOUND'
        );
      }

      await conn.execute(
        `DELETE FROM role_permissions WHERE role_id = ? AND permission_id = ?`,
        [roleId, permissionId]
      );

      await logAuditEvent(
        {
          userId: actorId,
          action: 'update',
          tableName: 'role_permissions',
          recordId: roleId,
          oldValue: {
            role_name: role.name,
            removed_permission_code: perm.permission_code,
          },
          newValue: {
            role_name: role.name,
            removed: true,
            ...requestMeta,
          },
          reason: reason || `Permission "${perm.permission_code}" removed from role "${role.name}"`,
        },
        conn
      );

      return {
        role: {
          id: role.id,
          name: role.name,
        },
        removed_permission: {
          id: perm.id,
          permission_code: perm.permission_code,
          permission_name: perm.permission_name,
          module_name: perm.module_name,
        },
      };
    });
  } catch (err) {
    const auditToWrite = blockedAudit || err.blockedAudit;
    if (auditToWrite) {
      await logAuditEvent(auditToWrite);
    }
    throw err;
  }
}

module.exports = {
  listPermissions,
  getRolePermissions,
  replaceRolePermissions,
  assignRolePermissions,
  removeRolePermission,
};
