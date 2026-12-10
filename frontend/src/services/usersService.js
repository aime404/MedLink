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
 * Verified Phase 3D User Management APIs:
 * - GET    /api/admin/users                    (users.view)
 * - GET    /api/admin/users/:id                (users.view)
 * - POST   /api/admin/users                    (users.create AND roles.manage)
 * - PATCH  /api/admin/users/:id                (users.update)
 * - PATCH  /api/admin/users/:id/status         (users.deactivate)
 * - PUT    /api/admin/users/:id/roles          (users.update AND roles.manage)
 * - POST   /api/admin/users/:id/roles          (users.update AND roles.manage)
 * - DELETE /api/admin/users/:id/roles/:roleId  (users.update AND roles.manage)
 * - POST   /api/admin/users/:id/reset-password (users.update)
 */

export async function listUsers(params = {}) {
  const response = await apiClient.get('/admin/users', {
    params: cleanParams(params),
  });
  return response.data?.data;
}

export async function getUserById(userId) {
  const response = await apiClient.get(`/admin/users/${userId}`);
  return response.data?.data?.user;
}

export async function createUser({
  full_name,
  email,
  password,
  department_id,
  license_no,
  role_ids,
}) {
  const payload = {
    full_name,
    email,
    password,
    role_ids,
  };
  if (department_id !== '' && department_id !== null && department_id !== undefined) {
    payload.department_id = Number(department_id);
  }
  if (license_no && String(license_no).trim() !== '') {
    payload.license_no = String(license_no).trim();
  }
  const response = await apiClient.post('/admin/users', payload);
  return response.data?.data?.user;
}

export async function updateUser(userId, { full_name, email, department_id, license_no }) {
  const payload = {};
  if (full_name !== undefined) payload.full_name = full_name;
  if (email !== undefined) payload.email = email;
  if (department_id !== undefined) {
    payload.department_id =
      department_id === '' || department_id === null ? null : Number(department_id);
  }
  if (license_no !== undefined) {
    payload.license_no =
      license_no === '' || license_no === null ? null : String(license_no).trim();
  }
  const response = await apiClient.patch(`/admin/users/${userId}`, payload);
  return response.data?.data?.user;
}

export async function updateUserStatus(userId, { is_active, reason }) {
  const payload = { is_active };
  if (reason && String(reason).trim() !== '') {
    payload.reason = String(reason).trim();
  }
  const response = await apiClient.patch(`/admin/users/${userId}/status`, payload);
  return response.data?.data?.user;
}

export async function replaceUserRoles(userId, { role_ids, assignments, reason }) {
  const payload = {};
  if (Array.isArray(assignments) && assignments.length > 0) {
    payload.assignments = assignments;
  } else {
    payload.role_ids = role_ids;
  }
  if (reason && String(reason).trim() !== '') {
    payload.reason = String(reason).trim();
  }
  const response = await apiClient.put(`/admin/users/${userId}/roles`, payload);
  return response.data?.data?.user;
}

export async function assignScopedUserRole(
  userId,
  { role_id, scope_type, facility_id, department_id, starts_at, expires_at, reason }
) {
  const payload = {
    role_id: Number(role_id),
    scope_type: scope_type || 'unassigned',
    facility_id: facility_id ? Number(facility_id) : null,
    department_id: department_id ? Number(department_id) : null,
    starts_at: starts_at || null,
    expires_at: expires_at || null,
  };
  if (reason && String(reason).trim() !== '') {
    payload.reason = String(reason).trim();
  }
  const response = await apiClient.post(`/admin/users/${userId}/roles`, payload);
  return response.data?.data?.user;
}

export async function updateUserRoleAssignmentStatus(userId, assignmentId, { is_active, reason }) {
  const payload = { is_active: Boolean(is_active) };
  if (reason && String(reason).trim() !== '') {
    payload.reason = String(reason).trim();
  }
  const response = await apiClient.patch(
    `/admin/users/${userId}/role-assignments/${assignmentId}/status`,
    payload
  );
  return response.data?.data?.user;
}

export async function removeUserRoleAssignment(userId, assignmentId, { reason } = {}) {
  const config = {};
  if (reason && String(reason).trim() !== '') {
    config.data = { reason: String(reason).trim() };
  }
  const response = await apiClient.delete(
    `/admin/users/${userId}/role-assignments/${assignmentId}`,
    config
  );
  return response.data?.data?.user;
}

export async function resetUserPassword(userId, { new_password, reason }) {
  const payload = { new_password };
  if (reason && String(reason).trim() !== '') {
    payload.reason = String(reason).trim();
  }
  const response = await apiClient.post(`/admin/users/${userId}/reset-password`, payload);
  return response.data?.data;
}

export async function listRolesForSelection() {
  const response = await apiClient.get('/admin/roles');
  return response.data?.data?.roles || [];
}
