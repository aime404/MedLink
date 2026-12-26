import React, { useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { hasPermission } from '../utils/permissions';
import * as svc from '../services/hrProcurementService';

export default function Stage5dWorkforcePage() {
  const { user } = useAuth();
  const canManageShifts = hasPermission(user, 'hr.shifts.manage');
  const canApproveOt = hasPermission(user, 'hr.approve');
  const canVerifyCreds = hasPermission(user, 'hr.credentials.verify');

  const [tab, setTab] = useState('shifts');
  const [shifts, setShifts] = useState([]);
  const [coverage, setCoverage] = useState({ date: '', items: [] });
  const [overtime, setOvertime] = useState([]);
  const [credentials, setCredentials] = useState([]);
  const [programmes, setProgrammes] = useState([]);
  const [reviews, setReviews] = useState([]);
  const [alerts, setAlerts] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function loadAll() {
    setLoading(true);
    setError('');
    try {
      const [sh, cov, ot, cr, pr, rv, al] = await Promise.all([
        svc.listShiftAssignments().catch(() => []),
        svc.getCoverageReport().catch(() => ({ date: '', items: [] })),
        svc.listOvertimeRequests().catch(() => []),
        svc.listCredentials().catch(() => []),
        svc.listTrainingProgrammes().catch(() => []),
        svc.listPerformanceReviews().catch(() => []),
        svc.getWorkforceAlerts().catch(() => null),
      ]);
      setShifts(sh);
      setCoverage(cov);
      setOvertime(ot);
      setCredentials(cr);
      setProgrammes(pr);
      setReviews(rv);
      setAlerts(al);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to load workforce data.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function handleAction(fn) {
    setError('');
    try {
      await fn();
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Action failed.');
    }
  }

  const tabs = [
    { id: 'shifts', label: `Shift Calendar (${shifts.length})` },
    { id: 'coverage', label: `Department Coverage (${coverage.items?.length || 0})` },
    { id: 'overtime', label: `Overtime (${overtime.length})` },
    { id: 'credentials', label: `Credentials & Licences (${credentials.length})` },
    { id: 'training', label: `Training & Competency (${programmes.length})` },
    { id: 'performance', label: `Performance Reviews (${reviews.length})` },
    { id: 'alerts', label: 'HR Alerts' },
  ];

  return (
    <div className="space-y-5 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Advanced Workforce Management</h1>
          <p className="text-sm text-slate-500">Shift scheduling, department coverage, overtime approvals, credentials, training, performance & alerts.</p>
        </div>
        <button type="button" onClick={loadAll} className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">Refresh</button>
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
      {loading && <div className="p-6 text-center text-sm text-slate-500">Loading workforce data...</div>}

      {!loading && tab === 'shifts' && (
        <div className="rounded-lg border bg-white p-4">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-sm font-semibold">Scheduled Shifts</h2>
            {canManageShifts && <span className="text-xs text-slate-500">Shift scheduling enabled</span>}
          </div>
          <table className="w-full text-left text-xs">
            <thead><tr className="border-b text-slate-500"><th className="py-1.5">Date</th><th className="py-1.5">Employee</th><th className="py-1.5">Department</th><th className="py-1.5">Shift</th><th className="py-1.5">Status</th></tr></thead>
            <tbody>
              {shifts.map((s) => (
                <tr key={s.id} className="border-b last:border-0"><td className="py-1.5">{String(s.shift_date).slice(0, 10)}</td><td className="py-1.5">{s.full_name}</td><td className="py-1.5">{s.department_name}</td><td className="py-1.5">{s.template_name} ({s.shift_type})</td><td className="py-1.5">{s.status}</td></tr>
              ))}
              {shifts.length === 0 && <tr><td colSpan={5} className="py-3 text-center text-slate-400">No shifts scheduled.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {!loading && tab === 'coverage' && (
        <div className="rounded-lg border bg-white p-4">
          <h2 className="mb-2 text-sm font-semibold">Department Staffing Coverage ({coverage.date})</h2>
          <table className="w-full text-left text-xs">
            <thead><tr className="border-b text-slate-500"><th className="py-1.5">Department</th><th className="py-1.5">Shift</th><th className="py-1.5">Role</th><th className="py-1.5">Required</th><th className="py-1.5">Assigned</th><th className="py-1.5">Gap</th></tr></thead>
            <tbody>
              {(coverage.items || []).map((c) => (
                <tr key={c.target_id} className="border-b last:border-0"><td className="py-1.5">{c.department_name}</td><td className="py-1.5">{c.shift_type}</td><td className="py-1.5">{c.required_role}</td><td className="py-1.5">{c.required_count}</td><td className="py-1.5">{c.assigned_count}</td><td className={`py-1.5 font-semibold ${c.is_understaffed ? 'text-red-600' : 'text-emerald-600'}`}>{c.gap}</td></tr>
              ))}
              {(coverage.items || []).length === 0 && <tr><td colSpan={6} className="py-3 text-center text-slate-400">No staffing targets configured.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {!loading && tab === 'overtime' && (
        <div className="rounded-lg border bg-white p-4">
          <h2 className="mb-2 text-sm font-semibold">Overtime Requests & Approvals</h2>
          <table className="w-full text-left text-xs">
            <thead><tr className="border-b text-slate-500"><th className="py-1.5">Date</th><th className="py-1.5">Employee</th><th className="py-1.5">Requested Hrs</th><th className="py-1.5">Reason</th><th className="py-1.5">Status</th><th className="py-1.5">Actions</th></tr></thead>
            <tbody>
              {overtime.map((o) => (
                <tr key={o.id} className="border-b last:border-0">
                  <td className="py-1.5">{String(o.work_date).slice(0, 10)}</td>
                  <td className="py-1.5">{o.full_name}</td>
                  <td className="py-1.5">{o.requested_hours}</td>
                  <td className="py-1.5">{o.reason}</td>
                  <td className="py-1.5">{o.status}</td>
                  <td className="py-1.5">
                    {canApproveOt && o.status === 'pending' && (
                      <div className="flex gap-1">
                        <button type="button" onClick={() => handleAction(() => svc.reviewOvertime(o.id, { decision: 'approved' }))} className="rounded bg-emerald-600 px-2 py-0.5 text-[11px] text-white">Approve</button>
                        <button type="button" onClick={() => handleAction(() => svc.reviewOvertime(o.id, { decision: 'rejected', decision_reason: 'Not authorized' }))} className="rounded bg-rose-600 px-2 py-0.5 text-[11px] text-white">Reject</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
              {overtime.length === 0 && <tr><td colSpan={6} className="py-3 text-center text-slate-400">No overtime requests.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {!loading && tab === 'credentials' && (
        <div className="rounded-lg border bg-white p-4">
          <h2 className="mb-2 text-sm font-semibold">Staff Qualifications & Licences</h2>
          <table className="w-full text-left text-xs">
            <thead><tr className="border-b text-slate-500"><th className="py-1.5">Staff</th><th className="py-1.5">Type</th><th className="py-1.5">Award</th><th className="py-1.5">Expiry</th><th className="py-1.5">Status</th><th className="py-1.5">Actions</th></tr></thead>
            <tbody>
              {credentials.map((c) => (
                <tr key={c.id} className="border-b last:border-0">
                  <td className="py-1.5">{c.full_name}</td>
                  <td className="py-1.5">{c.credential_type}</td>
                  <td className="py-1.5">{c.award_name}</td>
                  <td className="py-1.5">{c.expiry_date ? String(c.expiry_date).slice(0, 10) : 'N/A'}</td>
                  <td className="py-1.5">{c.verification_status}</td>
                  <td className="py-1.5">
                    {canVerifyCreds && c.verification_status === 'pending' && (
                      <button type="button" onClick={() => handleAction(() => svc.verifyCredential(c.id, { decision: 'verified' }))} className="rounded bg-sky-600 px-2 py-0.5 text-[11px] text-white">Verify</button>
                    )}
                  </td>
                </tr>
              ))}
              {credentials.length === 0 && <tr><td colSpan={6} className="py-3 text-center text-slate-400">No credential records.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {!loading && tab === 'training' && (
        <div className="rounded-lg border bg-white p-4">
          <h2 className="mb-2 text-sm font-semibold">Training Programmes</h2>
          <table className="w-full text-left text-xs">
            <thead><tr className="border-b text-slate-500"><th className="py-1.5">Code</th><th className="py-1.5">Title</th><th className="py-1.5">Required Role</th><th className="py-1.5">Refresher (Months)</th></tr></thead>
            <tbody>
              {programmes.map((p) => (
                <tr key={p.id} className="border-b last:border-0"><td className="py-1.5 font-mono">{p.code}</td><td className="py-1.5">{p.title}</td><td className="py-1.5">{p.required_job_title || 'All'}</td><td className="py-1.5">{p.refresher_months || 'N/A'}</td></tr>
              ))}
              {programmes.length === 0 && <tr><td colSpan={4} className="py-3 text-center text-slate-400">No training programmes configured.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {!loading && tab === 'performance' && (
        <div className="rounded-lg border bg-white p-4">
          <h2 className="mb-2 text-sm font-semibold">Performance Reviews</h2>
          <table className="w-full text-left text-xs">
            <thead><tr className="border-b text-slate-500"><th className="py-1.5">Period</th><th className="py-1.5">Employee</th><th className="py-1.5">Reviewer</th><th className="py-1.5">Rating</th><th className="py-1.5">Status</th><th className="py-1.5">Actions</th></tr></thead>
            <tbody>
              {reviews.map((r) => (
                <tr key={r.id} className="border-b last:border-0">
                  <td className="py-1.5">{r.review_period_label}</td>
                  <td className="py-1.5">{r.full_name}</td>
                  <td className="py-1.5">{r.reviewer_name}</td>
                  <td className="py-1.5">{r.rating ?? '-'}</td>
                  <td className="py-1.5">{r.status}</td>
                  <td className="py-1.5">
                    {r.status === 'submitted' && (
                      <button type="button" onClick={() => handleAction(() => svc.acknowledgePerformanceReview(r.id, { employee_comments: 'Acknowledged' }))} className="rounded bg-slate-900 px-2 py-0.5 text-[11px] text-white">Acknowledge</button>
                    )}
                  </td>
                </tr>
              ))}
              {reviews.length === 0 && <tr><td colSpan={6} className="py-3 text-center text-slate-400">No performance reviews in scope.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {!loading && tab === 'alerts' && alerts && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">Expiring Contracts</div><div className="text-xl font-bold">{alerts.expiring_contracts?.length || 0}</div></div>
          <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">Credential Alerts</div><div className="text-xl font-bold">{alerts.credential_alerts?.length || 0}</div></div>
          <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">Pending Overtime</div><div className="text-xl font-bold">{alerts.unapproved_overtime?.length || 0}</div></div>
          <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">Coverage Gaps</div><div className="text-xl font-bold">{alerts.coverage_gaps?.length || 0}</div></div>
        </div>
      )}
    </div>
  );
}
