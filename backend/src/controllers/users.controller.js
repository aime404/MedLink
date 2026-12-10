const { AppError } = require('../middleware/error.middleware');
const {
  sanitizeString,
  validateEmail,
  validateStrongPassword,
  parsePositiveInt,
  parseBoolean,
  parsePositiveIntArray,
  validatePagination,
} = require('../utils/validation');
const { extractRequestMeta } = require('../services/audit.service');
const usersService = require('../services/users.service');

async function listUsers(req, res, next) {
  try {
    let search = null;
    if (req.query.search !== undefined && String(req.query.search).trim() !== '') {
      search = sanitizeString(String(req.query.search), { maxLength: 100 });
      if (search === null) {
        throw new AppError(400, 'Invalid search query.', 'VALIDATION_ERROR');
      }
    }

    let roleId = null;
    if (req.query.role_id !== undefined && String(req.query.role_id).trim() !== '') {
      roleId = parsePositiveInt(req.query.role_id);
      if (!roleId) {
        throw new AppError(400, 'Invalid role_id filter.', 'VALIDATION_ERROR');
      }
    }

    let departmentId = null;
    if (req.query.department_id !== undefined && String(req.query.department_id).trim() !== '') {
      departmentId = parsePositiveInt(req.query.department_id);
      if (!departmentId) {
        throw new AppError(400, 'Invalid department_id filter.', 'VALIDATION_ERROR');
      }
    }

    let isActive = null;
    if (req.query.is_active !== undefined && String(req.query.is_active).trim() !== '') {
      isActive = parseBoolean(req.query.is_active);
      if (isActive === null) {
        throw new AppError(
          400,
          'Invalid is_active filter. Expected true/false or 1/0.',
          'VALIDATION_ERROR'
        );
      }
    }

    const { page, limit, offset } = validatePagination(req.query, {
      defaultLimit: 20,
      maxLimit: 100,
    });

    const result = await usersService.listUsers({
      search,
      roleId,
      departmentId,
      isActive,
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

async function getUserById(req, res, next) {
  try {
    const userId = parsePositiveInt(req.params.id);
    if (!userId) {
      throw new AppError(400, 'Invalid user ID.', 'VALIDATION_ERROR');
    }

    const user = await usersService.getUserById(userId);
    return res.status(200).json({
      success: true,
      data: { user },
    });
  } catch (err) {
    return next(err);
  }
}

async function createUser(req, res, next) {
  try {
    const fullName = sanitizeString(req.body?.full_name, { maxLength: 120 });
    if (!fullName || fullName.length < 2) {
      throw new AppError(
        400,
        'Full name is required and must be between 2 and 120 characters.',
        'VALIDATION_ERROR'
      );
    }

    const email = validateEmail(req.body?.email);
    if (!email) {
      throw new AppError(400, 'A valid email address is required.', 'VALIDATION_ERROR');
    }

    const passwordCheck = validateStrongPassword(req.body?.password);
    if (!passwordCheck.valid) {
      throw new AppError(400, passwordCheck.message, 'VALIDATION_ERROR');
    }

    let departmentId = null;
    if (req.body?.department_id !== undefined && req.body?.department_id !== null && String(req.body.department_id).trim() !== '') {
      departmentId = parsePositiveInt(req.body.department_id);
      if (!departmentId) {
        throw new AppError(400, 'Invalid department_id.', 'VALIDATION_ERROR');
      }
    }

    let licenseNo = null;
    if (req.body?.license_no !== undefined && req.body?.license_no !== null && String(req.body.license_no).trim() !== '') {
      licenseNo = sanitizeString(String(req.body.license_no), { maxLength: 50 });
      if (licenseNo === null) {
        throw new AppError(400, 'License number must be 50 characters or fewer.', 'VALIDATION_ERROR');
      }
    }

    let assignments = null;
    let roleIds = null;
    if (Array.isArray(req.body?.assignments) && req.body.assignments.length > 0) {
      assignments = req.body.assignments;
    } else {
      roleIds = parsePositiveIntArray(req.body?.role_ids, { allowEmpty: false });
      if (!roleIds) {
        throw new AppError(
          400,
          'Field "role_ids" or non-empty "assignments" array is required.',
          'VALIDATION_ERROR'
        );
      }
    }

    const user = await usersService.createUser({
      fullName,
      email,
      password: req.body.password,
      departmentId,
      licenseNo,
      roleIds,
      assignments,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(201).json({
      success: true,
      data: { user },
    });
  } catch (err) {
    return next(err);
  }
}

async function updateUser(req, res, next) {
  try {
    const userId = parsePositiveInt(req.params.id);
    if (!userId) {
      throw new AppError(400, 'Invalid user ID.', 'VALIDATION_ERROR');
    }

    // Explicitly block updating password, status, or roles through profile PATCH
    if (
      req.body?.password !== undefined ||
      req.body?.password_hash !== undefined ||
      req.body?.is_active !== undefined ||
      req.body?.role_ids !== undefined ||
      req.body?.roles !== undefined
    ) {
      throw new AppError(
        400,
        'Use the dedicated status, roles, or reset-password endpoints for those changes.',
        'VALIDATION_ERROR'
      );
    }

    let fullName;
    if (req.body?.full_name !== undefined) {
      fullName = sanitizeString(req.body.full_name, { maxLength: 120 });
      if (!fullName || fullName.length < 2) {
        throw new AppError(
          400,
          'Full name must be between 2 and 120 characters.',
          'VALIDATION_ERROR'
        );
      }
    }

    let email;
    if (req.body?.email !== undefined) {
      email = validateEmail(req.body.email);
      if (!email) {
        throw new AppError(400, 'A valid email address is required.', 'VALIDATION_ERROR');
      }
    }

    let departmentId;
    if (req.body?.department_id !== undefined) {
      if (req.body.department_id === null || String(req.body.department_id).trim() === '') {
        departmentId = null;
      } else {
        departmentId = parsePositiveInt(req.body.department_id);
        if (!departmentId) {
          throw new AppError(400, 'Invalid department_id.', 'VALIDATION_ERROR');
        }
      }
    }

    let licenseNo;
    if (req.body?.license_no !== undefined) {
      if (req.body.license_no === null || String(req.body.license_no).trim() === '') {
        licenseNo = null;
      } else {
        licenseNo = sanitizeString(String(req.body.license_no), { maxLength: 50 });
        if (licenseNo === null) {
          throw new AppError(400, 'License number must be 50 characters or fewer.', 'VALIDATION_ERROR');
        }
      }
    }

    if (
      fullName === undefined &&
      email === undefined &&
      departmentId === undefined &&
      licenseNo === undefined
    ) {
      throw new AppError(
        400,
        'At least one permitted profile field (full_name, email, department_id, license_no) is required.',
        'VALIDATION_ERROR'
      );
    }

    const user = await usersService.updateUser({
      userId,
      fullName,
      email,
      departmentId,
      licenseNo,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({
      success: true,
      data: { user },
    });
  } catch (err) {
    return next(err);
  }
}

async function updateUserStatus(req, res, next) {
  try {
    const userId = parsePositiveInt(req.params.id);
    if (!userId) {
      throw new AppError(400, 'Invalid user ID.', 'VALIDATION_ERROR');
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

    const user = await usersService.updateUserStatus({
      userId,
      isActive,
      reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({
      success: true,
      data: { user },
    });
  } catch (err) {
    return next(err);
  }
}

async function replaceUserRoles(req, res, next) {
  try {
    const userId = parsePositiveInt(req.params.id);
    if (!userId) {
      throw new AppError(400, 'Invalid user ID.', 'VALIDATION_ERROR');
    }

    let assignments = null;
    let roleIds = null;
    if (Array.isArray(req.body?.assignments) && req.body.assignments.length > 0) {
      assignments = req.body.assignments;
    } else {
      roleIds = parsePositiveIntArray(req.body?.role_ids, { allowEmpty: false });
      if (!roleIds) {
        throw new AppError(
          400,
          'Field "role_ids" or non-empty "assignments" array is required.',
          'VALIDATION_ERROR'
        );
      }
    }

    let reason = null;
    if (req.body?.reason !== undefined && req.body?.reason !== null && String(req.body.reason).trim() !== '') {
      reason = sanitizeString(String(req.body.reason), { maxLength: 255 });
      if (reason === null) {
        throw new AppError(400, 'Reason must be 255 characters or fewer.', 'VALIDATION_ERROR');
      }
    }

    const user = await usersService.replaceUserRoles({
      userId,
      roleIds,
      assignments,
      reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({
      success: true,
      data: { user },
    });
  } catch (err) {
    return next(err);
  }
}

async function assignUserRoles(req, res, next) {
  try {
    const userId = parsePositiveInt(req.params.id);
    if (!userId) {
      throw new AppError(400, 'Invalid user ID.', 'VALIDATION_ERROR');
    }

    let assignments = null;
    let roleIds = null;
    if (Array.isArray(req.body?.assignments) && req.body.assignments.length > 0) {
      assignments = req.body.assignments;
    } else if (req.body?.role_ids !== undefined) {
      roleIds = parsePositiveIntArray(req.body.role_ids, { allowEmpty: false });
    } else if (req.body?.role_id !== undefined) {
      const single = parsePositiveInt(req.body.role_id);
      if (single) {
        if (
          req.body?.facility_id !== undefined ||
          req.body?.department_id !== undefined ||
          req.body?.scope_type !== undefined ||
          req.body?.starts_at !== undefined ||
          req.body?.expires_at !== undefined
        ) {
          assignments = [
            {
              role_id: single,
              facility_id: req.body.facility_id ?? null,
              department_id: req.body.department_id ?? null,
              scope_type: req.body.scope_type ?? null,
              starts_at: req.body.starts_at ?? null,
              expires_at: req.body.expires_at ?? null,
            },
          ];
        } else {
          roleIds = [single];
        }
      }
    }

    if ((!roleIds || roleIds.length === 0) && (!assignments || assignments.length === 0)) {
      throw new AppError(
        400,
        'Provide a valid "role_id", "role_ids", or non-empty "assignments" array.',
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

    const user = await usersService.assignUserRoles({
      userId,
      roleIds,
      assignments,
      reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({
      success: true,
      data: { user },
    });
  } catch (err) {
    return next(err);
  }
}

async function removeUserRole(req, res, next) {
  try {
    const userId = parsePositiveInt(req.params.id);
    const roleId = parsePositiveInt(req.params.roleId);
    if (!userId || !roleId) {
      throw new AppError(400, 'Invalid user ID or role ID.', 'VALIDATION_ERROR');
    }

    let reason = null;
    if (req.body?.reason !== undefined && req.body?.reason !== null && String(req.body.reason).trim() !== '') {
      reason = sanitizeString(String(req.body.reason), { maxLength: 255 });
      if (reason === null) {
        throw new AppError(400, 'Reason must be 255 characters or fewer.', 'VALIDATION_ERROR');
      }
    }

    const user = await usersService.removeUserRole({
      userId,
      roleId,
      reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({
      success: true,
      data: { user },
    });
  } catch (err) {
    return next(err);
  }
}

async function resetUserPassword(req, res, next) {
  try {
    const userId = parsePositiveInt(req.params.id);
    if (!userId) {
      throw new AppError(400, 'Invalid user ID.', 'VALIDATION_ERROR');
    }

    const passwordCheck = validateStrongPassword(req.body?.new_password);
    if (!passwordCheck.valid) {
      throw new AppError(400, passwordCheck.message, 'VALIDATION_ERROR');
    }

    let reason = null;
    if (req.body?.reason !== undefined && req.body?.reason !== null && String(req.body.reason).trim() !== '') {
      reason = sanitizeString(String(req.body.reason), { maxLength: 255 });
      if (reason === null) {
        throw new AppError(400, 'Reason must be 255 characters or fewer.', 'VALIDATION_ERROR');
      }
    }

    const result = await usersService.resetUserPassword({
      userId,
      newPassword: req.body.new_password,
      reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (err) {
    return next(err);
  }
}

async function updateUserRoleAssignmentStatus(req, res, next) {
  try {
    const userId = parsePositiveInt(req.params.id);
    const assignmentId = parsePositiveInt(req.params.assignmentId);
    if (!userId || !assignmentId) {
      throw new AppError(400, 'Invalid user ID or assignment ID.', 'VALIDATION_ERROR');
    }

    if (typeof req.body?.is_active !== 'boolean') {
      throw new AppError(400, 'Field "is_active" (boolean) is required.', 'VALIDATION_ERROR');
    }

    let reason = null;
    if (req.body?.reason !== undefined && req.body?.reason !== null && String(req.body.reason).trim() !== '') {
      reason = sanitizeString(String(req.body.reason), { maxLength: 255 });
      if (reason === null) {
        throw new AppError(400, 'Reason must be 255 characters or fewer.', 'VALIDATION_ERROR');
      }
    }

    const user = await usersService.updateUserRoleAssignmentStatus({
      userId,
      assignmentId,
      isActive: req.body.is_active,
      reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({
      success: true,
      data: { user },
    });
  } catch (err) {
    return next(err);
  }
}

async function removeUserRoleAssignment(req, res, next) {
  try {
    const userId = parsePositiveInt(req.params.id);
    const assignmentId = parsePositiveInt(req.params.assignmentId);
    if (!userId || !assignmentId) {
      throw new AppError(400, 'Invalid user ID or assignment ID.', 'VALIDATION_ERROR');
    }

    let reason = null;
    if (req.body?.reason !== undefined && req.body?.reason !== null && String(req.body.reason).trim() !== '') {
      reason = sanitizeString(String(req.body.reason), { maxLength: 255 });
      if (reason === null) {
        throw new AppError(400, 'Reason must be 255 characters or fewer.', 'VALIDATION_ERROR');
      }
    }

    const user = await usersService.removeUserRoleAssignment({
      userId,
      assignmentId,
      reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({
      success: true,
      data: { user },
    });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  listUsers,
  getUserById,
  createUser,
  updateUser,
  updateUserStatus,
  replaceUserRoles,
  assignUserRoles,
  removeUserRole,
  updateUserRoleAssignmentStatus,
  removeUserRoleAssignment,
  resetUserPassword,
};
