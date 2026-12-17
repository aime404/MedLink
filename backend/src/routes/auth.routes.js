const express = require('express');
const { loginRateLimiter, mfaVerifyRateLimiter } = require('../middleware/rateLimit.middleware');
const { authenticateUser, requireAdmin, requirePermission, requireAnyPermission } = require('../middleware/auth.middleware');
const authController = require('../controllers/auth.controller');

const router = express.Router();

router.post('/login', loginRateLimiter, authController.login);
router.post('/mfa/verify-login', mfaVerifyRateLimiter, authController.verifyMfaLogin);
router.get('/me', authenticateUser, authController.getCurrentUser);
router.post('/ping', authenticateUser, authController.sessionPing);
router.post('/logout', authenticateUser, authController.logout);

router.get('/mfa/status', authenticateUser, authController.getMfaStatus);
router.post('/mfa/enroll', authenticateUser, authController.beginMfaEnrollment);
router.post('/mfa/enroll/confirm', authenticateUser, mfaVerifyRateLimiter, authController.confirmMfaEnrollment);
router.post('/mfa/recovery-codes/regenerate', authenticateUser, mfaVerifyRateLimiter, authController.regenerateRecoveryCodes);
router.post('/mfa/admin-reset/:userId', authenticateUser, requireAdmin, authController.adminResetMfa);

router.get(
  '/mfa/reset-requests',
  authenticateUser,
  requireAnyPermission('users.view', 'approvals.executive'),
  authController.listMfaResetRequests
);
router.post(
  '/mfa/reset-requests',
  authenticateUser,
  requireAdmin,
  authController.createMfaResetRequest
);
router.post(
  '/mfa/reset-requests/:id/approve',
  authenticateUser,
  requirePermission('approvals.executive'),
  authController.approveMfaResetRequest
);
router.post(
  '/mfa/reset-requests/:id/reject',
  authenticateUser,
  requirePermission('approvals.executive'),
  authController.rejectMfaResetRequest
);
router.post(
  '/mfa/reset-requests/:id/cancel',
  authenticateUser,
  requireAdmin,
  authController.cancelMfaResetRequest
);
router.post(
  '/mfa/reset-requests/:id/execute',
  authenticateUser,
  requireAnyPermission('users.update', 'approvals.executive'),
  authController.executeMfaResetRequest
);

module.exports = router;
