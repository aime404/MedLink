import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Clock,
  Eye,
  FileSearch,
  Filter,
  Lock,
  RefreshCw,
  Search,
  ShieldAlert,
  User,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasPermission } from '../utils/permissions';
import {
  AUDIT_ACTIONS,
  getAuditLogById,
  listAuditLogs,
} from '../services/auditLogsService';
import { listUsers } from '../services/usersService';
import StatCard from '../components/common/StatCard';
import StatusBadge from '../components/common/StatusBadge';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import EmptyState from '../components/common/EmptyState';
import Pagination from '../components/common/Pagination';
import { formatDateTime, formatNumber } from '../utils/formatters';

const ACTION_TONES = {
  create: 'active',
  update: 'blue',
  delete: 'red',
  login: 'indigo',
  print: 'amber',
  reopen: 'amber',
};

const KNOWN_TABLES = [
  'users',
  'roles',
  'role_permissions',
  'user_roles',
  'departments',
];

// Defensive client-side redaction mirroring backend audit.service.js SENSITIVE_KEYS
const SENSITIVE_KEYS = new Set([
  'password',
  'password_hash',
  'passwordhash',
  'newpassword',
  'currentpassword',
  'confirmpassword',
  'token',
  'access_token',
  'refresh_token',
  'jwt',
  'authorization',
  'secret',
]);

function sanitizeDisplayValue(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map(sanitizeDisplayValue);
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase())) {
        continue;
      }
      out[k] = sanitizeDisplayValue(v);
    }
    return out;
  }
  return value;
}

function getApiErrorMessage(err, fallback) {
  return err?.response?.data?.error?.message || err?.message || fallback;
}

function renderActorCell(log) {
  if (log.user_id === null || log.user_id === undefined) {
    return (
      <div>
        <p className="font-medium text-slate-600">Unauthenticated / System</p>
        <p className="text-xs text-slate-400">No user ID recorded</p>
      </div>
    );
  }
  if (log.actor && (log.actor.full_name || log.actor.email)) {
    return (
      <div>
        <p className="font-medium text-slate-900">{log.actor.full_name || `User #${log.user_id}`}</p>
        <p className="text-xs text-slate-500">
          {log.actor.email || `ID #${log.user_id}`}
        </p>
      </div>
    );
  }
  return (
    <div>
      <p className="font-medium text-slate-700">Deleted / Unknown User</p>
      <p className="text-xs text-slate-400">User ID #{log.user_id}</p>
    </div>
  );
}

function getOutcomeBadge(newValue) {
  if (!newValue || typeof newValue !== 'object') return null;
  const outcome = typeof newValue.outcome === 'string' ? newValue.outcome.toLowerCase() : null;
  if (!outcome) return null;
  if (outcome === 'blocked' || outcome === 'failed' || outcome === 'denied') {
    return <StatusBadge label={outcome} tone="red" />;
  }
  if (outcome === 'success' || outcome === 'allowed') {
    return <StatusBadge label={outcome} tone="active" />;
  }
  return <StatusBadge label={outcome} tone="amber" />;
}

