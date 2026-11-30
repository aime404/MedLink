const express = require('express');
const { loginRateLimiter } = require('../middleware/rateLimit.middleware');
const { authenticateUser } = require('../middleware/auth.middleware');
const authController = require('../controllers/auth.controller');

const router = express.Router();

router.post('/login', loginRateLimiter, authController.login);
router.get('/me', authenticateUser, authController.getCurrentUser);
router.post('/logout', authenticateUser, authController.logout);

module.exports = router;
