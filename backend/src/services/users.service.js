const bcrypt = require('bcryptjs');
const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');

const BCRYPT_SALT_ROUNDS = 10;

/**
 * Shared InnoDB Administrator Locking Protocol (Safeguard 3).
 * Acquires locks in a single consistent order across every operation capable of
 * deactivating an administrator or removing/replacing an administrator's roles:
 *   1. Lock the 'admin' role row in `roles` (single serialization point)
 *   2. Lock all active admin rows in `users` ordered by `u.id ASC` (locking read against latest committed state)
 *   3. Lock the target user row in `users`
 */
async function acquireAdminLockAndTarget(conn, targetUserId) {
  // Step 1: Lock the single 'admin' role row to serialize concurrent admin mutations
  const [adminRoleRows] = await conn.execute(
    `SELECT id FROM roles WHERE LOWER(name) = 'admin' FOR UPDATE`
  );
  if (adminRoleRows.length === 0) {
    throw new AppError(500, 'System administrator role not found.', 'ADMIN_ROLE_MISSING');
  }
  const adminRoleId = adminRoleRows[0].id;

  // Step 2: Locking read on all currently active administrators in deterministic ID order
  const [activeAdminRows] = await conn.execute(
    `SELECT u.id
     FROM users u
     INNER JOIN user_roles ur ON ur.user_id = u.id
     WHERE ur.role_id = ? AND u.is_active = 1
     ORDER BY u.id ASC
     FOR UPDATE`,
    [adminRoleId]
  );
  const activeAdminIds = activeAdminRows.map((r) => Number(r.id));

  // Step 3: Lock the target user row
  const [targetRows] = await conn.execute(
    `SELECT id, full_name, email, department_id, license_no, is_active, created_at
     FROM users
     WHERE id = ?
     FOR UPDATE`,
    [targetUserId]
  );

  if (targetRows.length === 0) {
    throw new AppError(404, 'User not found.', 'USER_NOT_FOUND');
  }

  return {
    adminRoleId,
    activeAdminIds,
    targetUser: targetRows[0],
  };
}

