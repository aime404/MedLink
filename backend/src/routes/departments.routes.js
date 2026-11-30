const express = require('express');
const {
  authenticateUser,
  requirePermission,
  requireAdmin,
} = require('../middleware/auth.middleware');
const departmentsController = require('../controllers/departments.controller');

const router = express.Router();

// Basic active/all list available to authenticated staff; stats included for users.view / reports.view
router.get('/', authenticateUser, departmentsController.listDepartments);

// Full department profile + assigned staff requires users.view
router.get('/:id', authenticateUser, requirePermission('users.view'), departmentsController.getDepartmentById);

// Department mutations require Administrator role (no separate departments.manage permission exists in DB)
router.post('/', authenticateUser, requireAdmin, departmentsController.createDepartment);
router.patch('/:id', authenticateUser, requireAdmin, departmentsController.updateDepartment);
router.patch('/:id/status', authenticateUser, requireAdmin, departmentsController.updateDepartmentStatus);

module.exports = router;
