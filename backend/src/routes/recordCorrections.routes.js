const express = require('express');
const { authenticateUser, requirePermission } = require('../middleware/auth.middleware');
const ctrl = require('../controllers/recordCorrections.controller');

const router = express.Router();

router.get('/', authenticateUser, requirePermission('records.correction.view'), ctrl.listRequests);
router.post('/', authenticateUser, requirePermission('records.correction.request'), ctrl.createRequest);
router.post('/:id/approve', authenticateUser, requirePermission('records.correction.approve'), ctrl.approveRequest);
router.post('/:id/reject', authenticateUser, requirePermission('records.correction.approve'), ctrl.rejectRequest);

module.exports = router;
