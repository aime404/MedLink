import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  CheckCircle2,
  KeyRound,
  Layers,
  Lock,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Shield,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasPermission } from '../utils/permissions';
import {
  getRolePermissions,
  listPermissions,
  listRoles,
  replaceRolePermissions,
} from '../services/rolesPermissionsService';
import StatCard from '../components/common/StatCard';
import StatusBadge from '../components/common/StatusBadge';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import EmptyState from '../components/common/EmptyState';
import ConfirmationModal from '../components/common/ConfirmationModal';
import { formatNumber } from '../utils/formatters';
import { ACTION_LABELS, getPermissionActionBadge } from '../utils/rolesHelpers';

function getApiErrorMessage(err, fallback) {
  return err?.response?.data?.error?.message || err?.message || fallback;
}

export default function PermissionsPage() {
  const { user, refreshSession } = useAuth();
  const canManageRoles = hasPermission(user, 'roles.manage');
  const [searchParams, setSearchParams] = useSearchParams();

  const initialRoleParam = searchParams.get('roleId');

  // Active tab: 'matrix' (Role Permission Editor) | 'directory' (All Permissions Directory)
  const [activeTab, setActiveTab] = useState('matrix');

  // Full permission catalog (unfiltered) for the Matrix editor and module options
  const [catalog, setCatalog] = useState({ permissions: [], by_module: [], total: 0 });
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState(null);

  // Roles list for the selector
  const [roles, setRoles] = useState([]);

  // Selected role state for Matrix editor
  const [selectedRoleId, setSelectedRoleId] = useState(
    initialRoleParam ? Number(initialRoleParam) : null
  );
  const [rolePermData, setRolePermData] = useState(null);
  const [rolePermLoading, setRolePermLoading] = useState(false);
  const [rolePermError, setRolePermError] = useState(null);

  // Draft permission IDs in the editor
  const [draftIds, setDraftIds] = useState(new Set());
  const [matrixSearch, setMatrixSearch] = useState('');
  const [matrixModuleFilter, setMatrixModuleFilter] = useState('');
  const [matrixActionFilter, setMatrixActionFilter] = useState('');

  // Save confirmation modal
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [feedback, setFeedback] = useState(null);

  // Directory tab server-filtered state
  const [dirSearch, setDirSearch] = useState('');
  const [dirModule, setDirModule] = useState('');
  const [dirData, setDirData] = useState(null);
  const [dirLoading, setDirLoading] = useState(false);
  const [dirError, setDirError] = useState(null);

  const loadBaseData = useCallback(async () => {
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const [permData, roleListData] = await Promise.all([
        listPermissions(),
        canManageRoles ? listRoles() : Promise.resolve(null),
      ]);

      const safeCatalog = {
        permissions: permData?.permissions || [],
        by_module: permData?.by_module || [],
        total: permData?.total || 0,
      };
      setCatalog(safeCatalog);

      let availableRoles = [];
      if (roleListData?.roles) {
        availableRoles = roleListData.roles;
      } else {
        // Fallback when user has permissions.manage without roles.manage
        const roleMap = new Map();
        for (const perm of safeCatalog.permissions) {
          for (const r of perm.roles || []) {
            if (!roleMap.has(r.id)) {
              roleMap.set(r.id, { id: r.id, name: r.name, is_protected: false });
            }
          }
        }
        availableRoles = Array.from(roleMap.values()).sort((a, b) => a.id - b.id);
      }
      setRoles(availableRoles);

      setSelectedRoleId((prev) => {
        if (prev && availableRoles.some((r) => r.id === prev)) {
          return prev;
        }
        return availableRoles.length > 0 ? availableRoles[0].id : null;
      });
    } catch (err) {
      setCatalogError(getApiErrorMessage(err, 'Failed to load permissions catalog.'));
    } finally {
      setCatalogLoading(false);
    }
  }, [canManageRoles]);

  useEffect(() => {
    loadBaseData();
  }, [loadBaseData]);

  // Keep selectedRoleId synced when URL query param changes
  useEffect(() => {
    const paramId = searchParams.get('roleId');
    if (paramId) {
      const parsed = Number(paramId);
      if (Number.isInteger(parsed) && parsed > 0) {
        setSelectedRoleId(parsed);
        setActiveTab('matrix');
      }
    }
  }, [searchParams]);

  // Load selected role's permissions
  const loadSelectedRolePermissions = useCallback(async (roleId) => {
    if (!roleId) {
      setRolePermData(null);
      setDraftIds(new Set());
      return;
    }
    setRolePermLoading(true);
    setRolePermError(null);
    try {
      const data = await getRolePermissions(roleId);
      setRolePermData(data);
      setDraftIds(new Set((data?.permissions || []).map((p) => p.id)));
    } catch (err) {
      setRolePermError(getApiErrorMessage(err, 'Failed to load permissions for this role.'));
      setRolePermData(null);
      setDraftIds(new Set());
    } finally {
      setRolePermLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedRoleId) {
      loadSelectedRolePermissions(selectedRoleId);
    }
  }, [selectedRoleId, loadSelectedRolePermissions]);

  // Server-backed Directory query when on directory tab or when filters change
  const fetchDirectory = useCallback(async () => {
    setDirLoading(true);
    setDirError(null);
    try {
      const data = await listPermissions({
        module_name: dirModule || undefined,
        search: dirSearch.trim() || undefined,
      });
      setDirData(data);
    } catch (err) {
      setDirError(getApiErrorMessage(err, 'Failed to search permissions.'));
    } finally {
      setDirLoading(false);
    }
  }, [dirModule, dirSearch]);

  useEffect(() => {
    if (activeTab !== 'directory') return undefined;
    const delayMs = dirSearch.trim() ? 200 : 0;
    const timer = setTimeout(() => {
      fetchDirectory();
    }, delayMs);
    return () => clearTimeout(timer);
  }, [activeTab, dirSearch, fetchDirectory]);

  const effectiveDirData = useMemo(() => {
    if (dirData) return dirData;
    if (!dirSearch.trim() && !dirModule && catalog.permissions.length > 0) {
      return catalog;
    }
    return null;
  }, [dirData, dirSearch, dirModule, catalog]);

  const moduleNames = useMemo(
    () => catalog.by_module.map((m) => m.module_name),
    [catalog.by_module]
  );

  const protectedCodeSet = useMemo(
    () => new Set(rolePermData?.protected_permission_codes || []),
    [rolePermData]
  );

  const originalIds = useMemo(
    () => new Set((rolePermData?.permissions || []).map((p) => p.id)),
    [rolePermData]
  );

  const diffSummary = useMemo(() => {
    const added = [];
    const removed = [];
    for (const perm of catalog.permissions) {
      const was = originalIds.has(perm.id);
      const now = draftIds.has(perm.id);
      if (!was && now) added.push(perm);
      if (was && !now) removed.push(perm);
    }
    return {
      added,
      removed,
      hasChanges: added.length > 0 || removed.length > 0,
    };
  }, [catalog.permissions, originalIds, draftIds]);

  const filteredMatrixModules = useMemo(() => {
    const q = matrixSearch.trim().toLowerCase();
    return catalog.by_module
      .filter((mod) => !matrixModuleFilter || mod.module_name === matrixModuleFilter)
      .map((mod) => ({
        ...mod,
        permissions: mod.permissions.filter((p) => {
          if (matrixActionFilter) {
            const code = (p.action_code || String(p.permission_code || '').split('.').pop() || '').toLowerCase();
            if (code !== matrixActionFilter) return false;
          }
          if (!q) return true;
          return (
            p.permission_code.toLowerCase().includes(q) ||
            p.permission_name.toLowerCase().includes(q) ||
            p.module_name.toLowerCase().includes(q)
          );
        }),
      }))
      .filter((mod) => mod.permissions.length > 0);
  }, [catalog.by_module, matrixSearch, matrixModuleFilter, matrixActionFilter]);

  const totalMappings = useMemo(
    () => catalog.permissions.reduce((sum, p) => sum + (p.roles?.length || 0), 0),
    [catalog.permissions]
  );

  const handleSelectRole = (roleId) => {
    setSelectedRoleId(roleId);
    setFeedback(null);
    setSaveError(null);
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('roleId', String(roleId));
    setSearchParams(nextParams, { replace: true });
  };

  const togglePermission = (perm) => {
    if (protectedCodeSet.has(perm.permission_code)) {
      return;
    }
    setDraftIds((prev) => {
      const next = new Set(prev);
      if (next.has(perm.id)) {
        next.delete(perm.id);
      } else {
        next.add(perm.id);
      }
      return next;
    });
  };

  const toggleModuleAll = (modPermissions, selectAll) => {
    setDraftIds((prev) => {
      const next = new Set(prev);
      for (const perm of modPermissions) {
        if (protectedCodeSet.has(perm.permission_code)) {
          next.add(perm.id);
          continue;
        }
        if (selectAll) {
          next.add(perm.id);
        } else {
          next.delete(perm.id);
        }
      }
      return next;
    });
  };

  const handleResetDraft = () => {
    setDraftIds(new Set(originalIds));
  };

  const handleConfirmSave = async (reason) => {
    if (!selectedRoleId) return;
    setSaving(true);
    setSaveError(null);
    try {
      const result = await replaceRolePermissions(selectedRoleId, {
        permission_ids: Array.from(draftIds).sort((a, b) => a - b),
        reason,
      });

      const editedRoleName = result?.role?.name || rolePermData?.role?.name || '';
      const userHoldsEditedRole = (user?.roles || []).some(
        (r) => r.toLowerCase() === editedRoleName.toLowerCase()
      );

      setSaveModalOpen(false);
      setFeedback({
        type: 'success',
        message: `Permissions updated for "${editedRoleName}" (+${result.added_count} added, -${result.removed_count} removed).${
          userHoldsEditedRole ? ' Your active session permissions were refreshed.' : ''
        }`,
      });

      await Promise.all([
        loadSelectedRolePermissions(selectedRoleId),
        loadBaseData(),
        userHoldsEditedRole ? refreshSession() : Promise.resolve(),
      ]);
    } catch (err) {
      setSaveError(getApiErrorMessage(err, 'Failed to update role permissions.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Permissions & Role Matrix</h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Inspect hospital permissions grouped by module and manage role-permission assignments with live RBAC enforcement.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canManageRoles && (
            <Link
              to="/admin/roles"
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <ShieldCheck className="h-4 w-4 text-slate-500" />
              Role Management
            </Link>
          )}
          <button
            type="button"
            onClick={() => {
              loadBaseData();
              if (selectedRoleId) loadSelectedRolePermissions(selectedRoleId);
              if (activeTab === 'directory') fetchDirectory();
            }}
            disabled={catalogLoading}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${catalogLoading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Feedback Banner */}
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
          label="Total Permissions"
          value={formatNumber(catalog.total)}
          subtitle="Verified backend permission codes"
          icon={KeyRound}
          tone="blue"
        />
        <StatCard
          label="Modules"
          value={formatNumber(catalog.by_module.length)}
          subtitle="Functional hospital modules"
          icon={Layers}
          tone="indigo"
        />
        <StatCard
          label="Role-Permission Links"
          value={formatNumber(totalMappings)}
          subtitle="Total active grants across roles"
          icon={ShieldCheck}
          tone="emerald"
        />
        <StatCard
          label={rolePermData ? `Assigned to "${rolePermData.role.name}"` : 'Selected Role'}
          value={rolePermData ? `${formatNumber(draftIds.size)} / ${formatNumber(catalog.total)}` : '—'}
          subtitle={
            protectedCodeSet.size > 0
              ? `${protectedCodeSet.size} core admin permissions locked`
              : 'Live RBAC assignment'
          }
          icon={Lock}
          tone="amber"
        />
      </div>

      {/* Tabs */}
      <div className="border-b border-slate-200">
        <nav className="-mb-px flex gap-6" aria-label="Permissions views">
          <button
            type="button"
            onClick={() => setActiveTab('matrix')}
            className={`border-b-2 pb-3 text-sm font-semibold transition-colors ${
              activeTab === 'matrix'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-700'
            }`}
          >
            Role Permission Matrix
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('directory')}
            className={`border-b-2 pb-3 text-sm font-semibold transition-colors ${
              activeTab === 'directory'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-700'
            }`}
          >
            Permission Directory ({formatNumber(catalog.total)})
          </button>
        </nav>
      </div>

      {/* Main Content */}
      {catalogLoading ? (
        <div className="rounded-xl border border-slate-200 bg-white py-14">
          <LoadingSpinner label="Loading permissions catalog..." />
        </div>
      ) : catalogError ? (
        <ErrorState
          title="Could not load permissions"
          message={catalogError}
          onRetry={loadBaseData}
        />
      ) : activeTab === 'matrix' ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Left Role Selector */}
          <aside className="lg:col-span-3">
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Select Role ({formatNumber(roles.length)})
              </h2>
              <div className="mt-3 space-y-1.5">
                {roles.map((r) => {
                  const isSelected = r.id === selectedRoleId;
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => handleSelectRole(r.id)}
                      className={`flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left text-sm transition-colors ${
                        isSelected
                          ? 'bg-blue-50 font-semibold text-blue-700 ring-1 ring-inset ring-blue-200'
                          : 'text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <span className="flex items-center gap-2 truncate">
                        {r.is_protected ? (
                          <Lock className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
                        ) : (
                          <Shield className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                        )}
                        <span className="truncate">{r.name}</span>
                      </span>
                      {r.permission_count !== undefined && (
                        <span
                          className={`rounded-full px-2 py-0.5 text-xs ${
                            isSelected
                              ? 'bg-blue-100 text-blue-700'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {r.permission_count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </aside>

          {/* Right Permission Assignment Editor */}
          <section className="lg:col-span-9 space-y-4">
            {rolePermLoading ? (
              <div className="rounded-xl border border-slate-200 bg-white py-14">
                <LoadingSpinner label="Loading role permissions..." />
              </div>
            ) : rolePermError ? (
              <ErrorState
                title="Could not load role permissions"
                message={rolePermError}
                onRetry={() => selectedRoleId && loadSelectedRolePermissions(selectedRoleId)}
              />
            ) : !rolePermData ? (
              <EmptyState
                title="Select a role to manage permissions"
                description="Choose any hospital role from the list to inspect or update its permission matrix."
              />
            ) : (
              <>
                {/* Role Header + Action Bar */}
                <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <div className="flex items-center gap-2.5">
                        <h2 className="text-base font-bold text-slate-900">
                          Role: {rolePermData.role.name}
                        </h2>
                        <StatusBadge
                          label={rolePermData.role.is_protected ? 'System (Protected)' : 'Custom'}
                          tone={rolePermData.role.is_protected ? 'indigo' : 'blue'}
                        />
                      </div>
                      <p className="mt-1 text-xs text-slate-500">
                        {formatNumber(draftIds.size)} of {formatNumber(catalog.total)} permissions
                        selected
                        {diffSummary.hasChanges && (
                          <span className="ml-2 font-semibold text-amber-700">
                            ({diffSummary.added.length > 0 ? `+${diffSummary.added.length} added` : ''}
                            {diffSummary.added.length > 0 && diffSummary.removed.length > 0
                              ? ', '
                              : ''}
                            {diffSummary.removed.length > 0
                              ? `-${diffSummary.removed.length} removed`
                              : ''}
                            )
                          </span>
                        )}
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={!diffSummary.hasChanges || saving}
                        onClick={handleResetDraft}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Reset
                      </button>
                      <button
                        type="button"
                        disabled={!diffSummary.hasChanges || saving}
                        onClick={() => {
                          setSaveError(null);
                          setSaveModalOpen(true);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <Save className="h-3.5 w-3.5" />
                        Save Permissions
                      </button>
                    </div>
                  </div>

                  {/* Protected admin core permissions notice */}
                  {protectedCodeSet.size > 0 && (
                    <div className="flex items-start gap-2.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3.5 py-2.5 text-xs text-indigo-800">
                      <Lock className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600" />
                      <p>
                        <strong>Admin Lockout Protection:</strong> The {protectedCodeSet.size} core
                        Administration permissions are locked on the <code>admin</code> role and
                        cannot be removed.
                      </p>
                    </div>
                  )}

                  {/* Matrix Search & Module Filter */}
                  <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
                    <div className="relative flex-1">
                      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                      <input
                        type="search"
                        value={matrixSearch}
                        onChange={(e) => setMatrixSearch(e.target.value)}
                        placeholder="Filter permissions by code, name, or module..."
                        className="block w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                      />
                    </div>
                    <select
                      aria-label="Filter matrix by module"
                      value={matrixModuleFilter}
                      onChange={(e) => setMatrixModuleFilter(e.target.value)}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      <option value="">All Modules</option>
                      {moduleNames.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="Filter matrix by action"
                      value={matrixActionFilter}
                      onChange={(e) => setMatrixActionFilter(e.target.value)}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      <option value="">All Actions</option>
                      {Object.entries(ACTION_LABELS).map(([key, info]) => (
                        <option key={key} value={key}>
                          {info.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Module Groups */}
                {filteredMatrixModules.length === 0 ? (
                  <EmptyState
                    title="No permissions match your filter"
                    description="Clear the search or module filter to inspect all permissions."
                  />
                ) : (
                  <div className="space-y-4">
                    {filteredMatrixModules.map((mod) => {
                      const selectedInMod = mod.permissions.filter((p) =>
                        draftIds.has(p.id)
                      ).length;
                      const allSelected = selectedInMod === mod.permissions.length;
                      const allLocked = mod.permissions.every((p) =>
                        protectedCodeSet.has(p.permission_code)
                      );

                      return (
                        <div
                          key={mod.module_name}
                          className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden"
                        >
                          <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50 px-5 py-3">
                            <div className="flex items-center gap-2">
                              <h3 className="text-sm font-semibold text-slate-900">
                                {mod.module_name}
                              </h3>
                              <span className="rounded-full bg-slate-200/70 px-2 py-0.5 text-xs font-medium text-slate-700">
                                {selectedInMod} / {mod.permissions.length}
                              </span>
                            </div>
                            {!allLocked && (
                              <button
                                type="button"
                                onClick={() => toggleModuleAll(mod.permissions, !allSelected)}
                                className="text-xs font-medium text-blue-600 hover:text-blue-700"
                              >
                                {allSelected ? 'Clear Module' : 'Select All'}
                              </button>
                            )}
                          </div>

                          <div className="divide-y divide-slate-100">
                            {mod.permissions.map((perm) => {
                              const checked = draftIds.has(perm.id);
                              const locked = protectedCodeSet.has(perm.permission_code);
                              const changed = originalIds.has(perm.id) !== checked;

                              return (
                                <label
                                  key={perm.id}
                                  className={`flex items-start justify-between gap-4 px-5 py-3 transition-colors ${
                                    locked
                                      ? 'cursor-not-allowed bg-indigo-50/30'
                                      : 'cursor-pointer hover:bg-slate-50'
                                  }`}
                                >
                                  <div className="flex items-start gap-3">
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      disabled={locked}
                                      onChange={() => togglePermission(perm)}
                                      className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500 disabled:opacity-60"
                                    />
                                    <div>
                                      <div className="flex flex-wrap items-center gap-2">
                                        <span className="text-sm font-medium text-slate-900">
                                          {perm.permission_name}
                                        </span>
                                        <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-700">
                                          {perm.permission_code}
                                        </code>
                                        <StatusBadge {...getPermissionActionBadge(perm)} />
                                        {perm.default_scope && (
                                          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                                            Scope: {perm.default_scope}
                                          </span>
                                        )}
                                        {locked && (
                                          <span className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700">
                                            <Lock className="h-3 w-3" />
                                            Protected Core
                                          </span>
                                        )}
                                        {changed && !locked && (
                                          <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                                            {checked ? 'Will Add' : 'Will Remove'}
                                          </span>
                                        )}
                                      </div>
                                      {perm.description && (
                                        <p className="mt-0.5 text-xs text-slate-500">
                                          {perm.description}
                                        </p>
                                      )}
                                    </div>
                                  </div>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      ) : (
        /* Permission Directory Tab */
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <div className="relative flex-1 max-w-md">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={dirSearch}
                  onChange={(e) => setDirSearch(e.target.value)}
                  placeholder="Search permissions by code, name, or module..."
                  className="block w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <select
                aria-label="Filter directory by module"
                value={dirModule}
                onChange={(e) => setDirModule(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="">All Modules</option>
                {moduleNames.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
              {(dirSearch || dirModule) && (
                <button
                  type="button"
                  onClick={() => {
                    setDirSearch('');
                    setDirModule('');
                  }}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50"
                >
                  Reset
                </button>
              )}
            </div>
          </div>

          {dirLoading && !effectiveDirData ? (
            <div className="rounded-xl border border-slate-200 bg-white py-12">
              <LoadingSpinner label="Searching permissions..." />
            </div>
          ) : dirError ? (
            <ErrorState
              title="Could not load permission directory"
              message={dirError}
              onRetry={fetchDirectory}
            />
          ) : !effectiveDirData || effectiveDirData.by_module.length === 0 ? (
            <EmptyState
              title="No permissions found"
              description="Adjust your search query or module filter to inspect available permissions."
            />
          ) : (
            <div className="space-y-4">
              {effectiveDirData.by_module.map((mod) => (
                <div
                  key={mod.module_name}
                  className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden"
                >
                  <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-5 py-3">
                    <h3 className="text-sm font-semibold text-slate-900">{mod.module_name}</h3>
                    <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-medium text-blue-700">
                      {formatNumber(mod.count)} permission(s)
                    </span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="min-w-full divide-y divide-slate-100 text-left text-sm">
                      <thead className="bg-white text-xs font-semibold uppercase tracking-wide text-slate-400">
                        <tr>
                          <th className="px-5 py-2.5">Code</th>
                          <th className="px-5 py-2.5">Permission Name</th>
                          <th className="px-5 py-2.5">Action & Scope</th>
                          <th className="px-5 py-2.5">Description</th>
                          <th className="px-5 py-2.5">Assigned Roles</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {mod.permissions.map((perm) => {
                          const actBadge = getPermissionActionBadge(perm);
                          return (
                            <tr key={perm.id} className="hover:bg-slate-50/70">
                              <td className="px-5 py-3 whitespace-nowrap">
                                <code className="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs font-semibold text-blue-700">
                                  {perm.permission_code}
                                </code>
                              </td>
                              <td className="px-5 py-3 font-medium text-slate-900">
                                <div className="flex items-center gap-2">
                                  <span>{perm.permission_name}</span>
                                  {perm.is_protected_core && (
                                    <StatusBadge label="Core Protected" tone="indigo" />
                                  )}
                                </div>
                              </td>
                              <td className="px-5 py-3 whitespace-nowrap">
                                <div className="flex items-center gap-1.5">
                                  <StatusBadge label={actBadge.label} tone={actBadge.tone} />
                                  {perm.default_scope && (
                                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">
                                      {perm.default_scope}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-5 py-3 text-xs text-slate-500">
                                {perm.description || '—'}
                              </td>
                              <td className="px-5 py-3">
                                {perm.roles && perm.roles.length > 0 ? (
                                  <div className="flex flex-wrap gap-1.5">
                                    {perm.roles.map((r) => (
                                      <button
                                        key={r.id}
                                        type="button"
                                        onClick={() => {
                                          handleSelectRole(r.id);
                                          setActiveTab('matrix');
                                        }}
                                        title={`Edit permissions for ${r.name}`}
                                        className="inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs font-medium text-slate-700 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700"
                                      >
                                        {r.name}
                                      </button>
                                    ))}
                                  </div>
                                ) : (
                                  <span className="text-xs text-slate-400">Unassigned</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Confirm Save Role Permissions Modal (supports optional audit reason) */}
      <ConfirmationModal
        open={saveModalOpen}
        title={`Update permissions for "${rolePermData?.role?.name || ''}"?`}
        message={`This will apply ${diffSummary.added.length} addition(s) and ${diffSummary.removed.length} removal(s) immediately across all users holding this role.`}
        confirmLabel="Save Permissions"
        variant="primary"
        showReasonInput={true}
        reasonLabel="Audit reason (optional, max 255 characters)"
        reasonPlaceholder="e.g. Updated clinical permissions per department policy"
        loading={saving}
        errorMessage={saveError}
        onConfirm={handleConfirmSave}
        onCancel={() => !saving && setSaveModalOpen(false)}
      />
    </div>
  );
}
