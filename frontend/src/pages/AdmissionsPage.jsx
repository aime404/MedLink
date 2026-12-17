import React, { useEffect, useState, useCallback } from 'react';
import { BedDouble, ClipboardCheck, ArrowRightLeft, Pill, HeartPulse, LogOut } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasAnyPermission, hasPermission } from '../utils/permissions';
import * as opsService from '../services/operationsService';

export default function AdmissionsPage() {
  const { user } = useAuth();
  const [wardsData, setWardsData] = useState({ wards: [], beds: [] });
  const [admissions, setAdmissions] = useState([]);
  const [selected, setSelected] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  const [admitForm, setAdmitForm] = useState({
    visit_id: '',
    bed_id: '',
    daily_bed_rate: '15000',
    admission_reason: '',
    admission_diagnosis: '',
    admission_notes: '',
  });
  const [noteForm, setNoteForm] = useState({ note_type: 'daily_round', clinical_note: '' });
  const [transferForm, setTransferForm] = useState({ to_bed_id: '', transfer_reason: '' });
  const [marForm, setMarForm] = useState({ drug_id: '', dose_given: '', route: 'oral', administration_status: 'administered', notes: '' });
  const [dischargeForm, setDischargeForm] = useState({ discharge_diagnosis: '', discharge_summary: '', discharge_instructions: '' });

  const canCreate = hasAnyPermission(user, ['admissions.create', 'admissions.manage']);
  const canUpdate = hasAnyPermission(user, ['admissions.update', 'admissions.manage']);
  const canMar = hasPermission(user, 'clinical.mar.record');

  const loadAll = useCallback(async () => {
    try {
      setLoading(true);
      setError('');
      const [wb, admList] = await Promise.all([
        opsService.getWardsAndBeds(),
        opsService.listAdmissions(),
      ]);
      setWardsData(wb);
      setAdmissions(admList);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to load inpatient admissions.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  async function selectAdmission(id) {
    try {
      setError('');
      const detail = await opsService.getAdmissionDetail(id);
      setSelected(detail);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to load admission detail.');
    }
  }

  async function handleAdmit(e) {
    e.preventDefault();
    try {
      setError('');
      setFeedback('');
      const created = await opsService.createAdmission({
        ...admitForm,
        visit_id: Number(admitForm.visit_id),
        bed_id: Number(admitForm.bed_id),
        daily_bed_rate: Number(admitForm.daily_bed_rate || 0),
      });
      setFeedback('Patient admitted and bed assigned.');
      setAdmitForm({ visit_id: '', bed_id: '', daily_bed_rate: '15000', admission_reason: '', admission_diagnosis: '', admission_notes: '' });
      setSelected(created);
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to admit patient.');
    }
  }

  async function handleAddNote(e) {
    e.preventDefault();
    if (!selected?.admission?.id) return;
    try {
      setError('');
      await opsService.addAdmissionNote(selected.admission.id, noteForm);
      setNoteForm({ note_type: 'daily_round', clinical_note: '' });
      setFeedback('Inpatient clinical note recorded.');
      await selectAdmission(selected.admission.id);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to record note.');
    }
  }

  async function handleTransfer(e) {
    e.preventDefault();
    if (!selected?.admission?.id) return;
    try {
      setError('');
      const updated = await opsService.transferBed(selected.admission.id, {
        to_bed_id: Number(transferForm.to_bed_id),
        transfer_reason: transferForm.transfer_reason,
      });
      setSelected(updated);
      setTransferForm({ to_bed_id: '', transfer_reason: '' });
      setFeedback('Patient transferred to new bed.');
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to transfer bed.');
    }
  }

  async function handleMar(e) {
    e.preventDefault();
    if (!selected?.admission?.visit_id) return;
    try {
      setError('');
      await opsService.recordMar(selected.admission.visit_id, {
        ...marForm,
        admission_id: selected.admission.id,
        drug_id: Number(marForm.drug_id),
      });
      setMarForm({ drug_id: '', dose_given: '', route: 'oral', administration_status: 'administered', notes: '' });
      setFeedback('Medication administration recorded.');
      await selectAdmission(selected.admission.id);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to record MAR.');
    }
  }

  async function handleDischarge(e) {
    e.preventDefault();
    if (!selected?.admission?.id) return;
    try {
      setError('');
      const updated = await opsService.dischargeAdmission(selected.admission.id, dischargeForm);
      setSelected(updated);
      setDischargeForm({ discharge_diagnosis: '', discharge_summary: '', discharge_instructions: '' });
      setFeedback('Inpatient discharged and bed released.');
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to discharge inpatient.');
    }
  }

  const availableBeds = wardsData.beds.filter((b) => b.status === 'available');

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <BedDouble className="w-6 h-6 text-blue-600" />
            Inpatient Admissions & Ward Management
          </h1>
          <p className="text-sm text-slate-600">
            Bed occupancy, doctor-authorized admissions, daily rounds, bed transfers, MAR, and discharge clearance.
          </p>
        </div>
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
      {feedback && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{feedback}</div>}

      {/* Ward & Bed Summary */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium uppercase text-slate-500">Total Beds</div>
          <div className="mt-1 text-2xl font-bold text-slate-900">{wardsData.beds.length}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium uppercase text-slate-500">Available Beds</div>
          <div className="mt-1 text-2xl font-bold text-emerald-600">{availableBeds.length}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium uppercase text-slate-500">Active Admissions</div>
          <div className="mt-1 text-2xl font-bold text-blue-600">
            {admissions.filter((a) => a.status === 'admitted').length}
          </div>
        </div>
      </div>

      {/* Admit Patient Form */}
      {canCreate && (
        <form onSubmit={handleAdmit} className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <h2 className="text-base font-semibold text-slate-900">Admit Patient to Ward / Bed</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <input
              type="number"
              required
              placeholder="Visit ID"
              value={admitForm.visit_id}
              onChange={(e) => setAdmitForm({ ...admitForm, visit_id: e.target.value })}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <select
              required
              value={admitForm.bed_id}
              onChange={(e) => setAdmitForm({ ...admitForm, bed_id: e.target.value })}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">Select available bed...</option>
              {availableBeds.map((b) => (
                <option key={b.id} value={b.id}>
                  Bed {b.bed_number} (Ward #{b.ward_id})
                </option>
              ))}
            </select>
            <input
              type="number"
              placeholder="Daily Bed Rate (RWF)"
              value={admitForm.daily_bed_rate}
              onChange={(e) => setAdmitForm({ ...admitForm, daily_bed_rate: e.target.value })}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="text"
              required
              placeholder="Admission Reason"
              value={admitForm.admission_reason}
              onChange={(e) => setAdmitForm({ ...admitForm, admission_reason: e.target.value })}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="text"
              placeholder="Admission Diagnosis"
              value={admitForm.admission_diagnosis}
              onChange={(e) => setAdmitForm({ ...admitForm, admission_diagnosis: e.target.value })}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="text"
              placeholder="Admission Notes"
              value={admitForm.admission_notes}
              onChange={(e) => setAdmitForm({ ...admitForm, admission_notes: e.target.value })}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700">
            Authorize Admission
          </button>
        </form>
      )}

      {/* Admissions Table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-200 font-semibold text-slate-800">
          Inpatient Admissions ({loading ? 'Loading...' : admissions.length})
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Patient</th>
                <th className="px-4 py-3">Visit</th>
                <th className="px-4 py-3">Ward / Bed</th>
                <th className="px-4 py-3">Reason / Diagnosis</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {admissions.map((a) => (
                <tr key={a.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3 font-medium text-slate-900">
                    {a.patient_name} <span className="text-xs text-slate-500">({a.patient_no})</span>
                  </td>
                  <td className="px-4 py-3 text-slate-600">{a.visit_no}</td>
                  <td className="px-4 py-3 text-slate-600">{a.ward_name || '-'} / {a.bed_number || '-'}</td>
                  <td className="px-4 py-3 text-slate-600">{a.admission_reason || a.admission_diagnosis || '-'}</td>
                  <td className="px-4 py-3">
                    <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${a.status === 'admitted' ? 'bg-blue-100 text-blue-700' : 'bg-slate-100 text-slate-700'}`}>
                      {a.status}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <button
                      type="button"
                      onClick={() => selectAdmission(a.id)}
                      className="text-blue-600 hover:underline font-medium"
                    >
                      Manage
                    </button>
                  </td>
                </tr>
              ))}
              {!loading && admissions.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-slate-500">No admissions recorded yet.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Selected Admission Management */}
      {selected?.admission && (
        <div className="rounded-xl border border-blue-200 bg-white p-5 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <div>
              <h2 className="text-lg font-bold text-slate-900">
                Admission #{selected.admission.id} — {selected.admission.patient_name}
              </h2>
              <p className="text-xs text-slate-600">
                Ward: {selected.admission.ward_name} | Bed: {selected.admission.bed_number} | Financial Clearance: {selected.admission.discharge_financial_status}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Daily Round / Nursing Note */}
            <form onSubmit={handleAddNote} className="space-y-3 rounded-lg border border-slate-200 p-4">
              <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
                <ClipboardCheck className="w-4 h-4 text-blue-600" /> Daily Clinical / Nursing Note
              </h3>
              <select
                value={noteForm.note_type}
                onChange={(e) => setNoteForm({ ...noteForm, note_type: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="daily_round">Daily Round</option>
                <option value="nursing_observation">Nursing Observation</option>
                <option value="progress">Progress Note</option>
                <option value="discharge_plan">Discharge Plan</option>
              </select>
              <textarea
                required
                rows={2}
                placeholder="Clinical findings and inpatient plan..."
                value={noteForm.clinical_note}
                onChange={(e) => setNoteForm({ ...noteForm, clinical_note: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <button type="submit" className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-900">
                Save Note
              </button>
              <div className="space-y-2 max-h-40 overflow-y-auto pt-2">
                {selected.notes.map((n) => (
                  <div key={n.id} className="rounded bg-slate-50 p-2 text-xs">
                    <span className="font-semibold text-slate-700">[{n.note_type}]</span> {n.clinical_note}
                    <div className="text-slate-400 mt-0.5">{n.recorded_by_name}</div>
                  </div>
                ))}
              </div>
            </form>

            {/* Bed Transfer */}
            {canUpdate && selected.admission.status === 'admitted' && (
              <form onSubmit={handleTransfer} className="space-y-3 rounded-lg border border-slate-200 p-4">
                <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
                  <ArrowRightLeft className="w-4 h-4 text-indigo-600" /> Transfer Bed / Ward
                </h3>
                <select
                  required
                  value={transferForm.to_bed_id}
                  onChange={(e) => setTransferForm({ ...transferForm, to_bed_id: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value="">Select destination bed...</option>
                  {availableBeds.map((b) => (
                    <option key={b.id} value={b.id}>Bed {b.bed_number} (Ward #{b.ward_id})</option>
                  ))}
                </select>
                <input
                  type="text"
                  required
                  placeholder="Transfer reason"
                  value={transferForm.transfer_reason}
                  onChange={(e) => setTransferForm({ ...transferForm, transfer_reason: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <button type="submit" className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700">
                  Transfer Patient
                </button>
              </form>
            )}

            {/* MAR */}
            {canMar && (
              <form onSubmit={handleMar} className="space-y-3 rounded-lg border border-slate-200 p-4">
                <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
                  <Pill className="w-4 h-4 text-emerald-600" /> Medication Administration Record (MAR)
                </h3>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    required
                    placeholder="Drug ID"
                    value={marForm.drug_id}
                    onChange={(e) => setMarForm({ ...marForm, drug_id: e.target.value })}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <input
                    type="text"
                    required
                    placeholder="Dose Given (e.g. 500mg)"
                    value={marForm.dose_given}
                    onChange={(e) => setMarForm({ ...marForm, dose_given: e.target.value })}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <button type="submit" className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700">
                  Record Administration
                </button>
              </form>
            )}

            {/* Discharge */}
            {canUpdate && selected.admission.status === 'admitted' && (
              <form onSubmit={handleDischarge} className="space-y-3 rounded-lg border border-slate-200 p-4">
                <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
                  <LogOut className="w-4 h-4 text-rose-600" /> Authorize Inpatient Discharge
                </h3>
                <input
                  type="text"
                  required
                  placeholder="Discharge Diagnosis"
                  value={dischargeForm.discharge_diagnosis}
                  onChange={(e) => setDischargeForm({ ...dischargeForm, discharge_diagnosis: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <textarea
                  required
                  rows={2}
                  placeholder="Discharge Summary & Follow-up Instructions"
                  value={dischargeForm.discharge_summary}
                  onChange={(e) => setDischargeForm({ ...dischargeForm, discharge_summary: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <button type="submit" className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-700">
                  Discharge & Release Bed
                </button>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