async function listUsers({
  search = null,
  roleId = null,
  departmentId = null,
  isActive = null,
  page = 1,
  limit = 20,
  offset = 0,
} = {}) {
  const conditions = [];
  const params = [];

  if (search) {
    conditions.push('(u.full_name LIKE ? OR u.email LIKE ? OR u.license_no LIKE ?)');
    const pattern = `%${search}%`;
    params.push(pattern, pattern, pattern);
  }
  if (roleId !== null) {
    conditions.push('EXISTS (SELECT 1 FROM user_roles urf WHERE urf.user_id = u.id AND urf.role_id = ?)');
    params.push(roleId);
  }
  if (departmentId !== null) {
    conditions.push('u.department_id = ?');
    params.push(departmentId);
  }
  if (isActive !== null) {
    conditions.push('u.is_active = ?');
    params.push(isActive ? 1 : 0);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const [[countRow]] = await pool.execute(
    `SELECT COUNT(*) AS total FROM users u ${whereClause}`,
    params
  );
  const total = Number(countRow.total);

  const safeLimit = Math.max(1, Math.min(100, Math.trunc(Number(limit) || 20)));
  const safeOffset = Math.max(0, Math.trunc(Number(offset) || 0));

  // Never select password_hash
  const [rows] = await pool.execute(
    `SELECT
       u.id,
       u.full_name,
       u.email,
       u.department_id,
       d.name AS department_name,
       u.license_no,
       u.is_active,
       u.created_at,
       GROUP_CONCAT(DISTINCT CONCAT(r.id, ':', r.name) ORDER BY r.id ASC SEPARATOR '|') AS role_pairs
     FROM users u
     LEFT JOIN departments d ON d.id = u.department_id
     LEFT JOIN user_roles ur ON ur.user_id = u.id
     LEFT JOIN roles r ON r.id = ur.role_id
     ${whereClause}
     GROUP BY u.id, u.full_name, u.email, u.department_id, d.name, u.license_no, u.is_active, u.created_at
     ORDER BY u.created_at DESC, u.id DESC
     LIMIT ${safeLimit} OFFSET ${safeOffset}`,
    params
  );

  const items = rows.map((row) => {
    const roleDetails = row.role_pairs
      ? row.role_pairs.split('|').map((pair) => {
          const idx = pair.indexOf(':');
          return { id: Number(pair.slice(0, idx)), name: pair.slice(idx + 1) };
        })
      : [];

    return {
      id: row.id,
      full_name: row.full_name,
      email: row.email,
      department_id: row.department_id,
      department_name: row.department_name || null,
      license_no: row.license_no || null,
      is_active: Boolean(row.is_active),
      created_at: row.created_at,
      roles: roleDetails.map((r) => r.name),
      role_details: roleDetails,
    };
  });

  return {
    items,
    pagination: {
      page,
      limit: safeLimit,
      total,
      total_pages: total > 0 ? Math.ceil(total / safeLimit) : 0,
    },
  };
}

async function getUserById(userId) {
  // Never select password_hash
  const [rows] = await pool.execute(
    `SELECT
       u.id,
       u.full_name,
       u.email,
       u.department_id,
       d.name AS department_name,
       d.type AS department_type,
       u.license_no,
       u.signature_image,
       u.stamp_image,
       u.is_active,
       u.created_at
     FROM users u
     LEFT JOIN departments d ON d.id = u.department_id
     WHERE u.id = ?
     LIMIT 1`,
    [userId]
  );

  if (rows.length === 0) {
    throw new AppError(404, 'User not found.', 'USER_NOT_FOUND');
  }

  const user = rows[0];

  const [roleRows] = await pool.execute(
    `SELECT r.id, r.name
     FROM user_roles ur
     INNER JOIN roles r ON r.id = ur.role_id
     WHERE ur.user_id = ?
     ORDER BY r.id ASC`,
    [userId]
  );

  const [permRows] = await pool.execute(
    `SELECT DISTINCT p.permission_code
     FROM user_roles ur
     INNER JOIN role_permissions rp ON rp.role_id = ur.role_id
     INNER JOIN permissions p ON p.id = rp.permission_id
     WHERE ur.user_id = ?
     ORDER BY p.permission_code ASC`,
    [userId]
  );

  const [[auditRow]] = await pool.execute(
    `SELECT COUNT(*) AS audit_count FROM audit_logs WHERE user_id = ?`,
    [userId]
  );

  return {
    id: user.id,
    full_name: user.full_name,
    email: user.email,
    department_id: user.department_id,
    department_name: user.department_name || null,
    department_type: user.department_type || null,
    license_no: user.license_no || null,
    signature_image: user.signature_image || null,
    stamp_image: user.stamp_image || null,
    is_active: Boolean(user.is_active),
    created_at: user.created_at,
    roles: roleRows.map((r) => r.name),
    role_details: roleRows.map((r) => ({ id: r.id, name: r.name })),
    permissions: permRows.map((p) => p.permission_code),
    audit_event_count: Number(auditRow.audit_count),
  };
}

async function validateRolesExist(conn, roleIds) {
  const placeholders = roleIds.map(() => '?').join(', ');
  const [rows] = await conn.execute(
    `SELECT id, name FROM roles WHERE id IN (${placeholders}) ORDER BY id ASC`,
    roleIds
  );
  if (rows.length !== roleIds.length) {
    const found = new Set(rows.map((r) => r.id));
    const missing = roleIds.filter((id) => !found.has(id));
    throw new AppError(400, `Invalid role ID(s): ${missing.join(', ')}.`, 'INVALID_ROLE_IDS');
  }
  return rows;
}

async function validateDepartmentIfProvided(conn, departmentId) {
  if (departmentId === null || departmentId === undefined) {
    return null;
  }
  const [rows] = await conn.execute(
    `SELECT id, name, is_active FROM departments WHERE id = ? LIMIT 1`,
    [departmentId]
  );
  if (rows.length === 0) {
    throw new AppError(400, 'Selected department does not exist.', 'INVALID_DEPARTMENT');
  }
  return rows[0];
}

async function createUser({
  fullName,
  email,
  password,
  departmentId = null,
  licenseNo = null,
  roleIds,
  actorId,
  requestMeta = {},
}) {
  const passwordHash = await bcrypt.hash(password, BCRYPT_SALT_ROUNDS);

  const createdUserId = await withTransaction(async (conn) => {
    const [existing] = await conn.execute(
      `SELECT id FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1`,
      [email]
    );
    if (existing.length > 0) {
      throw new AppError(409, 'A user with this email already exists.', 'DUPLICATE_ENTRY');
    }

    await validateDepartmentIfProvided(conn, departmentId);
    const validRoles = await validateRolesExist(conn, roleIds);

    const [insertResult] = await conn.execute(
      `INSERT INTO users (full_name, email, password_hash, department_id, license_no, is_active)
       VALUES (?, ?, ?, ?, ?, 1)`,
      [fullName, email, passwordHash, departmentId, licenseNo]
    );

    const newUserId = insertResult.insertId;

    for (const role of validRoles) {
      await conn.execute(
        `INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)`,
        [newUserId, role.id]
      );
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'users',
        recordId: newUserId,
        newValue: {
          id: newUserId,
          full_name: fullName,
          email,
          department_id: departmentId,
          license_no: licenseNo,
          is_active: true,
          roles: validRoles.map((r) => r.name),
          ...requestMeta,
        },
        reason: 'Staff user created',
      },
      conn
    );

    return newUserId;
  });

  return getUserById(createdUserId);
}

