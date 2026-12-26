const express = require('express');
const { authenticateUser, requireAnyPermission } = require('../middleware/auth.middleware');
const ctrl = require('../controllers/patientDocuments.controller');

const router = express.Router();

router.get('/', authenticateUser, requireAnyPermission('documents.view', 'patients.view', 'diagnostics.view', 'consultations.view'), ctrl.listDocuments);
router.post('/', authenticateUser, requireAnyPermission('documents.upload', 'patients.update', 'diagnostics.manage', 'consultations.update'), ctrl.uploadDocument);
router.get('/:id/content', authenticateUser, requireAnyPermission('documents.view', 'patients.view', 'diagnostics.view', 'consultations.view'), ctrl.downloadDocument);
router.post('/orders/:orderId/complete-procedure', authenticateUser, requireAnyPermission('consultations.update', 'diagnostics.manage', 'procedures.manage'), ctrl.completeProcedure);

module.exports = router;
