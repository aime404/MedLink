import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  Eye,
  KeyRound,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Shield,
  ShieldCheck,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasPermission } from '../utils/permissions';
import {
  createRole,
  deleteRole,
  getRoleById,
  listRoles,
  renameRole,
} from '../services/rolesPermissionsService';
import StatCard from '../components/common/StatCard';
import StatusBadge from '../components/common/StatusBadge';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import EmptyState from '../components/common/EmptyState';
import ConfirmationModal from '../components/common/ConfirmationModal';
import { formatNumber } from '../utils/formatters';

const ROLE_NAME_REGEX = /^[a-z0-9][a-z0-9_\- ]{1,49}$/;

function validateRoleNameInput(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return 'Role name is required.';
  }
  if (trimmed.length < 2 || trimmed.length > 50) {
    return 'Role name must be between 2 and 50 characters.';
  }
  const normalized = trimmed.toLowerCase();
  if (!ROLE_NAME_REGEX.test(normalized)) {
    return 'Use only letters, numbers, spaces, hyphens, or underscores, starting with a letter or number.';
  }
  return null;
}

function getApiErrorMessage(err, fallback) {
  return err?.response?.data?.error?.message || err?.message || fallback;
}

function RoleFormModal({ open, mode, role, submitting, errorMessage, onClose, onSubmit }) {
  const [name, setName] = useState('');
  const [validationError, setValidationError] = useState(null);

  useEffect(() => {
    if (open) {
      setName(mode === 'rename' && role ? role.name : '');
      setValidationError(null);
    }
  }, [open, mode, role]);

  useEffect(() => {
    if (!open) return undefined;
    const handleKey = (e) => {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, submitting, onClose]);

  if (!open) return null;

  const isRename = mode === 'rename';

  const handleSubmit = (e) => {
    e.preventDefault();
    const err = validateRoleNameInput(name);
    if (err) {
      setValidationError(err);
      return;
    }
    setValidationError(null);
    onSubmit({ name: name.trim().toLowerCase() });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="role-form-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px]"
        onClick={() => !submitting && onClose()}
        aria-hidden="true"
      />
      <div className="relative z-10 w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="role-form-modal-title" className="text-base font-semibold text-slate-900">
              {isRename ? `Rename Role "${role?.name}"` : 'Create Custom Role'}
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              {isRename
                ? 'Custom role names are stored in lowercase and audited automatically.'
                : 'New custom roles start with 0 permissions. Assign permissions after creation.'}
            </p>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label htmlFor="role-name-input" className="block text-xs font-medium text-slate-700">
              Role Name <span className="text-red-500">*</span>
            </label>
            <input
              id="role-name-input"
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (validationError) setValidationError(null);
              }}
              disabled={submitting}
              maxLength={50}
              placeholder="e.g. ward_supervisor"
              autoFocus
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <p className="mt-1.5 text-xs text-slate-500">
              2–50 characters. Letters, numbers, spaces, hyphens, or underscores (saved lowercase).
            </p>
          </div>

          {(validationError || errorMessage) && (
            <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
              {validationError || errorMessage}
            </p>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 disabled:opacity-60"
            >
              {submitting
                ? isRename
                  ? 'Saving...'
                  : 'Creating...'
                : isRename
                ? 'Save Name'
                : 'Create Role'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function RoleDetailsModal({
  open,
  roleDetail,
  loading,
  errorMessage,
  canManagePermissions,
  canViewUsers,
  onClose,
  onRetry,
}) {
  useEffect(() => {
    if (!open) return undefined;
    const handleKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  const groupedPermissions = useMemo(() => {
    const map = new Map();
    for (const perm of roleDetail?.permissions || []) {
      if (!map.has(perm.module_name)) {
        map.set(perm.module_name, []);
      }
      map.get(perm.module_name).push(perm);
    }
    return Array.from(map.entries());
  }, [roleDetail]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="role-details-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <div className="relative z-10 flex max-h-[85vh] w-full max-w-2xl flex-col rounded-2xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-6 py-4">
          <div>
            <div className="flex items-center gap-2.5">
              <h2 id="role-details-modal-title" className="text-base font-semibold text-slate-900">
                {roleDetail ? `Role: ${roleDetail.name}` : 'Role Details'}
              </h2>
              {roleDetail && (
                <StatusBadge
                  label={roleDetail.is_protected ? 'System Role (Protected)' : 'Custom Role'}
                  tone={roleDetail.is_protected ? 'indigo' : 'blue'}
                />
              )}
            </div>
            {roleDetail && (
              <p className="mt-1 text-xs text-slate-500">
                Role ID #{roleDetail.id} · {formatNumber(roleDetail.permission_count)} permission(s) ·{' '}
                {formatNumber(roleDetail.user_count)} assigned user(s)
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="overflow-y-auto px-6 py-5 space-y-6">
          {loading ? (
            <div className="py-8">
              <LoadingSpinner label="Loading role details..." />
            </div>
          ) : errorMessage ? (
            <ErrorState title="Could not load role details" message={errorMessage} onRetry={onRetry} />
          ) : roleDetail ? (
            <>
              {/* Assigned Permissions */}
              <div>
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Assigned Permissions ({formatNumber(roleDetail.permission_count)})
                  </h3>
                  {canManagePermissions && (
                    <Link
                      to={`/admin/permissions?roleId=${roleDetail.id}`}
                      onClick={onClose}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100"
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      Manage Permissions
                    </Link>
                  )}
                </div>

                {groupedPermissions.length === 0 ? (
                  <p className="mt-2 rounded-lg border border-dashed border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-500">
                    No permissions are currently assigned to this role.
                  </p>
                ) : (
                  <div className="mt-3 space-y-3">
                    {groupedPermissions.map(([moduleName, perms]) => (
                      <div
                        key={moduleName}
                        className="rounded-xl border border-slate-200 bg-slate-50/60 p-3"
                      >
                        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                          {moduleName} ({perms.length})
                        </p>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {perms.map((p) => (
                            <span
                              key={p.id}
                              title={p.description || p.permission_name}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700"
                            >
                              <code className="font-mono text-[11px] font-semibold text-blue-700">
                                {p.permission_code}
                              </code>
                              <span className="text-slate-400">·</span>
                              <span>{p.permission_name}</span>
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Assigned Users */}
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Assigned Staff ({formatNumber(roleDetail.user_count)})
                </h3>
                {!canViewUsers ? (
                  <p className="mt-2 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600">
                    Viewing individual staff members requires the <code>users.view</code> permission.
                  </p>
                ) : !roleDetail.users || roleDetail.users.length === 0 ? (
                  <p className="mt-2 rounded-lg border border-dashed border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-500">
                    No staff accounts are currently assigned to this role.
                  </p>
                ) : (
                  <div className="mt-2 overflow-x-auto rounded-xl border border-slate-200">
                    <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                      <thead className="bg-slate-50 text-slate-500">
                        <tr>
                          <th className="px-3.5 py-2.5 font-semibold">Full Name</th>
                          <th className="px-3.5 py-2.5 font-semibold">Email</th>
                          <th className="px-3.5 py-2.5 font-semibold">Department</th>
                          <th className="px-3.5 py-2.5 font-semibold">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 bg-white">
                        {roleDetail.users.map((u) => (
                          <tr key={u.id}>
                            <td className="px-3.5 py-2.5 font-medium text-slate-900">
                              {u.full_name}
                            </td>
                            <td className="px-3.5 py-2.5 text-slate-600">{u.email}</td>
                            <td className="px-3.5 py-2.5 text-slate-600">
                              {u.department_name || '—'}
                            </td>
                            <td className="px-3.5 py-2.5">
                              <StatusBadge
                                label={u.is_active ? 'Active' : 'Inactive'}
                                tone={u.is_active ? 'active' : 'inactive'}
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          ) : null}
        </div>

        <div className="flex items-center justify-end border-t border-slate-200 px-6 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

export default function RolesPage() {
  const { user } = useAuth();
  const canManagePermissions = hasPermission(user, 'permissions.manage');
  const canViewUsers = hasPermission(user, 'users.view');

  const [roles, setRoles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [feedback, setFeedback] = useState(null);

  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('all'); // 'all' | 'system' | 'custom'

  // Create / Rename modal
  const [formModal, setFormModal] = useState({ open: false, mode: 'create', role: null });
  const [formSubmitting, setFormSubmitting] = useState(false);
  const [formError, setFormError] = useState(null);

  // Details modal
  const [detailModal, setDetailModal] = useState({
    open: false,
    roleId: null,
    data: null,
    loading: false,
    error: null,
  });

  // Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState(null);

  const fetchRoles = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listRoles();
      setRoles(data?.roles || []);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load roles.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchRoles();
  }, [fetchRoles]);

  const loadRoleDetail = useCallback(async (roleId) => {
    setDetailModal((prev) => ({ ...prev, open: true, roleId, loading: true, error: null }));
    try {
      const roleData = await getRoleById(roleId);
      setDetailModal({ open: true, roleId, data: roleData, loading: false, error: null });
    } catch (err) {
      setDetailModal({
        open: true,
        roleId,
        data: null,
        loading: false,
        error: getApiErrorMessage(err, 'Failed to load role details.'),
      });
    }
  }, []);

  const filteredRoles = useMemo(() => {
    const q = search.trim().toLowerCase();
    return roles.filter((role) => {
      if (typeFilter === 'system' && !role.is_protected) return false;
      if (typeFilter === 'custom' && role.is_protected) return false;
      if (q && !role.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [roles, search, typeFilter]);

  const stats = useMemo(() => {
    const total = roles.length;
    const systemCount = roles.filter((r) => r.is_protected).length;
    const customCount = total - systemCount;
    const totalAssignments = roles.reduce((sum, r) => sum + Number(r.user_count || 0), 0);
    return { total, systemCount, customCount, totalAssignments };
  }, [roles]);

  const handleFormSubmit = async ({ name }) => {
    setFormSubmitting(true);
    setFormError(null);
    try {
      if (formModal.mode === 'create') {
        const created = await createRole({ name });
        setFeedback({
          type: 'success',
          message: `Custom role "${created.name}" was created successfully.`,
        });
      } else if (formModal.mode === 'rename' && formModal.role) {
        const updated = await renameRole(formModal.role.id, { name });
        setFeedback({
          type: 'success',
          message: `Role "${formModal.role.name}" was renamed to "${updated.name}".`,
        });
      }
      setFormModal({ open: false, mode: 'create', role: null });
      await fetchRoles();
    } catch (err) {
      setFormError(getApiErrorMessage(err, 'Failed to save role.'));
    } finally {
      setFormSubmitting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteRole(deleteTarget.id);
      setFeedback({
        type: 'success',
        message: `Custom role "${deleteTarget.name}" was deleted.`,
      });
      setDeleteTarget(null);
      await fetchRoles();
    } catch (err) {
      setDeleteError(getApiErrorMessage(err, 'Failed to delete role.'));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Role Management</h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Inspect protected system roles, manage custom hospital roles, and review role assignments.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canManagePermissions && (
            <Link
              to="/admin/permissions"
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <KeyRound className="h-4 w-4 text-slate-500" />
              Permissions Matrix
            </Link>
          )}
          <button
            type="button"
            onClick={fetchRoles}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => {
              setFormError(null);
              setFormModal({ open: true, mode: 'create', role: null });
            }}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-blue-700"
          >
            <Plus className="h-4 w-4" />
            Create Custom Role
          </button>
        </div>
      </div>

      {/* Feedback banner */}
      {feedback && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            <span>{feedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Dismiss notification"
            className="rounded p-1 text-emerald-600 hover:bg-emerald-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Summary KPIs */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Total Roles"
          value={formatNumber(stats.total)}
          subtitle="Active roles in database"
          icon={ShieldCheck}
          tone="blue"
        />
        <StatCard
          label="Protected System Roles"
          value={formatNumber(stats.systemCount)}
          subtitle="Cannot be renamed or deleted"
          icon={Lock}
          tone="indigo"
        />
        <StatCard
          label="Custom Roles"
          value={formatNumber(stats.customCount)}
          subtitle="Hospital-defined roles"
          icon={Shield}
          tone="emerald"
        />
        <StatCard
          label="Role Assignments"
          value={formatNumber(stats.totalAssignments)}
          subtitle="Total user-role mappings"
          icon={Users}
          tone="amber"
        />
      </div>

      {/* Filters */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search roles by name..."
              className="block w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div className="flex items-center gap-2">
            <select
              aria-label="Filter by role type"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="all">All Roles</option>
              <option value="system">System Roles (Protected)</option>
              <option value="custom">Custom Roles</option>
            </select>
            {(search || typeFilter !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setTypeFilter('all');
                }}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50"
              >
                Reset
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Roles Table */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        {loading ? (
          <div className="py-12">
            <LoadingSpinner label="Loading roles..." />
          </div>
        ) : error ? (
          <div className="p-6">
            <ErrorState title="Could not load roles" message={error} onRetry={fetchRoles} />
          </div>
        ) : filteredRoles.length === 0 ? (
          <EmptyState
            title="No roles match your filters"
            description="Adjust your search term or role type filter to see available roles."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-5 py-3.5">Role Name</th>
                  <th className="px-5 py-3.5">Type</th>
                  <th className="px-5 py-3.5 text-right">Assigned Users</th>
                  <th className="px-5 py-3.5 text-right">Permissions</th>
                  <th className="px-5 py-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {filteredRoles.map((role) => {
                  const canDelete = !role.is_protected && role.user_count === 0;
                  const deleteTitle = role.is_protected
                    ? `Protected system role "${role.name}" cannot be deleted`
                    : role.user_count > 0
                    ? `Cannot delete while assigned to ${role.user_count} user(s)`
                    : `Delete custom role "${role.name}"`;

                  return (
                    <tr key={role.id} className="hover:bg-slate-50/70">
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-2.5">
                          <span
                            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                              role.is_protected
                                ? 'bg-indigo-50 text-indigo-600'
                                : 'bg-blue-50 text-blue-600'
                            }`}
                          >
                            {role.is_protected ? (
                              <Lock className="h-4 w-4" />
                            ) : (
                              <Shield className="h-4 w-4" />
                            )}
                          </span>
                          <div>
                            <p className="font-semibold text-slate-900">{role.name}</p>
                            <p className="text-xs text-slate-400">ID #{role.id}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <StatusBadge
                          label={role.is_protected ? 'System (Protected)' : 'Custom'}
                          tone={role.is_protected ? 'indigo' : 'blue'}
                        />
                      </td>
                      <td className="px-5 py-3.5 text-right font-medium text-slate-700">
                        {formatNumber(role.user_count)}
                      </td>
                      <td className="px-5 py-3.5 text-right font-medium text-slate-700">
                        {formatNumber(role.permission_count)}
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => loadRoleDetail(role.id)}
                            title="View role details"
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            Details
                          </button>

                          {canManagePermissions && (
                            <Link
                              to={`/admin/permissions?roleId=${role.id}`}
                              title={`Manage permissions for ${role.name}`}
                              className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100"
                            >
                              <KeyRound className="h-3.5 w-3.5" />
                              Permissions
                            </Link>
                          )}

                          <button
                            type="button"
                            disabled={role.is_protected}
                            onClick={() => {
                              setFormError(null);
                              setFormModal({ open: true, mode: 'rename', role });
                            }}
                            title={
                              role.is_protected
                                ? `Protected system role "${role.name}" cannot be renamed`
                                : `Rename custom role "${role.name}"`
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            Rename
                          </button>

                          <button
                            type="button"
                            disabled={!canDelete}
                            onClick={() => {
                              setDeleteError(null);
                              setDeleteTarget(role);
                            }}
                            title={deleteTitle}
                            className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Delete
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

      {/* Create / Rename Role Modal */}
      <RoleFormModal
        open={formModal.open}
        mode={formModal.mode}
        role={formModal.role}
        submitting={formSubmitting}
        errorMessage={formError}
        onClose={() => !formSubmitting && setFormModal({ open: false, mode: 'create', role: null })}
        onSubmit={handleFormSubmit}
      />

      {/* Role Details Modal */}
      <RoleDetailsModal
        open={detailModal.open}
        roleDetail={detailModal.data}
        loading={detailModal.loading}
        errorMessage={detailModal.error}
        canManagePermissions={canManagePermissions}
        canViewUsers={canViewUsers}
        onClose={() =>
          setDetailModal({ open: false, roleId: null, data: null, loading: false, error: null })
        }
        onRetry={() => detailModal.roleId && loadRoleDetail(detailModal.roleId)}
      />

      {/* Delete Unused Custom Role Confirmation Modal (no reason input — backend DELETE /roles/:id does not accept reason) */}
      <ConfirmationModal
        open={Boolean(deleteTarget)}
        title={`Delete custom role "${deleteTarget?.name || ''}"?`}
        message="This will permanently delete this unused custom role and clear any permissions assigned to it. This action is recorded in the audit log."
        confirmLabel="Delete Role"
        variant="danger"
        showReasonInput={false}
        loading={deleting}
        errorMessage={deleteError}
        onConfirm={handleConfirmDelete}
        onCancel={() => !deleting && setDeleteTarget(null)}
      />
    </div>
  );
}
