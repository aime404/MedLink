const { AppError } = require('../middleware/error.middleware');
const managementFinanceService = require('../services/managementFinance.service');

const MANAGEMENT_ALL_CASHIERS_PERMS = ['reports.view', 'finance.approve', 'billing.manage'];

function hasAnyPerm(user, perms) {
  const userPerms = Array.isArray(user?.permissions) ? user.permissions : [];
  return perms.some((p) => userPerms.includes(p));
}

async function getOverview(req, res, next) {
  try {
    const data = await managementFinanceService.getManagementOverview({
      from: req.query.from || null,
      to: req.query.to || null,
      facilityId: req.query.facility_id ? Number(req.query.facility_id) : null,
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getPatientAr(req, res, next) {
  try {
    const data = await managementFinanceService.getPatientOutstandingBalances({
      from: req.query.from || null,
      to: req.query.to || null,
      facilityId: req.query.facility_id ? Number(req.query.facility_id) : null,
      agingBucket: req.query.aging_bucket || null,
      status: req.query.status || null,
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getInsuranceReceivables(req, res, next) {
  try {
    const canViewPatientIdentity = hasAnyPerm(req.user, ['patients.view', 'finance.invoices.view', 'reports.view', 'finance.approve']);
    const data = await managementFinanceService.getInsuranceReceivables({
      from: req.query.from || null,
      to: req.query.to || null,
      insurerId: req.query.insurer_id ? Number(req.query.insurer_id) : null,
      status: req.query.status || null,
      facilityId: req.query.facility_id ? Number(req.query.facility_id) : null,
      canViewPatientIdentity,
    });
    return res.json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getCashierPerformance(req, res, next) {
  try {
    const canViewAllCashiers = hasAnyPerm(req.user, MANAGEMENT_ALL_CASHIERS_PERMS);
    const requestedCashierId = req.query.cashier_id ? Number(req.query.cashier_id) : null;
    if (!canViewAllCashiers && requestedCashierId && Number(requestedCashierId) !== Number(req.user.id)) {
      throw new AppError(403, 'Cashiers may only view their own transactions and shift performance.', 'FORBIDDEN');
    }
    const effectiveCashierId = canViewAllCashiers ? requestedCashierId : Number(req.user.id);
    const data = await managementFinanceService.getCashierPerformance({
      from: req.query.from || null,
      to: req.query.to || null,
      cashierId: effectiveCashierId,
      facilityId: req.query.facility_id ? Number(req.query.facility_id) : null,
    });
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
