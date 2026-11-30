const env = require('./config/env');
const { verifyConnection, pool } = require('./config/db');
const app = require('./app');

async function startServer() {
  try {
    await verifyConnection();
    const server = app.listen(env.port, () => {
      console.log(`MEDLINK backend listening on port ${env.port} (${env.nodeEnv})`);
    });

    const shutdown = async (signal) => {
      console.log(`Received ${signal}. Shutting down MEDLINK backend...`);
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
