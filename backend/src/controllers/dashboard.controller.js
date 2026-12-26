const { AppError } = require('../middleware/error.middleware');
const {
  parsePositiveInt,
  validateEnum,
  validateDateRange,
} = require('../utils/validation');
const dashboardService = require('../services/dashboard.service');
const { resolveReportFacilityScope, resolveAppointmentScope, getUserRoleNames } = require('../services/reportScope.service');
const { logSensitiveReportEvent, extractRequestMeta } = require('../services/audit.service');

async function getOverview(req, res, next) {
  try {
    const dateRange = validateDateRange(req.query.from, req.query.to);
    if (!dateRange.valid) {
      throw new AppError(400, dateRange.message, 'VALIDATION_ERROR');
    }

    let departmentId = null;
    if (req.query.department_id !== undefined && String(req.query.department_id).trim() !== '') {
      departmentId = parsePositiveInt(req.query.department_id);
      if (!departmentId) {
        throw new AppError(400, 'Invalid department_id filter.', 'VALIDATION_ERROR');
      }
    }

    const data = await dashboardService.getDashboardOverview({
      from: dateRange.from,
      to: dateRange.to,
      departmentId,
    });

    return res.status(200).json({
      success: true,
      data,
    });
  } catch (err) {
    return next(err);
  }
}

async function getAppointments(req, res, next) {
  try {
    const dateRange = validateDateRange(req.query.from, req.query.to);
    if (!dateRange.valid) {
      throw new AppError(400, dateRange.message, 'VALIDATION_ERROR');
    }

    let departmentId = null;
    if (req.query.department_id !== undefined && String(req.query.department_id).trim() !== '') {
      departmentId = parsePositiveInt(req.query.department_id);
      if (!departmentId) {
        throw new AppError(400, 'Invalid department_id filter.', 'VALIDATION_ERROR');
      }
    }

    let doctorId = null;
    if (req.query.doctor_id !== undefined && String(req.query.doctor_id).trim() !== '') {
      doctorId = parsePositiveInt(req.query.doctor_id);
      if (!doctorId) {
        throw new AppError(400, 'Invalid doctor_id filter.', 'VALIDATION_ERROR');
      }
    }

    let status = null;
    if (req.query.status !== undefined && String(req.query.status).trim() !== '') {
      status = validateEnum(String(req.query.status).trim(), dashboardService.APPOINTMENT_STATUSES);
      if (!status) {
        throw new AppError(
          400,
          `Invalid appointment status. Allowed values: ${dashboardService.APPOINTMENT_STATUSES.join(', ')}.`,
          'VALIDATION_ERROR'
        );
      }
    }

    const scope = resolveAppointmentScope(
      req.user,
      ['dashboard.view', 'reports.view', 'appointments.view', 'hmis.view'],
      req.query.facility_id,
      departmentId
    );

    const data = await dashboardService.getAppointmentsAnalytics({
      from: dateRange.from,
      to: dateRange.to,
      departmentId,
      doctorId,
      status,
      facilityIds: scope.effectiveFacilityIds,
      allowedDepartmentIds: scope.allowedDepartmentIds,
    });

    return res.status(200).json({
      success: true,
      data,
    });
  } catch (err) {
    return next(err);
  }
}

async function getRevenue(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(
      req.user,
      ['finance.reports.view', 'finance.approve', 'billing.manage'],
      req.query.facility_id
    );
    const dateRange = validateDateRange(req.query.from, req.query.to);
    if (!dateRange.valid) {
      throw new AppError(400, dateRange.message, 'VALIDATION_ERROR');
    }

    let method = null;
    if (req.query.method !== undefined && String(req.query.method).trim() !== '') {
      method = validateEnum(String(req.query.method).trim(), dashboardService.PAYMENT_METHODS);
      if (!method) {
        throw new AppError(
          400,
          `Invalid payment method. Allowed values: ${dashboardService.PAYMENT_METHODS.join(', ')}.`,
          'VALIDATION_ERROR'
        );
      }
    }

    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: getUserRoleNames(req.user),
      action: 'view',
      reportType: 'dashboard_revenue_analytics',
      facilityScope: scope.effectiveFacilityIds || 'org_wide',
      filters: {
        from: dateRange.from,
        to: dateRange.to,
        method,
        facility_id: req.query.facility_id || null,
      },
      requestMeta: extractRequestMeta(req),
    });

    const data = await dashboardService.getRevenueAnalytics({
      from: dateRange.from,
      to: dateRange.to,
      method,
      facilityIds: scope.effectiveFacilityIds,
    });

    return res.status(200).json({
      success: true,
      data,
    });
  } catch (err) {
    return next(err);
  }
}

async function getBedOccupancy(req, res, next) {
  try {
    let departmentId = null;
    if (req.query.department_id !== undefined && String(req.query.department_id).trim() !== '') {
      departmentId = parsePositiveInt(req.query.department_id);
      if (!departmentId) {
        throw new AppError(400, 'Invalid department_id filter.', 'VALIDATION_ERROR');
      }
    }

    let wardId = null;
    if (req.query.ward_id !== undefined && String(req.query.ward_id).trim() !== '') {
      wardId = parsePositiveInt(req.query.ward_id);
      if (!wardId) {
        throw new AppError(400, 'Invalid ward_id filter.', 'VALIDATION_ERROR');
      }
    }

    const data = await dashboardService.getBedOccupancyAnalytics({
      departmentId,
      wardId,
    });

    return res.status(200).json({
      success: true,
      data,
    });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  getOverview,
  getAppointments,
  getRevenue,
  getBedOccupancy,
};
