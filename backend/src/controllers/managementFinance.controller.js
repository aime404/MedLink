const { AppError } = require('../middleware/error.middleware');
const managementFinanceService = require('../services/managementFinance.service');
const { resolveReportFacilityScope, getUserRoleNames } = require('../services/reportScope.service');
const { logSensitiveReportEvent, extractRequestMeta } = require('../services/audit.service');

const MANAGEMENT_ALL_CASHIERS_PERMS = ['finance.cashier_reports.view', 'finance.approve', 'billing.manage'];

function hasAnyPerm(user, perms) {
  const userPerms = Array.isArray(user?.permissions) ? user.permissions : [];
  return perms.some((p) => userPerms.includes(p));
}

async function getOverview(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(
      req.user,
      ['finance.reports.view', 'finance.approve', 'billing.manage'],
      req.query.facility_id
    );
    const filters = {
      from: req.query.from || null,
      to: req.query.to || null,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    };
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: getUserRoleNames(req.user),
      action: 'view',
      reportType: 'management_finance_overview',
      facilityScope: scope.effectiveFacilityIds || 'org_wide',
      filters: { from: filters.from, to: filters.to, facility_id: req.query.facility_id || null },
      requestMeta: extractRequestMeta(req),
    });
    const data = await managementFinanceService.getManagementOverview(filters);
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getPatientAr(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(
      req.user,
      ['finance.patient_ar.view', 'finance.approve', 'billing.manage'],
      req.query.facility_id
    );
    const filters = {
      from: req.query.from || null,
      to: req.query.to || null,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      agingBucket: req.query.aging_bucket || null,
      status: req.query.status || null,
      page: req.query.page ? Number(req.query.page) : 1,
      limit: req.query.limit ? Number(req.query.limit) : 50,
    };
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: getUserRoleNames(req.user),
      action: 'view',
      reportType: 'management_patient_ar',
      facilityScope: scope.effectiveFacilityIds || 'org_wide',
      filters: { from: filters.from, to: filters.to, aging_bucket: filters.agingBucket, status: filters.status },
      requestMeta: extractRequestMeta(req),
    });
    const data = await managementFinanceService.getPatientOutstandingBalances(filters);
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getInsuranceReceivables(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(
      req.user,
      ['finance.reports.view', 'finance.patient_ar.view', 'finance.approve', 'billing.manage', 'insurance.view'],
      req.query.facility_id
    );
    const canViewPatientIdentity = hasAnyPerm(req.user, [
      'finance.patient_ar.view',
      'finance.invoices.view',
      'finance.approve',
      'billing.manage',
    ]);
    const filters = {
      from: req.query.from || null,
      to: req.query.to || null,
      insurerId: req.query.insurer_id ? Number(req.query.insurer_id) : null,
      status: req.query.status || null,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      canViewPatientIdentity,
      page: req.query.page ? Number(req.query.page) : 1,
      limit: req.query.limit ? Number(req.query.limit) : 50,
    };
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: getUserRoleNames(req.user),
      action: 'view',
      reportType: 'management_insurance_receivables',
      facilityScope: scope.effectiveFacilityIds || 'org_wide',
      filters: { from: filters.from, to: filters.to, insurer_id: filters.insurerId, status: filters.status, pii_visible: canViewPatientIdentity },
      requestMeta: extractRequestMeta(req),
    });
    const data = await managementFinanceService.getInsuranceReceivables(filters);
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getCashierPerformance(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(
      req.user,
      ['finance.cashier_reports.view', 'finance.approve', 'billing.manage', 'finance.payments.collect', 'finance.shifts.manage'],
      req.query.facility_id
    );
    const canViewAllCashiers = hasAnyPerm(req.user, MANAGEMENT_ALL_CASHIERS_PERMS);
    const requestedCashierId = req.query.cashier_id ? Number(req.query.cashier_id) : null;
    if (!canViewAllCashiers && requestedCashierId && Number(requestedCashierId) !== Number(req.user.id)) {
      throw new AppError(403, 'Cashiers may only view their own transactions and shift performance.', 'FORBIDDEN');
    }
    const effectiveCashierId = canViewAllCashiers ? requestedCashierId : Number(req.user.id);
    const filters = {
      from: req.query.from || null,
      to: req.query.to || null,
      cashierId: effectiveCashierId,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      page: req.query.page ? Number(req.query.page) : 1,
      limit: req.query.limit ? Number(req.query.limit) : 50,
    };
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: getUserRoleNames(req.user),
      action: 'view',
      reportType: 'management_cashier_performance',
      facilityScope: scope.effectiveFacilityIds || 'org_wide',
      filters: { from: filters.from, to: filters.to, cashier_id: effectiveCashierId },
      requestMeta: extractRequestMeta(req),
    });
    const data = await managementFinanceService.getCashierPerformance(filters);
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  getOverview,
  getPatientAr,
  getInsuranceReceivables,
  getCashierPerformance,
};
