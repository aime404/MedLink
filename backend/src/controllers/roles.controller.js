const { AppError } = require('../middleware/error.middleware');
const { sanitizeString, parsePositiveInt } = require('../utils/validation');
const { extractRequestMeta } = require('../services/audit.service');
const rolesService = require('../services/roles.service');

const ROLE_NAME_REGEX = /^[a-z0-9][a-z0-9_\- ]{1,49}$/;

function validateRoleName(rawName) {
  const cleaned = sanitizeString(rawName, { maxLength: 50 });
  if (!cleaned) {
    return null;
  }
  const normalized = cleaned.toLowerCase();
  if (!ROLE_NAME_REGEX.test(normalized)) {
    return null;
  }
  return normalized;
}

async function listRoles(req, res, next) {
  try {
    const roles = await rolesService.listRoles();
    return res.status(200).json({
      success: true,
      data: {
        roles,
        total: roles.length,
      },
    });
  } catch (err) {
    return next(err);
  }
}

async function getRoleById(req, res, next) {
  try {
    const roleId = parsePositiveInt(req.params.id);
    if (!roleId) {
      throw new AppError(400, 'Invalid role ID.', 'VALIDATION_ERROR');
    }

    const perms = new Set(req.user.permissions || []);
    const includeUsers = perms.has('users.view');

    const role = await rolesService.getRoleById(roleId, { includeUsers });

    return res.status(200).json({
      success: true,
      data: { role },
    });
  } catch (err) {
    return next(err);
  }
}

async function getRoleUsers(req, res, next) {
  try {
    const roleId = parsePositiveInt(req.params.id);
    if (!roleId) {
      throw new AppError(400, 'Invalid role ID.', 'VALIDATION_ERROR');
    }

    const users = await rolesService.getRoleUsers(roleId);

    return res.status(200).json({
      success: true,
      data: {
        role_id: roleId,
        users,
        total: users.length,
      },
    });
  } catch (err) {
    return next(err);
  }
}

async function createRole(req, res, next) {
  try {
    const name = validateRoleName(req.body?.name);
    if (!name) {
      throw new AppError(
        400,
        'Role name is required, must be 2–50 characters, and use only letters, numbers, spaces, hyphens, or underscores.',
        'VALIDATION_ERROR'
      );
    }

    const role = await rolesService.createRole({
      name,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(201).json({
      success: true,
      data: { role },
    });
  } catch (err) {
    return next(err);
  }
}

async function renameRole(req, res, next) {
  try {
    const roleId = parsePositiveInt(req.params.id);
    if (!roleId) {
      throw new AppError(400, 'Invalid role ID.', 'VALIDATION_ERROR');
    }

    const name = validateRoleName(req.body?.name);
    if (!name) {
      throw new AppError(
        400,
        'Role name is required, must be 2–50 characters, and use only letters, numbers, spaces, hyphens, or underscores.',
        'VALIDATION_ERROR'
      );
    }

    const role = await rolesService.renameRole({
      roleId,
      name,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({
      success: true,
      data: { role },
    });
  } catch (err) {
    return next(err);
  }
}

async function deleteRole(req, res, next) {
  try {
    const roleId = parsePositiveInt(req.params.id);
    if (!roleId) {
      throw new AppError(400, 'Invalid role ID.', 'VALIDATION_ERROR');
    }

    const result = await rolesService.deleteRole({
      roleId,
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
  listRoles,
  getRoleById,
  getRoleUsers,
  createRole,
  renameRole,
  deleteRole,
};