async function updateUser({
  userId,
  fullName,
  email,
  departmentId,
  licenseNo,
  actorId,
  requestMeta = {},
}) {
  await withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT id, full_name, email, department_id, license_no, is_active
       FROM users
       WHERE id = ?
       FOR UPDATE`,
      [userId]
    );

    if (rows.length === 0) {
      throw new AppError(404, 'User not found.', 'USER_NOT_FOUND');
    }

    const current = rows[0];
    const nextFullName = fullName !== undefined ? fullName : current.full_name;
    const nextEmail = email !== undefined ? email : current.email;
    const nextDepartmentId = departmentId !== undefined ? departmentId : current.department_id;
    const nextLicenseNo = licenseNo !== undefined ? licenseNo : current.license_no;

    if (nextEmail.toLowerCase() !== current.email.toLowerCase()) {
      const [dup] = await conn.execute(
        `SELECT id FROM users WHERE LOWER(email) = LOWER(?) AND id <> ? LIMIT 1`,
        [nextEmail, userId]
      );
      if (dup.length > 0) {
        throw new AppError(409, 'A user with this email already exists.', 'DUPLICATE_ENTRY');
      }
    }

    if (departmentId !== undefined) {
      await validateDepartmentIfProvided(conn, nextDepartmentId);
    }

    await conn.execute(
      `UPDATE users
       SET full_name = ?, email = ?, department_id = ?, license_no = ?
       WHERE id = ?`,
      [nextFullName, nextEmail, nextDepartmentId, nextLicenseNo, userId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'users',
        recordId: userId,
        oldValue: {
          full_name: current.full_name,
          email: current.email,
          department_id: current.department_id,
          license_no: current.license_no,
        },
        newValue: {
          full_name: nextFullName,
          email: nextEmail,
          department_id: nextDepartmentId,
          license_no: nextLicenseNo,
          ...requestMeta,
        },
        reason: 'Staff user profile updated',
      },
      conn
    );
  });

  return getUserById(userId);
}

async function updateUserStatus({
  userId,
  isActive,
  reason = null,
  actorId,
  requestMeta = {},
}) {
  let blockedReason = null;

  try {
    await withTransaction(async (conn) => {
      const { activeAdminIds, targetUser } = await acquireAdminLockAndTarget(conn, userId);

      if (!isActive) {
        if (Number(actorId) === Number(userId)) {
          blockedReason = 'Blocked self-deactivation attempt';
          throw new AppError(
            400,
            'Administrators cannot deactivate their own account.',
            'SELF_ADMIN_LOCKOUT'
          );
        }

        if (activeAdminIds.includes(Number(userId)) && activeAdminIds.length <= 1) {
          blockedReason = 'Blocked attempt to deactivate the last active administrator';
          throw new AppError(
            400,
            'Cannot deactivate the last active administrator account.',
            'LAST_ADMIN_PROTECTED'
          );
        }
      }

      const nextFlag = isActive ? 1 : 0;

      await conn.execute(`UPDATE users SET is_active = ? WHERE id = ?`, [nextFlag, userId]);

      await logAuditEvent(
        {
          userId: actorId,
          action: 'update',
          tableName: 'users',
          recordId: userId,
          oldValue: {
            email: targetUser.email,
            is_active: Boolean(targetUser.is_active),
          },
          newValue: {
            email: targetUser.email,
            is_active: Boolean(nextFlag),
            ...requestMeta,
          },
          reason: reason || (isActive ? 'User account activated' : 'User account deactivated'),
        },
        conn
      );
    });
  } catch (err) {
    if (blockedReason) {
      await logAuditEvent({
        userId: actorId,
        action: 'update',
        tableName: 'users',
        recordId: userId,
        newValue: {
          outcome: 'blocked',
          attempted_is_active: isActive,
          ...requestMeta,
        },
        reason: blockedReason,
      });
    }
    throw err;
  }

  return getUserById(userId);
}

async function replaceUserRoles({
  userId,
  roleIds,
  reason = null,
  actorId,
  requestMeta = {},
}) {
  let blockedReason = null;

  try {
    await withTransaction(async (conn) => {
      const { adminRoleId, activeAdminIds, targetUser } = await acquireAdminLockAndTarget(
        conn,
        userId
      );

      const validRoles = await validateRolesExist(conn, roleIds);
      const nextRoleIds = new Set(validRoles.map((r) => r.id));

      const [currentRoles] = await conn.execute(
        `SELECT r.id, r.name
         FROM user_roles ur
         INNER JOIN roles r ON r.id = ur.role_id
         WHERE ur.user_id = ?
         ORDER BY r.id ASC`,
        [userId]
      );

      const currentlyHasAdmin = currentRoles.some((r) => r.id === adminRoleId);
      const willLoseAdmin = currentlyHasAdmin && !nextRoleIds.has(adminRoleId);

      if (willLoseAdmin) {
        if (Number(actorId) === Number(userId)) {
          blockedReason = 'Blocked self admin-role removal attempt';
          throw new AppError(
            400,
            'Administrators cannot remove the admin role from their own account.',
            'SELF_ADMIN_LOCKOUT'
          );
        }

        if (activeAdminIds.includes(Number(userId)) && activeAdminIds.length <= 1) {
          blockedReason = 'Blocked attempt to remove admin role from the last active administrator';
          throw new AppError(
            400,
            'Cannot remove the admin role from the last active administrator.',
            'LAST_ADMIN_PROTECTED'
          );
        }
      }

      await conn.execute(`DELETE FROM user_roles WHERE user_id = ?`, [userId]);
      for (const role of validRoles) {
        await conn.execute(
          `INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)`,
          [userId, role.id]
        );
      }

      await logAuditEvent(
        {
          userId: actorId,
          action: 'update',
          tableName: 'user_roles',
          recordId: userId,
          oldValue: {
            email: targetUser.email,
            roles: currentRoles.map((r) => r.name),
          },
          newValue: {
            email: targetUser.email,
            roles: validRoles.map((r) => r.name),
            ...requestMeta,
          },
          reason: reason || 'User roles updated',
        },
        conn
      );
    });
  } catch (err) {
    if (blockedReason) {
      await logAuditEvent({
        userId: actorId,
        action: 'update',
        tableName: 'user_roles',
        recordId: userId,
        newValue: {
          outcome: 'blocked',
          attempted_role_ids: roleIds,
          ...requestMeta,
        },
        reason: blockedReason,
      });
    }
    throw err;
  }

  return getUserById(userId);
}

async function assignUserRoles({
  userId,
  roleIds,
  reason = null,
  actorId,
  requestMeta = {},
}) {
  await withTransaction(async (conn) => {
    const { targetUser } = await acquireAdminLockAndTarget(conn, userId);
    const validRoles = await validateRolesExist(conn, roleIds);

    const [currentRoles] = await conn.execute(
      `SELECT r.id, r.name
       FROM user_roles ur
       INNER JOIN roles r ON r.id = ur.role_id
       WHERE ur.user_id = ?
       ORDER BY r.id ASC`,
      [userId]
    );

    const currentIds = new Set(currentRoles.map((r) => r.id));
    const toAdd = validRoles.filter((r) => !currentIds.has(r.id));

    for (const role of toAdd) {
      await conn.execute(
        `INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)`,
        [userId, role.id]
      );
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'user_roles',
        recordId: userId,
        oldValue: {
          email: targetUser.email,
          roles: currentRoles.map((r) => r.name),
        },
        newValue: {
          email: targetUser.email,
          assigned_roles: toAdd.map((r) => r.name),
          ...requestMeta,
        },
        reason: reason || 'Roles assigned to user',
      },
      conn
    );
  });

  return getUserById(userId);
}

async function removeUserRole({
  userId,
  roleId,
  reason = null,
  actorId,
  requestMeta = {},
}) {
  let blockedReason = null;

  try {
    await withTransaction(async (conn) => {
      const { adminRoleId, activeAdminIds, targetUser } = await acquireAdminLockAndTarget(
        conn,
        userId
      );

      const [currentRoles] = await conn.execute(
        `SELECT r.id, r.name
         FROM user_roles ur
         INNER JOIN roles r ON r.id = ur.role_id
         WHERE ur.user_id = ?
         ORDER BY r.id ASC`,
        [userId]
      );

      const targetRole = currentRoles.find((r) => r.id === Number(roleId));
      if (!targetRole) {
        throw new AppError(404, 'Role is not assigned to this user.', 'USER_ROLE_NOT_FOUND');
      }

      if (Number(roleId) === adminRoleId) {
        if (Number(actorId) === Number(userId)) {
          blockedReason = 'Blocked self admin-role removal attempt';
          throw new AppError(
            400,
            'Administrators cannot remove the admin role from their own account.',
            'SELF_ADMIN_LOCKOUT'
          );
        }

        if (activeAdminIds.includes(Number(userId)) && activeAdminIds.length <= 1) {
          blockedReason = 'Blocked attempt to remove admin role from the last active administrator';
          throw new AppError(
            400,
            'Cannot remove the admin role from the last active administrator.',
            'LAST_ADMIN_PROTECTED'
          );
        }
      }

      if (currentRoles.length <= 1) {
        throw new AppError(
          400,
          'A user must retain at least one assigned role.',
          'USER_MUST_HAVE_ROLE'
        );
      }

      await conn.execute(
        `DELETE FROM user_roles WHERE user_id = ? AND role_id = ?`,
        [userId, roleId]
      );

      await logAuditEvent(
        {
          userId: actorId,
          action: 'update',
          tableName: 'user_roles',
          recordId: userId,
          oldValue: {
            email: targetUser.email,
            removed_role: targetRole.name,
          },
          newValue: {
            email: targetUser.email,
            remaining_roles: currentRoles
              .filter((r) => r.id !== Number(roleId))
              .map((r) => r.name),
            ...requestMeta,
          },
          reason: reason || `Role "${targetRole.name}" removed from user`,
        },
        conn
      );
    });
  } catch (err) {
    if (blockedReason) {
      await logAuditEvent({
        userId: actorId,
        action: 'update',
        tableName: 'user_roles',
        recordId: userId,
        newValue: {
          outcome: 'blocked',
          attempted_removed_role_id: roleId,
          ...requestMeta,
        },
        reason: blockedReason,
      });
    }
    throw err;
  }

  return getUserById(userId);
}

async function resetUserPassword({
  userId,
  newPassword,
  reason = null,
  actorId,
  requestMeta = {},
}) {
  const passwordHash = await bcrypt.hash(newPassword, BCRYPT_SALT_ROUNDS);

  await withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT id, email FROM users WHERE id = ? FOR UPDATE`,
      [userId]
    );

    if (rows.length === 0) {
      throw new AppError(404, 'User not found.', 'USER_NOT_FOUND');
    }

    const user = rows[0];

    await conn.execute(`UPDATE users SET password_hash = ? WHERE id = ?`, [
      passwordHash,
      userId,
    ]);

    // Never log password or password_hash
    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'users',
        recordId: userId,
        newValue: {
          email: user.email,
          password_reset: true,
          ...requestMeta,
        },
        reason: reason || 'Administrator reset user password',
      },
      conn
    );
  });

  return {
    id: userId,
    password_reset: true,
  };
}

module.exports = {
  listUsers,
  getUserById,
  createUser,
  updateUser,
  updateUserStatus,
  replaceUserRoles,
  assignUserRoles,
  removeUserRole,
  resetUserPassword,
};
