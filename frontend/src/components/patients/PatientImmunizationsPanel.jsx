import { useCallback, useEffect, useState } from 'react';
import {
  cancelPatientImmunization,
  listPatientImmunizations,
  recordPatientImmunization,
} from '../../services/hmisService';

export default function PatientImmunizationsPanel({ patientId, canEdit = false }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [form, setForm] = useState({
    vaccine_name: '',
    vaccine_code: '',
    dose_number: 1,
    lot_number: '',
    administered_date: new Date().toISOString().slice(0, 10),
  });

  const loadData = useCallback(async () => {
    if (!patientId) return;
    setLoading(true);
    setError('');
    try {
      const rows = await listPatientImmunizations(patientId);
      setItems(rows);
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to load immunizations.');
    } finally {
      setLoading(false);
    }
  }, [patientId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    try {
      await recordPatientImmunization(patientId, form);
      setForm({ vaccine_name: '', vaccine_code: '', dose_number: 1, lot_number: '', administered_date: new Date().toISOString().slice(0, 10) });
      await loadData();
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to record immunization.');
    }
  }

  async function handleCancel(immId) {
    const reason = window.prompt('Enter cancellation reason:');
    if (!reason) return;
    try {
      await cancelPatientImmunization(patientId, immId, { cancellation_reason: reason });
      await loadData();
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to cancel immunization.');
    }
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
      <h3 className="text-base font-semibold text-[#0B1F3A]">Immunization Registry (IPS Integrated)</h3>
      {error && <div className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>}

      {canEdit && (
        <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-2 md:grid-cols-5">
          <input required type="text" placeholder="Vaccine Name" value={form.vaccine_name} onChange={(e) => setForm({ ...form, vaccine_name: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm" />
          <input type="text" placeholder="Code (e.g. BCG)" value={form.vaccine_code} onChange={(e) => setForm({ ...form, vaccine_code: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm" />
          <input type="number" min={1} placeholder="Dose #" value={form.dose_number} onChange={(e) => setForm({ ...form, dose_number: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm" />
          <input required type="date" value={form.administered_date} onChange={(e) => setForm({ ...form, administered_date: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm" />
          <button type="submit" className="rounded-lg bg-[#1677F2] px-3 py-1.5 text-sm font-semibold text-white">Record Dose</button>
        </form>
      )}

      {loading ? (
        <div className="text-xs text-slate-500">Loading immunizations...</div>
      ) : items.length === 0 ? (
        <div className="text-xs text-slate-500">No immunizations recorded yet.</div>
      ) : (
        <div className="space-y-2 text-xs">
          {items.map((im) => (
            <div key={im.id} className="rounded-lg border border-slate-200 p-2.5 flex items-center justify-between">
              <div>
                <strong>{im.vaccine_name}</strong> (Dose {im.dose_number}) · {im.administered_date_str} · Status: <strong>{im.status}</strong>
                {im.lot_number && <span className="text-slate-500"> · Lot {im.lot_number}</span>}
              </div>
              {canEdit && im.status === 'administered' && (
                <button type="button" onClick={() => handleCancel(im.id)} className="text-red-600 font-semibold hover:underline">Cancel</button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
