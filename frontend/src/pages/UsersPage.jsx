import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Edit3,
  Eye,
  KeyRound,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasAllPermissions, hasPermission } from '../utils/permissions';
import { createMfaResetRequest } from '../services/authService';
import {
  assignScopedUserRole,
  createUser,
  getUserById,
  listRolesForSelection,
  listUsers,
  removeUserRoleAssignment,
  resetUserPassword,
  updateUser,
  updateUserRoleAssignmentStatus,
  updateUserStatus,
} from '../services/usersService';
import { listDepartments } from '../services/departmentsService';
import { listFacilities } from '../services/rolesPermissionsService';
import { normalizeApiError } from '../services/apiClient';
import { formatDateTime, formatNumber } from '../utils/formatters';
import { formatAssignmentScope, getAssignmentStatusBadge } from '../utils/rolesHelpers';
import StatCard from '../components/common/StatCard';
import StatusBadge from '../components/common/StatusBadge';
import Pagination from '../components/common/Pagination';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import EmptyState from '../components/common/EmptyState';
import ConfirmationModal from '../components/common/ConfirmationModal';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validateStrongPassword(pwd) {
  if (!pwd || pwd.length < 8 || pwd.length > 128) {
    return 'Password must be between 8 and 128 characters.';
  }
  if (!/[A-Za-z]/.test(pwd) || !/\d/.test(pwd)) {
    return 'Password must include at least one letter and one number.';
  }
  return null;
}

