const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { pool } = require('../config/db');
const env = require('../config/env');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');

/**
 * Hybrid token revocation:
 * - Persistent MariaDB storage via `revoked_tokens` (per-JTI logout) and `users.token_version`
 *   (per-user bulk invalidation on password reset / deactivation).
 * - In-memory Maps retained as a fast-path cache and unit-test compatibility layer.
 */
const revokedJtis = new Map(); // jti -> expMs
const userTokenGenerations = new Map(); // userId -> generation counter

function pruneExpiredRevokedJtis(now = Date.now()) {
  for (const [jti, expMs] of revokedJtis.entries()) {
    if (expMs <= now) {
      revokedJtis.delete(jti);
    }
  }
}

function getUserTokenGeneration(userId) {
  return userTokenGenerations.get(Number(userId)) || 0;
}

async function invalidateUserTokens(userId, connection = null) {
  const numericId = Number(userId);
  if (Number.isInteger(numericId) && numericId > 0) {
    userTokenGenerations.set(numericId, getUserTokenGeneration(numericId) + 1);
    const executor = connection || pool;
    await executor.execute(
      `UPDATE users SET token_version = token_version + 1 WHERE id = ?`,
      [numericId]
    );
  }
}

function revokeAccessToken(payload) {
  if (!payload || typeof payload.jti !== 'string' || payload.jti.trim().length === 0) {
    throw new AppError(401, 'Invalid authentication token.', 'INVALID_TOKEN');
  }
  const jti = payload.jti.trim();
  const now = Date.now();
  if (revokedJtis.size >= 1000) {
    pruneExpiredRevokedJtis(now);
  }
  const expMs = Number.isFinite(Number(payload.exp))
    ? Number(payload.exp) * 1000
    : now + 24 * 60 * 60 * 1000;
  if (expMs > now) {
    revokedJtis.set(jti, expMs);
  }
  return true;
}

async function persistRevokedAccessToken(payload, userId = null) {
  revokeAccessToken(payload);
  const jti = payload.jti.trim();
  const subjectId = Number(userId || (payload && payload.sub));
  const expUnix = Number.isFinite(Number(payload.exp))
    ? Math.floor(Number(payload.exp))
    : Math.floor(Date.now() / 1000) + 8 * 60 * 60;

  if (Number.isInteger(subjectId) && subjectId > 0) {
    await pool.execute(
      `INSERT INTO revoked_tokens (jti, user_id, expires_at)
       VALUES (?, ?, FROM_UNIXTIME(?))
       ON DUPLICATE KEY UPDATE expires_at = VALUES(expires_at)`,
      [jti, subjectId, expUnix]
    );
  }
  return true;
}

async function isTokenRevokedInDb(jti) {
  if (!jti || typeof jti !== 'string') {
    return false;
  }
  const [rows] = await pool.execute(
    `SELECT 1 AS revoked
     FROM revoked_tokens
     WHERE jti = ? AND expires_at > UTC_TIMESTAMP()
     LIMIT 1`,
    [jti.trim()]
  );
  return rows.length > 0;
}

function resetRevocationStoresForTests() {
  revokedJtis.clear();
  userTokenGenerations.clear();
}

function getRevocationStatsForTests() {
  return {
    revokedJtisSize: revokedJtis.size,
    userTokenGenerationsSize: userTokenGenerations.size,
  };
}

// Precomputed valid bcrypt hash used to equalize timing when email does not exist.
const DUMMY_BCRYPT_HASH = bcrypt.hashSync('medlink-timing-equalizer-placeholder', 10);

const GENERIC_LOGIN_ERROR = 'Invalid email or password.';

function isAssignmentEffectiveRow(row, nowMs = Date.now()) {
  if (row.is_active !== undefined && Number(row.is_active) !== 1) {
    return false;
  }
  if (row.starts_at) {
    const startMs = new Date(row.starts_at).getTime();
    if (!Number.isNaN(startMs) && startMs > nowMs) {
      return false;
    }
  }
  if (row.expires_at) {
    const expMs = new Date(row.expires_at).getTime();
    if (!Number.isNaN(expMs) && expMs <= nowMs) {
      return false;
    }
  }
  return true;
}

