import React, { useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { hasPermission } from '../utils/permissions';
import * as svc from '../services/hrProcurementService';

const CATEGORIES = ['approvals', 'finance', 'hr', 'workforce', 'procurement', 'inventory', 'clinical', 'appointments', 'system'];

export default function Stage5fNotificationsPage() {
  const { user } = useAuth();
  const canManageProviders = hasPermission(user, 'notifications.manage');
  const canManageJobs = hasPermission(user, 'automation.manage');

  const [tab, setTab] = useState('center');
  const [notifData, setNotifData] = useState({ items: [], unread_count: 0 });
  const [prefs, setPrefs] = useState([]);
  const [providers, setProviders] = useState([]);
  const [deliveries, setDeliveries] = useState([]);
  const [jobsData, setJobsData] = useState({ jobs: [], recent_runs: [] });
  const [categoryFilter, setCategoryFilter] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function loadAll() {
    setLoading(true);
    setError('');
    try {
      const [nd, pr, pv, dl, jb] = await Promise.all([
        svc.listMyNotifications(categoryFilter ? { category: categoryFilter } : {}).catch(() => ({ items: [], unread_count: 0 })),
        svc.getNotificationPreferences().catch(() => []),
        canManageProviders ? svc.listNotificationProviders().catch(() => []) : [],
        canManageProviders ? svc.listNotificationDeliveries().catch(() => []) : [],
        canManageJobs ? svc.listAutomationJobs().catch(() => ({ jobs: [], recent_runs: [] })) : { jobs: [], recent_runs: [] },
      ]);
      setNotifData(nd);
      setPrefs(pr);
      setProviders(pv);
      setDeliveries(dl);
      setJobsData(jb);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to load notifications.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categoryFilter]);

  async function runAction(fn) {
    setError('');
    try {
      await fn();
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Operation failed.');
    }
  }

  const tabs = [
    { id: 'center', label: `Notification Center (${notifData.unread_count} unread)` },
    { id: 'preferences', label: 'Notification Settings' },
  ];
  if (canManageJobs) tabs.push({ id: 'jobs', label: `Automation Jobs (${jobsData.jobs?.length || 0})` });
  if (canManageProviders) tabs.push({ id: 'deliveries', label: `Delivery Monitoring (${deliveries.length})` });

  return (
    <div className="space-y-5 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Notifications & Automation</h1>
          <p className="text-sm text-slate-500">In-app notifications, channel preferences, scheduled jobs & mock-safe delivery monitoring.</p>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={() => runAction(() => svc.markAllNotificationsAsRead())} className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800">Mark All Read</button>
          <button type="button" onClick={loadAll} className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">Refresh</button>
        </div>
      </div>

      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`rounded-md px-3 py-1.5 text-xs font-medium ${tab === t.id ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && <div className="rounded border border-red-200 bg-red-50 p-3 text-xs text-red-700">{error}</div>}
      {loading && <div className="p-6 text-center text-sm text-slate-500">Loading...</div>}

      {!loading && tab === 'center' && (
        <div className="space-y-3 rounded-lg border bg-white p-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">Inbox</h2>
            <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} className="rounded border px-2 py-1 text-xs">
              <option value="">All Categories</option>
              {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <div className="divide-y">
            {(notifData.items || []).map((n) => (
              <div key={n.id} className="flex items-center justify-between py-2.5 text-xs">
                <div>
                  <div className="font-semibold text-slate-900">{n.title} {!n.is_read && <span className="ml-1 rounded bg-sky-100 px-1.5 py-0.5 text-[10px] text-sky-800">Unread</span>}</div>
                  <div className="text-slate-600">{n.message}</div>
                  <div className="text-[11px] text-slate-400">{n.category} · {n.severity} · {new Date(n.created_at).toLocaleString()}</div>
                </div>
                {!n.is_read && (
                  <button type="button" onClick={() => runAction(() => svc.markNotificationAsRead(n.id))} className="rounded border px-2 py-1 text-[11px] hover:bg-slate-50">Mark Read</button>
                )}
              </div>
            ))}
            {(notifData.items || []).length === 0 && <div className="py-6 text-center text-xs text-slate-400">No notifications found.</div>}
          </div>
        </div>
      )}

      {!loading && tab === 'preferences' && (
        <div className="rounded-lg border bg-white p-4">
          <h2 className="mb-2 text-sm font-semibold">Category & Channel Preferences</h2>
          <table className="w-full text-left text-xs">
            <thead><tr className="border-b text-slate-500"><th className="py-1.5">Category</th><th className="py-1.5">In-App</th><th className="py-1.5">Email</th><th className="py-1.5">SMS</th></tr></thead>
            <tbody>
              {CATEGORIES.map((cat) => {
                const p = prefs.find((x) => x.category === cat) || { in_app_enabled: 1, email_enabled: 0, sms_enabled: 0 };
                return (
                  <tr key={cat} className="border-b last:border-0">
                    <td className="py-1.5 font-medium">{cat}</td>
                    <td className="py-1.5">
                      <button type="button" onClick={() => runAction(() => svc.updateNotificationPreference({ category: cat, in_app_enabled: !p.in_app_enabled, email_enabled: Boolean(p.email_enabled), sms_enabled: Boolean(p.sms_enabled) }))} className="rounded border px-2 py-0.5 text-[11px]">{p.in_app_enabled ? 'Enabled' : 'Disabled'}</button>
                    </td>
                    <td className="py-1.5">
                      <button type="button" onClick={() => runAction(() => svc.updateNotificationPreference({ category: cat, in_app_enabled: Boolean(p.in_app_enabled), email_enabled: !p.email_enabled, sms_enabled: Boolean(p.sms_enabled) }))} className="rounded border px-2 py-0.5 text-[11px]">{p.email_enabled ? 'Enabled' : 'Disabled'}</button>
                    </td>
                    <td className="py-1.5">
                      <button type="button" onClick={() => runAction(() => svc.updateNotificationPreference({ category: cat, in_app_enabled: Boolean(p.in_app_enabled), email_enabled: Boolean(p.email_enabled), sms_enabled: !p.sms_enabled }))} className="rounded border px-2 py-0.5 text-[11px]">{p.sms_enabled ? 'Enabled' : 'Disabled'}</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {!loading && tab === 'jobs' && canManageJobs && (
        <div className="rounded-lg border bg-white p-4">
          <h2 className="mb-2 text-sm font-semibold">Scheduled Automation Jobs</h2>
          <table className="w-full text-left text-xs">
            <thead><tr className="border-b text-slate-500"><th className="py-1.5">Job</th><th className="py-1.5">Interval (min)</th><th className="py-1.5">Status</th><th className="py-1.5">Last Success</th><th className="py-1.5">Actions</th></tr></thead>
            <tbody>
              {(jobsData.jobs || []).map((j) => (
                <tr key={j.id} className="border-b last:border-0">
                  <td className="py-1.5">{j.job_name}</td>
                  <td className="py-1.5">{j.interval_minutes}</td>
                  <td className="py-1.5">{j.status}</td>
                  <td className="py-1.5">{j.last_success_at ? new Date(j.last_success_at).toLocaleString() : 'Never'}</td>
                  <td className="py-1.5">
                    <button type="button" onClick={() => runAction(() => svc.runAutomationJob(j.job_code))} className="rounded bg-slate-900 px-2 py-0.5 text-[11px] text-white">Run Now</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!loading && tab === 'deliveries' && canManageProviders && (
        <div className="space-y-4">
          <div className="rounded-lg border bg-white p-4">
            <h2 className="mb-2 text-sm font-semibold">External Provider Status</h2>
            {providers.map((pv) => (
              <div key={pv.channel} className="border-b py-2 text-xs last:border-0">
                <span className="font-semibold uppercase">{pv.channel}</span> ({pv.provider_name}) — {pv.is_configured ? 'Configured' : 'Incomplete (Mock Only)'} — {pv.config_status_note}
              </div>
            ))}
          </div>
          <div className="rounded-lg border bg-white p-4">
            <h2 className="mb-2 text-sm font-semibold">Delivery Queue & History</h2>
            <table className="w-full text-left text-xs">
              <thead><tr className="border-b text-slate-500"><th className="py-1.5">Channel</th><th className="py-1.5">Recipient</th><th className="py-1.5">Status</th><th className="py-1.5">Attempts</th><th className="py-1.5">Actions</th></tr></thead>
              <tbody>
                {deliveries.map((d) => (
                  <tr key={d.id} className="border-b last:border-0">
                    <td className="py-1.5 uppercase">{d.channel}</td>
                    <td className="py-1.5">{d.recipient_address}</td>
                    <td className="py-1.5">{d.status}</td>
                    <td className="py-1.5">{d.attempt_count}/{d.max_attempts}</td>
                    <td className="py-1.5">
                      {['failed', 'retrying'].includes(d.status) && (
                        <button type="button" onClick={() => runAction(() => svc.retryNotificationDelivery(d.id))} className="rounded bg-amber-600 px-2 py-0.5 text-[11px] text-white">Retry</button>
                      )}
                    </td>
                  </tr>
                ))}
                {deliveries.length === 0 && <tr><td colSpan={5} className="py-3 text-center text-slate-400">No external deliveries recorded.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
