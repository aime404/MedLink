import React, { useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { hasPermission } from '../utils/permissions';
import * as svc from '../services/hrProcurementService';

export default function Stage5eHospitalOpsPage() {
  const { user } = useAuth();
  const canManageAlerts = hasPermission(user, 'ops.alerts.manage');

  const [tab, setTab] = useState('overview');
  const [overview, setOverview] = useState(null);
  const [approvals, setApprovals] = useState([]);
  const [alerts, setAlerts] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  async function loadAll() {
    setLoading(true);
    setError('');
    try {
      const [ov, ap, al] = await Promise.all([
        svc.getUnifiedOperationsDashboard().catch(() => null),
        svc.listPendingApprovals().catch(() => []),
        svc.listOperationalAlerts().catch(() => []),
      ]);
      setOverview(ov);
      setApprovals(ap);
      setAlerts(al);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to load hospital operations data.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function runAction(fn, okMsg) {
    setError('');
    setMessage('');
    try {
      await fn();
      setMessage(okMsg);
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Action failed.');
    }
  }

  return (
    <div className="space-y-5 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Hospital Operations Control Center</h1>
          <p className="text-sm text-slate-500">Unified patient, workforce, financial, procurement oversight, approval center & operational alerts.</p>
        </div>
        <div className="flex gap-2">
          {canManageAlerts && (
            <button type="button" onClick={() => runAction(() => svc.syncOperationalAlerts(), 'Operational alerts synchronized.')} className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800">
              Sync Operational Alerts
            </button>
          )}
          <button type="button" onClick={loadAll} className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">Refresh</button>
        </div>
      </div>

      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        {[
          { id: 'overview', label: 'Unified Overview' },
          { id: 'approvals', label: `Approval Center (${approvals.length})` },
          { id: 'alerts', label: `Operational Alerts (${alerts.length})` },
        ].map((t) => (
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
      {message && <div className="rounded border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-700">{message}</div>}
      {loading && <div className="p-6 text-center text-sm text-slate-500">Loading operations center...</div>}

      {!loading && tab === 'overview' && overview && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
          <div className="rounded-lg border bg-white p-3">
            <div className="text-xs text-slate-500">Active Workforce</div>
            <div className="text-xl font-bold">{overview.workforce_operations?.workforce?.active_employees ?? 0}</div>
          </div>
          <div className="rounded-lg border bg-white p-3">
            <div className="text-xs text-slate-500">Pending Overtime</div>
            <div className="text-xl font-bold">{overview.workforce_operations?.unapproved_overtime_count ?? 0}</div>
          </div>
          <div className="rounded-lg border bg-white p-3">
            <div className="text-xs text-slate-500">Low Stock Drugs</div>
            <div className="text-xl font-bold">{overview.inventory_and_procurement?.low_stock_drugs_count ?? 0}</div>
          </div>
          <div className="rounded-lg border bg-white p-3">
            <div className="text-xs text-slate-500">Unvalued Stock SKUs</div>
            <div className="text-xl font-bold">{overview.inventory_and_procurement?.unvalued_sku_count ?? 0}</div>
          </div>
        </div>
      )}

      {!loading && tab === 'approvals' && (
        <div className="rounded-lg border bg-white p-4">
          <h2 className="mb-2 text-sm font-semibold">Centralized Pending Approvals</h2>
          <table className="w-full text-left text-xs">
            <thead><tr className="border-b text-slate-500"><th className="py-1.5">Type</th><th className="py-1.5">Reference</th><th className="py-1.5">Facility</th><th className="py-1.5">Requester</th><th className="py-1.5">Summary</th><th className="py-1.5">Actions</th></tr></thead>
            <tbody>
              {approvals.map((a) => (
                <tr key={`${a.request_type}-${a.id}`} className="border-b last:border-0">
                  <td className="py-1.5 font-mono">{a.request_type}</td>
                  <td className="py-1.5">{a.reference_no}</td>
                  <td className="py-1.5">{a.facility_name}</td>
                  <td className="py-1.5">{a.requester_name || '-'}</td>
                  <td className="py-1.5">{a.summary}</td>
                  <td className="py-1.5">
                    <div className="flex gap-1">
                      <button type="button" onClick={() => runAction(() => svc.decideApprovalItem({ request_type: a.request_type, record_id: a.id, decision: 'approved' }), `Approved ${a.reference_no}`)} className="rounded bg-emerald-600 px-2 py-0.5 text-[11px] text-white">Approve</button>
                      {['leave_request', 'overtime_request', 'purchase_request', 'payment'].includes(a.request_type) && (
                        <button type="button" onClick={() => runAction(() => svc.decideApprovalItem({ request_type: a.request_type, record_id: a.id, decision: 'rejected', reason: 'Rejected in Approval Center' }), `Rejected ${a.reference_no}`)} className="rounded bg-rose-600 px-2 py-0.5 text-[11px] text-white">Reject</button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {approvals.length === 0 && <tr><td colSpan={6} className="py-3 text-center text-slate-400">No pending approvals in your scope.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {!loading && tab === 'alerts' && (
        <div className="rounded-lg border bg-white p-4">
          <h2 className="mb-2 text-sm font-semibold">Operational Alerts & Escalations</h2>
          <table className="w-full text-left text-xs">
            <thead><tr className="border-b text-slate-500"><th className="py-1.5">Severity</th><th className="py-1.5">Title</th><th className="py-1.5">Facility</th><th className="py-1.5">Status</th><th className="py-1.5">Actions</th></tr></thead>
            <tbody>
              {alerts.map((al) => (
                <tr key={al.id} className="border-b last:border-0">
                  <td className="py-1.5 uppercase font-semibold">{al.severity}</td>
                  <td className="py-1.5">{al.title}</td>
                  <td className="py-1.5">{al.facility_name}</td>
                  <td className="py-1.5">{al.status}</td>
                  <td className="py-1.5">
                    {canManageAlerts && al.status !== 'resolved' && (
                      <div className="flex gap-1">
                        {al.status === 'open' && (
                          <button type="button" onClick={() => runAction(() => svc.transitionOperationalAlert(al.id, { action: 'acknowledged' }), 'Alert acknowledged.')} className="rounded bg-amber-600 px-2 py-0.5 text-[11px] text-white">Acknowledge</button>
                        )}
                        <button type="button" onClick={() => runAction(() => svc.transitionOperationalAlert(al.id, { action: 'escalated', notes: 'Escalated to management' }), 'Alert escalated.')} className="rounded bg-purple-600 px-2 py-0.5 text-[11px] text-white">Escalate</button>
                        <button type="button" onClick={() => runAction(() => svc.transitionOperationalAlert(al.id, { action: 'resolved', notes: 'Resolved operationally' }), 'Alert resolved.')} className="rounded bg-emerald-600 px-2 py-0.5 text-[11px] text-white">Resolve</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
              {alerts.length === 0 && <tr><td colSpan={5} className="py-3 text-center text-slate-400">No operational alerts in scope.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
