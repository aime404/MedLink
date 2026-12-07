const bcrypt = require('bcryptjs');
const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { escapeLikePattern } = require('../utils/validation');
const { logAuditEvent } = require('./audit.service');
const { invalidateUserTokens } = require('./auth.service');

const BCRYPT_SALT_ROUNDS = 10;

/**
 * Shared InnoDB Administrator & Actor Locking Protocol (Stage 2C).
 * Enforces a strict, minimal row-level lock hierarchy across user, role, and permission services:
 *   1. `roles` (targeted PK/UNIQUE lookups only — never table-wide):
 *      - `'admin'` row via `WHERE name = 'admin' FOR UPDATE` (type: const) when `lockActiveAdmins` is true
 *      - specific requested `roleIds` via `WHERE id IN (...) ORDER BY id ASC FOR UPDATE` (type: range)
 *   2. `users` (`WHERE id IN (...) ORDER BY id ASC FOR UPDATE`, type: range) — locks only actor, target, and (when needed) admin users
 *   3. `user_roles` (`WHERE user_id IN (...) ORDER BY user_id ASC, role_id ASC FOR UPDATE`, type: range) — fresh roles for locked users
 *   4. `role_permissions` (`WHERE rp.role_id IN (...) ORDER BY rp.role_id ASC, rp.permission_id ASC FOR UPDATE`, type: range) — fresh actor permissions
 */
