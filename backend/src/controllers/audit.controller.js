const { AppError } = require('../middleware/error.middleware');
const {
  sanitizeString,
  validateEnum,
  parsePositiveInt,
  validateDateRange,
  validatePagination,
} = require('../utils/validation');
const auditQueryService = require('../services/auditQuery.service');

async function listAuditLogs(req, res, next) {
  try {
    let userId = null;
    if (req.query.user_id !== undefined && String(req.query.user_id).trim() !== '') {
      userId = parsePositiveInt(req.query.user_id);
      if (!userId) {
        throw new AppError(400, 'Invalid user_id filter.', 'VALIDATION_ERROR');
      }
    }

    let action = null;
    if (req.query.action !== undefined && String(req.query.action).trim() !== '') {
      action = validateEnum(String(req.query.action).trim(), auditQueryService.AUDIT_ACTIONS);
      if (!action) {
        throw new AppError(
          400,
          `Invalid action filter. Allowed values: ${auditQueryService.AUDIT_ACTIONS.join(', ')}.`,
          'VALIDATION_ERROR'
        );
      }
    }

    let tableName = null;
    if (req.query.table_name !== undefined && String(req.query.table_name).trim() !== '') {
      tableName = sanitizeString(String(req.query.table_name), { maxLength: 60 });
      if (!tableName) {
        throw new AppError(400, 'Invalid table_name filter.', 'VALIDATION_ERROR');
      }
    }

    let recordId = null;
    if (req.query.record_id !== undefined && String(req.query.record_id).trim() !== '') {
      recordId = parsePositiveInt(req.query.record_id);
      if (!recordId) {
        throw new AppError(400, 'Invalid record_id filter.', 'VALIDATION_ERROR');
      }
    }

    const dateRange = validateDateRange(req.query.from, req.query.to);
    if (!dateRange.valid) {
      throw new AppError(400, dateRange.message, 'VALIDATION_ERROR');
    }

    let search = null;
    if (req.query.search !== undefined && String(req.query.search).trim() !== '') {
      search = sanitizeString(String(req.query.search), { maxLength: 100 });
      if (search === null) {
        throw new AppError(400, 'Invalid search query.', 'VALIDATION_ERROR');
      }
    }

    const { page, limit, offset } = validatePagination(req.query, {
      defaultLimit: 20,
      maxLimit: 100,
    });

    const result = await auditQueryService.listAuditLogs({
      userId,
      action,
      tableName,
      recordId,
      from: dateRange.from,
      to: dateRange.to,
      search,
      page,
      limit,
      offset,
    });

    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (err) {
    return next(err);
  }
}

async function getAuditLogById(req, res, next) {
  try {
    const auditId = parsePositiveInt(req.params.id);
    if (!auditId) {
      throw new AppError(400, 'Invalid audit log ID.', 'VALIDATION_ERROR');
    }

    const auditLog = await auditQueryService.getAuditLogById(auditId);

    return res.status(200).json({
      success: true,
      data: { audit_log: auditLog },
    });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  listAuditLogs,
  getAuditLogById,
};
