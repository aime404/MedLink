const { AppError } = require('../middleware/error.middleware');
const {
  verifyAccessToken,
  loadAuthenticatedUser,
  isTokenRevokedInDb,
  validateAndTouchSession,
  evaluateUserScope,
} = require('../services/auth.service');
const { logAuditEvent, extractRequestMeta } = require('../services/audit.service');

async function auditForbiddenAccess(req, requiredPermissions) {
  if (!req?.user?.id) {
    return;
  }
  try {
    await logAuditEvent({
      userId: req.user.id,
      action: 'update',
      tableName: 'rbac_access_denied',
      recordId: req.user.id,
      newValue: {
        method: req.method,
        path: String(req.originalUrl || req.path || '').slice(0, 200),
        required_permissions: requiredPermissions,
        roles: (req.user.roles || []).map((r) => r.name || r),
        ...extractRequestMeta(req),
      },
      reason: `Unauthorized access blocked (missing ${requiredPermissions.join(', ')})`,
    });
  } catch {
    // Non-blocking audit telemetry for denied access
  }
}

/**
 * Authenticates the request using Bearer JWT (HS256 only) and resolves
 * the user's live account status, roles, and permissions from MySQL.
 */
async function authenticateUser(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
      throw new AppError(401, 'Authentication required.', 'AUTH_REQUIRED');
    }

    const token = authHeader.slice(7).trim();
    if (!token) {
      throw new AppError(401, 'Authentication required.', 'AUTH_REQUIRED');
    }

    const { userId, payload } = verifyAccessToken(token);
    if (await isTokenRevokedInDb(payload.jti)) {
      throw new AppError(401, 'Authentication token has been revoked.', 'TOKEN_REVOKED');
    }

    const user = await loadAuthenticatedUser(userId, { minTokenVersion: payload.tv });

    if (!user) {
      throw new AppError(
        401,
        'Account is inactive or no longer exists.',
        'ACCOUNT_INACTIVE'
      );
    }

    const fullRoutePath = `${req.baseUrl || ''}${req.path || ''}`;
    const isBackgroundPoll =
      fullRoutePath === '/api/auth/me' ||
      req.headers['x-medlink-background-poll'] === 'true' ||
      req.query?.poll === '1';
    const sessionMeta = await validateAndTouchSession(payload.jti, userId, {
      isBackgroundPoll,
      requestMeta: extractRequestMeta(req),
    });

    req.user = { ...user, idle_timeout_minutes: sessionMeta.idle_timeout_minutes };
    req.tokenPayload = payload;
    return next();
  } catch (err) {
    return next(err);
  }
}

/**
 * Requires ALL specified permission codes to be present in req.user.permissions.
 */
function requirePermission(...requiredPermissions) {
  return async (req, res, next) => {
    if (!req.user) {
      return next(new AppError(401, 'Authentication required.', 'AUTH_REQUIRED'));
    }

    const userPermissions = new Set(req.user.permissions || []);
    const missing = requiredPermissions.filter((perm) => !userPermissions.has(perm));

    if (missing.length > 0) {
      await auditForbiddenAccess(req, missing);
      return next(
        new AppError(
          403,
          'You do not have permission to perform this action.',
          'FORBIDDEN'
        )
      );
    }

    return next();
  };
}

/**
 * Requires AT LEAST ONE of the specified permission codes to be present.
 */
function requireAnyPermission(...allowedPermissions) {
  return async (req, res, next) => {
    if (!req.user) {
      return next(new AppError(401, 'Authentication required.', 'AUTH_REQUIRED'));
    }

    const userPermissions = new Set(req.user.permissions || []);
    const hasAny = allowedPermissions.some((perm) => userPermissions.has(perm));

    if (!hasAny) {
      await auditForbiddenAccess(req, allowedPermissions);
      return next(
        new AppError(
          403,
          'You do not have permission to perform this action.',
          'FORBIDDEN'
        )
      );
    }

    return next();
  };
}

/**
 * Requires the authenticated user to hold the 'admin' role (resolved from DB).
 */
function requireAdmin(req, res, next) {
  if (!req.user) {
    return next(new AppError(401, 'Authentication required.', 'AUTH_REQUIRED'));
  }

  const roles = (req.user.roles || []).map((role) => role.toLowerCase());
  if (!roles.includes('admin')) {
    return next(
      new AppError(403, 'Administrator privileges are required.', 'ADMIN_REQUIRED')
    );
  }

  return next();
}

/**
 * Evaluates permission + optional facility/department scope using resolveTargetScope(req).
 */
function requireScopedPermission(permissionCode, resolveTargetScope = null) {
  return (req, res, next) => {
    if (!req.user) {
      return next(new AppError(401, 'Authentication required.', 'AUTH_REQUIRED'));
    }

    const userPermissions = new Set(req.user.permissions || []);
    if (!userPermissions.has(permissionCode)) {
      return next(
        new AppError(403, 'You do not have permission to perform this action.', 'FORBIDDEN')
      );
    }

    const targetScope =
      typeof resolveTargetScope === 'function' ? resolveTargetScope(req) || {} : {};
    const scopeCheck = evaluateUserScope(req.user, permissionCode, targetScope);
    if (!scopeCheck.allowed) {
      return next(new AppError(403, scopeCheck.reason, 'SCOPE_FORBIDDEN'));
    }

    req.scopeDecision = scopeCheck;
    return next();
  };
}

module.exports = {
  authenticateUser,
  requirePermission,
  requireAnyPermission,
  requireAdmin,
  requireScopedPermission,
};
