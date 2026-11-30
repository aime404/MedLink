import apiClient from './apiClient';

function cleanParams(params = {}) {
  const cleaned = {};
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      cleaned[key] = value;
    }
  }
  return cleaned;
}

/**
 * Verified Phase 3B Audit Logs APIs (Strictly Read-Only):
 * - GET /api/admin/audit-logs     (audit.view)
 *   Query params: user_id, action, table_name, record_id, from, to, search, page, limit (1..100)
 * - GET /api/admin/audit-logs/:id (audit.view)
 */

export const AUDIT_ACTIONS = ['create', 'update', 'delete', 'login', 'print', 'reopen'];

export async function listAuditLogs(params = {}) {
  const response = await apiClient.get('/admin/audit-logs', {
    params: cleanParams(params),
  });
  return response.data?.data;
}

export async function getAuditLogById(auditId) {
  const response = await apiClient.get(`/admin/audit-logs/${auditId}`);
  return response.data?.data?.audit_log;
}
