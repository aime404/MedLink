const stage5c = require('../services/stage5cDashboards.service');
const { AppError } = require('../middleware/error.middleware');
const { logSensitiveReportEvent } = require('../services/audit.service');
const { resolveReportFacilityScope } = require('../services/reportScope.service');

const EXPORT_REQUIRED_PERMS = {
  hr_dashboard: ['hr.staff.view', 'hr.staff.manage', 'hr.approve'],
  payroll_dashboard: ['payroll.view'],
  procurement_dashboard: ['procurement.view', 'procurement.create', 'procurement.approve', 'procurement.receive'],
  supplier_ap_dashboard: ['finance.view', 'finance.expenses.manage', 'finance.approve', 'reports.view', 'procurement.view'],
  inventory_purchasing_dashboard: ['inventory.view', 'procurement.view', 'finance.view'],
};

function extractRequestMeta(req) {
  return { ipAddress: req.ip, userAgent: req.headers['user-agent'] || null };
}

function parsePositiveInt(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function extractFilters(req) {
  return {
    departmentId: parsePositiveInt(req.query.department_id),
    periodId: parsePositiveInt(req.query.period_id),
    supplierId: parsePositiveInt(req.query.supplier_id || req.query.vendor_id),
    employeeStatus: req.query.employee_status || null,
    procurementStatus: req.query.procurement_status || null,
    from: req.query.from || null,
    to: req.query.to || null,
    page: parsePositiveInt(req.query.page) || 1,
    limit: parsePositiveInt(req.query.limit) || 25,
    search: req.query.search || null,
  };
}

async function getHrDashboard(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, EXPORT_REQUIRED_PERMS.hr_dashboard, req.query.facility_id);
    const filters = extractFilters(req);
    const data = await stage5c.getHrDashboard({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      ...filters,
    });
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: req.user.roles || [req.user.role],
      action: 'view',
      reportType: 'hr_dashboard',
      tableName: 'hr_employees',
      facilityScope: scope.effectiveFacilityIds,
      departmentScope: filters.departmentId,
      filters,
      format: 'json',
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function getPayrollDashboard(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, EXPORT_REQUIRED_PERMS.payroll_dashboard, req.query.facility_id);
    const filters = extractFilters(req);
    const data = await stage5c.getPayrollDashboard({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      ...filters,
    });
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: req.user.roles || [req.user.role],
      action: 'view',
      reportType: 'payroll_dashboard',
      tableName: 'payroll_runs',
      facilityScope: scope.effectiveFacilityIds,
      departmentScope: filters.departmentId,
      filters,
      format: 'json',
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function getProcurementDashboard(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, EXPORT_REQUIRED_PERMS.procurement_dashboard, req.query.facility_id);
    const filters = extractFilters(req);
    const data = await stage5c.getProcurementDashboard({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      ...filters,
    });
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: req.user.roles || [req.user.role],
      action: 'view',
      reportType: 'procurement_dashboard',
      tableName: 'procurement_purchase_orders',
      facilityScope: scope.effectiveFacilityIds,
      departmentScope: filters.departmentId,
      filters,
      format: 'json',
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function getSupplierApDashboard(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, EXPORT_REQUIRED_PERMS.supplier_ap_dashboard, req.query.facility_id);
    const filters = extractFilters(req);
    const data = await stage5c.getSupplierApDashboard({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      ...filters,
    });
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: req.user.roles || [req.user.role],
      action: 'view',
      reportType: 'supplier_ap_dashboard',
      tableName: 'ap_bills',
      facilityScope: scope.effectiveFacilityIds,
      filters,
      format: 'json',
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function getInventoryPurchasingDashboard(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, EXPORT_REQUIRED_PERMS.inventory_purchasing_dashboard, req.query.facility_id);
    const filters = extractFilters(req);
    const data = await stage5c.getInventoryPurchasingDashboard({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      ...filters,
    });
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: req.user.roles || [req.user.role],
      action: 'view',
      reportType: 'inventory_purchasing_dashboard',
      tableName: 'inventory_valuation_events',
      facilityScope: scope.effectiveFacilityIds,
      filters,
      format: 'json',
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function exportDashboardReport(req, res, next) {
  try {
    const reportType = String(req.query.report_type || '').trim();
    const format = String(req.query.format || 'csv').trim().toLowerCase();
    const requiredPerms = EXPORT_REQUIRED_PERMS[reportType];
    if (!requiredPerms) {
      throw new AppError(400, 'Invalid report_type.', 'VALIDATION_ERROR');
    }
    const userPerms = new Set(Array.isArray(req.user.permissions) ? req.user.permissions : []);
    if (!requiredPerms.some((p) => userPerms.has(p))) {
      throw new AppError(403, 'You do not have permission to export this report.', 'FORBIDDEN');
    }

    const scope = resolveReportFacilityScope(req.user, requiredPerms, req.query.facility_id);
    const filters = extractFilters(req);
    const artifact = await stage5c.generateStage5cExport({
      reportType,
      format,
      filters,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });

    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: req.user.roles || [req.user.role],
      action: 'export',
      reportType,
      tableName: 'stage5c_reports',
      facilityScope: scope.effectiveFacilityIds,
      departmentScope: filters.departmentId,
      filters,
      format,
      requestMeta: extractRequestMeta(req),
    });

    res.setHeader('Content-Type', artifact.contentType);
    if (artifact.filename) {
      res.setHeader('Content-Disposition', `attachment; filename="${artifact.filename}"`);
    }
    return res.status(200).send(artifact.body);
  } catch (err) { return next(err); }
}

module.exports = {
  getHrDashboard,
  getPayrollDashboard,
  getProcurementDashboard,
  getSupplierApDashboard,
  getInventoryPurchasingDashboard,
  exportDashboardReport,
};
