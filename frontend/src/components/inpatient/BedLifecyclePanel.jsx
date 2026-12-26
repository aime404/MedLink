import React, { useEffect, useState, useCallback } from 'react';
import {
  getBedLifecycleBoard,
  createBedCleaningTask,
  startBedCleaningTask,
  completeBedCleaningTask,
  verifyBedCleaningTask,
  reportBedMaintenance,
  startBedMaintenance,
  completeBedMaintenance,
  createBedReservation,
  releaseBedReservation,
} from '../../services/operationsService';

const STATUS_BADGE = {
  available: 'bg-emerald-100 text-emerald-800',
  occupied: 'bg-blue-100 text-blue-800',
  cleaning: 'bg-cyan-100 text-cyan-900',
  maintenance: 'bg-slate-200 text-slate-800',
  reserved: 'bg-amber-100 text-amber-900',
};

export default function BedLifecyclePanel({
  canManageCleaning = false,
  canVerifyCleaning = false,
  canManageMaintenance = false,
  canManageReservations = false,
  onChanged = null,
}) {
  const [board, setBoard] = useState(null);
  const [statusFilter, setStatusFilter] = useState('');
  const [maintForm, setMaintForm] = useState({ bed_id: '', priority: 'medium', issue_description: '' });
  const [resForm, setResForm] = useState({ bed_id: '', reason: '', expires_at: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await getBedLifecycleBoard(statusFilter ? { status: statusFilter } : {});
      setBoard(data);
      setError('');
    } catch (err) {
      setError(err?.response?.data?.message || 'Unable to load bed lifecycle board.');
    }
  }, [statusFilter]);

  useEffect(() => {
    load();
  }, [load]);

  const runAction = async (fn) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      await load();
      if (onChanged) onChanged();
    } catch (err) {
      setError(err?.response?.data?.message || 'Action failed.');
    } finally {
      setBusy(false);
    }
  };

  if (!board && !error) return null;

  const counts = board?.counts || { available: 0, occupied: 0, cleaning: 0, maintenance: 0, reserved: 0 };

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Bed Lifecycle, Housekeeping &amp; Reservations</h2>
          <p className="text-xs text-slate-500">
            Track cleaning, maintenance, reservations, and bed status history. Only available beds can be assigned.
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5 text-xs">
          {['', 'available', 'occupied', 'cleaning', 'maintenance', 'reserved'].map((st) => (
            <button
              key={st || 'all'}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`rounded-md px-2.5 py-1 font-medium ${
                statusFilter === st ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'
              }`}
            >
              {st ? `${st} (${counts[st] || 0})` : `All (${counts.total || 0})`}
            </button>
          ))}
        </div>
      </div>

      {error && <div className="rounded border border-rose-200 bg-rose-50 p-2 text-xs text-rose-700">{error}</div>}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-xs">
        {(board?.beds || []).map((b) => (
          <div key={b.id} className="rounded-lg border p-3 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-900">{b.ward_name} — Bed {b.bed_number}</span>
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATUS_BADGE[b.status] || 'bg-slate-100'}`}>
                {b.status}
              </span>
            </div>
            {b.patient_name && <div className="text-slate-600">Patient: {b.patient_name} ({b.patient_no})</div>}
            {b.status !== 'available' && (
              <div className="text-[11px] text-amber-800">
                Cannot assign: bed is currently {b.status}.
              </div>
            )}
            {canManageCleaning && b.status === 'available' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => runAction(() => createBedCleaningTask(b.id, { notes: 'Manual sanitization' }))}
                className="rounded border border-cyan-300 px-2 py-0.5 text-[11px] text-cyan-800 hover:bg-cyan-50"
              >
                Request Cleaning
              </button>
            )}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 text-xs">
        {/* Cleaning Tasks */}
        <div className="rounded-lg border p-3 space-y-2">
          <h3 className="font-semibold text-slate-800">Cleaning Queue</h3>
          {(board?.cleaning_tasks || []).slice(0, 6).map((t) => (
            <div key={t.id} className="rounded border bg-slate-50 p-2 space-y-1">
              <div className="flex justify-between font-medium">
                <span>Bed {t.bed_number} ({t.ward_name})</span>
                <span>{t.status}</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {canManageCleaning && t.status === 'pending' && (
                  <button type="button" disabled={busy} onClick={() => runAction(() => startBedCleaningTask(t.id))} className="rounded bg-cyan-700 px-2 py-0.5 text-white">Start</button>
                )}
                {canManageCleaning && ['pending', 'in_progress'].includes(t.status) && (
                  <button type="button" disabled={busy} onClick={() => runAction(() => completeBedCleaningTask(t.id, { notes: 'Sanitized' }))} className="rounded bg-indigo-600 px-2 py-0.5 text-white">Complete</button>
                )}
                {canVerifyCleaning && t.status === 'completed' && (
                  <button type="button" disabled={busy} onClick={() => runAction(() => verifyBedCleaningTask(t.id, { verification_notes: 'Verified clean' }))} className="rounded bg-emerald-600 px-2 py-0.5 text-white">Verify &amp; Release</button>
                )}
              </div>
            </div>
          ))}
        </div>

        {/* Maintenance */}
        <div className="rounded-lg border p-3 space-y-2">
          <h3 className="font-semibold text-slate-800">Maintenance Tickets</h3>
          {canManageMaintenance && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!maintForm.bed_id || !maintForm.issue_description.trim()) return;
                runAction(async () => {
                  await reportBedMaintenance(Number(maintForm.bed_id), { priority: maintForm.priority, issue_description: maintForm.issue_description.trim() });
                  setMaintForm({ bed_id: '', priority: 'medium', issue_description: '' });
                });
              }}
              className="space-y-1.5"
            >
              <select value={maintForm.bed_id} onChange={(e) => setMaintForm((p) => ({ ...p, bed_id: e.target.value }))} className="w-full rounded border px-2 py-1" required>
                <option value="">Select bed...</option>
                {(board?.beds || []).filter((b) => b.status !== 'occupied').map((b) => (
                  <option key={b.id} value={b.id}>{b.ward_name} — {b.bed_number}</option>
                ))}
              </select>
              <input type="text" value={maintForm.issue_description} onChange={(e) => setMaintForm((p) => ({ ...p, issue_description: e.target.value }))} placeholder="Maintenance issue..." className="w-full rounded border px-2 py-1" required />
              <button type="submit" disabled={busy} className="rounded bg-slate-800 px-2.5 py-1 text-white">Report Issue</button>
            </form>
          )}
          {(board?.maintenance_tickets || []).slice(0, 5).map((m) => (
            <div key={m.id} className="rounded border bg-slate-50 p-2 space-y-1">
              <div className="flex justify-between font-medium">
                <span>Bed {m.bed_number} ({m.priority})</span>
                <span>{m.status}</span>
              </div>
              <div className="text-slate-600">{m.issue_description}</div>
              {canManageMaintenance && ['pending', 'in_progress'].includes(m.status) && (
                <div className="flex gap-1.5">
                  {m.status === 'pending' && <button type="button" disabled={busy} onClick={() => runAction(() => startBedMaintenance(m.id))} className="rounded bg-amber-700 px-2 py-0.5 text-white">Start</button>}
                  <button type="button" disabled={busy} onClick={() => runAction(() => completeBedMaintenance(m.id, { resolution_notes: 'Repaired and inspected' }))} className="rounded bg-emerald-600 px-2 py-0.5 text-white">Complete</button>
                </div>
              )}
            </div>
          ))}
        </div>

        {/* Reservations */}
        <div className="rounded-lg border p-3 space-y-2">
          <h3 className="font-semibold text-slate-800">Bed Reservations</h3>
          {canManageReservations && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!resForm.bed_id || !resForm.reason.trim()) return;
                runAction(async () => {
                  await createBedReservation(Number(resForm.bed_id), { reason: resForm.reason.trim(), expires_at: resForm.expires_at || null });
                  setResForm({ bed_id: '', reason: '', expires_at: '' });
                });
              }}
              className="space-y-1.5"
            >
              <select value={resForm.bed_id} onChange={(e) => setResForm((p) => ({ ...p, bed_id: e.target.value }))} className="w-full rounded border px-2 py-1" required>
                <option value="">Select available bed...</option>
                {(board?.beds || []).filter((b) => b.status === 'available').map((b) => (
                  <option key={b.id} value={b.id}>{b.ward_name} — {b.bed_number}</option>
                ))}
              </select>
              <input type="text" value={resForm.reason} onChange={(e) => setResForm((p) => ({ ...p, reason: e.target.value }))} placeholder="Reservation reason..." className="w-full rounded border px-2 py-1" required />
              <button type="submit" disabled={busy} className="rounded bg-amber-700 px-2.5 py-1 text-white">Reserve Bed</button>
            </form>
          )}
          {(board?.reservations || []).slice(0, 5).map((r) => (
            <div key={r.id} className="rounded border bg-slate-50 p-2 space-y-1">
              <div className="flex justify-between font-medium">
                <span>Bed {r.bed_number}</span>
                <span>{r.status}</span>
              </div>
              <div className="text-slate-600">{r.reason}</div>
              {canManageReservations && r.status === 'active' && (
                <button type="button" disabled={busy} onClick={() => runAction(() => releaseBedReservation(r.id, { release_reason: 'Released by ward staff' }))} className="rounded border border-slate-300 px-2 py-0.5 text-slate-700">Release</button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
