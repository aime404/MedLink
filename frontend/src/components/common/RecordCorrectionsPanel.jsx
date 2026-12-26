import React, { useEffect, useState, useCallback } from 'react';
import {
  listCorrectionRequests,
  createCorrectionRequest,
  approveCorrectionRequest,
  rejectCorrectionRequest,
} from '../../services/recordCorrectionsService';

const STATUS_BADGES = {
  pending: 'bg-amber-100 text-amber-900',
  approved: 'bg-emerald-100 text-emerald-800',
  rejected: 'bg-rose-100 text-rose-800',
  cancelled: 'bg-slate-100 text-slate-600',
};

export default function RecordCorrectionsPanel({ patientId, canRequest = false, canApprove = false }) {
  const [requests, setRequests] = useState([]);
  const [field, setField] = useState('allergies');
  const [newValue, setNewValue] = useState('');
  const [reason, setReason] = useState('');
  const [reviewNotes, setReviewNotes] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!patientId) return;
    try {
      const data = await listCorrectionRequests({ patient_id: patientId });
      setRequests(Array.isArray(data) ? data : []);
      setError('');
    } catch (err) {
      setError(err?.response?.data?.message || 'Unable to load record correction requests.');
    }
  }, [patientId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!reason.trim()) {
      setError('A documented reason is required.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await createCorrectionRequest({
        record_type: 'patient_profile',
        record_id: patientId,
        action_type: 'amend',
        proposed_changes: { [field]: newValue },
        reason: reason.trim(),
      });
      setNewValue('');
      setReason('');
      await load();
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to submit correction request.');
    } finally {
      setBusy(false);
    }
  };

  const handleDecision = async (reqId, decision) => {
    setBusy(true);
    setError('');
    try {
      if (decision === 'approved') {
        await approveCorrectionRequest(reqId, { review_notes: reviewNotes[reqId] || '' });
      } else {
        await rejectCorrectionRequest(reqId, { review_notes: reviewNotes[reqId] || '' });
      }
      await load();
    } catch (err) {
      setError(err?.response?.data?.message || `Failed to ${decision} correction request.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
      <div className="border-b pb-2">
        <h3 className="text-base font-semibold text-slate-900">Clinical Record Correction & Deletion Approvals</h3>
        <p className="text-xs text-slate-500">
          Controlled amendment and soft-archival workflow with separation of duties and full before/after audit history.
        </p>
      </div>

      {error && <div className="rounded border border-rose-200 bg-rose-50 p-2 text-xs text-rose-700">{error}</div>}

      {canRequest && (
        <form onSubmit={handleSubmit} className="grid grid-cols-1 md:grid-cols-4 gap-2 text-xs">
          <select value={field} onChange={(e) => setField(e.target.value)} className="rounded border px-2 py-1.5">
            <option value="allergies">Allergies</option>
            <option value="chronic_diseases">Chronic Diseases</option>
            <option value="blood_group">Blood Group</option>
            <option value="phone">Phone</option>
            <option value="full_name">Full Name</option>
          </select>
          <input
            type="text"
            value={newValue}
            onChange={(e) => setNewValue(e.target.value)}
            placeholder="Proposed corrected value..."
            className="rounded border px-2.5 py-1.5"
            required
          />
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Mandatory clinical/admin reason..."
            className="rounded border px-2.5 py-1.5"
            required
          />
          <button
            type="submit"
            disabled={busy}
            className="rounded bg-slate-900 px-3 py-1.5 font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            Submit Correction Request
          </button>
        </form>
      )}

      <div className="space-y-2 text-xs">
        {requests.length === 0 ? (
          <p className="text-slate-400">No record correction or archival requests recorded.</p>
        ) : (
          requests.map((r) => (
            <div key={r.id} className="rounded border p-3 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-slate-800">
                  #{r.id} — {r.record_type} ({r.action_type})
                </span>
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATUS_BADGES[r.status] || 'bg-slate-100'}`}>
                  {r.status}
                </span>
              </div>
              <div className="text-slate-600">
                <strong>Reason:</strong> {r.reason} | <strong>Requested by:</strong> {r.requested_by_name || r.requested_by}
              </div>
              {r.status === 'pending' && canApprove && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <input
                    type="text"
                    value={reviewNotes[r.id] || ''}
                    onChange={(e) => setReviewNotes((p) => ({ ...p, [r.id]: e.target.value }))}
                    placeholder="Review / rejection reason..."
                    className="flex-1 rounded border px-2.5 py-1 text-xs"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleDecision(r.id, 'approved')}
                    className="rounded bg-emerald-600 px-2.5 py-1 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleDecision(r.id, 'rejected')}
                    className="rounded bg-rose-600 px-2.5 py-1 font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                  >
                    Reject
                  </button>
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
