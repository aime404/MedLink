const express = require('express');
const { authenticateUser } = require('../middleware/auth.middleware');
const rolesController = require('../controllers/roles.controller');
const departmentsRoutes = require('./departments.routes');
const auditRoutes = require('./audit.routes');
const rolesRoutes = require('./roles.routes');
const permissionsRoutes = require('./permissions.routes');
const usersRoutes = require('./users.routes');
const dashboardRoutes = require('./dashboard.routes');

const router = express.Router();

// Facility catalog (explicitly returns [] and resolved:false when facility identity is pending)
router.get('/facilities', authenticateUser, rolesController.listFacilities);

// Phase 3B modules
router.use('/departments', departmentsRoutes);
router.use('/audit-logs', auditRoutes);

// Phase 3C modules
router.use('/roles', rolesRoutes);
router.use('/permissions', permissionsRoutes);

// Phase 3D module
router.use('/users', usersRoutes);

// Phase 3E module
router.use('/dashboard', dashboardRoutes);

module.exports = router;
