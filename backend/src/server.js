const env = require('./config/env');
const { verifyConnection, pool } = require('./config/db');
const app = require('./app');
const { startConsultationExpirationScheduler } = require('./services/consultationExpiration.service');
const { startInpatientBedBillingScheduler } = require('./services/inpatientBilling.service');
const { startAutomationScheduler } = require('./services/stage5fNotifications.service');

async function startServer() {
  try {
    await verifyConnection();
    const expirationScheduler = startConsultationExpirationScheduler();
    const bedBillingScheduler = startInpatientBedBillingScheduler();
    const automationScheduler = startAutomationScheduler();
    const server = app.listen(env.port, () => {
      console.log(`MEDLINK backend listening on port ${env.port} (${env.nodeEnv})`);
    });

    const shutdown = async (signal) => {
      console.log(`Received ${signal}. Shutting down MEDLINK backend...`);
      expirationScheduler.stop();
      bedBillingScheduler.stop();
      automationScheduler.stop();
      server.close(async () => {
        try {
          await pool.end();
        } finally {
          process.exit(0);
        }
      });
    };

    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  } catch (err) {
    console.error('Failed to start MEDLINK backend:', err.code || err.message);
    process.exit(1);
  }
}

startServer();
