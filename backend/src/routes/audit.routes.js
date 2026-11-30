const express = require('express');
const { authenticateUser, requirePermission } = require('../middleware/auth.middleware');
const auditController = require('../controllers/audit.controller');

const router = express.Router();

// Strictly read-only: audit logs cannot be created, modified, or deleted via API
router.get('/', authenticateUser, requirePermission('audit.view'), auditController.listAuditLogs);
router.get('/:id', authenticateUser, requirePermission('audit.view'), auditController.getAuditLogById);

module.exports = router;