/**
 * Evaluates whether an authenticated user has access for a given permission within
 * an optional target facility / department scope.
 * Unassigned (`scope_type = 'unassigned'`) and `org_wide` assignments are treated as
 * explicit unrestricted scopes while facility identity is unresolved, so existing
 * workflows never unexpectedly break.
 */
function evaluateUserScope(user, permissionCode, targetScope = {}) {
  if (!user) {
    return { allowed: false, reason: 'Authentication required.', scope_mode: 'none' };
  }
  const perms = new Set(user.permissions || []);
  if (permissionCode && !perms.has(permissionCode)) {
    return { allowed: false, reason: 'Missing required permission.', scope_mode: 'none' };
  }

  const roles = (user.roles || []).map((r) => String(r).toLowerCase());
  if (roles.includes('admin')) {
    return { allowed: true, reason: 'Admin full access.', scope_mode: 'admin_unrestricted' };
  }

  const targetFacilityId =
    targetScope.facilityId !== undefined && targetScope.facilityId !== null
      ? Number(targetScope.facilityId)
      : null;
  const targetDepartmentId =
    targetScope.departmentId !== undefined && targetScope.departmentId !== null
      ? Number(targetScope.departmentId)
      : null;

  const assignments = Array.isArray(user.role_assignments) ? user.role_assignments : [];
  if (assignments.length === 0 || (targetFacilityId === null && targetDepartmentId === null)) {
    return { allowed: true, reason: 'Unresolved or unrestricted scope.', scope_mode: 'unassigned_safe' };
  }

  const matchingAssignments = assignments.filter((a) => {
    if (!isAssignmentEffectiveRow(a)) return false;
    if (permissionCode && Array.isArray(a.permissions) && !a.permissions.includes(permissionCode)) {
      return false;
    }
    const sType = a.scope_type || 'unassigned';
    if (sType === 'org_wide' || sType === 'unassigned') {
      return true;
    }
    if (sType === 'facility') {
      return (
        a.facility_id === null ||
        targetFacilityId === null ||
        Number(a.facility_id) === targetFacilityId
      );
    }
    if (sType === 'department') {
      const facMatch =
        a.facility_id === null ||
        targetFacilityId === null ||
        Number(a.facility_id) === targetFacilityId;
      const deptMatch =
        a.department_id === null ||
        targetDepartmentId === null ||
        Number(a.department_id) === targetDepartmentId;
      return facMatch && deptMatch;
    }
    return false;
  });

  if (matchingAssignments.length > 0) {
    return {
      allowed: true,
      reason: 'Matched active scoped assignment.',
      scope_mode: matchingAssignments[0].scope_type || 'unassigned',
    };
  }

  return {
    allowed: false,
    reason: 'Access restricted outside assigned facility or department scope.',
    scope_mode: 'scope_mismatch',
  };
}

/**
 * Loads an active user along with live roles and permissions directly from MySQL.
 * Never selects or returns password_hash.
 */