function AuditDetailModal({ open, auditLog, loading, errorMessage, onClose, onRetry }) {
  useEffect(() => {
    if (!open) return undefined;
    const handleKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  const safeOld = useMemo(
    () => (auditLog ? sanitizeDisplayValue(auditLog.old_value) : null),
    [auditLog]
  );
  const safeNew = useMemo(
    () => (auditLog ? sanitizeDisplayValue(auditLog.new_value) : null),
    [auditLog]
  );

  if (!open) return null;

  const recordedIp =
    safeNew && typeof safeNew === 'object' && typeof safeNew.ip === 'string' ? safeNew.ip : null;
  const recordedUa =
    safeNew && typeof safeNew === 'object' && typeof safeNew.user_agent === 'string'
      ? safeNew.user_agent
      : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="audit-detail-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <div className="relative z-10 flex max-h-[88vh] w-full max-w-3xl flex-col rounded-2xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-6 py-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="audit-detail-modal-title" className="text-base font-semibold text-slate-900">
                {auditLog ? `Audit Record #${auditLog.id}` : 'Audit Record Details'}
              </h2>
              {auditLog && (
                <StatusBadge
                  label={auditLog.action}
                  tone={ACTION_TONES[auditLog.action] || 'blue'}
                />
              )}
              {auditLog && getOutcomeBadge(safeNew)}
              <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                <Lock className="h-3 w-3" />
                Read-Only
              </span>
            </div>
            {auditLog && (
              <p className="mt-1 text-xs text-slate-500">
                Recorded {formatDateTime(auditLog.created_at)}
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

        <div className="overflow-y-auto px-6 py-5 space-y-5">
          {loading ? (
            <div className="py-10">
              <LoadingSpinner label="Loading audit event details..." />
            </div>
          ) : errorMessage ? (
            <ErrorState
              title="Could not load audit event"
              message={errorMessage}
              onRetry={onRetry}
            />
          ) : auditLog ? (
            <>
              {/* Metadata Grid */}
              <div className="grid grid-cols-1 gap-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4 sm:grid-cols-2">
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-slate-400">
                    Actor
                  </p>
                  <div className="mt-1 text-sm">{renderActorCell(auditLog)}</div>
                </div>
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-slate-400">
                    Affected Resource
                  </p>
                  <p className="mt-1 text-sm font-medium text-slate-900">
                    {auditLog.table_name ? (
                      <code className="rounded bg-white px-1.5 py-0.5 font-mono text-xs text-blue-700 border border-slate-200">
                        {auditLog.table_name}
                      </code>
                    ) : (
                      '—'
                    )}
                    {auditLog.record_id !== null && auditLog.record_id !== undefined && (
                      <span className="ml-2 text-xs text-slate-600">
                        Record #{auditLog.record_id}
                      </span>
                    )}
                  </p>
                </div>
                <div className="sm:col-span-2">
                  <p className="text-xs font-medium uppercase tracking-wide text-slate-400">
                    Reason
                  </p>
                  <p className="mt-1 text-sm text-slate-800">{auditLog.reason || '—'}</p>
                </div>
                {(recordedIp || recordedUa) && (
                  <div className="sm:col-span-2 border-t border-slate-200 pt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div>
                      <p className="text-xs font-medium uppercase tracking-wide text-slate-400">
                        Recorded IP
                      </p>
                      <p className="mt-0.5 font-mono text-xs text-slate-700">
                        {recordedIp || '—'}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs font-medium uppercase tracking-wide text-slate-400">
                        User Agent
                      </p>
                      <p className="mt-0.5 break-all text-xs text-slate-600">
                        {recordedUa || '—'}
                      </p>
                    </div>
                  </div>
                )}
              </div>

              {/* Old vs New State */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="rounded-xl border border-slate-200 overflow-hidden">
                  <div className="border-b border-slate-200 bg-slate-50 px-4 py-2.5">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                      Previous Value (old_value)
                    </h3>
                  </div>
                  <div className="p-4">
                    {safeOld === null ? (
                      <p className="text-xs text-slate-400 italic">No previous value recorded.</p>
                    ) : (
                      <pre className="max-h-72 overflow-auto rounded-lg bg-slate-900 p-3 text-xs text-slate-100">
                        {typeof safeOld === 'string' ? safeOld : JSON.stringify(safeOld, null, 2)}
                      </pre>
                    )}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 overflow-hidden">
                  <div className="border-b border-slate-200 bg-slate-50 px-4 py-2.5">
                    <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                      New Value (new_value)
                    </h3>
                  </div>
                  <div className="p-4">
                    {safeNew === null ? (
                      <p className="text-xs text-slate-400 italic">No new value recorded.</p>
                    ) : (
                      <pre className="max-h-72 overflow-auto rounded-lg bg-slate-900 p-3 text-xs text-slate-100">
                        {typeof safeNew === 'string' ? safeNew : JSON.stringify(safeNew, null, 2)}
                      </pre>
                    )}
                  </div>
                </div>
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

export default function AuditLogsPage() {
  const { user } = useAuth();
  const canViewUsers = hasPermission(user, 'users.view');

  // Filter state (100% aligned with verified GET /api/admin/audit-logs query params)
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [userId, setUserId] = useState('');
  const [action, setAction] = useState('');
  const [tableName, setTableName] = useState('');
  const [recordId, setRecordId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(20);

  // Actor options (loaded only when caller holds users.view)
  const [actorOptions, setActorOptions] = useState([]);

  // Audit logs list state
  const [items, setItems] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 20, total: 0, total_pages: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Detail modal state
  const [detailModal, setDetailModal] = useState({
    open: false,
    auditId: null,
    data: null,
    loading: false,
    error: null,
  });

  // Debounce search input
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  // Load actor dropdown options if caller also holds users.view
  useEffect(() => {
    if (!canViewUsers) return undefined;
    let active = true;
    listUsers({ page: 1, limit: 100 })
      .then((res) => {
        if (active) {
          setActorOptions(res?.items || []);
        }
      })
      .catch(() => {
        // Non-blocking: actor filter still works even if user list fails
      });
    return () => {
      active = false;
    };
  }, [canViewUsers]);

  const dateRangeInvalid = Boolean(from && to && from > to);

  const fetchLogs = useCallback(async () => {
    if (dateRangeInvalid) {
      setError('Start date ("From") must be on or before End date ("To").');
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const data = await listAuditLogs({
        user_id: userId || undefined,
        action: action || undefined,
        table_name: tableName.trim() || undefined,
        record_id: recordId.trim() || undefined,
        from: from || undefined,
        to: to || undefined,
        search: debouncedSearch || undefined,
        page,
        limit,
      });
      setItems(data?.items || []);
      setPagination(data?.pagination || { page, limit, total: 0, total_pages: 0 });
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load audit logs.'));
    } finally {
      setLoading(false);
    }
  }, [dateRangeInvalid, userId, action, tableName, recordId, from, to, debouncedSearch, page, limit]);

  useEffect(() => {
    fetchLogs();
  }, [fetchLogs]);

  const loadAuditDetail = useCallback(async (auditId) => {
    setDetailModal({ open: true, auditId, data: null, loading: true, error: null });
    try {
      const record = await getAuditLogById(auditId);
      setDetailModal({ open: true, auditId, data: record, loading: false, error: null });
    } catch (err) {
      setDetailModal({
        open: true,
        auditId,
        data: null,
        loading: false,
        error: getApiErrorMessage(err, 'Failed to load audit log record.'),
      });
    }
  }, []);

  const hasActiveFilters = Boolean(
    search || userId || action || tableName || recordId || from || to
  );

  const handleResetFilters = () => {
    setSearch('');
    setDebouncedSearch('');
    setUserId('');
    setAction('');
    setTableName('');
    setRecordId('');
    setFrom('');
    setTo('');
    setPage(1);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-bold text-slate-900">Audit Logs</h1>
            <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
              <Lock className="h-3 w-3" />
              Read-Only Security Trail
            </span>
          </div>
          <p className="mt-0.5 text-sm text-slate-500">
            Inspect immutable authentication, user, role, permission, and department activity records.
          </p>
        </div>

        <button
          type="button"
          onClick={fetchLogs}
          disabled={loading}
          className="inline-flex items-center gap-2 self-start rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 sm:self-auto"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Summary KPIs */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Matching Audit Events"
          value={formatNumber(pagination.total)}
          subtitle={hasActiveFilters ? 'Filtered result count' : 'Total recorded events'}
          icon={FileSearch}
          tone="blue"
        />
        <StatCard
          label="Current Page"
          value={
            pagination.total_pages > 0
              ? `${formatNumber(pagination.page)} / ${formatNumber(pagination.total_pages)}`
              : '0 / 0'
          }
          subtitle={`Showing up to ${pagination.limit} per page`}
          icon={Clock}
          tone="indigo"
        />
        <StatCard
          label="Events on Page"
          value={formatNumber(items.length)}
          subtitle="Ordered newest first"
          icon={Filter}
          tone="emerald"
        />
        <StatCard
          label="Integrity Mode"
          value="Read-Only"
          subtitle="Append-only · No API edits/deletes"
          icon={ShieldAlert}
          tone="amber"
        />
      </div>

      {/* Filters Panel */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
          {/* Search */}
          <div className="relative lg:col-span-2">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search reason, table name, actor name, or email..."
              className="block w-full rounded-lg border border-slate-300 py-2 pl-10 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {/* Actor / User filter */}
          <div>
            {canViewUsers && actorOptions.length > 0 ? (
              <select
                aria-label="Filter by actor"
                value={userId}
                onChange={(e) => {
                  setUserId(e.target.value);
                  setPage(1);
                }}
                className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="">All Actors</option>
                {actorOptions.map((u) => (
                  <option key={u.id} value={String(u.id)}>
                    {u.full_name} ({u.email})
                  </option>
                ))}
              </select>
            ) : (
              <div className="relative">
                <User className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="number"
                  min={1}
                  value={userId}
                  onChange={(e) => {
                    setUserId(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Actor User ID"
                  className="block w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            )}
          </div>

          {/* Action ENUM filter */}
          <div>
            <select
              aria-label="Filter by action"
              value={action}
              onChange={(e) => {
                setAction(e.target.value);
                setPage(1);
              }}
              className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">All Actions</option>
              {AUDIT_ACTIONS.map((act) => (
                <option key={act} value={act}>
                  {act}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6">
          {/* Affected resource (table_name) */}
          <div className="lg:col-span-2">
            <input
              type="text"
              list="audit-table-suggestions"
              value={tableName}
              maxLength={60}
              onChange={(e) => {
                setTableName(e.target.value);
                setPage(1);
              }}
              placeholder="Resource table (e.g. users, roles)"
              className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <datalist id="audit-table-suggestions">
              {KNOWN_TABLES.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
          </div>

          {/* Record ID */}
          <div>
            <input
              type="number"
              min={1}
              value={recordId}
              onChange={(e) => {
                setRecordId(e.target.value);
                setPage(1);
              }}
              placeholder="Record ID"
              className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {/* From date */}
          <div>
            <input
              type="date"
              aria-label="From date"
              value={from}
              onChange={(e) => {
                setFrom(e.target.value);
                setPage(1);
              }}
              className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {/* To date */}
          <div>
            <input
              type="date"
              aria-label="To date"
              value={to}
              onChange={(e) => {
                setTo(e.target.value);
                setPage(1);
              }}
              className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {/* Page Size + Reset */}
          <div className="flex items-center gap-2">
            <select
              aria-label="Records per page"
              value={limit}
              onChange={(e) => {
                setLimit(Number(e.target.value));
                setPage(1);
              }}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value={20}>20 / page</option>
              <option value={50}>50 / page</option>
              <option value={100}>100 / page</option>
            </select>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="shrink-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50"
              >
                Reset
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Audit Logs Table */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        {loading ? (
          <div className="py-12">
            <LoadingSpinner label="Loading audit logs..." />
          </div>
        ) : error ? (
          <div className="p-6">
            <ErrorState title="Could not load audit logs" message={error} onRetry={fetchLogs} />
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            title="No audit records found"
            description={
              hasActiveFilters
                ? 'No audit events match your current search or filter criteria.'
                : 'No audit log records have been recorded yet.'
            }
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-5 py-3.5">Timestamp</th>
                    <th className="px-5 py-3.5">Actor</th>
                    <th className="px-5 py-3.5">Action</th>
                    <th className="px-5 py-3.5">Affected Resource</th>
                    <th className="px-5 py-3.5">Reason</th>
                    <th className="px-5 py-3.5 text-right">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {items.map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50/70">
                      <td className="px-5 py-3.5 whitespace-nowrap">
                        <p
                          title={log.created_at}
                          className="font-medium text-slate-900"
                        >
                          {formatDateTime(log.created_at)}
                        </p>
                        <p className="text-xs text-slate-400">Audit #{log.id}</p>
                      </td>
                      <td className="px-5 py-3.5">{renderActorCell(log)}</td>
                      <td className="px-5 py-3.5 whitespace-nowrap">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StatusBadge
                            label={log.action}
                            tone={ACTION_TONES[log.action] || 'blue'}
                          />
                          {getOutcomeBadge(log.new_value)}
                        </div>
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap">
                        {log.table_name ? (
                          <div className="flex items-center gap-1.5">
                            <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs font-medium text-slate-700">
                              {log.table_name}
                            </code>
                            {log.record_id !== null && log.record_id !== undefined && (
                              <span className="text-xs text-slate-500">#{log.record_id}</span>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>
                      <td className="px-5 py-3.5 max-w-xs">
                        <p
                          title={log.reason || undefined}
                          className="truncate text-xs text-slate-600"
                        >
                          {log.reason || '—'}
                        </p>
                      </td>
                      <td className="px-5 py-3.5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => loadAuditDetail(log.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          Inspect
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <Pagination
              page={pagination.page}
              limit={pagination.limit}
              total={pagination.total}
              totalPages={pagination.total_pages}
              onPageChange={(nextPage) => setPage(nextPage)}
            />
          </>
        )}
      </div>

      {/* Audit Event Detail Modal */}
      <AuditDetailModal
        open={detailModal.open}
        auditLog={detailModal.data}
        loading={detailModal.loading}
        errorMessage={detailModal.error}
        onClose={() =>
          setDetailModal({ open: false, auditId: null, data: null, loading: false, error: null })
        }
        onRetry={() => detailModal.auditId && loadAuditDetail(detailModal.auditId)}
      />
    </div>
  );
}
