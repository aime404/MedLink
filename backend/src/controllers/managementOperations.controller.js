const { AppError } = require('../middleware/error.middleware');
const managementOpsService = require('../services/managementOperations.service');
const { resolveReportFacilityScope, getUserRoleNames } = require('../services/reportScope.service');
const { logSensitiveReportEvent, extractRequestMeta } = require('../services/audit.service');

const HOSPITAL_WIDE_ROLES = new Set([
  'admin',
  'managing_director',
  'board_member',
  'clinical_director',
  'hmis_officer',
  'auditor',
]);

function getUserRoles(user) {
  const roles = [];
  if (user?.role) roles.push(String(user.role).toLowerCase());
  if (Array.isArray(user?.roles)) {
    for (const r of user.roles) {
      const name = typeof r === 'string' ? r : r?.name;
      if (name) roles.push(String(name).toLowerCase());
    }
  }
  return Array.from(new Set(roles));
}

function hasAnyPerm(user, perms) {
  const userPerms = Array.isArray(user?.permissions) ? user.permissions : [];
  return perms.some((p) => userPerms.includes(p));
}

async function resolveScopeAndAuthorize(req, endpointKind) {
  const roles = getUserRoles(req.user);
  const isHospitalWide = roles.some((r) => HOSPITAL_WIDE_ROLES.has(r)) || hasAnyPerm(req.user, ['hmis.view', 'facility.manage']);
  const isHrManager = roles.includes('hr_manager');
  const isDeptHead = roles.includes('department_head');

  if (!isHospitalWide) {
    if (isHrManager) {
      if (endpointKind !== 'overview' && endpointKind !== 'staff-workload') {
        throw new AppError(403, 'HR Manager access is limited to operational overview and staff workload.', 'FORBIDDEN');
      }
    } else if (isDeptHead) {
      if (endpointKind === 'export' && !hasAnyPerm(req.user, ['hmis.export'])) {
        throw new AppError(403, 'Department Heads require hmis.export permission to export hospital reports.', 'FORBIDDEN');
      }
    } else {
      throw new AppError(403, 'Management operational reporting requires authorized executive, HMIS, HR, or department head access.', 'FORBIDDEN');
    }
  }

  if (endpointKind === 'export') {
    const canExport = isHospitalWide || hasAnyPerm(req.user, ['hmis.export']);
    if (!canExport) {
      throw new AppError(403, 'Exporting management operational reports requires authorized executive or HMIS export access.', 'FORBIDDEN');
    }
  }

  const scope = resolveReportFacilityScope(req.user, ['reports.view', 'hmis.view', 'hmis.export'], req.query.facility_id);

  let allowedDepartmentIds = null;
  if (!isHospitalWide && isDeptHead) {
    allowedDepartmentIds = await managementOpsService.getUserAssignedDepartments(req.user.id);
  }

  return {
    from: req.query.from || null,
    to: req.query.to || null,
    granularity: req.query.granularity || 'daily',
    facilityId: scope.effectiveFacilityId,
    facilityIds: scope.effectiveFacilityIds,
    departmentId: req.query.department_id || null,
    allowedDepartmentIds,
  };
}

async function getOverview(req, res, next) {
  try {
    const filters = await resolveScopeAndAuthorize(req, 'overview');
    const data = await managementOpsService.getManagementOverview(filters);
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getDepartments(req, res, next) {
  try {
    const filters = await resolveScopeAndAuthorize(req, 'departments');
    const data = await managementOpsService.getDepartmentPerformance(filters);
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getStaffWorkload(req, res, next) {
  try {
    const filters = await resolveScopeAndAuthorize(req, 'staff-workload');
    const data = await managementOpsService.getStaffWorkload(filters);
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getResources(req, res, next) {
  try {
    const filters = await resolveScopeAndAuthorize(req, 'resources');
    const data = await managementOpsService.getResourceUtilization(filters);
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function exportReport(req, res, next) {
  try {
    const filters = await resolveScopeAndAuthorize(req, 'export');
    const format = String(req.query.format || 'csv').trim().toLowerCase();
    if (format !== 'csv' && format !== 'json') {
      throw new AppError(400, 'format must be csv or json.', 'VALIDATION_ERROR');
    }
    const result = await managementOpsService.exportOperationalSummary(filters);
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: getUserRoleNames(req.user),
      action: 'export',
      reportType: 'management_operations_export',
      tableName: 'operational_reports',
      facilityScope: filters.facilityIds || 'org_wide',
      departmentScope: filters.allowedDepartmentIds || filters.departmentId || 'all',
      filters: { from: filters.from, to: filters.to, facility_id: req.query.facility_id || null, department_id: filters.departmentId },
      format,
      requestMeta: extractRequestMeta(req),
    });
    if (format === 'json') {
      return res.json({ success: true, data: result });
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="medlink-operations-report.csv"');
    return res.status(200).send(result.csv);
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  getOverview,
  getDepartments,
  getStaffWorkload,
  getResources,
  exportReport,
};
