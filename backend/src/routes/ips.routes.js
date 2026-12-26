const express = require('express');
const { authenticateUser, requirePermission } = require('../middleware/auth.middleware');
const ctrl = require('../controllers/ips.controller');

const router = express.Router();

router.get('/patient/:patientId', authenticateUser, requirePermission('ips.view'), ctrl.getPatientIps);
router.post('/patient/:patientId/generate', authenticateUser, requirePermission('ips.manage'), ctrl.generateDraft);
router.post('/:versionId/approve', authenticateUser, requirePermission('ips.approve'), ctrl.approveVersion);
router.get('/:versionId/pdf', authenticateUser, requirePermission('ips.view'), ctrl.exportPdf);
router.get('/patient/:patientId/pdf', authenticateUser, requirePermission('ips.view'), ctrl.exportPdf);

module.exports = router;
