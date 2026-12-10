const express = require('express');
const { authenticateUser, requirePermission } = require('../middleware/auth.middleware');
const usersController = require('../controllers/users.controller');

const router = express.Router();

// Read staff
router.get('/', authenticateUser, requirePermission('users.view'), usersController.listUsers);
router.get('/:id', authenticateUser, requirePermission('users.view'), usersController.getUserById);

// Create staff (assigns initial roles, so requires both users.create AND roles.manage)
router.post(
  '/',
  authenticateUser,
  requirePermission('users.create', 'roles.manage'),
  usersController.createUser
);

// Update permitted staff profile fields
router.patch('/:id', authenticateUser, requirePermission('users.update'), usersController.updateUser);

// Activate / deactivate staff (protected by InnoDB admin locking protocol)
router.patch(
  '/:id/status',
  authenticateUser,
  requirePermission('users.deactivate'),
  usersController.updateUserStatus
);

// Role assignments (require both users.update AND roles.manage; protected by InnoDB admin locking protocol)
router.put(
  '/:id/roles',
  authenticateUser,
  requirePermission('users.update', 'roles.manage'),
  usersController.replaceUserRoles
);
router.post(
  '/:id/roles',
  authenticateUser,
  requirePermission('users.update', 'roles.manage'),
  usersController.assignUserRoles
);
router.delete(
  '/:id/roles/:roleId',
  authenticateUser,
  requirePermission('users.update', 'roles.manage'),
  usersController.removeUserRole
);
router.patch(
  '/:id/role-assignments/:assignmentId/status',
  authenticateUser,
  requirePermission('users.update', 'roles.manage'),
  usersController.updateUserRoleAssignmentStatus
);
router.delete(
  '/:id/role-assignments/:assignmentId',
  authenticateUser,
  requirePermission('users.update', 'roles.manage'),
  usersController.removeUserRoleAssignment
);

// Secure password reset
router.post(
  '/:id/reset-password',
  authenticateUser,
  requirePermission('users.update'),
  usersController.resetUserPassword
);

module.exports = router;
