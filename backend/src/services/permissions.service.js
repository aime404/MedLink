const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const {
  PROTECTED_ADMIN_CORE_PERMISSIONS,
  PROTECTED_ADMIN_CORE_SET,
  isProtectedSystemRole,
} = require('./roles.service');

async function listPermissions({ moduleName = null, search = null } = {}) {
  const conditions = [];
  const params = [];

  if (moduleName) {
    conditions.push('LOWER(p.module_name) = LOWER(?)');
    params.push(moduleName);
  }
  if (search) {
    conditions.push(
      '(p.permission_code LIKE ? OR p.permission_name LIKE ? OR p.module_name LIKE ?)'
    );
    const pattern = `%${search}%`;
    params.push(pattern, pattern, pattern);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const [permRows] = await pool.execute(
    `SELECT p.id, p.permission_code, p.permission_name, p.module_name, p.description, p.created_at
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
    `SELECT p.id, p.permission_code, p.permission_name, p.module_name, p.description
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
  let blockedAdminCodes = null;

  try {
    return await withTransaction(async (conn) => {
      const [roleRows] = await conn.execute(
        `SELECT id, name FROM roles WHERE id = ? FOR UPDATE`,
        [roleId]
      );

      if (roleRows.length === 0) {
        throw new AppError(404, 'Role not found.', 'ROLE_NOT_FOUND');
      }

      const role = roleRows[0];
      const isAdminRole = role.name.trim().toLowerCase() === 'admin';

      const targetPerms = await validatePermissionIdsExist(conn, permissionIds);

      if (isAdminRole) {
        const targetCodes = new Set(targetPerms.map((p) => p.permission_code));
        const missingCore = PROTECTED_ADMIN_CORE_PERMISSIONS.filter(
          (code) => !targetCodes.has(code)
        );
        if (missingCore.length > 0) {
          blockedAdminCodes = missingCore;
          throw new AppError(
            400,
            `Cannot remove essential Administration permissions from the admin role: ${missingCore.join(', ')}.`,
            'ADMIN_CORE_PERMISSIONS_REQUIRED'
          );
        }
      }

      const [currentRows] = await conn.execute(
        `SELECT p.id, p.permission_code
         FROM role_permissions rp
         INNER JOIN permissions p ON p.id = rp.permission_id
         WHERE rp.role_id = ?
         ORDER BY p.id ASC`,
        [roleId]
      );

      const currentIds = new Set(currentRows.map((r) => r.id));
      const nextIds = new Set(permissionIds);

      const toRemove = currentRows.filter((r) => !nextIds.has(r.id)).map((r) => r.id);
      const toAdd = permissionIds.filter((id) => !currentIds.has(id));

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
    if (blockedAdminCodes) {
      await logAuditEvent({
        userId: actorId,
        action: 'update',
        tableName: 'role_permissions',
        recordId: roleId,
        newValue: {
          outcome: 'blocked',
          attempted_removal: blockedAdminCodes,
          ...requestMeta,
        },
        reason: 'Blocked attempt to remove protected admin core permissions',
      });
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
  return withTransaction(async (conn) => {
    const [roleRows] = await conn.execute(
      `SELECT id, name FROM roles WHERE id = ? FOR UPDATE`,
      [roleId]
    );

    if (roleRows.length === 0) {
      throw new AppError(404, 'Role not found.', 'ROLE_NOT_FOUND');
    }

    const role = roleRows[0];
    const requestedPerms = await validatePermissionIdsExist(conn, permissionIds);

    const [currentRows] = await conn.execute(
      `SELECT p.id, p.permission_code
       FROM role_permissions rp
       INNER JOIN permissions p ON p.id = rp.permission_id
       WHERE rp.role_id = ?
       ORDER BY p.id ASC`,
      [roleId]
    );

    const currentIds = new Set(currentRows.map((r) => r.id));
    const toAdd = requestedPerms.filter((p) => !currentIds.has(p.id));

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
}

async function removeRolePermission({
  roleId,
  permissionId,
  reason = null,
  actorId,
  requestMeta = {},
}) {
  let blockedAdminCode = null;

  try {
    return await withTransaction(async (conn) => {
      const [roleRows] = await conn.execute(
        `SELECT id, name FROM roles WHERE id = ? FOR UPDATE`,
        [roleId]
      );

      if (roleRows.length === 0) {
        throw new AppError(404, 'Role not found.', 'ROLE_NOT_FOUND');
      }

      const role = roleRows[0];
      const isAdminRole = role.name.trim().toLowerCase() === 'admin';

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
        blockedAdminCode = perm.permission_code;
        throw new AppError(
          400,
          `Cannot remove essential Administration permission "${perm.permission_code}" from the admin role.`,
          'ADMIN_CORE_PERMISSIONS_REQUIRED'
        );
      }

      const [existingLink] = await conn.execute(
        `SELECT role_id, permission_id
         FROM role_permissions
         WHERE role_id = ? AND permission_id = ?
         LIMIT 1`,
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
    if (blockedAdminCode) {
      await logAuditEvent({
        userId: actorId,
        action: 'update',
        tableName: 'role_permissions',
        recordId: roleId,
        newValue: {
          outcome: 'blocked',
          attempted_removal: [blockedAdminCode],
          ...requestMeta,
        },
        reason: `Blocked attempt to remove protected admin permission "${blockedAdminCode}"`,
      });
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
