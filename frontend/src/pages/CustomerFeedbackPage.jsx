import { useCallback, useEffect, useState } from 'react';
import {
  getFeedbackReport,
  listStaffFeedbackQueue,
  updateFeedbackWorkflow,
} from '../services/feedbackAndBillingPortalService';

export default function CustomerFeedbackPage() {
  const [items, setItems] = useState([]);
  const [report, setReport] = useState(null);
  const [statusFilter, setStatusFilter] = useState('');
  const [ratingFilter, setRatingFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [q, r] = await Promise.all([
        listStaffFeedbackQueue({ status: statusFilter || undefined, rating: ratingFilter || undefined }),
        getFeedbackReport(),
      ]);
      setItems(q);
      setReport(r);
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to load customer feedback.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, ratingFilter]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function runWorkflow(id, payload, msg) {
    setError('');
    setSuccess('');
    try {
      await updateFeedbackWorkflow(id, payload);
      setSuccess(msg);
      await loadData();
    } catch (err) {
      setError(err?.response?.data?.message || 'Update failed.');
    }
  }

  return (
    <div className="space-y-5 bg-[#F5F7FB] min-h-screen p-1">
      <div className="rounded-xl bg-[#0B1F3A] p-5 text-white shadow-xs">
        <h1 className="text-xl font-bold">Customer Feedback &amp; Service Quality</h1>
        <p className="text-xs text-slate-300 mt-0.5">Review patient ratings, investigate complaints, track corrective actions &amp; resolution trends</p>
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{error}</div>}
      {success && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-700">{success}</div>}

      {report && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Total Feedback</div>
            <div className="text-2xl font-bold text-[#0B1F3A] mt-1">{report.summary?.total_feedback || 0}</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Excellent / Good</div>
            <div className="text-2xl font-bold text-emerald-700 mt-1">{(Number(report.summary?.excellent_count || 0) + Number(report.summary?.good_count || 0))}</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Poor Ratings</div>
            <div className="text-2xl font-bold text-red-700 mt-1">{report.summary?.poor_count || 0}</div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Unresolved Cases</div>
            <div className="text-2xl font-bold text-amber-700 mt-1">{report.summary?.unresolved_count || 0}</div>
          </div>
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-wrap gap-3">
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm">
            <option value="">All Statuses</option>
            <option value="New">New</option>
            <option value="Under Review">Under Review</option>
            <option value="Action Required">Action Required</option>
            <option value="Resolved">Resolved</option>
            <option value="Closed">Closed</option>
          </select>
          <select value={ratingFilter} onChange={(e) => setRatingFilter(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm">
            <option value="">All Ratings</option>
            <option value="Poor">Poor</option>
            <option value="Good">Good</option>
            <option value="Excellent">Excellent</option>
          </select>
        </div>

        {loading ? (
          <div className="text-sm text-slate-500">Loading feedback queue...</div>
        ) : items.length === 0 ? (
          <div className="text-sm text-slate-500">No feedback records match your filter.</div>
        ) : (
          <div className="space-y-2 text-xs">
            {items.map((f) => (
              <div key={f.id} className="rounded-lg border border-slate-200 p-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-[#0B1F3A]">{f.reference_no} · {f.rating} ({f.service_category}) · {f.patient_display}</div>
                  {f.problem_description && <div className="text-red-700 mt-0.5">Problem: {f.problem_description}</div>}
                  {f.comments && <div className="text-slate-600">{f.comments}</div>}
                  <div className="text-slate-500 mt-0.5">Status: <strong>{f.status}</strong></div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {f.status === 'New' && (
                    <button type="button" onClick={() => runWorkflow(f.id, { action: 'review' }, 'Marked Under Review.')} className="text-[#1677F2] font-semibold hover:underline">Review</button>
                  )}
                  {['New', 'Under Review'].includes(f.status) && (
                    <button type="button" onClick={() => runWorkflow(f.id, { action: 'escalate', investigation_notes: 'Escalated for action' }, 'Escalated.')} className="text-amber-700 font-semibold hover:underline">Escalate</button>
                  )}
                  {['Under Review', 'Action Required'].includes(f.status) && (
                    <button
                      type="button"
                      onClick={() => {
                        const ca = window.prompt('Enter corrective action:');
                        if (ca) runWorkflow(f.id, { action: 'resolve', corrective_action: ca }, 'Feedback resolved.');
                      }}
                      className="text-emerald-700 font-semibold hover:underline"
                    >
                      Resolve
                    </button>
                  )}
                  {f.status === 'Resolved' && (
                    <button
                      type="button"
                      onClick={() => {
                        const rr = window.prompt('Enter closure reason:');
                        if (rr) runWorkflow(f.id, { action: 'close', resolution_reason: rr }, 'Feedback closed.');
                      }}
                      className="text-slate-700 font-semibold hover:underline"
                    >
                      Close
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