async function loadAuthenticatedUser(userId, { minTokenVersion = null } = {}) {
  const [userRows] = await pool.execute(
    `SELECT u.id, u.full_name, u.email, u.department_id, d.name AS department_name,
            u.license_no, u.is_active, u.token_version, u.created_at
     FROM users u
     LEFT JOIN departments d ON d.id = u.department_id
     WHERE u.id = ?
     LIMIT 1`,
    [userId]
  );

  if (userRows.length === 0) {
    return null;
  }

  const user = userRows[0];
  const dbTokenVersion = Number.isInteger(Number(user.token_version)) ? Number(user.token_version) : 1;
  if (minTokenVersion !== null && minTokenVersion < dbTokenVersion) {
    throw new AppError(401, 'Authentication token has been revoked.', 'TOKEN_REVOKED');
  }

  if (Number(user.is_active) !== 1) {
    return null;
  }

  const [roleRows] = await pool.execute(
    `SELECT ur.id AS assignment_id,
            r.id,
            r.name,
            ur.facility_id,
            f.name AS facility_name,
            ur.department_id,
            ad.name AS assignment_department_name,
            ur.scope_type,
            ur.is_active,
            ur.starts_at,
            ur.expires_at
     FROM user_roles ur
     INNER JOIN roles r ON r.id = ur.role_id
     LEFT JOIN facilities f ON f.id = ur.facility_id
     LEFT JOIN departments ad ON ad.id = ur.department_id
     WHERE ur.user_id = ?
       AND ur.is_active = 1
       AND (ur.starts_at IS NULL OR ur.starts_at <= NOW())
       AND (ur.expires_at IS NULL OR ur.expires_at > NOW())
     ORDER BY r.id ASC, ur.id ASC`,
    [user.id]
  );

  const [permRows] = await pool.execute(
    `SELECT DISTINCT rp.role_id, p.permission_code
     FROM user_roles ur
     INNER JOIN role_permissions rp ON rp.role_id = ur.role_id
     INNER JOIN permissions p ON p.id = rp.permission_id
     WHERE ur.user_id = ?
       AND ur.is_active = 1
       AND (ur.starts_at IS NULL OR ur.starts_at <= NOW())
       AND (ur.expires_at IS NULL OR ur.expires_at > NOW())
     ORDER BY p.permission_code ASC`,
    [user.id]
  );

  const permsByRoleId = new Map();
  const distinctPermCodes = new Set();
  for (const row of permRows) {
    distinctPermCodes.add(row.permission_code);
    if (row.role_id !== undefined && row.role_id !== null) {
      const rid = Number(row.role_id);
      if (!permsByRoleId.has(rid)) permsByRoleId.set(rid, []);
      permsByRoleId.get(rid).push(row.permission_code);
    }
  }

  const distinctRoles = [];
  const seenRoleIds = new Set();
  for (const r of roleRows) {
    if (!seenRoleIds.has(r.id)) {
      seenRoleIds.add(r.id);
      distinctRoles.push({ id: r.id, name: r.name });
    }
  }

  const roleAssignments = roleRows.map((r) => ({
    assignment_id: r.assignment_id ?? null,
    role_id: r.id,
    role_name: r.name,
    scope_type: r.scope_type || 'unassigned',
    facility_id: r.facility_id ?? null,
    facility_name: r.facility_name || null,
    department_id: r.department_id ?? null,
    department_name: r.assignment_department_name || null,
    is_active: true,
    starts_at: r.starts_at || null,
    expires_at: r.expires_at || null,
    permissions: permsByRoleId.get(Number(r.id)) || [...distinctPermCodes],
  }));

  return {
    id: user.id,
    full_name: user.full_name,
    email: user.email,
    department_id: user.department_id,
    department_name: user.department_name || null,
    license_no: user.license_no || null,
    is_active: Boolean(user.is_active),
    token_version: Number.isInteger(Number(user.token_version)) ? Number(user.token_version) : 1,
    created_at: user.created_at,
    roles: distinctRoles.map((r) => r.name),
    role_details: distinctRoles,
    role_assignments: roleAssignments,
    scope_context: {
      has_unresolved_facility_scope: roleAssignments.every((a) => a.facility_id === null),
      assigned_department_ids: [
        ...new Set(
          roleAssignments.map((a) => a.department_id).filter((id) => id !== null)
        ),
      ],
    },
    permissions: Array.from(distinctPermCodes).sort(),
  };
}

/**
 * Signs a minimal JWT containing the subject (user ID), unique jti, and current in-memory generation.
 * Roles and permissions are never embedded in the JWT.
 */
function signAccessToken(userId, tokenVersion = null) {
  const jti = crypto.randomUUID();
  const memGen = getUserTokenGeneration(userId);
  const dbVer = tokenVersion !== null && Number.isInteger(Number(tokenVersion)) ? Number(tokenVersion) : 0;
  const tv = Math.max(memGen, dbVer);
  return jwt.sign({ sub: userId, jti, tv }, env.jwt.secret, {
    algorithm: env.jwt.algorithm,
    expiresIn: env.jwt.expiresIn,
  });
}

/**
 * Verifies a JWT strictly allowing HS256 only, plus in-memory revocation checks.
 */