export default function UsersPage() {
  const { user: currentUser } = useAuth();
  const canCreate = hasAllPermissions(currentUser, ['users.create', 'roles.manage']);
  const canUpdate = hasPermission(currentUser, 'users.update');
  const canDeactivate = hasPermission(currentUser, 'users.deactivate');
  const canManageRoles = hasAllPermissions(currentUser, ['users.update', 'roles.manage']);
  const canListRoles = hasPermission(currentUser, 'roles.manage');

  // Reference options (departments, facilities & roles)
  const [departments, setDepartments] = useState([]);
  const [facilities, setFacilities] = useState([]);
  const [roles, setRoles] = useState([]);

  // Filters & pagination
  const [filters, setFilters] = useState({
    search: '',
    role_id: '',
    department_id: '',
    is_active: '',
    page: 1,
    limit: 10,
  });
  const [draftSearch, setDraftSearch] = useState('');
  const [draftRole, setDraftRole] = useState('');
  const [draftDept, setDraftDept] = useState('');
  const [draftStatus, setDraftStatus] = useState('');

  // List state
  const [users, setUsers] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 10, total: 0, total_pages: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [successNotice, setSuccessNotice] = useState(null);

  // Create modal
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({
    full_name: '',
    email: '',
    password: '',
    department_id: '',
    license_no: '',
    role_ids: [],
  });
  const [createError, setCreateError] = useState(null);
  const [createSubmitting, setCreateSubmitting] = useState(false);

  // Edit profile modal
  const [editTarget, setEditTarget] = useState(null);
  const [editForm, setEditForm] = useState({
    full_name: '',
    email: '',
    department_id: '',
    license_no: '',
  });
  const [editError, setEditError] = useState(null);
  const [editSubmitting, setEditSubmitting] = useState(false);

  // Manage scoped role assignments modal
  const [rolesTarget, setRolesTarget] = useState(null);
  const [rolesDetail, setRolesDetail] = useState(null);
  const [rolesLoading, setRolesLoading] = useState(false);
  const [newAssignForm, setNewAssignForm] = useState({
    role_id: '',
    scope_type: 'unassigned',
    facility_id: '',
    department_id: '',
    starts_at: '',
    expires_at: '',
    reason: '',
  });
  const [rolesError, setRolesError] = useState(null);
  const [rolesSubmitting, setRolesSubmitting] = useState(false);

  // Reset password modal
  const [resetTarget, setResetTarget] = useState(null);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [resetReason, setResetReason] = useState('');
  const [resetError, setResetError] = useState(null);
  const [resetSubmitting, setResetSubmitting] = useState(false);

  // Detail modal
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(null);
  const [detailUser, setDetailUser] = useState(null);

  // Status confirmation modal
  const [statusTarget, setStatusTarget] = useState(null);
  const [statusSubmitting, setStatusSubmitting] = useState(false);
  const [statusError, setStatusError] = useState(null);

  // Load reference dropdowns once
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const [deptRes, facRes] = await Promise.all([
          listDepartments(),
          listFacilities({ activeOnly: true }).catch(() => ({ facilities: [] })),
        ]);
        if (mounted) {
          setDepartments(deptRes?.departments || []);
          setFacilities(facRes?.facilities || []);
        }
      } catch {
        // Non-blocking
      }
      if (canListRoles) {
        try {
          const roleList = await listRolesForSelection();
          if (mounted) setRoles(roleList);
        } catch {
          // Non-blocking
        }
      }
    })();
    return () => {
      mounted = false;
    };
  }, [canListRoles]);

  const loadUsers = useCallback(async (activeFilters) => {
    setLoading(true);
    setError(null);
    try {
      const result = await listUsers(activeFilters);
      setUsers(result?.items || []);
      setPagination(
        result?.pagination || { page: activeFilters.page, limit: activeFilters.limit, total: 0, total_pages: 0 }
      );
    } catch (err) {
      setError(normalizeApiError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadUsers(filters);
  }, [filters, loadUsers]);

  const handleApplyFilters = (e) => {
    e.preventDefault();
    setFilters((prev) => ({
      ...prev,
      search: draftSearch.trim(),
      role_id: draftRole,
      department_id: draftDept,
      is_active: draftStatus,
      page: 1,
    }));
  };

  const handleResetFilters = () => {
    setDraftSearch('');
    setDraftRole('');
    setDraftDept('');
    setDraftStatus('');
    setFilters({
      search: '',
      role_id: '',
      department_id: '',
      is_active: '',
      page: 1,
      limit: 10,
    });
  };

  // Create Staff
  const openCreateModal = () => {
    setCreateForm({
      full_name: '',
      email: '',
      password: '',
      department_id: '',
      license_no: '',
      role_ids: [],
    });
    setCreateError(null);
    setCreateOpen(true);
  };

  const toggleCreateRole = (roleId) => {
    setCreateForm((prev) => ({
      ...prev,
      role_ids: prev.role_ids.includes(roleId)
        ? prev.role_ids.filter((id) => id !== roleId)
        : [...prev.role_ids, roleId],
    }));
  };

  const handleCreateSubmit = async (e) => {
    e.preventDefault();
    setCreateError(null);

    const fullName = createForm.full_name.trim();
    const email = createForm.email.trim().toLowerCase();
    if (fullName.length < 2 || fullName.length > 120) {
      setCreateError('Full name must be between 2 and 120 characters.');
      return;
    }
    if (!EMAIL_REGEX.test(email)) {
      setCreateError('A valid email address is required.');
      return;
    }
    const pwdErr = validateStrongPassword(createForm.password);
    if (pwdErr) {
      setCreateError(pwdErr);
      return;
    }
    if (createForm.role_ids.length === 0) {
      setCreateError('Select at least one role for the staff member.');
      return;
    }

    setCreateSubmitting(true);
    try {
      const created = await createUser({
        full_name: fullName,
        email,
        password: createForm.password,
        department_id: createForm.department_id,
        license_no: createForm.license_no,
        role_ids: createForm.role_ids,
      });
      setCreateForm((prev) => ({ ...prev, password: '' }));
      setCreateOpen(false);
      setSuccessNotice(`Staff account "${created.full_name}" (${created.email}) created successfully.`);
      await loadUsers(filters);
    } catch (err) {
      setCreateError(normalizeApiError(err).message);
    } finally {
      setCreateSubmitting(false);
    }
  };

  // Edit Profile
  const openEditModal = (u) => {
    setEditTarget(u);
    setEditForm({
      full_name: u.full_name || '',
      email: u.email || '',
      department_id: u.department_id ? String(u.department_id) : '',
      license_no: u.license_no || '',
    });
    setEditError(null);
  };

  const handleEditSubmit = async (e) => {
    e.preventDefault();
    if (!editTarget) return;
    setEditError(null);

    const fullName = editForm.full_name.trim();
    const email = editForm.email.trim().toLowerCase();
    if (fullName.length < 2 || fullName.length > 120) {
      setEditError('Full name must be between 2 and 120 characters.');
      return;
    }
    if (!EMAIL_REGEX.test(email)) {
      setEditError('A valid email address is required.');
      return;
    }

    setEditSubmitting(true);
    try {
      const updated = await updateUser(editTarget.id, {
        full_name: fullName,
        email,
        department_id: editForm.department_id,
        license_no: editForm.license_no,
      });
      setEditTarget(null);
      setSuccessNotice(`Profile for "${updated.full_name}" updated successfully.`);
      await loadUsers(filters);
    } catch (err) {
      setEditError(normalizeApiError(err).message);
    } finally {
      setEditSubmitting(false);
    }
  };

  // Manage Scoped Role Assignments
  const loadRolesModalDetail = async (userId) => {
    setRolesLoading(true);
    setRolesError(null);
    try {
      const fullUser = await getUserById(userId);
      setRolesDetail(fullUser);
    } catch (err) {
      setRolesError(normalizeApiError(err).message);
    } finally {
      setRolesLoading(false);
    }
  };

  const openRolesModal = (u) => {
    setRolesTarget(u);
    setRolesDetail(null);
    setRolesError(null);
    setNewAssignForm({
      role_id: roles[0]?.id ? String(roles[0].id) : '',
      scope_type: 'unassigned',
      facility_id: facilities.length === 1 ? String(facilities[0].id) : '',
      department_id: '',
      starts_at: '',
      expires_at: '',
      reason: '',
    });
    loadRolesModalDetail(u.id);
  };

  const handleAssignScopedRole = async (e) => {
    e.preventDefault();
    if (!rolesTarget) return;
    setRolesError(null);

    if (!newAssignForm.role_id) {
      setRolesError('Select a role to assign.');
      return;
    }
    if (newAssignForm.scope_type === 'department' && !newAssignForm.department_id) {
      setRolesError('Select a department for department-scoped assignment.');
      return;
    }
    if (newAssignForm.scope_type === 'facility' && !newAssignForm.facility_id) {
      setRolesError('Select an active facility for facility-scoped assignment (or choose Unassigned while facility identity is pending).');
      return;
    }

    setRolesSubmitting(true);
    try {
      const updated = await assignScopedUserRole(rolesTarget.id, {
        role_id: Number(newAssignForm.role_id),
        scope_type: newAssignForm.scope_type,
        facility_id:
          newAssignForm.scope_type === 'facility' || newAssignForm.scope_type === 'department'
            ? newAssignForm.facility_id || null
            : null,
        department_id:
          newAssignForm.scope_type === 'department' ? newAssignForm.department_id || null : null,
        starts_at: newAssignForm.starts_at || null,
        expires_at: newAssignForm.expires_at || null,
        reason: newAssignForm.reason,
      });
      setRolesDetail(updated);
      setNewAssignForm((prev) => ({ ...prev, reason: '', starts_at: '', expires_at: '' }));
      setSuccessNotice(`Scoped role assignment added for "${updated.full_name}" (${updated.roles.join(', ')}).`);
      await loadUsers(filters);
    } catch (err) {
      setRolesError(normalizeApiError(err).message);
    } finally {
      setRolesSubmitting(false);
    }
  };

  const handleToggleAssignmentStatus = async (assignment) => {
    if (!rolesTarget || !assignment?.id) return;
    setRolesError(null);
    setRolesSubmitting(true);
    try {
      const updated = await updateUserRoleAssignmentStatus(rolesTarget.id, assignment.id, {
        is_active: !assignment.is_active,
        reason: assignment.is_active
          ? `Deactivated scoped "${assignment.role_name}" assignment`
          : `Re-activated scoped "${assignment.role_name}" assignment`,
      });
      setRolesDetail(updated);
      setSuccessNotice(`Assignment status updated for "${updated.full_name}".`);
      await loadUsers(filters);
    } catch (err) {
      setRolesError(normalizeApiError(err).message);
    } finally {
      setRolesSubmitting(false);
    }
  };

  const handleRemoveAssignment = async (assignment) => {
    if (!rolesTarget || !assignment?.id) return;
    setRolesError(null);
    setRolesSubmitting(true);
    try {
      const updated = await removeUserRoleAssignment(rolesTarget.id, assignment.id, {
        reason: `Removed "${assignment.role_name}" assignment`,
      });
      setRolesDetail(updated);
      setSuccessNotice(`Assignment removed from "${updated.full_name}".`);
      await loadUsers(filters);
    } catch (err) {
      setRolesError(normalizeApiError(err).message);
    } finally {
      setRolesSubmitting(false);
    }
  };

  // Reset Password
  const openResetModal = (u) => {
    setResetTarget(u);
    setNewPassword('');
    setConfirmPassword('');
    setResetReason('');
    setResetError(null);
  };

  const handleResetSubmit = async (e) => {
    e.preventDefault();
    if (!resetTarget) return;
    setResetError(null);

    const pwdErr = validateStrongPassword(newPassword);
    if (pwdErr) {
      setResetError(pwdErr);
      return;
    }
    if (newPassword !== confirmPassword) {
      setResetError('Passwords do not match.');
      return;
    }

    setResetSubmitting(true);
    try {
      await resetUserPassword(resetTarget.id, {
        new_password: newPassword,
        reason: resetReason,
      });
      const targetName = resetTarget.full_name;
      setNewPassword('');
      setConfirmPassword('');
      setResetTarget(null);
      setSuccessNotice(`Password securely reset for "${targetName}".`);
    } catch (err) {
      setResetError(normalizeApiError(err).message);
    } finally {
      setResetSubmitting(false);
    }
  };

  // User Detail Modal
  const openDetailModal = async (userId) => {
    setDetailOpen(true);
    setDetailLoading(true);
    setDetailError(null);
    setDetailUser(null);
    try {
      const u = await getUserById(userId);
      setDetailUser(u);
    } catch (err) {
      setDetailError(normalizeApiError(err));
    } finally {
      setDetailLoading(false);
    }
  };

  // Status toggle confirmation
  const handleConfirmStatus = async (reason) => {
    if (!statusTarget) return;
    setStatusSubmitting(true);
    setStatusError(null);
    try {
      const updated = await updateUserStatus(statusTarget.id, {
        is_active: !statusTarget.is_active,
        reason,
      });
      setStatusTarget(null);
      setSuccessNotice(
        `Account "${updated.full_name}" ${updated.is_active ? 'activated' : 'deactivated'} successfully.`
      );
      await loadUsers(filters);
    } catch (err) {
      setStatusError(normalizeApiError(err).message);
    } finally {
      setStatusSubmitting(false);
    }
  };

  const activeOnPage = users.filter((u) => u.is_active).length;
  const inactiveOnPage = users.length - activeOnPage;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-bold text-slate-900">User Management</h2>
          <p className="mt-1 text-sm text-slate-600">
            Manage hospital staff accounts, department assignments, roles, account status, and password resets.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => loadUsers(filters)}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {canCreate && (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-blue-700"
            >
              <UserPlus className="h-4 w-4" />
              Register Staff
            </button>
          )}
        </div>
      </div>

      {/* Success Banner */}
      {successNotice && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            <span>{successNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessNotice(null)}
            aria-label="Dismiss notification"
            className="rounded p-1 text-emerald-700 hover:bg-emerald-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Summary KPIs */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Matching Staff" value={formatNumber(pagination.total)} icon={Users} tone="blue" />
        <StatCard label="Active (This Page)" value={formatNumber(activeOnPage)} icon={UserCheck} tone="emerald" />
        <StatCard label="Inactive (This Page)" value={formatNumber(inactiveOnPage)} icon={Power} tone="slate" />
        <StatCard
          label="Configured Roles"
          value={canListRoles ? formatNumber(roles.length) : '—'}
          icon={Shield}
          tone="indigo"
        />
      </div>

      {/* Search & Filter Bar */}
      <form
        onSubmit={handleApplyFilters}
        className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label htmlFor="user-search" className="block text-xs font-medium text-slate-600">
              Search Staff
            </label>
            <div className="relative mt-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                id="user-search"
                type="text"
                maxLength={100}
                value={draftSearch}
                onChange={(e) => setDraftSearch(e.target.value)}
                placeholder="Name, email, license..."
                className="block w-full rounded-lg border border-slate-300 py-1.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>

          <div>
            <label htmlFor="user-role" className="block text-xs font-medium text-slate-600">
              Role
            </label>
            <select
              id="user-role"
              value={draftRole}
              onChange={(e) => setDraftRole(e.target.value)}
              disabled={!canListRoles}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 disabled:bg-slate-50 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">All roles</option>
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="user-dept" className="block text-xs font-medium text-slate-600">
              Department
            </label>
            <select
              id="user-dept"
              value={draftDept}
              onChange={(e) => setDraftDept(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">All departments</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="user-status" className="block text-xs font-medium text-slate-600">
              Account Status
            </label>
            <select
              id="user-status"
              value={draftStatus}
              onChange={(e) => setDraftStatus(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">All statuses</option>
              <option value="true">Active</option>
              <option value="false">Inactive</option>
            </select>
          </div>

          <div className="flex items-end gap-2">
            <button
              type="submit"
              className="flex-1 rounded-lg bg-blue-600 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-blue-700"
            >
              Filter
            </button>
            <button
              type="button"
              onClick={handleResetFilters}
              className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset
            </button>
          </div>
        </div>
      </form>

      {/* Directory Table */}
      {loading && users.length === 0 ? (
        <LoadingSpinner label="Loading staff directory..." />
      ) : error ? (
        <ErrorState
          title="Unable to Load Users"
          message={error.message}
          onRetry={() => loadUsers(filters)}
        />
      ) : users.length === 0 ? (
        <EmptyState
          title="No staff accounts found"
          description="No users match your current search or filter criteria."
          icon={Users}
        />
      ) : (
        <section className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50">
                <tr className="text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <th className="px-5 py-3">Staff Member</th>
                  <th className="px-5 py-3">Department</th>
                  <th className="px-5 py-3">Roles</th>
                  <th className="px-5 py-3">License</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {users.map((u) => {
                  const isSelf = Number(currentUser?.id) === Number(u.id);
                  return (
                    <tr key={u.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="px-5 py-3.5">
                        <div className="font-semibold text-slate-900">
                          {u.full_name}
                          {isSelf && (
                            <span className="ml-2 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                              You
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500">{u.email}</div>
                      </td>
                      <td className="px-5 py-3.5 text-slate-700">
                        {u.department_name || 'Unassigned'}
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex flex-wrap gap-1">
                          {(u.roles || []).map((r) => (
                            <span
                              key={r}
                              className="inline-flex rounded-md bg-blue-50 px-2 py-0.5 text-xs font-medium capitalize text-blue-700"
                            >
                              {r}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="px-5 py-3.5 text-xs text-slate-600">
                        {u.license_no || '—'}
                      </td>
                      <td className="px-5 py-3.5">
                        <StatusBadge
                          label={u.is_active ? 'Active' : 'Inactive'}
                          tone={u.is_active ? 'active' : 'inactive'}
                        />
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => openDetailModal(u.id)}
                            title="View staff profile"
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span>View</span>
                          </button>
                          {canUpdate && (
                            <button
                              type="button"
                              onClick={() => openEditModal(u)}
                              title="Edit profile"
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                              <span>Edit</span>
                            </button>
                          )}
                          {canManageRoles && (
                            <button
                              type="button"
                              onClick={() => openRolesModal(u)}
                              title="Assign roles"
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-50"
                            >
                              <Shield className="h-3.5 w-3.5" />
                              <span>Roles</span>
                            </button>
                          )}
                          {canUpdate && (
                            <button
                              type="button"
                              onClick={() => openResetModal(u)}
                              title="Reset password"
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-amber-700 hover:bg-amber-50"
                            >
                              <KeyRound className="h-3.5 w-3.5" />
                              <span>Reset</span>
                            </button>
                          )}
                          {isAdmin && !isSelf && (
                            <button
                              type="button"
                              onClick={async () => {
                                const reason = window.prompt(`Enter documented reason to reset MFA for ${u.full_name} (5+ chars):`);
                                if (!reason || reason.trim().length < 5) return;
                                try {
                                  await createMfaResetRequest(u.id, reason.trim());
                                  setActionSuccess(`MFA reset request submitted for "${u.full_name}" (requires independent Managing Director approval).`);
                                } catch (err) {
                                  setActionError(normalizeApiError(err).message);
                                }
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            >
                              Reset MFA
                            </button>
                          )}
                          {canDeactivate && (
                            <button
                              type="button"
                              disabled={isSelf && u.is_active}
                              onClick={() => {
                                setStatusError(null);
                                setStatusTarget(u);
                              }}
                              title={
                                isSelf && u.is_active
                                  ? 'Administrators cannot deactivate their own account'
                                  : u.is_active
                                    ? 'Deactivate account'
                                    : 'Activate account'
                              }
                              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-40 ${
                                u.is_active
                                  ? 'border-red-200 bg-white text-red-600 hover:bg-red-50'
                                  : 'border-emerald-200 bg-white text-emerald-700 hover:bg-emerald-50'
                              }`}
                            >
                              <Power className="h-3.5 w-3.5" />
                              <span>{u.is_active ? 'Deactivate' : 'Activate'}</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <Pagination
            page={pagination.page}
            limit={pagination.limit}
            total={pagination.total}
            totalPages={pagination.total_pages}
            onPageChange={(nextPage) => setFilters((prev) => ({ ...prev, page: nextPage }))}
          />
        </section>
      )}

      {/* Create Staff Modal */}
      {createOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-slate-900/50" onClick={() => !createSubmitting && setCreateOpen(false)} />
          <div className="relative z-10 max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-4">
              <h3 className="text-base font-semibold text-slate-900">Register New Staff</h3>
              <button type="button" onClick={() => !createSubmitting && setCreateOpen(false)} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100">
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleCreateSubmit} noValidate className="mt-4 space-y-4">
              {createError && <div role="alert" className="rounded-lg bg-red-50 px-3.5 py-2.5 text-xs text-red-700">{createError}</div>}
              <div>
                <label className="block text-sm font-medium text-slate-700">Full Name *</label>
                <input
                  type="text"
                  maxLength={120}
                  value={createForm.full_name}
                  onChange={(e) => setCreateForm((p) => ({ ...p, full_name: e.target.value }))}
                  disabled={createSubmitting}
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700">Email Address *</label>
                <input
                  type="email"
                  maxLength={120}
                  value={createForm.email}
                  onChange={(e) => setCreateForm((p) => ({ ...p, email: e.target.value }))}
                  disabled={createSubmitting}
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700">Initial Password *</label>
                <input
                  type="password"
                  maxLength={128}
                  value={createForm.password}
                  onChange={(e) => setCreateForm((p) => ({ ...p, password: e.target.value }))}
                  disabled={createSubmitting}
                  placeholder="At least 8 chars, including a letter and a number"
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-sm font-medium text-slate-700">Department</label>
                  <select
                    value={createForm.department_id}
                    onChange={(e) => setCreateForm((p) => ({ ...p, department_id: e.target.value }))}
                    disabled={createSubmitting}
                    className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="">Unassigned</option>
                    {departments.map((d) => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700">License Number</label>
                  <input
                    type="text"
                    maxLength={50}
                    value={createForm.license_no}
                    onChange={(e) => setCreateForm((p) => ({ ...p, license_no: e.target.value }))}
                    disabled={createSubmitting}
                    placeholder="Optional"
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700">Assigned Roles *</label>
                <div className="mt-2 grid grid-cols-2 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                  {roles.map((r) => (
                    <label key={r.id} className="flex items-center gap-2 text-sm capitalize text-slate-700">
                      <input
                        type="checkbox"
                        checked={createForm.role_ids.includes(r.id)}
                        onChange={() => toggleCreateRole(r.id)}
                        disabled={createSubmitting}
                        className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                      <span>{r.name}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div className="flex justify-end gap-2.5 pt-2">
                <button type="button" disabled={createSubmitting} onClick={() => setCreateOpen(false)} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
                  Cancel
                </button>
                <button type="submit" disabled={createSubmitting} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60">
                  {createSubmitting ? 'Registering...' : 'Register Staff'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Profile Modal */}
      {editTarget && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-slate-900/50" onClick={() => !editSubmitting && setEditTarget(null)} />
          <div className="relative z-10 w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-4">
              <h3 className="text-base font-semibold text-slate-900">Edit Staff Profile</h3>
              <button type="button" onClick={() => !editSubmitting && setEditTarget(null)} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100">
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleEditSubmit} noValidate className="mt-4 space-y-4">
              {editError && <div role="alert" className="rounded-lg bg-red-50 px-3.5 py-2.5 text-xs text-red-700">{editError}</div>}
              <div>
                <label className="block text-sm font-medium text-slate-700">Full Name</label>
                <input
                  type="text"
                  maxLength={120}
                  value={editForm.full_name}
                  onChange={(e) => setEditForm((p) => ({ ...p, full_name: e.target.value }))}
                  disabled={editSubmitting}
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700">Email Address</label>
                <input
                  type="email"
                  maxLength={120}
                  value={editForm.email}
                  onChange={(e) => setEditForm((p) => ({ ...p, email: e.target.value }))}
                  disabled={editSubmitting}
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700">Department</label>
                <select
                  value={editForm.department_id}
                  onChange={(e) => setEditForm((p) => ({ ...p, department_id: e.target.value }))}
                  disabled={editSubmitting}
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="">Unassigned</option>
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700">License Number</label>
                <input
                  type="text"
                  maxLength={50}
                  value={editForm.license_no}
                  onChange={(e) => setEditForm((p) => ({ ...p, license_no: e.target.value }))}
                  disabled={editSubmitting}
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div className="flex justify-end gap-2.5 pt-2">
                <button type="button" disabled={editSubmitting} onClick={() => setEditTarget(null)} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
                  Cancel
                </button>
                <button type="submit" disabled={editSubmitting} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60">
                  {editSubmitting ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Manage Scoped Role Assignments Modal */}
      {rolesTarget && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-slate-900/50" onClick={() => !rolesSubmitting && setRolesTarget(null)} />
          <div className="relative z-10 flex max-h-[90vh] w-full max-w-3xl flex-col rounded-2xl border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Manage Role Assignments — {rolesTarget.full_name}
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  Assign multiple roles, bind optional facility or department scopes, configure validity dates, and review effective permissions.
                </p>
              </div>
              <button type="button" onClick={() => !rolesSubmitting && setRolesTarget(null)} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="overflow-y-auto px-6 py-5 space-y-5">
              {rolesError && (
                <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
                  {rolesError}
                </div>
              )}

              {rolesLoading ? (
                <LoadingSpinner label="Loading scoped role assignments..." />
              ) : (
                <>
                  {/* Existing Assignments */}
                  <div>
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Assigned Role Scopes ({rolesDetail?.role_assignments?.length || 0})
                    </h4>
                    {!rolesDetail?.role_assignments || rolesDetail.role_assignments.length === 0 ? (
                      <p className="mt-2 rounded-lg border border-dashed border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-500">
                        No role assignments found.
                      </p>
                    ) : (
                      <div className="mt-2 overflow-x-auto rounded-xl border border-slate-200">
                        <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                          <thead className="bg-slate-50 text-slate-500">
                            <tr>
                              <th className="px-3 py-2 font-semibold">Role</th>
                              <th className="px-3 py-2 font-semibold">Scope</th>
                              <th className="px-3 py-2 font-semibold">Validity Window</th>
                              <th className="px-3 py-2 font-semibold">Status</th>
                              <th className="px-3 py-2 text-right font-semibold">Actions</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 bg-white">
                            {rolesDetail.role_assignments.map((a) => {
                              const badge = getAssignmentStatusBadge(a);
                              return (
                                <tr key={a.id}>
                                  <td className="px-3 py-2.5">
                                    <p className="font-semibold text-slate-900">
                                      {a.role_display_name || a.role_name}
                                    </p>
                                    <p className="font-mono text-[11px] text-slate-400">
                                      {a.role_name}
                                      {a.granted_by_name ? ` · by ${a.granted_by_name}` : ''}
                                    </p>
                                  </td>
                                  <td className="px-3 py-2.5 text-slate-600">
                                    {formatAssignmentScope(a)}
                                  </td>
                                  <td className="px-3 py-2.5 text-slate-600">
                                    {a.starts_at || a.expires_at ? (
                                      <span>
                                        {a.starts_at ? formatDateTime(a.starts_at) : 'Immediate'} →{' '}
                                        {a.expires_at ? formatDateTime(a.expires_at) : 'No expiry'}
                                      </span>
                                    ) : (
                                      'Permanent'
                                    )}
                                  </td>
                                  <td className="px-3 py-2.5">
                                    <StatusBadge label={badge.label} tone={badge.tone} />
                                  </td>
                                  <td className="px-3 py-2.5 text-right whitespace-nowrap">
                                    <div className="inline-flex items-center gap-1">
                                      <button
                                        type="button"
                                        disabled={rolesSubmitting}
                                        onClick={() => handleToggleAssignmentStatus(a)}
                                        className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                                      >
                                        {a.is_active ? 'Deactivate' : 'Activate'}
                                      </button>
                                      <button
                                        type="button"
                                        disabled={rolesSubmitting}
                                        onClick={() => handleRemoveAssignment(a)}
                                        title="Remove role assignment"
                                        className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-white px-2 py-1 text-[11px] font-medium text-red-600 hover:bg-red-50 disabled:opacity-50"
                                      >
                                        <Trash2 className="h-3 w-3" />
                                        Remove
                                      </button>
                                    </div>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  {/* Add Scoped Role Assignment Form */}
                  <form
                    onSubmit={handleAssignScopedRole}
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3"
                  >
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                      Add Scoped Role Assignment
                    </h4>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <label className="block text-xs font-medium text-slate-700">Role *</label>
                        <select
                          value={newAssignForm.role_id}
                          onChange={(e) =>
                            setNewAssignForm((prev) => ({ ...prev, role_id: e.target.value }))
                          }
                          disabled={rolesSubmitting}
                          className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        >
                          <option value="">Select role...</option>
                          {roles.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.display_name || r.name} ({r.name})
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-700">Scope Type</label>
                        <select
                          value={newAssignForm.scope_type}
                          onChange={(e) =>
                            setNewAssignForm((prev) => ({ ...prev, scope_type: e.target.value }))
                          }
                          disabled={rolesSubmitting}
                          className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        >
                          <option value="unassigned">Unassigned (Safe / Pending Facility)</option>
                          <option value="department">Department-Scoped</option>
                          <option value="facility">Facility-Scoped</option>
                          <option value="org_wide">Organization-Wide</option>
                        </select>
                      </div>

                      {newAssignForm.scope_type === 'department' && (
                        <div>
                          <label className="block text-xs font-medium text-slate-700">Department *</label>
                          <select
                            value={newAssignForm.department_id}
                            onChange={(e) =>
                              setNewAssignForm((prev) => ({ ...prev, department_id: e.target.value }))
                            }
                            disabled={rolesSubmitting}
                            className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                          >
                            <option value="">Select department...</option>
                            {departments.map((d) => (
                              <option key={d.id} value={d.id}>
                                {d.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      {(newAssignForm.scope_type === 'facility' ||
                        newAssignForm.scope_type === 'department') && (
                        <div>
                          <label className="block text-xs font-medium text-slate-700">
                            Facility {newAssignForm.scope_type === 'facility' ? '*' : '(Optional)'}
                          </label>
                          {facilities.length === 0 ? (
                            <p className="mt-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-800">
                              Facility identity pending (facility_id stays unassigned).
                            </p>
                          ) : (
                            <select
                              value={newAssignForm.facility_id}
                              onChange={(e) =>
                                setNewAssignForm((prev) => ({ ...prev, facility_id: e.target.value }))
                              }
                              disabled={rolesSubmitting}
                              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                            >
                              <option value="">Unassigned Facility</option>
                              {facilities.map((f) => (
                                <option key={f.id} value={f.id}>
                                  {f.name} ({f.code})
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                      )}

                      <div>
                        <label className="block text-xs font-medium text-slate-700">
                          Start Date/Time (Optional)
                        </label>
                        <input
                          type="datetime-local"
                          value={newAssignForm.starts_at}
                          onChange={(e) =>
                            setNewAssignForm((prev) => ({ ...prev, starts_at: e.target.value }))
                          }
                          disabled={rolesSubmitting}
                          className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-700">
                          Expiry Date/Time (Optional)
                        </label>
                        <input
                          type="datetime-local"
                          value={newAssignForm.expires_at}
                          onChange={(e) =>
                            setNewAssignForm((prev) => ({ ...prev, expires_at: e.target.value }))
                          }
                          disabled={rolesSubmitting}
                          className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      </div>
                    </div>

                    <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                      <div className="flex-1">
                        <label className="block text-xs font-medium text-slate-700">
                          Audit Reason (Optional)
                        </label>
                        <input
                          type="text"
                          maxLength={255}
                          value={newAssignForm.reason}
                          onChange={(e) =>
                            setNewAssignForm((prev) => ({ ...prev, reason: e.target.value }))
                          }
                          disabled={rolesSubmitting}
                          placeholder="Reason recorded in audit log..."
                          className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={rolesSubmitting}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        {rolesSubmitting ? 'Saving...' : 'Assign Scoped Role'}
                      </button>
                    </div>
                  </form>

                  {/* Live Effective Permissions Preview */}
                  {rolesDetail && (
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                        Effective Live Permissions ({rolesDetail.permissions?.length || 0})
                      </p>
                      <div className="mt-2 max-h-36 overflow-y-auto rounded-lg border border-slate-200 bg-slate-50 p-2.5 flex flex-wrap gap-1.5">
                        {(rolesDetail.effective_permissions || []).length > 0
                          ? rolesDetail.effective_permissions.map((ep) => (
                              <span
                                key={ep.permission_code}
                                title={`${ep.permission_name} (${ep.module_name}) — via ${ep.via_roles.join(', ')}`}
                                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-0.5 font-mono text-[11px] text-slate-700"
                              >
                                {ep.permission_code}
                                <span className="font-sans text-[10px] text-blue-600">
                                  ({ep.via_roles.join('+')})
                                </span>
                              </span>
                            ))
                          : (rolesDetail.permissions || []).map((p) => (
                              <span
                                key={p}
                                className="rounded border border-slate-200 bg-white px-2 py-0.5 font-mono text-[11px] text-slate-700"
                              >
                                {p}
                              </span>
                            ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="flex justify-end border-t border-slate-100 px-6 py-3.5">
              <button
                type="button"
                disabled={rolesSubmitting}
                onClick={() => setRolesTarget(null)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reset Password Modal */}
      {resetTarget && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-slate-900/50" onClick={() => !resetSubmitting && setResetTarget(null)} />
          <div className="relative z-10 w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-4">
              <h3 className="text-base font-semibold text-slate-900">
                Reset Password — {resetTarget.full_name}
              </h3>
              <button type="button" onClick={() => !resetSubmitting && setResetTarget(null)} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100">
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleResetSubmit} className="mt-4 space-y-4">
              {resetError && <div role="alert" className="rounded-lg bg-red-50 px-3.5 py-2.5 text-xs text-red-700">{resetError}</div>}
              <div>
                <label className="block text-sm font-medium text-slate-700">New Password *</label>
                <input
                  type="password"
                  maxLength={128}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  disabled={resetSubmitting}
                  placeholder="Min 8 chars with letter and number"
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700">Confirm Password *</label>
                <input
                  type="password"
                  maxLength={128}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  disabled={resetSubmitting}
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">Reason (optional, recorded in audit log)</label>
                <input
                  type="text"
                  maxLength={255}
                  value={resetReason}
                  onChange={(e) => setResetReason(e.target.value)}
                  disabled={resetSubmitting}
                  placeholder="Reason for password reset..."
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div className="flex justify-end gap-2.5 pt-2">
                <button type="button" disabled={resetSubmitting} onClick={() => setResetTarget(null)} className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50">
                  Cancel
                </button>
                <button type="submit" disabled={resetSubmitting} className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-700 disabled:opacity-60">
                  {resetSubmitting ? 'Resetting...' : 'Reset Password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* User Detail Modal */}
      {detailOpen && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="fixed inset-0 bg-slate-900/50" onClick={() => setDetailOpen(false)} />
          <div className="relative z-10 max-h-[85vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-4">
              <h3 className="text-base font-semibold text-slate-900">Staff Profile Details</h3>
              <button type="button" onClick={() => setDetailOpen(false)} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="mt-4">
              {detailLoading ? (
                <LoadingSpinner label="Loading staff profile..." />
              ) : detailError ? (
                <ErrorState title="Unable to Load Profile" message={detailError.message} />
              ) : detailUser ? (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="text-base font-bold text-slate-900">{detailUser.full_name}</h4>
                      <p className="text-xs text-slate-500">{detailUser.email}</p>
                    </div>
                    <StatusBadge
                      label={detailUser.is_active ? 'Active' : 'Inactive'}
                      tone={detailUser.is_active ? 'active' : 'inactive'}
                    />
                  </div>
                  <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-sm">
                    <div className="rounded-lg bg-slate-50 p-3">
                      <dt className="text-xs text-slate-500">Department</dt>
                      <dd className="mt-0.5 font-medium text-slate-900">{detailUser.department_name || 'Unassigned'}</dd>
                    </div>
                    <div className="rounded-lg bg-slate-50 p-3">
                      <dt className="text-xs text-slate-500">License Number</dt>
                      <dd className="mt-0.5 font-medium text-slate-900">{detailUser.license_no || 'Not applicable'}</dd>
                    </div>
                    <div className="rounded-lg bg-slate-50 p-3">
                      <dt className="text-xs text-slate-500">Account Created</dt>
                      <dd className="mt-0.5 font-medium text-slate-900">{formatDateTime(detailUser.created_at)}</dd>
                    </div>
                    <div className="rounded-lg bg-slate-50 p-3">
                      <dt className="text-xs text-slate-500">Recorded Audit Events</dt>
                      <dd className="mt-0.5 font-medium text-slate-900">{formatNumber(detailUser.audit_event_count)}</dd>
                    </div>
                  </dl>
                  <div>
                    <p className="text-xs font-semibold uppercase text-slate-500">
                      Scoped Role Assignments ({detailUser.role_assignments?.length || detailUser.roles?.length || 0})
                    </p>
                    {detailUser.role_assignments && detailUser.role_assignments.length > 0 ? (
                      <div className="mt-2 overflow-x-auto rounded-lg border border-slate-200">
                        <table className="min-w-full divide-y divide-slate-100 text-left text-xs">
                          <thead className="bg-slate-50 text-slate-500">
                            <tr>
                              <th className="px-3 py-2 font-semibold">Role</th>
                              <th className="px-3 py-2 font-semibold">Scope</th>
                              <th className="px-3 py-2 font-semibold">Status</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 bg-white">
                            {detailUser.role_assignments.map((a) => {
                              const badge = getAssignmentStatusBadge(a);
                              return (
                                <tr key={a.id}>
                                  <td className="px-3 py-2 font-medium text-slate-900">
                                    {a.role_display_name || a.role_name}
                                  </td>
                                  <td className="px-3 py-2 text-slate-600">
                                    {formatAssignmentScope(a)}
                                  </td>
                                  <td className="px-3 py-2">
                                    <StatusBadge label={badge.label} tone={badge.tone} />
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {(detailUser.roles || []).map((r) => (
                          <span key={r} className="rounded-md bg-blue-50 px-2.5 py-1 text-xs font-medium capitalize text-blue-700">
                            {r}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div>
                    <p className="text-xs font-semibold uppercase text-slate-500">
                      Effective Live Permissions ({detailUser.permissions?.length || 0})
                    </p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {(detailUser.effective_permissions || []).length > 0
                        ? detailUser.effective_permissions.map((ep) => (
                            <span
                              key={ep.permission_code}
                              title={`${ep.permission_name} (${ep.module_name}) — via ${ep.via_roles.join(', ')}`}
                              className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] text-slate-700"
                            >
                              {ep.permission_code}
                              <span className="font-sans text-[10px] text-blue-600">
                                ({ep.via_roles.join('+')})
                              </span>
                            </span>
                          ))
                        : (detailUser.permissions || []).map((p) => (
                            <span key={p} className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] text-slate-700">
                              {p}
                            </span>
                          ))}
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      )}

      {/* Activate / Deactivate Confirmation Modal */}
      <ConfirmationModal
        open={Boolean(statusTarget)}
        title={
          statusTarget?.is_active
            ? `Deactivate "${statusTarget?.full_name}"?`
            : `Activate "${statusTarget?.full_name}"?`
        }
        message={
          statusTarget?.is_active
            ? 'Deactivating this account immediately blocks access to MEDLINK on the next request. Historical clinical and audit records remain intact.'
            : 'Activating this account restores login and MEDLINK access according to assigned roles.'
        }
        confirmLabel={statusTarget?.is_active ? 'Deactivate Account' : 'Activate Account'}
        variant={statusTarget?.is_active ? 'danger' : 'primary'}
        showReasonInput
        loading={statusSubmitting}
        errorMessage={statusError}
        onConfirm={handleConfirmStatus}
        onCancel={() => {
          setStatusError(null);
          setStatusTarget(null);
        }}
      />
    </div>
  );
}
