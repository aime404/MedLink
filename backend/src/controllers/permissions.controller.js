const { AppError } = require('../middleware/error.middleware');
const {
  sanitizeString,
  parsePositiveInt,
  parsePositiveIntArray,
} = require('../utils/validation');
const { extractRequestMeta } = require('../services/audit.service');
const permissionsService = require('../services/permissions.service');

async function listPermissions(req, res, next) {
  try {
    let moduleName = null;
    if (req.query.module_name !== undefined && String(req.query.module_name).trim() !== '') {
      moduleName = sanitizeString(String(req.query.module_name), { maxLength: 80 });
      if (!moduleName) {
        throw new AppError(400, 'Invalid module_name filter.', 'VALIDATION_ERROR');
      }
    }

    let search = null;
    if (req.query.search !== undefined && String(req.query.search).trim() !== '') {
      search = sanitizeString(String(req.query.search), { maxLength: 100 });
      if (search === null) {
        throw new AppError(400, 'Invalid search query.', 'VALIDATION_ERROR');
      }
    }

    const result = await permissionsService.listPermissions({ moduleName, search });

    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (err) {
    return next(err);
  }
}

async function getRolePermissions(req, res, next) {
  try {
    const roleId = parsePositiveInt(req.params.id);
    if (!roleId) {
      throw new AppError(400, 'Invalid role ID.', 'VALIDATION_ERROR');
    }

    const result = await permissionsService.getRolePermissions(roleId);

    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (err) {
    return next(err);
  }
}

async function replaceRolePermissions(req, res, next) {
  try {
    const roleId = parsePositiveInt(req.params.id);
    if (!roleId) {
      throw new AppError(400, 'Invalid role ID.', 'VALIDATION_ERROR');
    }

    const permissionIds = parsePositiveIntArray(req.body?.permission_ids, { allowEmpty: true });
    if (permissionIds === null) {
      throw new AppError(
        400,
        'Field "permission_ids" is required and must be an array of positive integer IDs.',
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

    const result = await permissionsService.replaceRolePermissions({
      roleId,
      permissionIds,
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

async function assignRolePermissions(req, res, next) {
  try {
    const roleId = parsePositiveInt(req.params.id);
    if (!roleId) {
      throw new AppError(400, 'Invalid role ID.', 'VALIDATION_ERROR');
    }

    let permissionIds = null;
    if (req.body?.permission_ids !== undefined) {
      permissionIds = parsePositiveIntArray(req.body.permission_ids, { allowEmpty: false });
    } else if (req.body?.permission_id !== undefined) {
      const single = parsePositiveInt(req.body.permission_id);
      if (single) {
        permissionIds = [single];
      }
    }

    if (!permissionIds || permissionIds.length === 0) {
      throw new AppError(
        400,
        'Provide a valid "permission_id" or non-empty "permission_ids" array of positive integers.',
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

    const result = await permissionsService.assignRolePermissions({
      roleId,
      permissionIds,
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

async function removeRolePermission(req, res, next) {
  try {
    const roleId = parsePositiveInt(req.params.id);
    const permissionId = parsePositiveInt(req.params.permissionId);
    if (!roleId || !permissionId) {
      throw new AppError(400, 'Invalid role ID or permission ID.', 'VALIDATION_ERROR');
    }

    let reason = null;
    if (req.body?.reason !== undefined && req.body?.reason !== null && String(req.body.reason).trim() !== '') {
      reason = sanitizeString(String(req.body.reason), { maxLength: 255 });
      if (reason === null) {
        throw new AppError(400, 'Reason must be 255 characters or fewer.', 'VALIDATION_ERROR');
      }
    }

    const result = await permissionsService.removeRolePermission({
      roleId,
      permissionId,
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

module.exports = {
  listPermissions,
  getRolePermissions,
  replaceRolePermissions,
  assignRolePermissions,
  removeRolePermission,
};
