const express = require('express');
const {
  authenticateUser,
  requirePermission,
  requireAnyPermission,
} = require('../middleware/auth.middleware');
const departmentsController = require('../controllers/departments.controller');

const router = express.Router();

function requireAdminOrFacilityManage(req, res, next) {
  const role = String(req.user?.role || '').toLowerCase();
  const roles = Array.isArray(req.user?.roles) ? req.user.roles.map((r) => String(typeof r === 'string' ? r : r?.name).toLowerCase()) : [];
  if (role === 'admin' || roles.includes('admin')) return next();
  return requireAnyPermission('facility.manage')(req, res, next);
}

// Basic active/all list available to authenticated staff; stats included for users.view / reports.view
router.get('/', authenticateUser, departmentsController.listDepartments);

// Full department profile + assigned staff requires users.view
router.get('/:id', authenticateUser, requirePermission('users.view'), departmentsController.getDepartmentById);

// Department mutations require Admin or facility.manage
router.post('/', authenticateUser, requireAdminOrFacilityManage, departmentsController.createDepartment);
router.patch('/:id', authenticateUser, requireAdminOrFacilityManage, departmentsController.updateDepartment);
router.patch('/:id/status', authenticateUser, requireAdminOrFacilityManage, departmentsController.updateDepartmentStatus);

module.exports = router;
