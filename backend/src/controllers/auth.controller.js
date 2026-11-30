const { AppError } = require('../middleware/error.middleware');
const { validateEmail, validatePasswordInput } = require('../utils/validation');
const { extractRequestMeta } = require('../services/audit.service');
const { loginWithEmailPassword, recordLogout } = require('../services/auth.service');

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
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({
      success: true,
      data: {
        message:
          'Logout recorded. Please discard the access token on the client; stateless JWTs remain valid until expiry.',
      },
    });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  login,
  getCurrentUser,
  logout,
};
