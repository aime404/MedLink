const { AppError } = require('../middleware/error.middleware');
const {
  sanitizeString,
  validateEnum,
  parsePositiveInt,
  parseBoolean,
} = require('../utils/validation');
const { extractRequestMeta } = require('../services/audit.service');
const departmentsService = require('../services/departments.service');

async function listDepartments(req, res, next) {
  try {
    let search = null;
    if (req.query.search !== undefined && String(req.query.search).trim() !== '') {
      search = sanitizeString(String(req.query.search), { maxLength: 100 });
      if (search === null) {
        throw new AppError(400, 'Invalid search query.', 'VALIDATION_ERROR');
      }
    }

    let type = null;
    if (req.query.type !== undefined && String(req.query.type).trim() !== '') {
      type = validateEnum(String(req.query.type).trim(), departmentsService.DEPARTMENT_TYPES);
      if (!type) {
        throw new AppError(
          400,
          `Invalid department type. Allowed values: ${departmentsService.DEPARTMENT_TYPES.join(', ')}.`,
          'VALIDATION_ERROR'
        );
      }
    }

    let isActive = null;
    if (req.query.is_active !== undefined && String(req.query.is_active).trim() !== '') {
      isActive = parseBoolean(req.query.is_active);
      if (isActive === null) {
        throw new AppError(400, 'Invalid is_active filter. Expected true/false or 1/0.', 'VALIDATION_ERROR');
      }
    }

    let facilityId = null;
    if (req.query.facility_id !== undefined && String(req.query.facility_id).trim() !== '') {
      facilityId = parsePositiveInt(req.query.facility_id);
      if (!facilityId) throw new AppError(400, 'Invalid facility_id filter.', 'VALIDATION_ERROR');
    }

    const perms = new Set(req.user.permissions || []);
    const includeStats = perms.has('users.view') || perms.has('reports.view');

    const departments = await departmentsService.listDepartments({
      search,
      type,
      isActive,
      facilityId,
      includeStats,
    });

    return res.status(200).json({
      success: true,
      data: {
        departments,
        total: departments.length,
      },
    });
  } catch (err) {
    return next(err);
  }
}

async function getDepartmentById(req, res, next) {
  try {
    const departmentId = parsePositiveInt(req.params.id);
    if (!departmentId) {
      throw new AppError(400, 'Invalid department ID.', 'VALIDATION_ERROR');
    }

    const department = await departmentsService.getDepartmentById(departmentId);

    return res.status(200).json({
      success: true,
      data: { department },
    });
  } catch (err) {
    return next(err);
  }
}

