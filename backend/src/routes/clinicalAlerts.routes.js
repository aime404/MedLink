const express = require('express');
const { authenticateUser, requirePermission } = require('../middleware/auth.middleware');
const ctrl = require('../controllers/clinicalAlerts.controller');

const router = express.Router();

router.get('/', authenticateUser, requirePermission('clinical_alerts.view'), ctrl.listAlerts);
router.get('/consultation/:consultationId', authenticateUser, requirePermission('clinical_alerts.view'), ctrl.getConsultationAlerts);
router.post('/:id/acknowledge', authenticateUser, requirePermission('clinical_alerts.acknowledge'), ctrl.acknowledgeAlert);

module.exports = router;