async function lockActorAndTargetContext(
  conn,
  {
    actorId,
    targetUserId = null,
    lockActiveAdmins = false,
    lockRoleIds = [],
    requiredPermissions = [],
    auditAction = 'update',
    auditTableName = 'users',
    requestMeta = {},
  }
) {
  let adminRoleId = null;

  // Step 1: Lock ONLY the required role rows (never table-wide)
  if (lockActiveAdmins) {
    const [adminRoleRows] = await conn.execute(
      `SELECT id, name FROM roles WHERE name = 'admin' FOR UPDATE`
    );
    if (adminRoleRows.length === 0) {
      throw new AppError(500, 'System administrator role not found.', 'ADMIN_ROLE_MISSING');
    }
    adminRoleId = Number(adminRoleRows[0].id);
  }

  const normalizedLockRoleIds = Array.from(
    new Set(
      (lockRoleIds || [])
        .map((id) => Number(id))
        .filter((id) => Number.isInteger(id) && id > 0 && id !== adminRoleId)
    )
  ).sort((a, b) => a - b);

  if (normalizedLockRoleIds.length > 0) {
    const rolePlaceholders = normalizedLockRoleIds.map(() => '?').join(', ');
    const [lockedRequestedRoles] = await conn.execute(
      `SELECT id, name FROM roles WHERE id IN (${rolePlaceholders}) ORDER BY id ASC FOR UPDATE`,
      normalizedLockRoleIds
    );
    if (adminRoleId === null) {
      const foundAdmin = lockedRequestedRoles.find(
        (r) => r.name.trim().toLowerCase() === 'admin'
      );
      if (foundAdmin) {
        adminRoleId = Number(foundAdmin.id);
      }
    }
  }

  // Step 2: Build exact set of user IDs (actor, target, and admin role holders if needed)
  const explicitIds = new Set();
  const numericActorId = Number(actorId);
  if (Number.isInteger(numericActorId) && numericActorId > 0) {
    explicitIds.add(numericActorId);
  }
  const numericTargetId =
    targetUserId !== null && targetUserId !== undefined ? Number(targetUserId) : null;
  if (numericTargetId !== null && Number.isInteger(numericTargetId) && numericTargetId > 0) {
    explicitIds.add(numericTargetId);
  }

  if (lockActiveAdmins) {
    // 'admin' role row is already locked in Step 1, so no concurrent admin-role assignment can commit;
    // resolving admin user_ids via indexed role_id avoids scanning all users rows under FOR UPDATE.
    const [adminMembershipRows] = await conn.execute(
      `SELECT user_id FROM user_roles WHERE role_id = ? ORDER BY user_id ASC`,
      [adminRoleId]
    );
    for (const row of adminMembershipRows) {
      const uid = Number(row.user_id);
      if (Number.isInteger(uid) && uid > 0) {
        explicitIds.add(uid);
      }
    }
  }

  // Lock ONLY the required users rows in deterministic ascending users.id order (type: range on PRIMARY)
  const sortedIds = Array.from(explicitIds).sort((a, b) => a - b);
  const userRowsById = new Map();
  if (sortedIds.length > 0) {
    const placeholders = sortedIds.map(() => '?').join(', ');
    const [lockedUsers] = await conn.execute(
      `SELECT id, full_name, email, department_id, license_no, is_active, created_at
       FROM users
       WHERE id IN (${placeholders})
       ORDER BY id ASC
       FOR UPDATE`,
      sortedIds
    );
    for (const u of lockedUsers) {
      userRowsById.set(Number(u.id), u);
    }
  }

  const actorUser = userRowsById.get(numericActorId);
  if (!actorUser || Number(actorUser.is_active) !== 1) {
    const err = new AppError(401, 'Account is inactive or no longer exists.', 'ACCOUNT_INACTIVE');
    err.blockedAudit = {
      userId: actorId,
      action: auditAction,
      tableName: auditTableName,
      recordId: numericTargetId,
      newValue: {
        outcome: 'blocked',
        actor_inactive: true,
        ...requestMeta,
      },
      reason: 'Blocked action attempted by an inactive or missing account',
    };
    throw err;
  }

  // Step 3: Lock user_roles strictly for the locked user IDs (no parent table join under FOR UPDATE)
  let lockedUserRoles = [];
  if (sortedIds.length > 0) {
    const urPlaceholders = sortedIds.map(() => '?').join(', ');
    const [urRows] = await conn.execute(
      `SELECT ur.user_id, ur.role_id
       FROM user_roles ur
       WHERE ur.user_id IN (${urPlaceholders})
       ORDER BY ur.user_id ASC, ur.role_id ASC
       FOR UPDATE`,
      sortedIds
    );
    lockedUserRoles = urRows;
  }

  const assignedRoleIdSet = new Set(lockedUserRoles.map((ur) => Number(ur.role_id)));
  const roleNameById = new Map();
  if (assignedRoleIdSet.size > 0) {
    const assignedRoleIds = Array.from(assignedRoleIdSet).sort((a, b) => a - b);
    const rPlaceholders = assignedRoleIds.map(() => '?').join(', ');
    const [roleLookupRows] = await conn.execute(
      `SELECT id, name FROM roles WHERE id IN (${rPlaceholders})`,
      assignedRoleIds
    );
    for (const r of roleLookupRows) {
      roleNameById.set(Number(r.id), r.name);
    }
  }

  const actorRoleIds = [];
  const actorRoleNames = [];
  const targetRoles = [];
  const activeAdminIdSet = new Set();

  for (const ur of lockedUserRoles) {
    const uid = Number(ur.user_id);
    const rid = Number(ur.role_id);
    const rawName = roleNameById.get(rid) || '';
    const lowerName = String(rawName).trim().toLowerCase();

    if (uid === numericActorId) {
      actorRoleIds.push(rid);
      actorRoleNames.push(lowerName);
    }
    if (numericTargetId !== null && uid === numericTargetId) {
      targetRoles.push({ id: rid, name: rawName });
    }
    if (lockActiveAdmins && rid === adminRoleId) {
      const adminUser = userRowsById.get(uid);
      if (adminUser && Number(adminUser.is_active) === 1) {
        activeAdminIdSet.add(uid);
      }
    }
  }

  if (adminRoleId === null) {
    const foundTargetAdmin = targetRoles.find((r) => r.name.trim().toLowerCase() === 'admin');
    if (foundTargetAdmin) {
      adminRoleId = Number(foundTargetAdmin.id);
    }
  }

  // Step 4: Lock actor's role_permissions (no permissions join under FOR UPDATE)
  const actorPermissionCodes = new Set();
  if (actorRoleIds.length > 0) {
    const sortedActorRoleIds = Array.from(new Set(actorRoleIds)).sort((a, b) => a - b);
    const rolePlaceholders = sortedActorRoleIds.map(() => '?').join(', ');
    const [lockedRpRows] = await conn.execute(
      `SELECT rp.role_id, rp.permission_id
       FROM role_permissions rp
       WHERE rp.role_id IN (${rolePlaceholders})
       ORDER BY rp.role_id ASC, rp.permission_id ASC
       FOR UPDATE`,
      sortedActorRoleIds
    );
    const neededPermIds = Array.from(new Set(lockedRpRows.map((rp) => Number(rp.permission_id))));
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

  const missingPerms = requiredPermissions.filter((perm) => !actorPermissionCodes.has(perm));
  if (missingPerms.length > 0) {
    const err = new AppError(403, 'You do not have permission to perform this action.', 'FORBIDDEN');
    err.blockedAudit = {
      userId: actorId,
      action: auditAction,
      tableName: auditTableName,
      recordId: numericTargetId,
      newValue: {
        outcome: 'blocked',
        missing_permissions: missingPerms,
        ...requestMeta,
      },
      reason: 'Blocked action after acting user privileges were revoked',
    };
    throw err;
  }

  let targetUser = null;
  if (numericTargetId !== null) {
    targetUser = userRowsById.get(numericTargetId) || null;
    if (!targetUser) {
      throw new AppError(404, 'User not found.', 'USER_NOT_FOUND');
    }
  }

  return {
    adminRoleId,
    activeAdminIds: Array.from(activeAdminIdSet).sort((a, b) => a - b),
    actor: {
      id: numericActorId,
      isAdmin: actorRoleNames.includes('admin'),
      roleNames: actorRoleNames,
      permissionCodes: actorPermissionCodes,
    },
    targetUser,
    targetRoles,
    targetRoleNames: targetRoles.map((r) => r.name.trim().toLowerCase()),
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
    conditions.push(
      "(u.full_name LIKE ? ESCAPE '\\\\' OR u.email LIKE ? ESCAPE '\\\\' OR u.license_no LIKE ? ESCAPE '\\\\')"
    );
    const pattern = `%${escapeLikePattern(search)}%`;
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
  let blockedAudit = null;

  let createdUserId;
  try {
    createdUserId = await withTransaction(async (conn) => {
      const { actor } = await lockActorAndTargetContext(conn, {
        actorId,
        targetUserId: null,
        lockActiveAdmins: false,
        lockRoleIds: roleIds,
        requiredPermissions: ['users.create', 'roles.manage'],
        auditAction: 'create',
        auditTableName: 'users',
        requestMeta,
      });

      const [existing] = await conn.execute(
        `SELECT id FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1`,
        [email]
      );
      if (existing.length > 0) {
        throw new AppError(409, 'A user with this email already exists.', 'DUPLICATE_ENTRY');
      }

      await validateDepartmentIfProvided(conn, departmentId);
      const validRoles = await validateRolesExist(conn, roleIds);

      const assignsAdmin = validRoles.some((r) => r.name.trim().toLowerCase() === 'admin');
      if (assignsAdmin && !actor.isAdmin) {
        blockedAudit = {
          userId: actorId,
          action: 'create',
          tableName: 'users',
          recordId: null,
          newValue: {
            outcome: 'blocked',
            email,
            attempted_roles: validRoles.map((r) => r.name),
            ...requestMeta,
          },
          reason: 'Blocked non-admin attempt to create an administrator account',
        };
        throw new AppError(403, 'Only administrators can assign the admin role.', 'ADMIN_REQUIRED');
      }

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
  } catch (err) {
    const auditToWrite = blockedAudit || err.blockedAudit;
    if (auditToWrite) {
      await logAuditEvent(auditToWrite);
    }
    throw err;
  }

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
  let blockedAudit = null;

  try {
    await withTransaction(async (conn) => {
      const { actor, targetUser: current, targetRoleNames } = await lockActorAndTargetContext(
        conn,
        {
          actorId,
          targetUserId: userId,
          lockActiveAdmins: false,
          requiredPermissions: ['users.update'],
          auditAction: 'update',
          auditTableName: 'users',
          requestMeta,
        }
      );

      if (targetRoleNames.includes('admin') && !actor.isAdmin) {
        blockedAudit = {
          userId: actorId,
          action: 'update',
          tableName: 'users',
          recordId: userId,
          newValue: {
            outcome: 'blocked',
            target_email: current.email,
            attempted_fields: {
              ...(fullName !== undefined ? { full_name: fullName } : {}),
              ...(email !== undefined ? { email } : {}),
              ...(departmentId !== undefined ? { department_id: departmentId } : {}),
              ...(licenseNo !== undefined ? { license_no: licenseNo } : {}),
            },
            ...requestMeta,
          },
          reason: 'Blocked non-admin attempt to modify an administrator account',
        };
        throw new AppError(
          403,
          'Only administrators can modify an administrator account.',
          'ADMIN_REQUIRED'
        );
      }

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
  } catch (err) {
    const auditToWrite = blockedAudit || err.blockedAudit;
    if (auditToWrite) {
      await logAuditEvent(auditToWrite);
    }
    throw err;
  }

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
      const { activeAdminIds, actor, targetUser, targetRoleNames } =
        await lockActorAndTargetContext(conn, {
          actorId,
          targetUserId: userId,
          lockActiveAdmins: true,
          requiredPermissions: ['users.deactivate'],
          auditAction: 'update',
          auditTableName: 'users',
          requestMeta,
        });

      if (targetRoleNames.includes('admin') && !actor.isAdmin) {
        blockedReason = 'Blocked non-admin attempt to change administrator account status';
        throw new AppError(
          403,
          'Only administrators can change the status of an administrator account.',
          'ADMIN_REQUIRED'
        );
      }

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

    if (!isActive) {
      invalidateUserTokens(userId);
    }
  } catch (err) {
    if (err.blockedAudit) {
      await logAuditEvent(err.blockedAudit);
    } else if (blockedReason) {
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
      const {
        adminRoleId,
        activeAdminIds,
        actor,
        targetUser,
        targetRoles: currentRoles,
      } = await lockActorAndTargetContext(conn, {
        actorId,
        targetUserId: userId,
        lockActiveAdmins: true,
        requiredPermissions: ['users.update', 'roles.manage'],
        auditAction: 'update',
        auditTableName: 'user_roles',
        requestMeta,
      });

      const validRoles = await validateRolesExist(conn, roleIds);
      const nextRoleIds = new Set(validRoles.map((r) => r.id));

      const currentlyHasAdmin = currentRoles.some((r) => r.id === adminRoleId);
      const willHaveAdmin = nextRoleIds.has(adminRoleId);
      const willLoseAdmin = currentlyHasAdmin && !willHaveAdmin;

      if ((currentlyHasAdmin || willHaveAdmin) && !actor.isAdmin) {
        blockedReason = currentlyHasAdmin
          ? 'Blocked non-admin attempt to modify an administrator account roles'
          : 'Blocked non-admin attempt to assign the admin role';
        throw new AppError(
          403,
          'Only administrators can assign or modify the admin role or an administrator account.',
          'ADMIN_REQUIRED'
        );
      }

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
    if (err.blockedAudit) {
      await logAuditEvent(err.blockedAudit);
    } else if (blockedReason) {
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
  let blockedReason = null;

  try {
    await withTransaction(async (conn) => {
      const {
        adminRoleId,
        actor,
        targetUser,
        targetRoles: currentRoles,
      } = await lockActorAndTargetContext(conn, {
        actorId,
        targetUserId: userId,
        lockActiveAdmins: false,
        lockRoleIds: roleIds,
        requiredPermissions: ['users.update', 'roles.manage'],
        auditAction: 'update',
        auditTableName: 'user_roles',
        requestMeta,
      });
      const validRoles = await validateRolesExist(conn, roleIds);

      const resolvedAdminRoleId =
        adminRoleId !== null
          ? adminRoleId
          : currentRoles.find((r) => r.name.trim().toLowerCase() === 'admin')?.id ||
            validRoles.find((r) => r.name.trim().toLowerCase() === 'admin')?.id ||
            null;

      const targetIsAdmin =
        resolvedAdminRoleId !== null && currentRoles.some((r) => r.id === resolvedAdminRoleId);
      const assignsAdmin =
        resolvedAdminRoleId !== null && validRoles.some((r) => r.id === resolvedAdminRoleId);
      if ((targetIsAdmin || assignsAdmin) && !actor.isAdmin) {
        blockedReason = assignsAdmin
          ? 'Blocked non-admin attempt to assign the admin role'
          : 'Blocked non-admin attempt to modify an administrator account roles';
        throw new AppError(
          403,
          'Only administrators can assign or modify the admin role or an administrator account.',
          'ADMIN_REQUIRED'
        );
      }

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
  } catch (err) {
    if (err.blockedAudit) {
      await logAuditEvent(err.blockedAudit);
    } else if (blockedReason) {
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
      const {
        adminRoleId,
        activeAdminIds,
        actor,
        targetUser,
        targetRoles: currentRoles,
      } = await lockActorAndTargetContext(conn, {
        actorId,
        targetUserId: userId,
        lockActiveAdmins: true,
        requiredPermissions: ['users.update', 'roles.manage'],
        auditAction: 'update',
        auditTableName: 'user_roles',
        requestMeta,
      });

      const targetRole = currentRoles.find((r) => r.id === Number(roleId));
      if (!targetRole) {
        throw new AppError(404, 'Role is not assigned to this user.', 'USER_ROLE_NOT_FOUND');
      }

      const targetIsAdmin = currentRoles.some((r) => r.id === adminRoleId);
      if ((targetIsAdmin || Number(roleId) === adminRoleId) && !actor.isAdmin) {
        blockedReason = 'Blocked non-admin attempt to remove a role from an administrator account';
        throw new AppError(
          403,
          'Only administrators can modify roles of an administrator account.',
          'ADMIN_REQUIRED'
        );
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
    if (err.blockedAudit) {
      await logAuditEvent(err.blockedAudit);
    } else if (blockedReason) {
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
  let blockedAudit = null;

  try {
    await withTransaction(async (conn) => {
      const { actor, targetUser: user, targetRoleNames } = await lockActorAndTargetContext(
        conn,
        {
          actorId,
          targetUserId: userId,
          lockActiveAdmins: false,
          requiredPermissions: ['users.update'],
          auditAction: 'update',
          auditTableName: 'users',
          requestMeta,
        }
      );

      if (targetRoleNames.includes('admin') && !actor.isAdmin) {
        blockedAudit = {
          userId: actorId,
          action: 'update',
          tableName: 'users',
          recordId: userId,
          newValue: {
            outcome: 'blocked',
            email: user.email,
            password_reset_blocked: true,
            ...requestMeta,
          },
          reason: 'Blocked non-admin attempt to reset an administrator password',
        };
        throw new AppError(
          403,
          'Only administrators can reset an administrator password.',
          'ADMIN_REQUIRED'
        );
      }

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
  } catch (err) {
    const auditToWrite = blockedAudit || err.blockedAudit;
    if (auditToWrite) {
      await logAuditEvent(auditToWrite);
    }
    throw err;
  }

  invalidateUserTokens(userId);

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
