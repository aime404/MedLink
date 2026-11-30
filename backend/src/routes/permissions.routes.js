const express = require('express');
const { authenticateUser, requirePermission } = require('../middleware/auth.middleware');
const permissionsController = require('../controllers/permissions.controller');

const router = express.Router();

router.get('/', authenticateUser, requirePermission('permissions.manage'), permissionsController.listPermissions);

module.exports = router;
