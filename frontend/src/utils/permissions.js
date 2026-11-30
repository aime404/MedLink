/**
 * Live RBAC permission utilities (UX-level only; backend remains final authority).
 * Never hardcodes administrator privileges as a bypass for specific permissions.
 */

export function hasRole(user, roleName) {
  if (!user || !Array.isArray(user.roles) || !roleName) {
    return false;
  }
  const target = String(roleName).trim().toLowerCase();
  return user.roles.some((r) => String(r).trim().toLowerCase() === target);
}

export function hasPermission(user, permissionCode) {
  if (!user || !Array.isArray(user.permissions) || !permissionCode) {
    return false;
  }
  return user.permissions.includes(permissionCode);
}

export function hasAllPermissions(user, permissionCodes = []) {
  if (!user || !Array.isArray(permissionCodes)) {
    return false;
  }
  if (permissionCodes.length === 0) {
    return true;
  }
  return permissionCodes.every((code) => hasPermission(user, code));
}

export function hasAnyPermission(user, permissionCodes = []) {
  if (!user || !Array.isArray(permissionCodes) || permissionCodes.length === 0) {
    return false;
  }
  return permissionCodes.some((code) => hasPermission(user, code));
}

/**
 * Evaluates a declarative access guard matching exact backend RBAC semantics:
 * - requireAdmin: user must hold 'admin' role
 * - requiredPermissions: user must hold ALL listed permissions (AND)
 * - anyPermissions: user must hold AT LEAST ONE listed permission (OR)
 * - requireAdminOrAnyPermission: user must hold 'admin' role OR at least one listed permission
 */
export function canAccessGuard(user, guard = {}) {
  if (!user) {
    return false;
  }

  if (guard.requireAdmin && !hasRole(user, 'admin')) {
    return false;
  }

  if (Array.isArray(guard.requiredPermissions) && guard.requiredPermissions.length > 0) {
    if (!hasAllPermissions(user, guard.requiredPermissions)) {
      return false;
    }
  }

  if (Array.isArray(guard.anyPermissions) && guard.anyPermissions.length > 0) {
    if (!hasAnyPermission(user, guard.anyPermissions)) {
      return false;
    }
  }

  if (
    Array.isArray(guard.requireAdminOrAnyPermission) &&
    guard.requireAdminOrAnyPermission.length > 0
  ) {
    if (!hasRole(user, 'admin') && !hasAnyPermission(user, guard.requireAdminOrAnyPermission)) {
      return false;
    }
  }

  return true;
}