async function createDepartment(req, res, next) {
  try {
    const name = sanitizeString(req.body?.name, { maxLength: 100 });
    if (!name || name.length < 2) {
      throw new AppError(
        400,
        'Department name is required and must be between 2 and 100 characters.',
        'VALIDATION_ERROR'
      );
    }

    const rawType = req.body?.type !== undefined ? String(req.body.type).trim() : 'clinical';
    const type = validateEnum(rawType, departmentsService.DEPARTMENT_TYPES);
    if (!type) {
      throw new AppError(
        400,
        `Invalid department type. Allowed values: ${departmentsService.DEPARTMENT_TYPES.join(', ')}.`,
        'VALIDATION_ERROR'
      );
    }

    let facilityId = null;
    if (req.body?.facility_id !== undefined && req.body.facility_id !== null && String(req.body.facility_id).trim() !== '') {
      facilityId = parsePositiveInt(req.body.facility_id);
      if (!facilityId) throw new AppError(400, 'Invalid facility_id.', 'VALIDATION_ERROR');
    }

    const code = req.body?.code ? sanitizeString(String(req.body.code), { maxLength: 32 }) : null;
    let parentDepartmentId = null;
    if (req.body?.parent_department_id !== undefined && req.body.parent_department_id !== null && String(req.body.parent_department_id).trim() !== '') {
      parentDepartmentId = parsePositiveInt(req.body.parent_department_id);
      if (!parentDepartmentId) throw new AppError(400, 'Invalid parent_department_id.', 'VALIDATION_ERROR');
    }

    const department = await departmentsService.createDepartment({
      name,
      type,
      facilityId,
      code,
      parentDepartmentId,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(201).json({
      success: true,
      data: { department },
    });
  } catch (err) {
    return next(err);
  }
}

async function updateDepartment(req, res, next) {
  try {
    const departmentId = parsePositiveInt(req.params.id);
    if (!departmentId) {
      throw new AppError(400, 'Invalid department ID.', 'VALIDATION_ERROR');
    }

    let name;
    if (req.body?.name !== undefined) {
      name = sanitizeString(req.body.name, { maxLength: 100 });
      if (!name || name.length < 2) {
        throw new AppError(
          400,
          'Department name must be between 2 and 100 characters.',
          'VALIDATION_ERROR'
        );
      }
    }

    let type;
    if (req.body?.type !== undefined) {
      type = validateEnum(String(req.body.type).trim(), departmentsService.DEPARTMENT_TYPES);
      if (!type) {
        throw new AppError(
          400,
          `Invalid department type. Allowed values: ${departmentsService.DEPARTMENT_TYPES.join(', ')}.`,
          'VALIDATION_ERROR'
        );
      }
    }

    let facilityId;
    if (req.body?.facility_id !== undefined) {
      if (req.body.facility_id === null || String(req.body.facility_id).trim() === '') {
        facilityId = null;
      } else {
        facilityId = parsePositiveInt(req.body.facility_id);
        if (!facilityId) throw new AppError(400, 'Invalid facility_id.', 'VALIDATION_ERROR');
      }
    }

    let code;
    if (req.body?.code !== undefined) {
      code = req.body.code ? sanitizeString(String(req.body.code), { maxLength: 32 }) : null;
    }

    let parentDepartmentId;
    if (req.body?.parent_department_id !== undefined) {
      if (req.body.parent_department_id === null || String(req.body.parent_department_id).trim() === '') {
        parentDepartmentId = null;
      } else {
        parentDepartmentId = parsePositiveInt(req.body.parent_department_id);
        if (!parentDepartmentId) throw new AppError(400, 'Invalid parent_department_id.', 'VALIDATION_ERROR');
      }
    }

    if (name === undefined && type === undefined && facilityId === undefined && code === undefined && parentDepartmentId === undefined) {
      throw new AppError(
        400,
        'At least one updatable field (name, type, code, parent_department_id, or facility_id) is required.',
        'VALIDATION_ERROR'
      );
    }

    const department = await departmentsService.updateDepartment({
      departmentId,
      name,
      type,
      facilityId,
      code,
      parentDepartmentId,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({
      success: true,
      data: { department },
    });
  } catch (err) {
    return next(err);
  }
}

async function updateDepartmentStatus(req, res, next) {
  try {
    const departmentId = parsePositiveInt(req.params.id);
    if (!departmentId) {
      throw new AppError(400, 'Invalid department ID.', 'VALIDATION_ERROR');
    }

    const isActive = parseBoolean(req.body?.is_active);
    if (isActive === null) {
      throw new AppError(
        400,
        'Field "is_active" is required and must be a boolean.',
        'VALIDATION_ERROR'
      );
    }

    let reason = null;
    if (req.body?.reason !== undefined && req.body?.reason !== null && String(req.body.reason).trim() !== '') {
      reason = sanitizeString(String(req.body.reason), { maxLength: 255 });
      if (reason === null) {
        throw new AppError(400, 'Reason must be 255 characters or fewer.', 'VALIDATION_ERROR');
      }
    }

    const department = await departmentsService.updateDepartmentStatus({
      departmentId,
      isActive,
      reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({
      success: true,
      data: { department },
    });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  listDepartments,
  getDepartmentById,
  createDepartment,
  updateDepartment,
  updateDepartmentStatus,
};
