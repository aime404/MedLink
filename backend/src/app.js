const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const env = require('./config/env');
const { verifyConnection } = require('./config/db');
const { apiRateLimiter } = require('./middleware/rateLimit.middleware');
const { notFoundHandler, errorHandler } = require('./middleware/error.middleware');
const authRoutes = require('./routes/auth.routes');
const adminRoutes = require('./routes/admin.routes');

const app = express();

// Only trust reverse proxy headers when explicitly configured for a known deployment proxy.
if (env.trustProxy !== false) {
  app.set('trust proxy', env.trustProxy);
}

app.use(helmet());
app.use(
  cors({
    origin: env.frontendOrigin,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })
);
app.use(express.json({ limit: '1mb' }));
app.use('/api', apiRateLimiter);

// Minimal health endpoint — does not expose database internals, versions, or error details.
app.get('/api/health', async (req, res) => {
  try {
    await verifyConnection();
    return res.status(200).json({ status: 'ok' });
  } catch (err) {
    console.error('[MEDLINK Health] Database connectivity check failed:', err.code || err.message);
    return res.status(503).json({ status: 'unavailable' });
  }
});

app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
