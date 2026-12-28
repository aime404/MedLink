const express = require('express');
const { authenticateUser, requirePermission, requireAnyPermission } = require('../middleware/auth.middleware');
const ctrl = require('../controllers/bloodBank.controller');

const router = express.Router();

router.get('/dashboard', authenticateUser, requireAnyPermission('bloodbank.view', 'bloodbank.manage'), ctrl.getDashboard);

// Clinical Protocols (Fail-closed configuration)
router.get('/protocols', authenticateUser, requireAnyPermission('bloodbank.view', 'bloodbank.manage', 'bloodbank.approve'), ctrl.listProtocols);
router.post('/protocols', authenticateUser, requirePermission('bloodbank.manage'), ctrl.createProtocol);
router.post('/protocols/:id/approve', authenticateUser, requirePermission('bloodbank.approve'), ctrl.approveProtocol);

// Donors & Screening
router.get('/donors', authenticateUser, requireAnyPermission('bloodbank.view', 'bloodbank.manage'), ctrl.listDonors);
router.post('/donors', authenticateUser, requirePermission('bloodbank.manage'), ctrl.registerDonor);
router.post('/donors/:id/screenings', authenticateUser, requirePermission('bloodbank.manage'), ctrl.recordDonorScreening);
router.post('/donors/:id/deferral-review', authenticateUser, requirePermission('bloodbank.approve'), ctrl.reviewDonorDeferral);

// Storage & Temperature Monitoring
router.get('/storage-units', authenticateUser, requireAnyPermission('bloodbank.view', 'bloodbank.manage'), ctrl.listStorageUnits);
router.post('/storage-units', authenticateUser, requirePermission('bloodbank.manage'), ctrl.createStorageUnit);
router.post('/storage-units/:id/temperature', authenticateUser, requirePermission('bloodbank.manage'), ctrl.recordStorageTemperature);

// Units, Testing, Release, Recall, Disposal & Traceability
router.get('/units', authenticateUser, requireAnyPermission('bloodbank.view', 'bloodbank.manage', 'bloodbank.request'), ctrl.listUnits);
router.post('/units', authenticateUser, requirePermission('bloodbank.manage'), ctrl.collectBloodUnit ? ctrl.collectBloodUnit : ctrl.collectUnit);
router.post('/units/:id/tests', authenticateUser, requirePermission('bloodbank.manage'), ctrl.recordUnitTest);
router.post('/units/:id/release', authenticateUser, requirePermission('bloodbank.approve'), ctrl.releaseUnit);
router.post('/units/:id/recall', authenticateUser, requirePermission('bloodbank.approve'), ctrl.recallUnit);
router.post('/units/:id/dispose', authenticateUser, requirePermission('bloodbank.approve'), ctrl.disposeUnit);
router.get('/units/:id/traceability', authenticateUser, requireAnyPermission('bloodbank.view', 'bloodbank.manage', 'bloodbank.approve'), ctrl.getTraceability);

// Requests, Crossmatch, Issue, Return & Transfusion
router.get('/requests', authenticateUser, requireAnyPermission('bloodbank.view', 'bloodbank.manage', 'bloodbank.request'), ctrl.listRequests);
router.post('/requests', authenticateUser, requireAnyPermission('bloodbank.request', 'bloodbank.manage'), ctrl.createRequest);
router.post('/requests/:id/crossmatches', authenticateUser, requirePermission('bloodbank.manage'), ctrl.recordCrossmatch);
router.post('/requests/:id/issue', authenticateUser, requirePermission('bloodbank.approve'), ctrl.issueUnit);
router.post('/issues/:issueId/return', authenticateUser, requirePermission('bloodbank.manage'), ctrl.returnUnit);
router.post('/issues/:issueId/transfusion', authenticateUser, requireAnyPermission('bloodbank.transfuse', 'bloodbank.manage'), ctrl.recordTransfusion);

module.exports = router;
