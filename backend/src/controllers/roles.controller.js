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

function validateOptionalDisplayName(raw) {
  if (raw === undefined) {
    return undefined;
  }
  if (raw === null) {
    return null;
  }
  const cleaned = sanitizeString(raw, { maxLength: 100 });
  if (!cleaned) {
    return null;
  }
  if (cleaned.length > 100) {
    throw new AppError(400, 'Display name must not exceed 100 characters.', 'VALIDATION_ERROR');
  }
  return cleaned;
}

function validateOptionalDescription(raw) {
  if (raw === undefined) {
    return undefined;
  }
  if (raw === null) {
    return null;
  }
  const cleaned = sanitizeString(raw, { maxLength: 500 });
  if (!cleaned) {
    return null;
  }
  return cleaned;
}

function validateOptionalRoleCategory(raw) {
  if (raw === undefined) {
    return undefined;
  }
  if (raw === null) {
    return null;
  }
  const cleaned = sanitizeString(raw, { maxLength: 32 });
  return cleaned ? cleaned.toLowerCase() : null;
}

function validateOptionalFacilityId(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return null;
  }
  const parsed = parsePositiveInt(raw);
  if (!parsed) {
    throw new AppError(400, 'Invalid facility_id.', 'VALIDATION_ERROR');
  }
  return parsed;
}

function parseAllowUnassignedScope(body = {}) {
  return body?.allow_unassigned_scope === true || body?.scope_mode === 'unassigned';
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

    const displayName = validateOptionalDisplayName(req.body?.display_name);
    const description = validateOptionalDescription(req.body?.description);
    const roleCategory = validateOptionalRoleCategory(req.body?.role_category);
    const facilityId = validateOptionalFacilityId(req.body?.facility_id);
    const allowUnassignedScope = parseAllowUnassignedScope(req.body);

    const role = await rolesService.createRole({
      name,
      displayName,
      description,
      roleCategory,
      facilityId,
      allowUnassignedScope,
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

    const hasNameField = req.body?.name !== undefined;
    const hasDisplayField = req.body?.display_name !== undefined;
    const hasDescField = req.body?.description !== undefined;
    const hasCategoryField = req.body?.role_category !== undefined;

    if (!hasNameField && !hasDisplayField && !hasDescField && !hasCategoryField) {
      throw new AppError(
        400,
        'Role name is required, must be 2–50 characters, and use only letters, numbers, spaces, hyphens, or underscores.',
        'VALIDATION_ERROR'
      );
    }

    let name;
    if (hasNameField) {
      name = validateRoleName(req.body.name);
      if (!name) {
        throw new AppError(
          400,
          'Role name is required, must be 2–50 characters, and use only letters, numbers, spaces, hyphens, or underscores.',
          'VALIDATION_ERROR'
        );
      }
    }

    const displayName = validateOptionalDisplayName(req.body?.display_name);
    const description = validateOptionalDescription(req.body?.description);
    const roleCategory = validateOptionalRoleCategory(req.body?.role_category);

    const role = await rolesService.renameRole({
      roleId,
      name,
      displayName,
      description,
      roleCategory,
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

async function cloneRole(req, res, next) {
  try {
    const sourceRoleId = parsePositiveInt(req.params.id);
    if (!sourceRoleId) {
      throw new AppError(400, 'Invalid role ID.', 'VALIDATION_ERROR');
    }

    const name = validateRoleName(req.body?.name);
    if (!name) {
      throw new AppError(
        400,
        'New role name is required, must be 2–50 characters, and use only letters, numbers, spaces, hyphens, or underscores.',
        'VALIDATION_ERROR'
      );
    }

    const displayName = validateOptionalDisplayName(req.body?.display_name);
    const description = validateOptionalDescription(req.body?.description);
    const facilityId = validateOptionalFacilityId(req.body?.facility_id);
    const allowUnassignedScope = parseAllowUnassignedScope(req.body);
    const copyPermissions =
      req.body?.copy_permissions === undefined ? true : Boolean(req.body.copy_permissions);

    const role = await rolesService.cloneRole({
      sourceRoleId,
      name,
      displayName,
      description,
      copyPermissions,
      facilityId,
      allowUnassignedScope,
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

async function listFacilities(req, res, next) {
  try {
    const activeOnly = req.query.active_only !== 'false';
    const result = await rolesService.listFacilities({ activeOnly });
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
  listFacilities,
  getRoleById,
  getRoleUsers,
  createRole,
  renameRole,
  cloneRole,
  deleteRole,
};
