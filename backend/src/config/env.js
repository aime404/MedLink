const path = require('path');
const crypto = require('crypto');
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

function resolveMfaEncryptionKey(nodeEnvVal, jwtSecretVal) {
  const raw = process.env.MFA_ENCRYPTION_KEY;
  if (nodeEnvVal === 'production') {
    if (!raw || !/^[0-9a-fA-F]{64}$/.test(raw)) {
      throw new Error(
        'FATAL: MFA_ENCRYPTION_KEY must be set to a 64-character hexadecimal string (32 bytes) in production.'
      );
    }
    return Buffer.from(raw, 'hex');
  }
  if (raw !== undefined && raw !== '') {
    if (!/^[0-9a-fA-F]{64}$/.test(raw)) {
      throw new Error(
        'FATAL: MFA_ENCRYPTION_KEY must be a 64-character hexadecimal string (32 bytes) when provided.'
      );
    }
    return Buffer.from(raw, 'hex');
  }
  return crypto.scryptSync(jwtSecretVal, 'medlink-mfa-totp-v1', 32);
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
  mfa: {
    encryptionKey: resolveMfaEncryptionKey(nodeEnv, jwtSecret),
    issuer: 'MEDLINK',
    totpWindow: 1,
    challengeTtlSeconds: 300,
  },
  auth: {
    idleTimeoutMinutes: Math.max(1, Number(process.env.IDLE_TIMEOUT_MINUTES) || 30),
  },
};

module.exports = env;