function verifyAccessToken(token) {
  try {
    const payload = jwt.verify(token, env.jwt.secret, {
      algorithms: [env.jwt.algorithm],
    });
    const subjectId = Number(payload && payload.sub);
    if (!Number.isInteger(subjectId) || subjectId <= 0) {
      throw new AppError(401, 'Invalid authentication token.', 'INVALID_TOKEN');
    }

    if (!payload || typeof payload.jti !== 'string' || payload.jti.trim().length === 0) {
      throw new AppError(401, 'Invalid authentication token.', 'INVALID_TOKEN');
    }

    const jti = payload.jti.trim();
    if (revokedJtis.has(jti)) {
      const expMs = revokedJtis.get(jti);
      if (expMs > Date.now()) {
        throw new AppError(401, 'Authentication token has been revoked.', 'TOKEN_REVOKED');
      }
      revokedJtis.delete(jti);
    }

    if (
      typeof payload.tv !== 'number' ||
      !Number.isInteger(payload.tv) ||
      payload.tv < 0
    ) {
      throw new AppError(401, 'Invalid authentication token.', 'INVALID_TOKEN');
    }

    if (payload.tv < getUserTokenGeneration(subjectId)) {
      throw new AppError(401, 'Authentication token has been revoked.', 'TOKEN_REVOKED');
    }

    return { userId: subjectId, payload };
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    if (err && err.name === 'TokenExpiredError') {
      throw new AppError(401, 'Authentication token has expired.', 'TOKEN_EXPIRED');
    }
    throw new AppError(401, 'Invalid authentication token.', 'INVALID_TOKEN');
  }
}

async function loginWithEmailPassword({ email, password, requestMeta = {} }) {
  const [rows] = await pool.execute(
    `SELECT id, email, password_hash, is_active
     FROM users
     WHERE LOWER(email) = ?
     LIMIT 1`,
    [email]
  );

  const userRow = rows[0] || null;
  const hashToCompare = userRow ? userRow.password_hash : DUMMY_BCRYPT_HASH;
  const passwordMatches = await bcrypt.compare(password, hashToCompare);

  if (!userRow || !passwordMatches || Number(userRow.is_active) !== 1) {
    const reason = !userRow
      ? 'Failed login: unknown email'
      : Number(userRow.is_active) !== 1
        ? 'Failed login: inactive account'
        : 'Failed login: invalid password';

    await logAuditEvent({
      userId: userRow ? userRow.id : null,
      action: 'login',
      tableName: 'users',
      recordId: userRow ? userRow.id : null,
      newValue: {
        outcome: 'failed',
        email,
        ...requestMeta,
      },
      reason,
    });

    throw new AppError(401, GENERIC_LOGIN_ERROR, 'INVALID_CREDENTIALS');
  }

  const authenticatedUser = await loadAuthenticatedUser(userRow.id);
  if (!authenticatedUser) {
    throw new AppError(401, GENERIC_LOGIN_ERROR, 'INVALID_CREDENTIALS');
  }

  const token = signAccessToken(authenticatedUser.id, authenticatedUser.token_version);

  await logAuditEvent({
    userId: authenticatedUser.id,
    action: 'login',
    tableName: 'users',
    recordId: authenticatedUser.id,
    newValue: {
      outcome: 'success',
      email: authenticatedUser.email,
      ...requestMeta,
    },
    reason: 'User logged in',
  });

  return {
    token,
    token_type: 'Bearer',
    expires_in: env.jwt.expiresIn,
    user: authenticatedUser,
  };
}

/**
 * Revokes the current access token in memory and records a logout event in audit_logs.
 * Note: In-memory revocation applies to the active server process only; it does not
 * persist across restarts or synchronize across multiple backend instances.
 */
async function recordLogout({ userId, email, tokenPayload = null, requestMeta = {} }) {
  const revoked = await persistRevokedAccessToken(tokenPayload, userId);
  if (!revoked) {
    throw new AppError(401, 'Unable to revoke authentication token.', 'TOKEN_REVOCATION_FAILED');
  }

  await logAuditEvent({
    userId,
    action: 'login',
    tableName: 'users',
    recordId: userId,
    newValue: {
      outcome: 'logout',
      email,
      jti_revoked: true,
      persistent_revocation: true,
      ...requestMeta,
    },
    reason: 'User logged out and token persistently revoked',
  });
}

module.exports = {
  loadAuthenticatedUser,
  evaluateUserScope,
  isAssignmentEffectiveRow,
  signAccessToken,
  verifyAccessToken,
  isTokenRevokedInDb,
  loginWithEmailPassword,
  recordLogout,
  invalidateUserTokens,
  revokeAccessToken,
  persistRevokedAccessToken,
  resetRevocationStoresForTests,
  getRevocationStatsForTests,
};
