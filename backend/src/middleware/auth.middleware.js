const { AppError } = require('../middleware/error.middleware');
const { verifyAccessToken, loadAuthenticatedUser } = require('../services/auth.service');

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
    const user = await loadAuthenticatedUser(userId);

    if (!user) {
      throw new AppError(
        401,
        'Account is inactive or no longer exists.',
        'ACCOUNT_INACTIVE'
      );
    }

    req.user = user;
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
  return (req, res, next) => {
    if (!req.user) {
      return next(new AppError(401, 'Authentication required.', 'AUTH_REQUIRED'));
    }

    const userPermissions = new Set(req.user.permissions || []);
    const missing = requiredPermissions.filter((perm) => !userPermissions.has(perm));

    if (missing.length > 0) {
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
  return (req, res, next) => {
    if (!req.user) {
      return next(new AppError(401, 'Authentication required.', 'AUTH_REQUIRED'));
    }

    const userPermissions = new Set(req.user.permissions || []);
    const hasAny = allowedPermissions.some((perm) => userPermissions.has(perm));

    if (!hasAny) {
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

module.exports = {
  authenticateUser,
  requirePermission,
  requireAnyPermission,
  requireAdmin,
};
