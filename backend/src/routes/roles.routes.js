const express = require('express');
const { authenticateUser, requirePermission } = require('../middleware/auth.middleware');
const rolesController = require('../controllers/roles.controller');
const permissionsController = require('../controllers/permissions.controller');

const router = express.Router();

// Roles management
router.get('/', authenticateUser, requirePermission('roles.manage'), rolesController.listRoles);
router.get('/:id', authenticateUser, requirePermission('roles.manage'), rolesController.getRoleById);
router.get(
  '/:id/users',
  authenticateUser,
  requirePermission('roles.manage', 'users.view'),
  rolesController.getRoleUsers
);
router.post('/', authenticateUser, requirePermission('roles.manage'), rolesController.createRole);
router.post('/:id/clone', authenticateUser, requirePermission('roles.manage'), rolesController.cloneRole);
router.patch('/:id', authenticateUser, requirePermission('roles.manage'), rolesController.renameRole);
router.delete('/:id', authenticateUser, requirePermission('roles.manage'), rolesController.deleteRole);

// Role-permission assignments
router.get(
  '/:id/permissions',
  authenticateUser,
  requirePermission('permissions.manage'),
  permissionsController.getRolePermissions
);
router.put(
  '/:id/permissions',
  authenticateUser,
  requirePermission('permissions.manage'),
  permissionsController.replaceRolePermissions
);
router.post(
  '/:id/permissions',
  authenticateUser,
  requirePermission('permissions.manage'),
  permissionsController.assignRolePermissions
);
router.delete(
  '/:id/permissions/:permissionId',
  authenticateUser,
  requirePermission('permissions.manage'),
  permissionsController.removeRolePermission
);

module.exports = router;
