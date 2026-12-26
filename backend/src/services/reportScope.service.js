const { AppError } = require('../middleware/error.middleware');

const CONSOLIDATED_REPORT_ROLES = new Set([
  'managing_director',
  'director_of_finance',
  'auditor',
  'board_member',
]);

function getUserRoleNames(user) {
  const names = [];
  if (user?.role) names.push(String(user.role).toLowerCase());
  if (Array.isArray(user?.roles)) {
    for (const r of user.roles) {
      const n = typeof r === 'string' ? r : r?.name;
      if (n) names.push(String(n).toLowerCase());
    }
  }
  return Array.from(new Set(names));
}

function isAssignmentActive(a) {
  if (!a || Number(a.is_active ?? 1) !== 1) return false;
  const now = Date.now();
  if (a.starts_at && new Date(a.starts_at).getTime() > now) return false;
  if (a.expires_at && new Date(a.expires_at).getTime() <= now) return false;
  return true;
}

/**
 * Resolves and enforces server-side facility scope for reporting endpoints.
 * - Consolidated roles with org_wide/unassigned scope can query all facilities or a requested facilityId.
 * - Facility-scoped users (via user_roles.facility_id, scope_type='facility', or primary_facility_id)
 *   are strictly restricted to their assigned facilities even when facility_id is omitted.
 */
function resolveReportFacilityScope(user, requiredPermissions = [], requestedFacilityId = null) {
  if (!user) {
    throw new AppError(401, 'Authentication required.', 'AUTH_REQUIRED');
  }
  const reqFac = requestedFacilityId !== undefined && requestedFacilityId !== null && requestedFacilityId !== ''
    ? Number(requestedFacilityId)
    : null;
  if (reqFac !== null && (!Number.isInteger(reqFac) || reqFac <= 0)) {
    throw new AppError(400, 'Invalid facility_id.', 'VALIDATION_ERROR');
  }

  const assignments = (Array.isArray(user.role_assignments) ? user.role_assignments : []).filter(isAssignmentActive);
  const permSet = new Set(requiredPermissions || []);
  const matching = assignments.filter((a) => {
    if (permSet.size === 0) return true;
    if (!Array.isArray(a.permissions) || a.permissions.length === 0) return true;
    return a.permissions.some((p) => permSet.has(p));
  });

  const hasOrgWideAssignment = matching.some((a) => (a.scope_type || 'unassigned') === 'org_wide');
  const explicitFacilityIds = Array.from(
    new Set(
      matching
        .map((a) => (a.facility_id !== null && a.facility_id !== undefined ? Number(a.facility_id) : null))
        .filter((fid) => Number.isInteger(fid) && fid > 0)
    )
  );
  const hasFacilityScopedAssignment =
    explicitFacilityIds.length > 0 ||
    matching.some((a) => ['facility', 'department'].includes(a.scope_type || ''));

  if (hasOrgWideAssignment) {
    return {
      consolidated: true,
      allowedFacilityIds: null,
      effectiveFacilityIds: reqFac ? [reqFac] : null,
      effectiveFacilityId: reqFac,
    };
  }

  if (hasFacilityScopedAssignment) {
    if (explicitFacilityIds.length === 0) {
      throw new AppError(403, 'Facility-scoped role assignment has no authorized facility configured.', 'FORBIDDEN');
    }
    if (reqFac !== null && !explicitFacilityIds.includes(reqFac)) {
      throw new AppError(403, 'You do not have access to reports for the requested facility.', 'FORBIDDEN');
    }
    return {
      consolidated: false,
      allowedFacilityIds: explicitFacilityIds,
      effectiveFacilityIds: reqFac ? [reqFac] : explicitFacilityIds,
      effectiveFacilityId: reqFac || (explicitFacilityIds.length === 1 ? explicitFacilityIds[0] : null),
    };
  }

  // Fallback for primary_facility_id on non-consolidated roles
  const roleNames = getUserRoleNames(user);
  const isConsolidatedRole = roleNames.some((r) => CONSOLIDATED_REPORT_ROLES.has(r));
  const primaryFacId = user.primary_facility_id ? Number(user.primary_facility_id) : null;
  if (!isConsolidatedRole && primaryFacId) {
    if (reqFac !== null && reqFac !== primaryFacId) {
      throw new AppError(403, 'You do not have access to reports for the requested facility.', 'FORBIDDEN');
    }
    return {
      consolidated: false,
      allowedFacilityIds: [primaryFacId],
      effectiveFacilityIds: [primaryFacId],
      effectiveFacilityId: primaryFacId,
    };
  }

  if (!isConsolidatedRole && reqFac === null && matching.length > 0 && matching.every((a) => (a.scope_type || 'unassigned') === 'unassigned')) {
    // Non-consolidated roles without org_wide assignment retain existing unassigned compatibility only when no facility is bound
    return {
      consolidated: false,
      allowedFacilityIds: null,
      effectiveFacilityIds: null,
      effectiveFacilityId: null,
    };
  }

  if (isConsolidatedRole) {
    return {
      consolidated: true,
      allowedFacilityIds: null,
      effectiveFacilityIds: reqFac ? [reqFac] : null,
      effectiveFacilityId: reqFac,
    };
  }

  return {
    consolidated: false,
    allowedFacilityIds: null,
    effectiveFacilityIds: reqFac ? [reqFac] : null,
    effectiveFacilityId: reqFac,
  };
}

function resolveAppointmentScope(user, requiredPermissions = [], requestedFacilityId = null, requestedDepartmentId = null) {
  const facScope = resolveReportFacilityScope(user, requiredPermissions, requestedFacilityId);
  const reqDept =
    requestedDepartmentId !== undefined && requestedDepartmentId !== null && requestedDepartmentId !== ''
      ? Number(requestedDepartmentId)
      : null;
  if (reqDept !== null && (!Number.isInteger(reqDept) || reqDept <= 0)) {
    throw new AppError(400, 'Invalid department_id.', 'VALIDATION_ERROR');
  }

  const assignments = (Array.isArray(user?.role_assignments) ? user.role_assignments : []).filter(isAssignmentActive);
  const permSet = new Set(requiredPermissions || []);
  const matching = assignments.filter((a) => {
    if (permSet.size === 0) return true;
    if (!Array.isArray(a.permissions) || a.permissions.length === 0) return true;
    return a.permissions.some((p) => permSet.has(p));
  });

  const hasHigherScope = matching.some((a) => ['org_wide', 'facility'].includes(a.scope_type || ''));
  const hasDeptScope = matching.some((a) => (a.scope_type || '') === 'department');
  let allowedDepartmentIds = null;

  if (!hasHigherScope && hasDeptScope) {
    const deptIds = Array.from(
      new Set(
        matching
          .map((a) => (a.department_id !== null && a.department_id !== undefined ? Number(a.department_id) : null))
          .filter((d) => Number.isInteger(d) && d > 0)
      )
    );
    if (deptIds.length === 0) {
      throw new AppError(403, 'Department-scoped role assignment has no authorized department configured.', 'FORBIDDEN');
    }
    if (reqDept !== null && !deptIds.includes(reqDept)) {
      throw new AppError(403, 'Access denied to department outside your authorized scope.', 'FORBIDDEN');
    }
    allowedDepartmentIds = deptIds;
  }

  return {
    ...facScope,
    allowedDepartmentIds,
  };
}

module.exports = {
  getUserRoleNames,
  resolveReportFacilityScope,
  resolveAppointmentScope,
};
