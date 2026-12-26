import React, { useEffect, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { getConsultationClinicalAlerts, acknowledgeClinicalAlert } from '../../services/clinicalAlertsService';

export default function RepeatedDiagnosisAlertBanner({ consultationId, canAcknowledge = false, refreshTrigger = 0 }) {
  const [alerts, setAlerts] = useState([]);
  const [notesById, setNotesById] = useState({});
  const [planById, setPlanById] = useState({});
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!consultationId) {
      setAlerts([]);
      return;
    }
    try {
      const data = await getConsultationClinicalAlerts(consultationId);
      setAlerts(Array.isArray(data) ? data : []);
      setError('');
    } catch {
      setAlerts([]);
    }
  }, [consultationId, refreshTrigger]);

  useEffect(() => {
    load();
  }, [load]);

  if (!alerts.length) return null;

  const handleAcknowledge = async (alertId) => {
    setBusyId(alertId);
    setError('');
    try {
      await acknowledgeClinicalAlert(alertId, {
        acknowledgement_notes: notesById[alertId] || '',
        follow_up_plan: planById[alertId] || '',
      });
      await load();
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to acknowledge repeated-diagnosis alert.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-3 my-3">
      {error && <div className="rounded border border-rose-200 bg-rose-50 p-2 text-xs text-rose-700">{error}</div>}
      {alerts.map((a) => (
        <div
          key={a.id}
          className={`rounded-lg border p-3.5 text-xs space-y-2 ${
            a.status === 'open' ? 'border-amber-300 bg-amber-50 text-amber-950' : 'border-slate-200 bg-slate-50 text-slate-800'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-semibold">
              Repeated-Diagnosis Clinical Warning: {a.diagnosis_name}
              {a.icd11_code ? ` (${a.icd11_code})` : ''} — {a.occurrence_count} qualifying occurrences
            </div>
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                a.status === 'open' ? 'bg-amber-200 text-amber-900' : 'bg-emerald-100 text-emerald-800'
              }`}
            >
              {a.status === 'open' ? 'Awaiting Clinician Review' : 'Acknowledged'}
            </span>
          </div>

          <p className="text-[11px]">
            {a.warning_message} This is an advisory clinical warning; it does not block care or alter diagnoses automatically.
          </p>

          {(a.previous_records || []).length > 0 && (
            <div className="space-y-1">
              <div className="font-medium text-[11px]">Previous Qualifying Clinical Records:</div>
              <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                {a.previous_records.map((rec) => (
                  <li key={`${rec.consultation_id}-${rec.diagnosis_id}`}>
                    Visit {rec.visit_no} ({String(rec.diagnosis_date || '').slice(0, 10)}) — {rec.diagnosis_type} ({rec.consultation_status}){' '}
                    <Link to={`/visits/${rec.visit_id}`} className="text-indigo-700 underline ml-1">
                      View Record
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {a.status === 'acknowledged' ? (
            <div className="rounded bg-white/80 p-2 border border-slate-200 text-[11px] space-y-0.5">
              <div><strong>Acknowledged by:</strong> {a.acknowledged_by_name || a.acknowledged_by}</div>
              {a.acknowledgement_notes && <div><strong>Assessment:</strong> {a.acknowledgement_notes}</div>}
              {a.follow_up_plan && <div><strong>Follow-up Plan:</strong> {a.follow_up_plan}</div>}
            </div>
          ) : (
            canAcknowledge && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 pt-1">
                <input
                  type="text"
                  value={notesById[a.id] || ''}
                  onChange={(e) => setNotesById((p) => ({ ...p, [a.id]: e.target.value }))}
                  placeholder="Clinician assessment of repeated diagnosis..."
                  className="rounded border border-amber-300 bg-white px-2.5 py-1.5 text-xs"
                />
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={planById[a.id] || ''}
                    onChange={(e) => setPlanById((p) => ({ ...p, [a.id]: e.target.value }))}
                    placeholder="Follow-up plan (e.g., specialist referral / workup)..."
                    className="flex-1 rounded border border-amber-300 bg-white px-2.5 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    disabled={busyId === a.id}
                    onClick={() => handleAcknowledge(a.id)}
                    className="rounded bg-amber-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
                  >
                    Acknowledge
                  </button>
                </div>
              </div>
            )
          )}
        </div>
      ))}
    </div>
  );
}
