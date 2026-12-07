const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { pool } = require('../config/db');
const env = require('../config/env');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');

/**
 * In-memory token revocation stores (no-database-change temporary mitigation for Milestone 5B).
 * LIMITATION: These stores exist only in the current Node.js process memory. They do NOT
 * survive server restarts and do NOT synchronize across multiple backend instances.
 * Persistent cross-restart/multi-instance revocation requires a database column (e.g. users.token_version)
 * or a shared store (e.g. Redis) in a later database-approved milestone.
 */
const revokedJtis = new Map(); // jti -> expMs
const userTokenGenerations = new Map(); // userId -> generation counter (incremented on password reset / deactivation)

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

function invalidateUserTokens(userId) {
  const numericId = Number(userId);
  if (Number.isInteger(numericId) && numericId > 0) {
    userTokenGenerations.set(numericId, getUserTokenGeneration(numericId) + 1);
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

/**
 * Loads an active user along with live roles and permissions directly from MySQL.
 * Never selects or returns password_hash.
 */
async function loadAuthenticatedUser(userId) {
  const [userRows] = await pool.execute(
    `SELECT u.id, u.full_name, u.email, u.department_id, d.name AS department_name,
            u.license_no, u.is_active, u.created_at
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
  if (Number(user.is_active) !== 1) {
    return null;
  }

  const [roleRows] = await pool.execute(
    `SELECT r.id, r.name
     FROM user_roles ur
     INNER JOIN roles r ON r.id = ur.role_id
     WHERE ur.user_id = ?
     ORDER BY r.id ASC`,
    [user.id]
  );

  const [permRows] = await pool.execute(
    `SELECT DISTINCT p.permission_code
     FROM user_roles ur
     INNER JOIN role_permissions rp ON rp.role_id = ur.role_id
     INNER JOIN permissions p ON p.id = rp.permission_id
     WHERE ur.user_id = ?
     ORDER BY p.permission_code ASC`,
    [user.id]
  );

  return {
    id: user.id,
    full_name: user.full_name,
    email: user.email,
    department_id: user.department_id,
    department_name: user.department_name || null,
    license_no: user.license_no || null,
    is_active: Boolean(user.is_active),
    created_at: user.created_at,
    roles: roleRows.map((r) => r.name),
    role_details: roleRows.map((r) => ({ id: r.id, name: r.name })),
    permissions: permRows.map((p) => p.permission_code),
  };
}

/**
 * Signs a minimal JWT containing the subject (user ID), unique jti, and current in-memory generation.
 * Roles and permissions are never embedded in the JWT.
 */
function signAccessToken(userId) {
  const jti = crypto.randomUUID();
  const tv = getUserTokenGeneration(userId);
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

  const token = signAccessToken(authenticatedUser.id);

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
  const revoked = revokeAccessToken(tokenPayload);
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
      ...requestMeta,
    },
    reason: 'User logged out and token revoked (in-memory single-instance store)',
  });
}

module.exports = {
  loadAuthenticatedUser,
  signAccessToken,
  verifyAccessToken,
  loginWithEmailPassword,
  recordLogout,
  invalidateUserTokens,
  revokeAccessToken,
  resetRevocationStoresForTests,
  getRevocationStatsForTests,
};
