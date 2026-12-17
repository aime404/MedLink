import { useEffect, useState } from 'react';
import {
  BadgeCheck,
  Building2,
  Calendar,
  KeyRound,
  Mail,
  RefreshCw,
  Shield,
  ShieldCheck,
  UserCircle,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { normalizeApiError } from '../services/apiClient';
import {
  beginMfaEnrollment,
  confirmMfaEnrollment,
  fetchMfaStatus,
  regenerateRecoveryCodes,
} from '../services/authService';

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
  const [mfaStatus, setMfaStatus] = useState(null);
  const [mfaEnrollData, setMfaEnrollData] = useState(null);
  const [mfaCode, setMfaCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState(null);
  const [mfaBusy, setMfaBusy] = useState(false);
  const [mfaMessage, setMfaMessage] = useState(null);
  const [mfaError, setMfaError] = useState(null);
  const [regenCode, setRegenCode] = useState('');

  useEffect(() => {
    fetchMfaStatus()
      .then((d) => setMfaStatus(d))
      .catch(() => {});
  }, []);

  const handleBeginMfa = async () => {
    setMfaBusy(true);
    setMfaError(null);
    setMfaMessage(null);
    setRecoveryCodes(null);
    try {
      const data = await beginMfaEnrollment();
      setMfaEnrollData(data);
      setMfaCode('');
    } catch (err) {
      setMfaError(normalizeApiError(err).message);
    } finally {
      setMfaBusy(false);
    }
  };

  const handleConfirmMfa = async (e) => {
    e.preventDefault();
    setMfaBusy(true);
    setMfaError(null);
    try {
      const res = await confirmMfaEnrollment(mfaCode.trim());
      setMfaEnrollData(null);
      setMfaCode('');
      setRecoveryCodes(res.recovery_codes || []);
      setMfaStatus({ mfa_enabled: true, status: 'enabled', remaining_recovery_codes: (res.recovery_codes || []).length });
      setMfaMessage('TOTP MFA enabled. Save your single-use recovery codes below—they will not be shown again.');
      await refreshSession();
    } catch (err) {
      setMfaError(normalizeApiError(err).message);
    } finally {
      setMfaBusy(false);
    }
  };

  const handleRegenCodes = async (e) => {
    e.preventDefault();
    setMfaBusy(true);
    setMfaError(null);
    setMfaMessage(null);
    try {
      const res = await regenerateRecoveryCodes(regenCode.trim());
      setRegenCode('');
      setRecoveryCodes(res.recovery_codes || []);
      setMfaStatus((prev) => ({ ...(prev || {}), remaining_recovery_codes: (res.recovery_codes || []).length }));
      setMfaMessage('Recovery codes regenerated. Save them now—previous codes are invalidated.');
    } catch (err) {
      setMfaError(normalizeApiError(err).message);
    } finally {
      setMfaBusy(false);
    }
  };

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

      {/* Two-Factor Authentication (TOTP MFA) */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-blue-600" />
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Two-Factor Authentication (TOTP MFA)
              </h3>
              <p className="text-xs text-slate-500">
                Required for Director of Finance sign-in and every refund approval or rejection.
              </p>
            </div>
          </div>
          <span
            className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${
              mfaStatus?.mfa_enabled
                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                : 'bg-amber-50 text-amber-800 border border-amber-200'
            }`}
          >
            {mfaStatus?.mfa_enabled ? 'Enabled' : mfaStatus?.status === 'pending_enrollment' ? 'Pending Verification' : 'Not Enrolled'}
          </span>
        </div>

        {roles.includes('director_of_finance') && !mfaStatus?.mfa_enabled && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900">
            <strong>Action Required:</strong> Director of Finance accounts must complete TOTP MFA enrollment before approving or rejecting refund requests.
          </div>
        )}

        {mfaMessage && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-800">
            {mfaMessage}
          </div>
        )}
        {mfaError && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-700">
            {mfaError}
          </div>
        )}

        {!mfaStatus?.mfa_enabled && !mfaEnrollData && (
          <button
            type="button"
            disabled={mfaBusy}
            onClick={handleBeginMfa}
            className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
          >
            {mfaBusy ? 'Preparing...' : 'Set Up Authenticator App (TOTP)'}
          </button>
        )}

        {mfaEnrollData && (
          <form onSubmit={handleConfirmMfa} className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3 text-xs">
            <p className="font-semibold text-slate-900">Step 1: Add this key or otpauth URI to your authenticator app</p>
            <div className="space-y-1.5">
              <p className="text-slate-600">Manual Entry Key (Base32):</p>
              <p className="rounded bg-white border border-slate-200 px-3 py-2 font-mono font-bold text-slate-900 select-all">
                {mfaEnrollData.manual_entry_key}
              </p>
              <p className="text-slate-600 mt-2">Authenticator URI:</p>
              <p className="rounded bg-white border border-slate-200 px-3 py-2 font-mono text-[11px] text-slate-700 break-all select-all">
                {mfaEnrollData.otpauth_uri}
              </p>
            </div>
            <div className="pt-2">
              <label className="block font-semibold text-slate-700 mb-1">
                Step 2: Enter 6-digit code from your authenticator app *
              </label>
              <div className="flex flex-wrap gap-2">
                <input
                  required
                  type="text"
                  inputMode="numeric"
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  placeholder="000000"
                  className="w-40 rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-center"
                />
                <button
                  type="submit"
                  disabled={mfaBusy}
                  className="rounded-lg bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                >
                  {mfaBusy ? 'Verifying...' : 'Confirm & Enable MFA'}
                </button>
              </div>
            </div>
          </form>
        )}

        {recoveryCodes && recoveryCodes.length > 0 && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-xs space-y-2">
            <p className="font-bold text-amber-950">Single-Use Recovery Codes (Shown Once)</p>
            <p className="text-amber-900">Store these securely. Each code can be used once if you lose access to your authenticator app.</p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
              {recoveryCodes.map((c) => (
                <code key={c} className="rounded bg-white border border-amber-200 px-2.5 py-1.5 font-mono font-bold text-center text-slate-900">
                  {c}
                </code>
              ))}
            </div>
          </div>
        )}

        {mfaStatus?.mfa_enabled && (
          <form onSubmit={handleRegenCodes} className="flex flex-wrap items-end gap-2 pt-2 border-t border-slate-100 text-xs">
            <div>
              <p className="text-slate-600 mb-1">
                Remaining unused recovery codes: <strong>{mfaStatus.remaining_recovery_codes ?? 0}</strong>
              </p>
              <input
                required
                type="text"
                inputMode="numeric"
                value={regenCode}
                onChange={(e) => setRegenCode(e.target.value)}
                placeholder="Enter 6-digit TOTP code"
                className="w-48 rounded-lg border border-slate-300 px-3 py-1.5 font-mono"
              />
            </div>
            <button
              type="submit"
              disabled={mfaBusy}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50"
            >
              Regenerate Recovery Codes
            </button>
          </form>
        )}
      </section>
    </div>
  );
}
