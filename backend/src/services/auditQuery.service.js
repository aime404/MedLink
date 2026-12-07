const { pool } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { escapeLikePattern } = require('../utils/validation');

const AUDIT_ACTIONS = ['create', 'update', 'delete', 'login', 'print', 'reopen'];

function safeParseJson(value) {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'object') {
    return value;
  }
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function formatAuditRow(row) {
  return {
    id: Number(row.id),
    user_id: row.user_id !== null ? Number(row.user_id) : null,
    actor: row.user_id !== null
      ? {
          id: Number(row.user_id),
          full_name: row.actor_full_name || null,
          email: row.actor_email || null,
        }
      : null,
    action: row.action,
    table_name: row.table_name || null,
    record_id: row.record_id !== null ? Number(row.record_id) : null,
    old_value: safeParseJson(row.old_value),
    new_value: safeParseJson(row.new_value),
    reason: row.reason || null,
    created_at: row.created_at,
  };
}

async function listAuditLogs({
  userId = null,
  action = null,
  tableName = null,
  recordId = null,
  from = null,
  to = null,
  search = null,
  page = 1,
  limit = 20,
  offset = 0,
} = {}) {
  const conditions = [];
  const params = [];

  if (userId !== null) {
    conditions.push('a.user_id = ?');
    params.push(userId);
  }
  if (action) {
    conditions.push('a.action = ?');
    params.push(action);
  }
  if (tableName) {
    conditions.push('a.table_name = ?');
    params.push(tableName);
  }
  if (recordId !== null) {
    conditions.push('a.record_id = ?');
    params.push(recordId);
  }
  if (from) {
    conditions.push('DATE(a.created_at) >= ?');
    params.push(from);
  }
  if (to) {
    conditions.push('DATE(a.created_at) <= ?');
    params.push(to);
  }
  if (search) {
    conditions.push(
      "(a.reason LIKE ? ESCAPE '\\\\' OR a.table_name LIKE ? ESCAPE '\\\\' OR u.full_name LIKE ? ESCAPE '\\\\' OR u.email LIKE ? ESCAPE '\\\\')"
    );
    const pattern = `%${escapeLikePattern(search)}%`;
    params.push(pattern, pattern, pattern, pattern);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const [[countRow]] = await pool.execute(
    `SELECT COUNT(*) AS total
     FROM audit_logs a
     LEFT JOIN users u ON u.id = a.user_id
     ${whereClause}`,
    params
  );

  const total = Number(countRow.total);
  const safeLimit = Math.max(1, Math.min(100, Math.trunc(Number(limit) || 20)));
  const safeOffset = Math.max(0, Math.trunc(Number(offset) || 0));

  const [rows] = await pool.execute(
    `SELECT
       a.id,
       a.user_id,
       u.full_name AS actor_full_name,
       u.email AS actor_email,
       a.action,
       a.table_name,
       a.record_id,
       a.old_value,
       a.new_value,
       a.reason,
       a.created_at
     FROM audit_logs a
     LEFT JOIN users u ON u.id = a.user_id
     ${whereClause}
     ORDER BY a.created_at DESC, a.id DESC
     LIMIT ${safeLimit} OFFSET ${safeOffset}`,
    params
  );

  return {
    items: rows.map(formatAuditRow),
    pagination: {
      page,
      limit: safeLimit,
      total,
      total_pages: total > 0 ? Math.ceil(total / safeLimit) : 0,
    },
  };
}

async function getAuditLogById(auditId) {
  const [rows] = await pool.execute(
    `SELECT
       a.id,
       a.user_id,
       u.full_name AS actor_full_name,
       u.email AS actor_email,
       a.action,
       a.table_name,
       a.record_id,
       a.old_value,
       a.new_value,
       a.reason,
       a.created_at
     FROM audit_logs a
     LEFT JOIN users u ON u.id = a.user_id
     WHERE a.id = ?
     LIMIT 1`,
    [auditId]
  );

  if (rows.length === 0) {
    throw new AppError(404, 'Audit log record not found.', 'AUDIT_LOG_NOT_FOUND');
  }

  return formatAuditRow(rows[0]);
}

module.exports = {
  AUDIT_ACTIONS,
  listAuditLogs,
  getAuditLogById,
};
