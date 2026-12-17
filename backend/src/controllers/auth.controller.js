const { AppError } = require('../middleware/error.middleware');
const { validateEmail, validatePasswordInput, parsePositiveInt, sanitizeString } = require('../utils/validation');
const { extractRequestMeta } = require('../services/audit.service');
const { loginWithEmailPassword, completeMfaLogin, recordLogout } = require('../services/auth.service');
const mfaService = require('../services/mfa.service');

async function login(req, res, next) {
  try {
    const email = validateEmail(req.body?.email);
    const password = validatePasswordInput(req.body?.password);

    if (!email || !password) {
      throw new AppError(
        400,
        'A valid email and password are required.',
        'VALIDATION_ERROR'
      );
    }

    const result = await loginWithEmailPassword({
      email,
      password,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (err) {
    return next(err);
  }
}

async function getCurrentUser(req, res) {
  return res.status(200).json({
    success: true,
    data: {
      user: req.user,
    },
  });
}

async function logout(req, res, next) {
  try {
    await recordLogout({
      userId: req.user.id,
      email: req.user.email,
      tokenPayload: req.tokenPayload || null,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({
      success: true,
      data: {
        message:
          'Logout recorded and current access token revoked for this server instance.',
      },
    });
  } catch (err) {
    return next(err);
  }
}

async function verifyMfaLogin(req, res, next) {
  try {
    const body = req.body || {};
    const challengeToken = sanitizeString(body.challenge_token, { maxLength: 128 });
    const totpCode = body.totp_code ? sanitizeString(body.totp_code, { maxLength: 16 }) : null;
    const recoveryCode = body.recovery_code ? sanitizeString(body.recovery_code, { maxLength: 32 }) : null;
    if (!challengeToken || (!totpCode && !recoveryCode)) {
      throw new AppError(400, 'challenge_token and totp_code (or recovery_code) are required.', 'VALIDATION_ERROR');
    }
    const result = await completeMfaLogin({
      challengeToken,
      totpCode,
      recoveryCode,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data: result });
  } catch (err) {
    return next(err);
  }
}

async function getMfaStatus(req, res, next) {
  try {
    const status = await mfaService.getUserMfaStatus(req.user.id);
    return res.status(200).json({ success: true, data: status });
  } catch (err) {
    return next(err);
  }
}

async function beginMfaEnrollment(req, res, next) {
  try {
    const data = await mfaService.beginTotpEnrollment({
      userId: req.user.id,
      email: req.user.email,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function confirmMfaEnrollment(req, res, next) {
  try {
    const code = sanitizeString(req.body?.totp_code, { maxLength: 16 });
    if (!code) throw new AppError(400, 'Authenticator totp_code is required.', 'VALIDATION_ERROR');
    const data = await mfaService.confirmTotpEnrollment({
      userId: req.user.id,
      code,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function regenerateRecoveryCodes(req, res, next) {
  try {
    const totpCode = sanitizeString(req.body?.totp_code, { maxLength: 16 });
    if (!totpCode) throw new AppError(400, 'Authenticator totp_code is required.', 'VALIDATION_ERROR');
    const data = await mfaService.regenerateRecoveryCodes({
      userId: req.user.id,
      totpCode,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function adminResetMfa(req, res, next) {
  return next(
    new AppError(
      403,
      'Unilateral administrative MFA reset is disabled. Submit a reset request via POST /api/auth/mfa/reset-requests for independent executive approval.',
      'MFA_RESET_TWO_PERSON_REQUIRED'
    )
  );
}

async function listMfaResetRequests(req, res, next) {
  try {
    const status = req.query.status ? sanitizeString(req.query.status, { maxLength: 32 }) : null;
    const targetUserId = req.query.target_user_id ? parsePositiveInt(req.query.target_user_id) : null;
    const reset_requests = await mfaService.listMfaResetRequests({ status, targetUserId });
    return res.status(200).json({ success: true, data: { reset_requests } });
  } catch (err) {
    return next(err);
  }
}

async function createMfaResetRequest(req, res, next) {
  try {
    const targetUserId = parsePositiveInt(req.body?.target_user_id);
    if (!targetUserId) throw new AppError(400, 'Valid target_user_id is required.', 'VALIDATION_ERROR');
    const reason = sanitizeString(req.body?.reason, { maxLength: 255 });
    if (!reason || reason.length < 5) {
      throw new AppError(400, 'A documented MFA reset reason (5+ characters) is required.', 'VALIDATION_ERROR');
    }
    const reset_request = await mfaService.createMfaResetRequest({
      targetUserId,
      reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data: { reset_request } });
  } catch (err) {
    return next(err);
  }
}

async function approveMfaResetRequest(req, res, next) {
  try {
    const requestId = parsePositiveInt(req.params.id);
    if (!requestId) throw new AppError(400, 'Invalid MFA reset request ID.', 'VALIDATION_ERROR');
    const decisionReason = req.body?.decision_reason ? sanitizeString(req.body.decision_reason, { maxLength: 500 }) : null;
    const reset_request = await mfaService.approveMfaResetRequest({
      requestId,
      decisionReason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data: { reset_request } });
  } catch (err) {
    return next(err);
  }
}

async function rejectMfaResetRequest(req, res, next) {
  try {
    const requestId = parsePositiveInt(req.params.id);
    if (!requestId) throw new AppError(400, 'Invalid MFA reset request ID.', 'VALIDATION_ERROR');
    const decisionReason = sanitizeString(req.body?.decision_reason, { maxLength: 500 });
    if (!decisionReason || decisionReason.length < 3) {
      throw new AppError(400, 'A mandatory rejection reason (3+ characters) is required.', 'VALIDATION_ERROR');
    }
    const reset_request = await mfaService.rejectMfaResetRequest({
      requestId,
      decisionReason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data: { reset_request } });
  } catch (err) {
    return next(err);
  }
}

async function cancelMfaResetRequest(req, res, next) {
  try {
    const requestId = parsePositiveInt(req.params.id);
    if (!requestId) throw new AppError(400, 'Invalid MFA reset request ID.', 'VALIDATION_ERROR');
    const reason = sanitizeString(req.body?.reason, { maxLength: 255 });
    if (!reason || reason.length < 3) {
      throw new AppError(400, 'A mandatory cancellation reason (3+ characters) is required.', 'VALIDATION_ERROR');
    }
    const reset_request = await mfaService.cancelMfaResetRequest({
      requestId,
      reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data: { reset_request } });
  } catch (err) {
    return next(err);
  }
}

async function executeMfaResetRequest(req, res, next) {
  try {
    const requestId = parsePositiveInt(req.params.id);
    if (!requestId) throw new AppError(400, 'Invalid MFA reset request ID.', 'VALIDATION_ERROR');
    const data = await mfaService.executeMfaResetRequest({
      requestId,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function sessionPing(req, res) {
  return res.status(200).json({
    success: true,
    data: { idle_timeout_minutes: req.user.idle_timeout_minutes || 30 },
  });
}

module.exports = {
  login,
  verifyMfaLogin,
  getCurrentUser,
  logout,
  getMfaStatus,
  beginMfaEnrollment,
  confirmMfaEnrollment,
  regenerateRecoveryCodes,
  adminResetMfa,
  listMfaResetRequests,
  createMfaResetRequest,
  approveMfaResetRequest,
  rejectMfaResetRequest,
  cancelMfaResetRequest,
  executeMfaResetRequest,
  sessionPing,
};
