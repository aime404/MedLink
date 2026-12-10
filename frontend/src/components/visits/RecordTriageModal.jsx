import { useEffect, useState } from 'react';
import { AlertTriangle, HeartPulse, X } from 'lucide-react';
import { getVisitOptions, recordTriage } from '../../services/visitsService';
import { URGENCY_CATEGORIES, URGENCY_CATEGORY_META, validateTriageFormInput } from '../../utils/visitsHelpers';

const EMPTY_VITALS = {
  bp_systolic: '',
  bp_diastolic: '',
  heart_rate: '',
  resp_rate: '',
  temperature: '',
  spo2: '',
  weight_kg: '',
  height_cm: '',
  pain_score: '',
  presenting_symptoms: '',
  notes: '',
  urgency_category: 'routine',
  referred_department_id: '',
  sent_to_doctor_id: '',
  urgent: false,
};

export default function RecordTriageModal({
  open,
  visit = null,
  onClose,
  onSuccess,
}) {
  const [form, setForm] = useState(EMPTY_VITALS);
  const [clinicians, setClinicians] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState(null);

  useEffect(() => {
    if (!open) return;
    setForm({
      ...EMPTY_VITALS,
      urgency_category: visit?.visit_type === 'EMERGENCY' ? 'emergency' : 'routine',
      urgent: visit?.visit_type === 'EMERGENCY',
      referred_department_id: visit?.department_id ? String(visit.department_id) : '',
      sent_to_doctor_id: visit?.assigned_doctor_id ? String(visit.assigned_doctor_id) : '',
    });
    setErrorMessage(null);

    let active = true;
    getVisitOptions()
      .then((res) => {
        if (!active) return;
        setClinicians(res?.clinicians || []);
        setDepartments(res?.departments || []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open, visit]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, submitting, onClose]);

  if (!open || !visit) return null;

  const setField = (key, val) => {
    setForm((prev) => ({ ...prev, [key]: val }));
    if (errorMessage) setErrorMessage(null);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const err = validateTriageFormInput(form);
    if (err) {
      setErrorMessage(err);
      return;
    }

    const toNum = (raw) => (raw !== '' && raw !== null ? Number(raw) : null);

    setSubmitting(true);
    setErrorMessage(null);
    try {
      const result = await recordTriage(visit.id, {
        bp_systolic: toNum(form.bp_systolic),
        bp_diastolic: toNum(form.bp_diastolic),
        heart_rate: toNum(form.heart_rate),
        resp_rate: toNum(form.resp_rate),
        temperature: toNum(form.temperature),
        spo2: toNum(form.spo2),
        weight_kg: toNum(form.weight_kg),
        height_cm: toNum(form.height_cm),
        pain_score: toNum(form.pain_score),
        presenting_symptoms: form.presenting_symptoms.trim() || null,
        notes: form.notes.trim() || null,
        urgency_category: form.urgency_category || 'routine',
        referred_department_id: form.referred_department_id
          ? Number(form.referred_department_id)
          : null,
        sent_to_doctor_id: form.sent_to_doctor_id ? Number(form.sent_to_doctor_id) : null,
        urgent: Boolean(form.urgent || form.urgency_category !== 'routine'),
      });
      if (onSuccess) onSuccess(result);
    } catch (errObj) {
      setErrorMessage(
        errObj?.response?.data?.error?.message || errObj?.message || 'Failed to record triage.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="triage-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px]"
        onClick={() => !submitting && onClose()}
        aria-hidden="true"
      />
      <div className="relative z-10 flex max-h-[90vh] w-full max-w-2xl flex-col rounded-2xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-6 py-4">
          <div>
            <h2
              id="triage-modal-title"
              className="flex items-center gap-2 text-base font-semibold text-slate-900"
            >
              <HeartPulse className="h-4 w-4 text-red-500" />
              Nursing Triage & Vital Signs — {visit.visit_no}
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              {visit.patient_name} ({visit.patient_no}) · {visit.department_name || 'Clinical'} · Inserts a timestamped triage reading without overwriting history.
            </p>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="overflow-y-auto px-6 py-5 space-y-5">
          {(visit.patient_allergies || visit.patient_chronic_diseases) && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900 flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
              <div>
                {visit.patient_allergies && (
                  <p>
                    <strong>Allergies:</strong> {visit.patient_allergies}
                  </p>
                )}
                {visit.patient_chronic_diseases && (
                  <p>
                    <strong>Chronic Conditions:</strong> {visit.patient_chronic_diseases}
                  </p>
                )}
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-4">
            <div>
              <label htmlFor="tri-bpsys" className="block text-xs font-medium text-slate-700">
                BP Systolic (mmHg)
              </label>
              <input
                id="tri-bpsys"
                type="number"
                min={30}
                max={300}
                value={form.bp_systolic}
                onChange={(e) => setField('bp_systolic', e.target.value)}
                placeholder="120"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div>
              <label htmlFor="tri-bpdia" className="block text-xs font-medium text-slate-700">
                BP Diastolic (mmHg)
              </label>
              <input
                id="tri-bpdia"
                type="number"
                min={20}
                max={200}
                value={form.bp_diastolic}
                onChange={(e) => setField('bp_diastolic', e.target.value)}
                placeholder="80"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div>
              <label htmlFor="tri-hr" className="block text-xs font-medium text-slate-700">
                Heart Rate (bpm)
              </label>
              <input
                id="tri-hr"
                type="number"
                min={20}
                max={260}
                value={form.heart_rate}
                onChange={(e) => setField('heart_rate', e.target.value)}
                placeholder="76"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div>
              <label htmlFor="tri-rr" className="block text-xs font-medium text-slate-700">
                Resp Rate (/min)
              </label>
              <input
                id="tri-rr"
                type="number"
                min={5}
                max={80}
                value={form.resp_rate}
                onChange={(e) => setField('resp_rate', e.target.value)}
                placeholder="18"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label htmlFor="tri-temp" className="block text-xs font-medium text-slate-700">
                Temperature (°C)
              </label>
              <input
                id="tri-temp"
                type="number"
                step="0.1"
                min={30}
                max={45}
                value={form.temperature}
                onChange={(e) => setField('temperature', e.target.value)}
                placeholder="36.8"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div>
              <label htmlFor="tri-spo2" className="block text-xs font-medium text-slate-700">
                SpO2 (%)
              </label>
              <input
                id="tri-spo2"
                type="number"
                min={40}
                max={100}
                value={form.spo2}
                onChange={(e) => setField('spo2', e.target.value)}
                placeholder="98"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div>
              <label htmlFor="tri-wt" className="block text-xs font-medium text-slate-700">
                Weight (kg)
              </label>
              <input
                id="tri-wt"
                type="number"
                step="0.1"
                min={0.3}
                max={400}
                value={form.weight_kg}
                onChange={(e) => setField('weight_kg', e.target.value)}
                placeholder="65.0"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div>
              <label htmlFor="tri-ht" className="block text-xs font-medium text-slate-700">
                Height (cm)
              </label>
              <input
                id="tri-ht"
                type="number"
                step="0.1"
                min={20}
                max={260}
                value={form.height_cm}
                onChange={(e) => setField('height_cm', e.target.value)}
                placeholder="168.0"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div>
              <label htmlFor="tri-pain" className="block text-xs font-medium text-slate-700">
                Pain Score (0–10)
              </label>
              <input
                id="tri-pain"
                type="number"
                min={0}
                max={10}
                step="1"
                value={form.pain_score}
                onChange={(e) => setField('pain_score', e.target.value)}
                placeholder="0 – 10"
                disabled={submitting}
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label htmlFor="tri-urgency" className="block text-xs font-medium text-slate-700">
                Urgency Category
              </label>
              <select
                id="tri-urgency"
                value={form.urgency_category}
                onChange={(e) => {
                  const cat = e.target.value;
                  setForm((prev) => ({
                    ...prev,
                    urgency_category: cat,
                    urgent: cat !== 'routine',
                  }));
                  if (errorMessage) setErrorMessage(null);
                }}
                disabled={submitting}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {URGENCY_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {URGENCY_CATEGORY_META[cat]?.label || cat}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
            Clinical urgency protocols and vital-sign alert thresholds must follow facility policy.
            Emergency category bypasses routine billing holds for immediate stabilization.
          </p>

          <div>
            <label htmlFor="tri-symptoms" className="block text-xs font-medium text-slate-700">
              Presenting Symptoms & Chief Complaint
            </label>
            <textarea
              id="tri-symptoms"
              rows={2}
              value={form.presenting_symptoms}
              onChange={(e) => setField('presenting_symptoms', e.target.value)}
              disabled={submitting}
              maxLength={2000}
              placeholder="Primary symptoms reported by patient/guardian..."
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div>
            <label htmlFor="tri-notes" className="block text-xs font-medium text-slate-700">
              Preliminary Nursing Assessment Notes
            </label>
            <textarea
              id="tri-notes"
              rows={3}
              value={form.notes}
              onChange={(e) => setField('notes', e.target.value)}
              disabled={submitting}
              maxLength={2000}
              placeholder="Nursing observations, airway/breathing status, mobilization notes..."
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 items-end">
            <div>
              <label htmlFor="tri-dept" className="block text-xs font-medium text-slate-700">
                Refer / Assign Department
              </label>
              <select
                id="tri-dept"
                value={form.referred_department_id}
                onChange={(e) => setField('referred_department_id', e.target.value)}
                disabled={submitting}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="">Keep Current Department</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="tri-doctor" className="block text-xs font-medium text-slate-700">
                Route to Clinician (Optional)
              </label>
              <select
                id="tri-doctor"
                value={form.sent_to_doctor_id}
                onChange={(e) => setField('sent_to_doctor_id', e.target.value)}
                disabled={submitting}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="">Awaiting doctor assignment</option>
                {clinicians.map((doc) => (
                  <option key={doc.id} value={doc.id}>
                    Dr. {doc.full_name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <label className="flex items-center gap-2.5 rounded-xl border border-red-200 bg-red-50/70 px-3.5 py-2.5 text-xs font-semibold text-red-800">
            <input
              type="checkbox"
              checked={form.urgent}
              onChange={(e) => {
                const checked = e.target.checked;
                setForm((prev) => ({
                  ...prev,
                  urgent: checked,
                  urgency_category:
                    checked && prev.urgency_category === 'routine'
                      ? 'urgent'
                      : !checked && prev.urgency_category !== 'routine'
                      ? 'routine'
                      : prev.urgency_category,
                }));
              }}
              disabled={submitting}
              className="h-4 w-4 rounded border-red-300 text-red-600 focus:ring-red-500"
            />
            Flag as Urgent/Emergency Attention Needed (clinician queue priority)
          </label>

          {errorMessage && (
            <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
              {errorMessage}
            </p>
          )}

          <div className="flex items-center justify-end gap-2.5 border-t border-slate-200 pt-4">
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-blue-700 disabled:opacity-60"
            >
              {submitting ? 'Saving Triage...' : 'Save Triage & Route to Doctor'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
