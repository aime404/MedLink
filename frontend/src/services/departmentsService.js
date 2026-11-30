import apiClient from './apiClient';

export const DEPARTMENT_TYPES = ['clinical', 'lab', 'imaging', 'pharmacy', 'admin'];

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
 * Verified Phase 3B Departments APIs:
 * - GET   /api/admin/departments            (authenticateUser; stats included for users.view / reports.view)
 * - GET   /api/admin/departments/:id        (requirePermission('users.view'))
 * - POST  /api/admin/departments            (requireAdmin)
 * - PATCH /api/admin/departments/:id        (requireAdmin)
 * - PATCH /api/admin/departments/:id/status (requireAdmin; accepts { is_active, reason? })
 */

export async function listDepartments(params = {}) {
  const response = await apiClient.get('/admin/departments', {
    params: cleanParams(params),
  });
  return response.data?.data;
}

export async function getDepartmentById(departmentId) {
  const response = await apiClient.get(`/admin/departments/${departmentId}`);
  return response.data?.data?.department;
}

export async function createDepartment({ name, type }) {
  const response = await apiClient.post('/admin/departments', { name, type });
  return response.data?.data?.department;
}

export async function updateDepartment(departmentId, { name, type }) {
  const payload = {};
  if (name !== undefined) payload.name = name;
  if (type !== undefined) payload.type = type;
  const response = await apiClient.patch(`/admin/departments/${departmentId}`, payload);
  return response.data?.data?.department;
}

export async function updateDepartmentStatus(departmentId, { is_active, reason }) {
  const payload = { is_active };
  if (reason && String(reason).trim() !== '') {
    payload.reason = String(reason).trim();
  }
  const response = await apiClient.patch(`/admin/departments/${departmentId}/status`, payload);
  return response.data?.data?.department;
}
