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
 * Verified Phase 3C Roles & Permissions APIs:
 * - GET    /api/admin/roles                          (roles.manage)
 * - GET    /api/admin/roles/:id                      (roles.manage; includes users if caller also has users.view)
 * - GET    /api/admin/roles/:id/users                (roles.manage AND users.view)
 * - POST   /api/admin/roles                          (roles.manage)
 * - PATCH  /api/admin/roles/:id                      (roles.manage)
 * - DELETE /api/admin/roles/:id                      (roles.manage)
 * - GET    /api/admin/permissions                    (permissions.manage; ?module_name=&search=)
 * - GET    /api/admin/roles/:id/permissions          (permissions.manage)
 * - PUT    /api/admin/roles/:id/permissions          (permissions.manage; { permission_ids, reason? })
 * - POST   /api/admin/roles/:id/permissions          (permissions.manage; { permission_ids, reason? })
 * - DELETE /api/admin/roles/:id/permissions/:permId  (permissions.manage; optional body { reason? })
 */

export async function listRoles() {
  const response = await apiClient.get('/admin/roles');
  return response.data?.data;
}

export async function getRoleById(roleId) {
  const response = await apiClient.get(`/admin/roles/${roleId}`);
  return response.data?.data?.role;
}

export async function getRoleUsers(roleId) {
  const response = await apiClient.get(`/admin/roles/${roleId}/users`);
  return response.data?.data;
}

export async function createRole({ name }) {
  const response = await apiClient.post('/admin/roles', { name });
  return response.data?.data?.role;
}

export async function renameRole(roleId, { name }) {
  const response = await apiClient.patch(`/admin/roles/${roleId}`, { name });
  return response.data?.data?.role;
}

export async function deleteRole(roleId) {
  const response = await apiClient.delete(`/admin/roles/${roleId}`);
  return response.data?.data;
}

export async function listPermissions(params = {}) {
  const response = await apiClient.get('/admin/permissions', {
    params: cleanParams(params),
  });
  return response.data?.data;
}

export async function getRolePermissions(roleId) {
  const response = await apiClient.get(`/admin/roles/${roleId}/permissions`);
  return response.data?.data;
}

export async function replaceRolePermissions(roleId, { permission_ids, reason }) {
  const payload = { permission_ids };
  if (reason && String(reason).trim() !== '') {
    payload.reason = String(reason).trim();
  }
  const response = await apiClient.put(`/admin/roles/${roleId}/permissions`, payload);
  return response.data?.data;
}

export async function assignRolePermissions(roleId, { permission_ids, reason }) {
  const payload = { permission_ids };
  if (reason && String(reason).trim() !== '') {
    payload.reason = String(reason).trim();
  }
  const response = await apiClient.post(`/admin/roles/${roleId}/permissions`, payload);
  return response.data?.data;
}

export async function removeRolePermission(roleId, permissionId, { reason } = {}) {
  const config = {};
  if (reason && String(reason).trim() !== '') {
    config.data = { reason: String(reason).trim() };
  }
  const response = await apiClient.delete(
    `/admin/roles/${roleId}/permissions/${permissionId}`,
    config
  );
  return response.data?.data;
}
