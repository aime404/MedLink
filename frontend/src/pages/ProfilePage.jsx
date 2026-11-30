import { useState } from 'react';
import {
  BadgeCheck,
  Building2,
  Calendar,
  KeyRound,
  Mail,
  RefreshCw,
  Shield,
  UserCircle,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { normalizeApiError } from '../services/apiClient';

/**
 * Read-only My Profile page displaying strictly verified GET /api/auth/me fields:
 * full_name, email, department_name, license_no, is_active, created_at, roles, permissions.
 * No invented fields (phone, username, job title, facility ID, MFA, last-login).
 */
export default function ProfilePage() {
  const { user, refreshSession } = useAuth();
  const [refreshing, setRefreshing] = useState(false);
  const [refreshMessage, setRefreshMessage] = useState(null);
  const [refreshError, setRefreshError] = useState(null);

  const handleRefresh = async () => {
    setRefreshing(true);
    setRefreshMessage(null);
    setRefreshError(null);
    try {
      await refreshSession();
      setRefreshMessage('Profile and live permissions refreshed from the server.');
    } catch (error) {
      const normalized = normalizeApiError(error);
      setRefreshError(normalized.message);
    } finally {
      setRefreshing(false);
    }
  };

  const roles = Array.isArray(user?.roles) ? user.roles : [];
  const permissions = Array.isArray(user?.permissions) ? user.permissions : [];

  const formattedCreatedAt = user?.created_at
    ? new Date(user.created_at).toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      })
    : 'Not recorded';

  return (
    <div className="space-y-6">
      {/* Page header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-bold text-slate-900">My Profile</h2>
          <p className="mt-1 text-sm text-slate-600">
            Your verified MEDLINK account details, assigned roles, and live database permissions.
          </p>
        </div>
        <button
          type="button"
          onClick={handleRefresh}
          disabled={refreshing}
          className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 transition-colors"
        >
          <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
          {refreshing ? 'Refreshing...' : 'Refresh Permissions'}
        </button>
      </div>

      {refreshMessage && (
        <div
          role="status"
          className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          {refreshMessage}
        </div>
      )}

      {refreshError && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
        >
          {refreshError}
        </div>
      )}

      {/* Account Information Card */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between border-b border-slate-100 pb-5">
          <div className="flex items-center gap-3.5">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-blue-50 text-blue-600">
              <UserCircle className="h-7 w-7" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-slate-900">{user?.full_name}</h3>
              <p className="text-sm text-slate-500">{user?.email}</p>
            </div>
          </div>
          <span
            className={`inline-flex w-fit items-center rounded-full px-3 py-1 text-xs font-semibold ${
              user?.is_active
                ? 'bg-emerald-50 text-emerald-700'
                : 'bg-red-50 text-red-700'
            }`}
          >
            {user?.is_active ? 'Active Account' : 'Inactive Account'}
          </span>
        </div>

        <dl className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="rounded-lg bg-slate-50 p-4">
            <dt className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
              <Mail className="h-3.5 w-3.5" />
              Email Address
            </dt>
            <dd className="mt-1 text-sm font-medium text-slate-900">{user?.email || '—'}</dd>
          </div>

          <div className="rounded-lg bg-slate-50 p-4">
            <dt className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
              <Building2 className="h-3.5 w-3.5" />
              Department
            </dt>
            <dd className="mt-1 text-sm font-medium text-slate-900">
              {user?.department_name || 'Not assigned'}
            </dd>
          </div>

          <div className="rounded-lg bg-slate-50 p-4">
            <dt className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
              <BadgeCheck className="h-3.5 w-3.5" />
              License Number
            </dt>
            <dd className="mt-1 text-sm font-medium text-slate-900">
              {user?.license_no || 'Not applicable'}
            </dd>
          </div>

          <div className="rounded-lg bg-slate-50 p-4">
            <dt className="flex items-center gap-1.5 text-xs font-medium text-slate-500">
              <Calendar className="h-3.5 w-3.5" />
              Account Created
            </dt>
            <dd className="mt-1 text-sm font-medium text-slate-900">{formattedCreatedAt}</dd>
          </div>
        </dl>
      </section>

      {/* Assigned Roles & Live Permissions */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-blue-600" />
            <h3 className="text-sm font-semibold text-slate-900">
              Assigned Roles ({roles.length})
            </h3>
          </div>
          {roles.length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">No roles assigned.</p>
          ) : (
            <div className="mt-4 flex flex-wrap gap-2">
              {roles.map((role) => (
                <span
                  key={role}
                  className="inline-flex items-center rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-sm font-medium capitalize text-blue-700"
                >
                  {role}
                </span>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-blue-600" />
            <h3 className="text-sm font-semibold text-slate-900">
              Active Permissions ({permissions.length})
            </h3>
          </div>
          {permissions.length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">No permissions assigned.</p>
          ) : (
            <div className="mt-4 flex flex-wrap gap-2">
              {permissions.map((perm) => (
                <span
                  key={perm}
                  className="inline-flex items-center rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-xs text-slate-700"
                >
                  {perm}
                </span>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
