const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

function parseTrustProxy(rawValue) {
  if (!rawValue || rawValue === 'false' || rawValue === '0') {
    return false;
  }
  if (rawValue === 'true') {
    return true;
  }
  const numeric = Number(rawValue);
  if (Number.isInteger(numeric) && numeric > 0) {
    return numeric;
  }
  return rawValue;
}

const jwtSecret = process.env.JWT_SECRET || '';
if (Buffer.byteLength(jwtSecret, 'utf8') < 32 || jwtSecret.includes('REPLACE_WITH')) {
  throw new Error(
    'FATAL: JWT_SECRET must be set to a strong random secret of at least 32 bytes.'
  );
}

const nodeEnv = process.env.NODE_ENV || 'development';
const dbName = process.env.DB_NAME || '';
if (!dbName) {
  throw new Error('FATAL: DB_NAME environment variable is required.');
}
if (nodeEnv !== 'production' && dbName.trim().toLowerCase() === 'medlink') {
  throw new Error(
    'FATAL: Refusing to connect to production database "medlink" when NODE_ENV !== "production". Use DB_NAME=medlink_test for development/testing.'
  );
}

const env = {
  nodeEnv,
  port: Number(process.env.PORT) || 5000,
  frontendOrigin: process.env.FRONTEND_ORIGIN || 'http://localhost:5173',
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: dbName,
    connectionLimit: Number(process.env.DB_CONNECTION_LIMIT) || 10,
  },
  jwt: {
    secret: jwtSecret,
    expiresIn: process.env.JWT_EXPIRES_IN || '8h',
    algorithm: 'HS256',
  },
};

module.exports = env;
