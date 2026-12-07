const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');

// Protected system roles identified strictly by verified role names (never by hardcoded DB IDs)
const PROTECTED_SYSTEM_ROLE_NAMES = new Set([
  'admin',
  'receptionist',
  'nurse',
  'doctor',
  'lab',
  'imaging',
  'pharmacist',
  'cashier',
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

function isProtectedSystemRole(roleName) {
  return typeof roleName === 'string' && PROTECTED_SYSTEM_ROLE_NAMES.has(roleName.trim().toLowerCase());
}

async function listRoles() {
  const [rows] = await pool.execute(
    `SELECT
       r.id,
       r.name,
       COALESCE(u_counts.user_count, 0) AS user_count,
       COALESCE(p_counts.permission_count, 0) AS permission_count
     FROM roles r
     LEFT JOIN (
       SELECT role_id, COUNT(*) AS user_count
       FROM user_roles
       GROUP BY role_id
     ) u_counts ON u_counts.role_id = r.id
     LEFT JOIN (
       SELECT role_id, COUNT(*) AS permission_count
       FROM role_permissions
       GROUP BY role_id
     ) p_counts ON p_counts.role_id = r.id
     ORDER BY r.id ASC`
  );

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    is_protected: isProtectedSystemRole(row.name),
    user_count: Number(row.user_count),
    permission_count: Number(row.permission_count),
  }));
}

async function getRoleById(roleId, { includeUsers = false } = {}) {
  const [roleRows] = await pool.execute(
    `SELECT id, name FROM roles WHERE id = ? LIMIT 1`,
    [roleId]
  );

  if (roleRows.length === 0) {
    throw new AppError(404, 'Role not found.', 'ROLE_NOT_FOUND');
  }

  const role = roleRows[0];

  const [permRows] = await pool.execute(
    `SELECT p.id, p.permission_code, p.permission_name, p.module_name, p.description
     FROM role_permissions rp
     INNER JOIN permissions p ON p.id = rp.permission_id
     WHERE rp.role_id = ?
     ORDER BY p.module_name ASC, p.id ASC`,
    [roleId]
  );

  const [[userCountRow]] = await pool.execute(
    `SELECT COUNT(*) AS user_count FROM user_roles WHERE role_id = ?`,
    [roleId]
  );

  const result = {
    id: role.id,
    name: role.name,
    is_protected: isProtectedSystemRole(role.name),
    user_count: Number(userCountRow.user_count),
    permission_count: permRows.length,
    permissions: permRows.map((p) => ({
      id: p.id,
      permission_code: p.permission_code,
      permission_name: p.permission_name,
      module_name: p.module_name,
      description: p.description || null,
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
       u.id,
       u.full_name,
       u.email,
       u.department_id,
       d.name AS department_name,
       u.license_no,
       u.is_active,
       u.created_at
     FROM user_roles ur
     INNER JOIN users u ON u.id = ur.user_id
     LEFT JOIN departments d ON d.id = u.department_id
     WHERE ur.role_id = ?
     ORDER BY u.full_name ASC`,
    [roleId]
  );

  return rows.map((u) => ({
    id: u.id,
    full_name: u.full_name,
    email: u.email,
    department_id: u.department_id,
    department_name: u.department_name || null,
    license_no: u.license_no || null,
    is_active: Boolean(u.is_active),
    created_at: u.created_at,
  }));
}

async function createRole({ name, actorId, requestMeta = {} }) {
  const normalizedName = name.trim().toLowerCase();

  if (isProtectedSystemRole(normalizedName)) {
    throw new AppError(
      409,
      `Role name "${normalizedName}" is reserved for a protected system role.`,
      'DUPLICATE_ENTRY'
    );
  }

  return withTransaction(async (conn) => {
    const [existing] = await conn.execute(
      `SELECT id FROM roles WHERE LOWER(name) = ? LIMIT 1`,
      [normalizedName]
    );
    if (existing.length > 0) {
      throw new AppError(409, 'A role with this name already exists.', 'DUPLICATE_ENTRY');
    }

    const [result] = await conn.execute(
      `INSERT INTO roles (name) VALUES (?)`,
      [normalizedName]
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
          ...requestMeta,
        },
        reason: 'Custom role created',
      },
      conn
    );

    return {
      id: createdId,
      name: normalizedName,
      is_protected: false,
      user_count: 0,
      permission_count: 0,
    };
  });
}

async function renameRole({ roleId, name, actorId, requestMeta = {} }) {
  const normalizedName = name.trim().toLowerCase();

  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT id, name FROM roles WHERE id = ? FOR UPDATE`,
      [roleId]
    );

    if (rows.length === 0) {
      throw new AppError(404, 'Role not found.', 'ROLE_NOT_FOUND');
    }

    const current = rows[0];
    if (isProtectedSystemRole(current.name)) {
      throw new AppError(
        403,
        `System role "${current.name}" is protected and cannot be renamed.`,
        'SYSTEM_ROLE_PROTECTED'
      );
    }

    if (isProtectedSystemRole(normalizedName)) {
      throw new AppError(
        409,
        `Role name "${normalizedName}" is reserved for a protected system role.`,
        'DUPLICATE_ENTRY'
      );
    }

    if (normalizedName !== current.name.toLowerCase()) {
      const [dup] = await conn.execute(
        `SELECT id FROM roles WHERE LOWER(name) = ? AND id <> ? LIMIT 1`,
        [normalizedName, roleId]
      );
      if (dup.length > 0) {
        throw new AppError(409, 'A role with this name already exists.', 'DUPLICATE_ENTRY');
      }
    }

    await conn.execute(`UPDATE roles SET name = ? WHERE id = ?`, [normalizedName, roleId]);

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'roles',
        recordId: roleId,
        oldValue: { name: current.name },
        newValue: { name: normalizedName, ...requestMeta },
        reason: 'Custom role renamed',
      },
      conn
    );

    return {
      id: current.id,
      name: normalizedName,
      is_protected: false,
    };
  });
}

async function deleteRole({ roleId, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT id, name FROM roles WHERE id = ? FOR UPDATE`,
      [roleId]
    );

    if (rows.length === 0) {
      throw new AppError(404, 'Role not found.', 'ROLE_NOT_FOUND');
    }

    const current = rows[0];
    if (isProtectedSystemRole(current.name)) {
      throw new AppError(
        403,
        `System role "${current.name}" is protected and cannot be deleted.`,
        'SYSTEM_ROLE_PROTECTED'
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
  PROTECTED_ADMIN_CORE_PERMISSIONS,
  PROTECTED_ADMIN_CORE_SET,
  isProtectedSystemRole,
  listRoles,
  getRoleById,
  getRoleUsers,
  createRole,
  renameRole,
  deleteRole,
};
