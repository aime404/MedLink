const { pool } = require('../config/db');

const ALLOWED_ACTIONS = new Set([
  'create',
  'update',
  'delete',
  'login',
  'view',
  'export',
  'print',
  'reopen',
]);

const SENSITIVE_REPORT_ACTIONS = new Set(['view', 'export', 'print']);

const SENSITIVE_KEYS = new Set([
  'password',
  'password_hash',
  'passwordhash',
  'new_password',
  'newpassword',
  'current_password',
  'currentpassword',
  'confirm_password',
  'confirmpassword',
  'token',
  'access_token',
  'refresh_token',
  'jwt',
  'authorization',
  'secret',
  'card_number',
  'policy_number',
  'principal_member_number',
  'dependant_number',
]);

function redactSensitive(value) {
  if (value === null || value === undefined) {
    return null;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitive(item));
  }
  if (typeof value === 'object') {
    const sanitized = {};
    for (const [key, val] of Object.entries(value)) {
      if (SENSITIVE_KEYS.has(key.toLowerCase())) {
        continue;
      }
      sanitized[key] = redactSensitive(val);
    }
    return sanitized;
  }
  return value;
}

function serializeJson(value) {
  if (value === null || value === undefined) {
    return null;
  }
  return JSON.stringify(redactSensitive(value));
}

function extractRequestMeta(req) {
  if (!req) {
    return {};
  }
  const userAgent = typeof req.headers?.['user-agent'] === 'string'
    ? req.headers['user-agent'].slice(0, 200)
    : null;

  return {
    ip: req.ip || req.socket?.remoteAddress || null,
    user_agent: userAgent,
  };
}

/**
 * Append-only audit writer aligned with the existing medlink.audit_logs schema.
 * Accepts userId = null for unauthenticated events (e.g., unknown-email failed login).
 * Never stores passwords, tokens, or sensitive credentials.
 *
 * Connection handling:
 * - When a transactional connection is supplied (`Boolean(connection) === true`),
 *   validation or DB errors are rethrown so the enclosing transaction rolls back atomically.
 * - When no connection is supplied (`null` or `undefined`), errors are logged server-side
 *   without crashing authentication or security-event flows.
 */
async function logAuditEvent(
  {
    userId = null,
    action,
    tableName = null,
    recordId = null,
    oldValue = null,
    newValue = null,
    reason = null,
  },
  connection = null,
  { throwOnError = false } = {}
) {
  const isTransactional = Boolean(connection);
  const mustThrow = isTransactional || Boolean(throwOnError);

  if (!ALLOWED_ACTIONS.has(action)) {
    const err = new Error(`Invalid audit action: ${action}`);
    if (mustThrow) {
      throw err;
    }
    console.error('[MEDLINK Audit] Rejected invalid audit action:', action);
    return;
  }

  const executor = isTransactional ? connection : pool;
  const safeReason = typeof reason === 'string' ? reason.slice(0, 255) : null;
  const safeTable = typeof tableName === 'string' ? tableName.slice(0, 60) : null;
  const safeUserId = Number.isInteger(Number(userId)) && Number(userId) > 0 ? Number(userId) : null;
  const safeRecordId = Number.isInteger(Number(recordId)) && Number(recordId) > 0 ? Number(recordId) : null;

  try {
    await executor.execute(
      `INSERT INTO audit_logs (user_id, action, table_name, record_id, old_value, new_value, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        safeUserId,
        action,
        safeTable,
        safeRecordId,
        serializeJson(oldValue),
        serializeJson(newValue),
        safeReason,
      ]
    );
  } catch (err) {
    if (mustThrow) {
      throw err;
    }
    // Non-transactional audit logging failures must not crash authentication flows.
    console.error('[MEDLINK Audit] Failed to write audit_logs entry:', err.code || err.message);
  }
}

async function logSensitiveReportEvent({
  userId,
  roles = [],
  action = 'view',
  reportType,
  tableName = 'financial_reports',
  facilityScope = null,
  departmentScope = null,
  filters = {},
  format = 'json',
  requestMeta = {},
}) {
  const normalizedAction = String(action || 'view').trim().toLowerCase();
  if (!SENSITIVE_REPORT_ACTIONS.has(normalizedAction)) {
    throw new Error(`Invalid sensitive report audit action: ${action}`);
  }
  await logAuditEvent(
    {
      userId,
      action: normalizedAction,
      tableName,
      recordId: userId,
      newValue: {
        report_type: reportType,
        roles,
        facility_scope: facilityScope,
        department_scope: departmentScope,
        filters,
        format,
        success: true,
        ...requestMeta,
      },
      reason: `Sensitive report ${normalizedAction}: ${reportType} (${format})`,
    },
    null,
    { throwOnError: true }
  );
}

module.exports = {
  logAuditEvent,
  logSensitiveReportEvent,
  extractRequestMeta,
  redactSensitive,
};
