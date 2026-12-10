import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  Copy,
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
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasPermission } from '../utils/permissions';
import {
  cloneRole,
  createRole,
  deleteRole,
  getRoleById,
  listFacilities,
  listRoles,
  renameRole,
} from '../services/rolesPermissionsService';
import StatCard from '../components/common/StatCard';
import StatusBadge from '../components/common/StatusBadge';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import EmptyState from '../components/common/EmptyState';
import ConfirmationModal from '../components/common/ConfirmationModal';
import { formatDateTime, formatNumber } from '../utils/formatters';
import {
  ROLE_CATEGORY_LABELS,
  canDeleteRole,
  canEditRoleMetadata,
  canRenameRoleInternalName,
  computeRoleStats,
  filterRoles,
  formatAssignmentScope,
  formatRoleCategory,
  formatRoleScope,
  getAssignmentStatusBadge,
  getPermissionActionBadge,
  getRoleBadgeProps,
  getRoleClassification,
  validateRoleNameInput,
} from '../utils/rolesHelpers';

function getApiErrorMessage(err, fallback) {
  return err?.response?.data?.error?.message || err?.message || fallback;
}

function RoleFormModal({
  open,
  mode,
  role,
  facilities = [],
  isAdminUser = false,
  canManagePermissions,
  submitting,
  errorMessage,
  onClose,
  onSubmit,
}) {
  const [name, setName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [description, setDescription] = useState('');
  const [roleCategory, setRoleCategory] = useState('admin_ops');
  const [facilityId, setFacilityId] = useState('');
  const [allowUnassignedScope, setAllowUnassignedScope] = useState(false);
  const [copyPermissions, setCopyPermissions] = useState(true);
  const [validationError, setValidationError] = useState(null);

  const isRename = mode === 'rename';
  const isClone = mode === 'clone';
  const isTemplateEdit = isRename && role && getRoleClassification(role) === 'editable_template';
  const internalNameEditable = !isTemplateEdit;

  useEffect(() => {
    if (open) {
      if (isRename && role) {
        setName(role.name || '');
        setDisplayName(role.display_name || '');
        setDescription(role.description || '');
        setRoleCategory(role.role_category || 'admin_ops');
        setFacilityId(role.facility_id ? String(role.facility_id) : '');
        setAllowUnassignedScope(false);
        setCopyPermissions(false);
      } else if (isClone && role) {
        setName(`${role.name}_custom`.slice(0, 50));
        setDisplayName(role.display_name ? `${role.display_name} (Custom)` : '');
        setDescription(role.description || '');
        setRoleCategory(role.role_category || 'admin_ops');
        setFacilityId(facilities.length === 1 ? String(facilities[0].id) : '');
        setAllowUnassignedScope(false);
        setCopyPermissions(canManagePermissions && Number(role.permission_count || 0) > 0);
      } else {
        setName('');
        setDisplayName('');
        setDescription('');
        setRoleCategory('admin_ops');
        setFacilityId(facilities.length === 1 ? String(facilities[0].id) : '');
        setAllowUnassignedScope(false);
        setCopyPermissions(false);
      }
      setValidationError(null);
    }
  }, [open, mode, role, facilities, isRename, isClone, canManagePermissions]);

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

  const handleSubmit = (e) => {
    e.preventDefault();
    if (internalNameEditable) {
      const err = validateRoleNameInput(name);
      if (err) {
        setValidationError(err);
        return;
      }
    }
    if (!isRename && facilities.length === 0) {
      if (!isAdminUser) {
        setValidationError(
          'No active facility is configured yet. Only Administrators can explicitly create unassigned custom roles while facility identity is pending.'
        );
        return;
      }
      if (!allowUnassignedScope) {
        setValidationError(
          'Confirm creating this custom role with an explicit Unassigned Scope (pending official facility configuration).'
        );
        return;
      }
    }
    setValidationError(null);

    if (isClone) {
      onSubmit({
        name: name.trim().toLowerCase(),
        display_name: displayName.trim() || null,
        description: description.trim() || null,
        copy_permissions: Boolean(copyPermissions),
        ...(facilityId ? { facility_id: Number(facilityId) } : {}),
        ...(facilities.length === 0 && allowUnassignedScope ? { allow_unassigned_scope: true } : {}),
      });
      return;
    }

    if (isTemplateEdit) {
      onSubmit({
        display_name: displayName.trim() || null,
        description: description.trim() || null,
        role_category: roleCategory,
      });
      return;
    }

    onSubmit({
      name: name.trim().toLowerCase(),
      display_name: displayName.trim() || null,
      description: description.trim() || null,
      role_category: roleCategory,
      ...(facilityId ? { facility_id: Number(facilityId) } : {}),
      ...(facilities.length === 0 && allowUnassignedScope ? { allow_unassigned_scope: true } : {}),
    });
  };

  const titleText = isClone
    ? `Clone Role "${role?.display_name || role?.name}"`
    : isTemplateEdit
    ? `Edit Template Label "${role?.name}"`
    : isRename
    ? `Edit Custom Role "${role?.name}"`
    : 'Create Custom Role';

  const subtitleText = isClone
    ? 'Creates a facility-customizable role with a unique global name.'
    : isTemplateEdit
    ? 'Editable system templates keep a fixed internal role key; only the display label, category, and permissions can change.'
    : isRename
    ? 'Custom role changes are stored in lowercase and audited automatically.'
    : 'New custom roles start with 0 permissions. Assign permissions after creation.';

  const submitLabel = submitting
    ? isRename
      ? 'Saving...'
      : isClone
      ? 'Cloning...'
      : 'Creating...'
    : isRename
    ? 'Save Changes'
    : isClone
    ? 'Clone Role'
    : 'Create Role';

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
              {titleText}
            </h2>
            <p className="mt-1 text-xs text-slate-500">{subtitleText}</p>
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
              Internal Role Key <span className="text-red-500">*</span>
            </label>
            <input
              id="role-name-input"
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (validationError) setValidationError(null);
              }}
              disabled={submitting || !internalNameEditable}
              maxLength={50}
              placeholder="e.g. ward_supervisor"
              autoFocus={internalNameEditable}
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-50 disabled:text-slate-500"
            />
            <p className="mt-1 text-xs text-slate-500">
              {internalNameEditable
                ? '2–50 chars. Letters, numbers, spaces, hyphens, or underscores (saved lowercase).'
                : 'Internal key is locked on editable system templates.'}
            </p>
          </div>

          <div>
            <label htmlFor="role-display-name-input" className="block text-xs font-medium text-slate-700">
              Display Name
            </label>
            <input
              id="role-display-name-input"
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              disabled={submitting}
              maxLength={100}
              placeholder="e.g. Senior Ward Supervisor"
              autoFocus={!internalNameEditable}
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div>
            <label htmlFor="role-description-input" className="block text-xs font-medium text-slate-700">
              Role Description
            </label>
            <textarea
              id="role-description-input"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              disabled={submitting}
              maxLength={500}
              placeholder="Describe operational scope and responsibilities..."
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {!isRename && (
            <div>
              <label htmlFor="role-facility-select" className="block text-xs font-medium text-slate-700">
                Facility Scope
              </label>
              {facilities.length === 0 ? (
                <div className="mt-1 space-y-2">
                  <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                    No active facility is configured yet. No placeholder facility is assumed; runtime user access continues to follow explicit user-role assignments.
                  </p>
                  {isAdminUser ? (
                    <label className="flex items-start gap-2.5 rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-2.5 text-xs text-slate-700">
                      <input
                        id="role-allow-unassigned-checkbox"
                        type="checkbox"
                        checked={allowUnassignedScope}
                        onChange={(e) => {
                          setAllowUnassignedScope(e.target.checked);
                          if (validationError) setValidationError(null);
                        }}
                        disabled={submitting}
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                      <span>
                        <strong>Create with explicit Unassigned Scope</strong> — keep{' '}
                        <code>facility_id = NULL</code> until Facility #1 is configured (permissions stay capped within Administrator limits).
                      </span>
                    </label>
                  ) : (
                    <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                      Administrator approval is required to create an unassigned custom role while facility identity is pending.
                    </p>
                  )}
                </div>
              ) : (
                <select
                  id="role-facility-select"
                  value={facilityId}
                  onChange={(e) => setFacilityId(e.target.value)}
                  disabled={submitting}
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  {facilities.length > 1 && <option value="">Select facility...</option>}
                  {facilities.map((fac) => (
                    <option key={fac.id} value={fac.id}>
                      {fac.name} ({fac.code})
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          {!isClone && (
            <div>
              <label htmlFor="role-category-select" className="block text-xs font-medium text-slate-700">
                Governance Category
              </label>
              <select
                id="role-category-select"
                value={roleCategory}
                onChange={(e) => setRoleCategory(e.target.value)}
                disabled={submitting}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {Object.entries(ROLE_CATEGORY_LABELS).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {isClone && (
            <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={copyPermissions}
                onChange={(e) => setCopyPermissions(e.target.checked)}
                disabled={submitting || (!canManagePermissions && Number(role?.permission_count || 0) > 0)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              <span>
                Copy {formatNumber(role?.permission_count || 0)} permission(s) from{' '}
                <strong>{role?.name}</strong>
                {!canManagePermissions && Number(role?.permission_count || 0) > 0 && (
                  <span className="block text-amber-700">
                    Requires <code>permissions.manage</code> to copy non-empty role permissions.
                  </span>
                )}
              </span>
            </label>
          )}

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
              {submitLabel}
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
                {roleDetail ? roleDetail.display_name || roleDetail.name : 'Role Details'}
              </h2>
              {roleDetail && <StatusBadge {...getRoleBadgeProps(roleDetail)} />}
            </div>
            {roleDetail && (
              <>
                <p className="mt-1 text-xs text-slate-500">
                  Key: <code>{roleDetail.name}</code> · Category:{' '}
                  {formatRoleCategory(roleDetail.role_category)} · ID #{roleDetail.id} ·{' '}
                  {roleDetail.role_classification === 'custom' && `Scope: ${formatRoleScope(roleDetail)} · `}
                  {formatNumber(roleDetail.permission_count)} permission(s) ·{' '}
                  {formatNumber(roleDetail.user_count)} active staff member(s)
                </p>
                {roleDetail.description && (
                  <p className="mt-1.5 text-xs text-slate-600">{roleDetail.description}</p>
                )}
              </>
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
                          {perms.map((p) => {
                            const act = getPermissionActionBadge(p);
                            return (
                              <span
                                key={p.id}
                                title={p.description || p.permission_name}
                                className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700"
                              >
                                <code className="font-mono text-[11px] font-semibold text-blue-700">
                                  {p.permission_code}
                                </code>
                                <span className="text-slate-400">·</span>
                                <span>{p.permission_name}</span>
                                <StatusBadge label={act.label} tone={act.tone} />
                              </span>
                            );
                          })}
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
                          <th className="px-3.5 py-2.5 font-semibold">Assignment Scope</th>
                          <th className="px-3.5 py-2.5 font-semibold">Validity</th>
                          <th className="px-3.5 py-2.5 font-semibold">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 bg-white">
                        {roleDetail.users.map((u) => {
                          const assignBadge = getAssignmentStatusBadge(u);
                          return (
                            <tr key={`${u.id}-${u.assignment_id ?? 'x'}`}>
                              <td className="px-3.5 py-2.5">
                                <p className="font-medium text-slate-900">{u.full_name}</p>
                                <p className="text-[11px] text-slate-500">{u.email}</p>
                              </td>
                              <td className="px-3.5 py-2.5 text-slate-600">
                                {formatAssignmentScope(u)}
                              </td>
                              <td className="px-3.5 py-2.5 text-slate-600">
                                {u.starts_at || u.expires_at ? (
                                  <span>
                                    {u.starts_at ? formatDateTime(u.starts_at) : 'Immediate'} →{' '}
                                    {u.expires_at ? formatDateTime(u.expires_at) : 'No expiry'}
                                  </span>
                                ) : (
                                  'Permanent'
                                )}
                              </td>
                              <td className="px-3.5 py-2.5">
                                <StatusBadge label={assignBadge.label} tone={assignBadge.tone} />
                              </td>
                            </tr>
                          );
                        })}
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
  const isAdminUser =
    String(user?.role || '').trim().toLowerCase() === 'admin' ||
    (Array.isArray(user?.roles) &&
      user.roles.some((r) => String(r?.name || r || '').trim().toLowerCase() === 'admin'));

  const [roles, setRoles] = useState([]);
  const [facilities, setFacilities] = useState([]);
  const [facilitiesResolved, setFacilitiesResolved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [feedback, setFeedback] = useState(null);

  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('all'); // 'all' | 'protected_system' | 'editable_template' | 'custom'
  const [categoryFilter, setCategoryFilter] = useState('all');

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
      const [data, facData] = await Promise.all([
        listRoles(),
        listFacilities({ activeOnly: true }).catch(() => ({ facilities: [], resolved: false })),
      ]);
      setRoles(data?.roles || []);
      setFacilities(facData?.facilities || []);
      setFacilitiesResolved(Boolean(facData?.resolved));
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

  const filteredRoles = useMemo(
    () => filterRoles(roles, { search, typeFilter, categoryFilter }),
    [roles, search, typeFilter, categoryFilter]
  );

  const stats = useMemo(() => computeRoleStats(roles), [roles]);

  const handleFormSubmit = async (payload) => {
    setFormSubmitting(true);
    setFormError(null);
    try {
      if (formModal.mode === 'create') {
        const created = await createRole(payload);
        setFeedback({
          type: 'success',
          message: `Custom role "${created.display_name || created.name}" was created successfully.`,
        });
      } else if (formModal.mode === 'clone' && formModal.role) {
        const cloned = await cloneRole(formModal.role.id, payload);
        setFeedback({
          type: 'success',
          message: `Custom role "${cloned.display_name || cloned.name}" was cloned from "${formModal.role.name}".`,
        });
      } else if (formModal.mode === 'rename' && formModal.role) {
        const updated = await renameRole(formModal.role.id, payload);
        setFeedback({
          type: 'success',
          message: `Role "${formModal.role.name}" was updated successfully (${updated.display_name || updated.name}).`,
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

      {/* Explicit unresolved facility notice */}
      {!loading && !facilitiesResolved && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <Shield className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <div>
            <p className="font-semibold">Facility Identity Unresolved (Safe Scope Mode)</p>
            <p className="mt-0.5 text-amber-800">
              No active facility row is registered in the database yet. Existing system roles, editable templates, and unassigned user role scopes remain operational. Administrators may explicitly opt in when creating or cloning custom roles under Unassigned Scope without inventing a facility; runtime access remains governed strictly by user-role assignments.
            </p>
          </div>
        </div>
      )}

      {/* Summary KPIs */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Total Roles"
          value={formatNumber(stats.total)}
          subtitle={`${formatNumber(stats.totalAssignments)} total user assignments`}
          icon={ShieldCheck}
          tone="blue"
        />
        <StatCard
          label="Protected System"
          value={formatNumber(stats.protectedCount)}
          subtitle="Cannot be renamed or deleted"
          icon={Lock}
          tone="indigo"
        />
        <StatCard
          label="Editable Templates"
          value={formatNumber(stats.templateCount)}
          subtitle="Label & permissions editable; clonable"
          icon={KeyRound}
          tone="amber"
        />
        <StatCard
          label="Custom Roles"
          value={formatNumber(stats.customCount)}
          subtitle="Facility-customizable roles"
          icon={Shield}
          tone="emerald"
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
              placeholder="Search by role name, label, or category..."
              className="block w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter by governance tier"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="all">All Tiers</option>
              <option value="protected_system">Protected System</option>
              <option value="editable_template">Editable Templates</option>
              <option value="custom">Custom Roles</option>
            </select>
            <select
              aria-label="Filter by role category"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="all">All Categories</option>
              {Object.entries(ROLE_CATEGORY_LABELS).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
            {(search || typeFilter !== 'all' || categoryFilter !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setTypeFilter('all');
                  setCategoryFilter('all');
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
                  <th className="px-5 py-3.5">Role</th>
                  <th className="px-5 py-3.5">Classification</th>
                  <th className="px-5 py-3.5">Category</th>
                  <th className="px-5 py-3.5 text-right">Assigned Users</th>
                  <th className="px-5 py-3.5 text-right">Permissions</th>
                  <th className="px-5 py-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {filteredRoles.map((role) => {
                  const classification = getRoleClassification(role);
                  const badgeProps = getRoleBadgeProps(role);
                  const allowEditMetadata = canEditRoleMetadata(role);
                  const allowRenameKey = canRenameRoleInternalName(role);
                  const canDelete = canDeleteRole(role);
                  const deleteTitle =
                    classification === 'protected_system'
                      ? `Protected system role "${role.name}" cannot be deleted`
                      : classification === 'editable_template'
                      ? `System template "${role.name}" cannot be deleted`
                      : role.user_count > 0
                      ? `Cannot delete while assigned to ${role.user_count} user(s)`
                      : `Delete custom role "${role.name}"`;

                  return (
                    <tr key={role.id} className="hover:bg-slate-50/70">
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-2.5">
                          <span
                            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                              classification === 'protected_system'
                                ? 'bg-indigo-50 text-indigo-600'
                                : classification === 'editable_template'
                                ? 'bg-amber-50 text-amber-600'
                                : 'bg-blue-50 text-blue-600'
                            }`}
                          >
                            {classification === 'protected_system' ? (
                              <Lock className="h-4 w-4" />
                            ) : (
                              <Shield className="h-4 w-4" />
                            )}
                          </span>
                          <div>
                            <p className="font-semibold text-slate-900">
                              {role.display_name || role.name}
                            </p>
                            <p className="font-mono text-xs text-slate-400">
                              {role.name} · #{role.id}
                              {classification === 'custom' && (
                                <span className="ml-1.5 font-sans text-[11px] font-medium text-amber-700">
                                  · {formatRoleScope(role, facilities)}
                                </span>
                              )}
                            </p>
                            {role.description && (
                              <p className="mt-0.5 max-w-xs truncate text-xs text-slate-500" title={role.description}>
                                {role.description}
                              </p>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <StatusBadge label={badgeProps.label} tone={badgeProps.tone} />
                      </td>
                      <td className="px-5 py-3.5 text-xs font-medium text-slate-600">
                        {formatRoleCategory(role.role_category)}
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
                            onClick={() => {
                              setFormError(null);
                              setFormModal({ open: true, mode: 'clone', role });
                            }}
                            title={`Clone "${role.name}" into a custom role`}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            <Copy className="h-3.5 w-3.5" />
                            Clone
                          </button>

                          <button
                            type="button"
                            disabled={!allowEditMetadata}
                            onClick={() => {
                              setFormError(null);
                              setFormModal({ open: true, mode: 'rename', role });
                            }}
                            title={
                              !allowEditMetadata
                                ? `Protected system role "${role.name}" cannot be renamed`
                                : allowRenameKey
                                ? `Rename custom role "${role.name}"`
                                : `Edit display label for template "${role.name}"`
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            {allowRenameKey || !allowEditMetadata ? 'Rename' : 'Edit Label'}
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

      {/* Create / Rename / Clone Role Modal */}
      <RoleFormModal
        open={formModal.open}
        mode={formModal.mode}
        role={formModal.role}
        facilities={facilities}
        isAdminUser={isAdminUser}
        canManagePermissions={canManagePermissions}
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
