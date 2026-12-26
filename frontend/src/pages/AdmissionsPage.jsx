import React, { useEffect, useState, useCallback } from 'react';
import { AlertTriangle, BedDouble, ClipboardCheck, ArrowRightLeft, Pill, HeartPulse, LogOut } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasAnyPermission, hasPermission } from '../utils/permissions';
import * as opsService from '../services/operationsService';
import { getClinicalCatalogs } from '../services/consultationsService';
import BedLifecyclePanel from '../components/inpatient/BedLifecyclePanel';

export default function AdmissionsPage() {
  const { user } = useAuth();
  const [wardsData, setWardsData] = useState({ wards: [], beds: [] });
  const [admissions, setAdmissions] = useState([]);
  const [admissionRequests, setAdmissionRequests] = useState([]);
  const [requestBeds, setRequestBeds] = useState({});
  const [drugCatalog, setDrugCatalog] = useState([]);
  const [selected, setSelected] = useState(null);
  const [finSummary, setFinSummary] = useState(null);
  const [consumableCatalog, setConsumableCatalog] = useState([]);
  const [consumableOrders, setConsumableOrders] = useState([]);
  const [consumableForm, setConsumableForm] = useState({ consumable_item_id: '', quantity: '1', notes: '' });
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
  const [transferForm, setTransferForm] = useState({ to_bed_id: '', transfer_reason: '', zero_charge_reason: '' });
  const [marForm, setMarForm] = useState({ prescription_id: '', drug_id: '', dose_given: '', route: 'oral', administration_status: 'administered', notes: '' });
  const [assessForm, setAssessForm] = useState({
    assessment_type: 'general',
    findings: '',
    care_plan: '',
    care_provided: '',
    escalation_required: false,
  });
  const [dischargeReqNotes, setDischargeReqNotes] = useState('');
  const [dischargeForm, setDischargeForm] = useState({ discharge_diagnosis: '', discharge_summary: '', discharge_instructions: '' });
  const [nurseHistory, setNurseHistory] = useState([]);
  const [nurseForm, setNurseForm] = useState({ nurse_id: '', handover_notes: '' });
  const [deteriorationAlerts, setDeteriorationAlerts] = useState([]);
  const [alertNotesDraft, setAlertNotesDraft] = useState({});

  const canCreate = hasAnyPermission(user, ['admissions.create', 'admissions.manage']);
  const canUpdate = hasAnyPermission(user, ['admissions.update', 'admissions.manage']);
  const canDischarge = hasAnyPermission(user, ['admissions.create', 'admissions.manage', 'consultations.update']);
  const canRequestDischarge = hasAnyPermission(user, ['admissions.create', 'admissions.manage', 'admissions.update', 'consultations.update']);
  const canMar = hasPermission(user, 'clinical.mar.record');
  const canNursingAssess = hasAnyPermission(user, ['triage.record', 'nursing.procedures.record', 'admissions.update']);
  const canRequestConsumables = hasAnyPermission(user, ['nursing.procedures.record', 'consultations.create', 'admissions.update']);
  const canIssueConsumables = hasAnyPermission(user, ['inventory.issue', 'nursing.procedures.record']);
  const canAssignNurse = hasPermission(user, 'admissions.nurse.assign');
  const canManageDeteriorationAlerts = hasPermission(user, 'clinical_alerts.deterioration.manage');

  const loadAll = useCallback(async () => {
    try {
      setLoading(true);
      setError('');
      const [wb, admList, reqList, cat] = await Promise.all([
        opsService.getWardsAndBeds(),
        opsService.listAdmissions(),
        opsService.listAdmissionRequests({ status: 'requested' }).catch(() => []),
        getClinicalCatalogs().catch(() => ({ drugs: [] })),
      ]);
      setWardsData(wb);
      setAdmissions(admList);
      setAdmissionRequests(reqList || []);
      setDrugCatalog(cat?.drugs || []);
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
      const [detail, fin, consList, consCat, nHist] = await Promise.all([
        opsService.getAdmissionDetail(id),
        opsService.getAdmissionFinancialSummary(id).catch(() => null),
        opsService.listAdmissionConsumables(id).catch(() => []),
        opsService.listConsumables().catch(() => []),
        opsService.listAdmissionNurseHistory(id).catch(() => []),
      ]);
      setSelected(detail);
      setFinSummary(fin);
      setConsumableOrders(consList || []);
      setConsumableCatalog(consCat || []);
      setNurseHistory(nHist || []);
      if (detail?.admission?.visit_id) {
        const alerts = await opsService.listDeteriorationAlerts({ visit_id: detail.admission.visit_id }).catch(() => []);
        setDeteriorationAlerts(alerts || []);
      } else {
        setDeteriorationAlerts([]);
      }
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to load admission detail.');
    }
  }

  async function handleAssignNurse(e) {
    e.preventDefault();
    if (!selected?.admission?.id || !nurseForm.nurse_id) return;
    try {
      setError('');
      setFeedback('');
      await opsService.assignAdmissionNurse(selected.admission.id, {
        nurse_id: Number(nurseForm.nurse_id),
        handover_notes: nurseForm.handover_notes || undefined,
      });
      setNurseForm({ nurse_id: '', handover_notes: '' });
      setFeedback('Responsible nurse assigned and handover recorded.');
      await selectAdmission(selected.admission.id);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to assign responsible nurse.');
    }
  }

  async function handleAlertTransition(alertId, action) {
    if (!selected?.admission?.id) return;
    try {
      setError('');
      setFeedback('');
      await opsService.transitionDeteriorationAlert(alertId, action, alertNotesDraft[alertId] || undefined);
      setFeedback(`Deterioration alert ${action}.`);
      await selectAdmission(selected.admission.id);
    } catch (err) {
      setError(err?.response?.data?.error?.message || `Failed to mark alert ${action}.`);
    }
  }

  async function handleRequestConsumable(e) {
    e.preventDefault();
    if (!selected?.admission?.id || !consumableForm.consumable_item_id) return;
    try {
      setError('');
      setFeedback('');
      await opsService.requestAdmissionConsumable(selected.admission.id, {
        consumable_item_id: Number(consumableForm.consumable_item_id),
        quantity: Number(consumableForm.quantity || 1),
        notes: consumableForm.notes || null,
        client_request_id: `cons_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      });
      setConsumableForm({ consumable_item_id: '', quantity: '1', notes: '' });
      setFeedback('Inpatient consumable requested and reserved awaiting payment clearance.');
      await selectAdmission(selected.admission.id);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to request consumable.');
    }
  }

  async function handleIssueConsumable(orderId) {
    if (!selected?.admission?.id) return;
    try {
      setError('');
      await opsService.issueConsumableOrder(orderId, {});
      setFeedback(`Consumable order #${orderId} issued.`);
      await selectAdmission(selected.admission.id);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Cannot issue consumable (verify payment clearance).');
    }
  }

  async function handleCancelConsumable(orderId) {
    if (!selected?.admission?.id) return;
    try {
      setError('');
      await opsService.cancelConsumableOrder(orderId, { reason: 'Cancelled by clinical staff' });
      setFeedback(`Consumable order #${orderId} cancelled and reserved stock released.`);
      await selectAdmission(selected.admission.id);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to cancel consumable order.');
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
        zero_charge_reason: transferForm.zero_charge_reason ? transferForm.zero_charge_reason.trim() : undefined,
      });
      setSelected(updated);
      setTransferForm({ to_bed_id: '', transfer_reason: '', zero_charge_reason: '' });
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
        prescription_id: marForm.prescription_id ? Number(marForm.prescription_id) : undefined,
        drug_id: Number(marForm.drug_id),
        client_request_id: `mar_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      });
      setMarForm({ prescription_id: '', drug_id: '', dose_given: '', route: 'oral', administration_status: 'administered', notes: '' });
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

  async function handleReviewRequest(reqId, decision) {
    try {
      setError('');
      setFeedback('');
      const chosenBedId = requestBeds[reqId];
      if (decision === 'approved' && !chosenBedId) {
        setError('Select an available bed before approving the admission request.');
        return;
      }
      const res = await opsService.reviewAdmissionRequest(reqId, {
        decision: decision === 'approved' ? 'admitted' : 'rejected',
        bed_id: decision === 'approved' ? Number(chosenBedId) : undefined,
        review_notes: decision === 'approved' ? 'Approved and assigned ward bed' : 'Admission request declined',
      });
      setFeedback(decision === 'approved' ? 'Admission request approved and bed assigned.' : 'Admission request rejected.');
      if (res?.admission_detail) {
        setSelected(res.admission_detail);
      }
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to process admission request.');
    }
  }

  async function handleRecordAssessment(e) {
    e.preventDefault();
    if (!selected?.admission?.visit_id) return;
    try {
      setError('');
      await opsService.recordNursingAssessment(selected.admission.visit_id, {
        ...assessForm,
        admission_id: selected.admission.id,
      });
      setAssessForm({
        assessment_type: 'general',
        findings: '',
        care_plan: '',
        care_provided: '',
        escalation_required: false,
      });
      setFeedback('Nursing assessment / care plan recorded.');
      await selectAdmission(selected.admission.id);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to record nursing assessment.');
    }
  }

  async function handleRequestDischarge(e) {
    e.preventDefault();
    if (!selected?.admission?.id) return;
    try {
      setError('');
      const updated = await opsService.requestAdmissionDischarge(selected.admission.id, {
        discharge_request_notes: dischargeReqNotes || 'Patient ready for discharge evaluation',
      });
      setSelected(updated);
      setDischargeReqNotes('');
      setFeedback('Inpatient discharge requested and logged for clinical & financial clearance.');
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to request discharge.');
    }
  }

  const wardNameById = new Map((wardsData.wards || []).map((w) => [Number(w.id), w.ward_name]));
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

      {/* Pending Doctor Admission Requests Queue */}
      {admissionRequests.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50/40 overflow-hidden">
          <div className="px-5 py-3 border-b border-amber-200 font-semibold text-amber-950 flex items-center justify-between">
            <span>Pending Doctor Admission Requests ({admissionRequests.length})</span>
            <span className="text-xs font-normal text-amber-800">Assign an active available ward bed to admit</span>
          </div>
          <div className="divide-y divide-amber-100">
            {admissionRequests.map((req) => (
              <div key={req.id} className="p-4 flex flex-col gap-3 md:flex-row md:items-center md:justify-between text-xs bg-white/80">
                <div className="space-y-1">
                  <div className="font-semibold text-slate-900 text-sm">
                    {req.patient_name} <span className="font-mono text-xs text-slate-500">({req.patient_no})</span> · Visit {req.visit_no}
                  </div>
                  <div className="text-slate-700">
                    <strong>Reason:</strong> {req.admission_reason}
                    {req.provisional_diagnosis ? ` · Dx: ${req.provisional_diagnosis}` : ''}
                  </div>
                  <div className="text-slate-500">
                    Requested by Dr. {req.requested_by_name} · Urgency: <strong className="uppercase">{req.urgency || 'routine'}</strong>
                    {req.preferred_ward_name ? ` · Preferred Ward: ${req.preferred_ward_name}` : ''}
                  </div>
                </div>
                {canCreate && (
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label={`Select bed for request ${req.id}`}
                      value={requestBeds[req.id] || ''}
                      onChange={(e) => setRequestBeds((p) => ({ ...p, [req.id]: e.target.value }))}
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    >
                      <option value="">Select available bed...</option>
                      {availableBeds.map((b) => (
                        <option key={b.id} value={b.id}>
                          Bed {b.bed_number} ({wardNameById.get(Number(b.ward_id)) || `Ward #${b.ward_id}`})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => handleReviewRequest(req.id, 'approved')}
                      className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                    >
                      Approve &amp; Assign Bed
                    </button>
                    <button
                      type="button"
                      onClick={() => handleReviewRequest(req.id, 'rejected')}
                      className="rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100"
                    >
                      Reject
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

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
                  Bed {b.bed_number} ({wardNameById.get(Number(b.ward_id)) || `Ward #${b.ward_id}`})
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
                Ward: {selected.admission.ward_name} | Bed: {selected.admission.bed_number} | Status: {selected.admission.status} | Financial Clearance: {selected.admission.discharge_financial_status}
                {selected.admission.discharge_requested_at ? ` | Discharge Requested (${selected.admission.discharge_request_notes || 'Pending review'})` : ''}
              </p>
            </div>
            {canRequestDischarge && selected.admission.status === 'admitted' && !selected.admission.discharge_requested_at && (
              <form onSubmit={handleRequestDischarge} className="flex items-center gap-2">
                <input
                  type="text"
                  placeholder="Discharge readiness note..."
                  value={dischargeReqNotes}
                  onChange={(e) => setDischargeReqNotes(e.target.value)}
                  className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs"
                />
                <button
                  type="submit"
                  className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                >
                  Request Discharge
                </button>
              </form>
            )}
          </div>

          {selected.admission.allergies && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs text-red-900 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
              <span><strong>Allergy Alert:</strong> {selected.admission.allergies}</span>
            </div>
          )}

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
            <div className="space-y-3 rounded-lg border border-slate-200 p-4">
              <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
                <ArrowRightLeft className="w-4 h-4 text-indigo-600" /> Transfer Bed / Ward &amp; History
              </h3>
              {canUpdate && selected.admission.status === 'admitted' && (
                <form onSubmit={handleTransfer} className="space-y-2.5">
                  <select
                    required
                    value={transferForm.to_bed_id}
                    onChange={(e) => setTransferForm({ ...transferForm, to_bed_id: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  >
                    <option value="">Select destination bed...</option>
                    {availableBeds.map((b) => (
                      <option key={b.id} value={b.id}>
                        Bed {b.bed_number} ({wardNameById.get(Number(b.ward_id)) || `Ward #${b.ward_id}`})
                      </option>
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
                  <input
                    type="text"
                    placeholder="Zero-charge reason (if same-rate / downgrade)"
                    value={transferForm.zero_charge_reason}
                    onChange={(e) => setTransferForm({ ...transferForm, zero_charge_reason: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <button type="submit" className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700">
                    Transfer Patient
                  </button>
                </form>
              )}
              <div className="space-y-1.5 max-h-36 overflow-y-auto pt-1">
                {(selected.bed_transfers || []).map((bt) => (
                  <div key={bt.id} className="rounded bg-slate-50 p-2 text-xs text-slate-700">
                    <span className="font-semibold">
                      {bt.from_bed_number ? `Bed ${bt.from_bed_number}` : 'Initial'} → Bed {bt.to_bed_number}
                    </span>{' '}
                    ({bt.to_ward_name || 'Ward'}) — {bt.transfer_reason}
                    <div className="text-[11px] text-slate-400">{bt.transferred_by_name}</div>
                  </div>
                ))}
                {(!selected.bed_transfers || selected.bed_transfers.length === 0) && (
                  <div className="text-xs text-slate-400">No bed transfers recorded for this admission.</div>
                )}
              </div>
            </div>

            {/* MAR */}
            <div className="space-y-3 rounded-lg border border-slate-200 p-4">
              <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
                <Pill className="w-4 h-4 text-emerald-600" /> Medication Administration Record (MAR)
              </h3>
              {canMar && selected.admission.status === 'admitted' && (
                <form onSubmit={handleMar} className="space-y-2.5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="number"
                      required
                      placeholder="Prescription ID *"
                      value={marForm.prescription_id}
                      onChange={(e) => setMarForm({ ...marForm, prescription_id: e.target.value })}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm sm:col-span-2"
                    />
                    {drugCatalog.length > 0 ? (
                      <select
                        required
                        aria-label="MAR Medication"
                        value={marForm.drug_id}
                        onChange={(e) => setMarForm({ ...marForm, drug_id: e.target.value })}
                        className="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                      >
                        <option value="">Select Medication...</option>
                        {drugCatalog.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name} ({d.unit || 'unit'})
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type="number"
                        required
                        placeholder="Drug ID"
                        value={marForm.drug_id}
                        onChange={(e) => setMarForm({ ...marForm, drug_id: e.target.value })}
                        className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                    )}
                    <input
                      type="text"
                      required
                      placeholder="Dose Given (e.g. 500mg)"
                      value={marForm.dose_given}
                      onChange={(e) => setMarForm({ ...marForm, dose_given: e.target.value })}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                    <select
                      value={marForm.route}
                      onChange={(e) => setMarForm({ ...marForm, route: e.target.value })}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                    >
                      <option value="oral">Oral (PO)</option>
                      <option value="iv">Intravenous (IV)</option>
                      <option value="im">Intramuscular (IM)</option>
                      <option value="sc">Subcutaneous (SC)</option>
                      <option value="topical">Topical / Inhaled</option>
                    </select>
                    <select
                      value={marForm.administration_status}
                      onChange={(e) => setMarForm({ ...marForm, administration_status: e.target.value })}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                    >
                      <option value="administered">Administered</option>
                      <option value="held">Held (Clinical Hold)</option>
                      <option value="refused">Patient Refused</option>
                      <option value="missed">Missed Dose</option>
                    </select>
                  </div>
                  <input
                    type="text"
                    placeholder="MAR clinical note / patient response..."
                    value={marForm.notes}
                    onChange={(e) => setMarForm({ ...marForm, notes: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <button type="submit" className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700">
                    Record Administration
                  </button>
                </form>
              )}
              <div className="space-y-1.5 max-h-36 overflow-y-auto pt-1">
                {(selected.mar || []).map((m) => (
                  <div key={m.id} className="rounded bg-slate-50 p-2 text-xs text-slate-700">
                    <span className="font-semibold">{m.drug_name}</span> — {m.dose_given} ({m.route}) ·{' '}
                    <span className="uppercase font-medium text-emerald-700">{m.administration_status}</span>
                    {m.notes ? ` · ${m.notes}` : ''}
                    <div className="text-[11px] text-slate-400">{m.administered_by_name}</div>
                  </div>
                ))}
                {(!selected.mar || selected.mar.length === 0) && (
                  <div className="text-xs text-slate-400">No MAR entries recorded yet.</div>
                )}
              </div>
            </div>

            {/* Nursing Assessment, Care Plan & Shift Handover */}
            <div className="space-y-3 rounded-lg border border-slate-200 p-4">
              <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
                <HeartPulse className="w-4 h-4 text-pink-600" /> Nursing Assessment, Care Plan &amp; Handover
              </h3>
              {canNursingAssess && selected.admission.status === 'admitted' && (
                <form onSubmit={handleRecordAssessment} className="space-y-2.5">
                  <select
                    value={assessForm.assessment_type}
                    onChange={(e) => setAssessForm({ ...assessForm, assessment_type: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
                  >
                    <option value="general">General Nursing Assessment</option>
                    <option value="care_plan">Nursing Care Plan</option>
                    <option value="shift_handover">Shift Handover</option>
                    <option value="wound">Wound Care Assessment</option>
                    <option value="pain">Pain Re-assessment</option>
                    <option value="fall_risk">Fall Risk Assessment</option>
                  </select>
                  <textarea
                    required
                    rows={2}
                    placeholder="Nursing assessment findings or SBAR shift handover..."
                    value={assessForm.findings}
                    onChange={(e) => setAssessForm({ ...assessForm, findings: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <input
                    type="text"
                    placeholder="Nursing care plan / interventions..."
                    value={assessForm.care_plan}
                    onChange={(e) => setAssessForm({ ...assessForm, care_plan: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                  <label className="flex items-center gap-2 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={assessForm.escalation_required}
                      onChange={(e) => setAssessForm({ ...assessForm, escalation_required: e.target.checked })}
                    />
                    Escalation to attending doctor required
                  </label>
                  <button type="submit" className="rounded-lg bg-pink-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-pink-700">
                    Save Nursing Entry
                  </button>
                </form>
              )}
              <div className="space-y-1.5 max-h-36 overflow-y-auto pt-1">
                {(selected.nursing_assessments || []).map((na) => (
                  <div key={na.id} className="rounded bg-slate-50 p-2 text-xs text-slate-700">
                    <span className="font-semibold uppercase">[{na.assessment_type}]</span> {na.findings}
                    {na.care_plan ? <div className="text-slate-600">Plan: {na.care_plan}</div> : null}
                    {Number(na.escalation_required) === 1 ? (
                      <div className="text-red-600 font-semibold">Escalated to clinician</div>
                    ) : null}
                    <div className="text-[11px] text-slate-400">{na.assessed_by_name}</div>
                  </div>
                ))}
              </div>
            </div>

            {/* Stage 2D: Responsible Nurse Assignment & Clinical Deterioration Alerts */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-3 rounded-lg border border-slate-200 p-4">
                <h3 className="text-sm font-semibold text-slate-800">
                  Responsible Nurse &amp; Shift Handover
                </h3>
                {canAssignNurse && selected.admission.status === 'admitted' && (
                  <form onSubmit={handleAssignNurse} className="space-y-2">
                    <input
                      type="number"
                      min="1"
                      required
                      placeholder="Responsible Nurse User ID"
                      value={nurseForm.nurse_id}
                      onChange={(e) => setNurseForm({ ...nurseForm, nurse_id: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                    <input
                      type="text"
                      placeholder="Shift handover notes..."
                      value={nurseForm.handover_notes}
                      onChange={(e) => setNurseForm({ ...nurseForm, handover_notes: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                    <button type="submit" className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700">
                      Assign / Handover Nurse
                    </button>
                  </form>
                )}
                <div className="space-y-1.5 max-h-32 overflow-y-auto pt-1">
                  {nurseHistory.map((nh) => (
                    <div key={nh.id} className="rounded bg-slate-50 p-2 text-xs text-slate-700">
                      <span className="font-semibold">{nh.nurse_name}</span>{' '}
                      {Number(nh.is_active) === 1 ? (
                        <span className="text-emerald-700 font-semibold">(Current)</span>
                      ) : (
                        <span className="text-slate-400">(Previous)</span>
                      )}
                      {nh.handover_notes ? <div className="text-slate-600">Handover: {nh.handover_notes}</div> : null}
                      <div className="text-[11px] text-slate-400">Assigned by {nh.assigned_by_name}</div>
                    </div>
                  ))}
                  {nurseHistory.length === 0 && (
                    <div className="text-xs text-slate-400">No responsible nurse assignment recorded yet.</div>
                  )}
                </div>
              </div>

              <div className="space-y-3 rounded-lg border border-slate-200 p-4">
                <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-600" /> Clinical Deterioration Alerts
                </h3>
                <div className="space-y-2 max-h-48 overflow-y-auto">
                  {deteriorationAlerts.map((al) => (
                    <div key={al.id} className="rounded border border-slate-200 bg-slate-50 p-2 text-xs space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-800">{al.title}</span>
                        <span className="uppercase font-semibold text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">{al.status}</span>
                      </div>
                      <div className="text-slate-600">{al.description}</div>
                      {canManageDeteriorationAlerts && al.status !== 'resolved' && (
                        <div className="flex flex-wrap items-center gap-1 pt-1">
                          <input
                            type="text"
                            placeholder="Resolution / action note..."
                            value={alertNotesDraft[al.id] || ''}
                            onChange={(e) => setAlertNotesDraft((p) => ({ ...p, [al.id]: e.target.value }))}
                            className="rounded border border-slate-300 px-2 py-1 text-xs flex-1 min-w-[120px]"
                          />
                          {al.status === 'open' && (
                            <button
                              type="button"
                              onClick={() => handleAlertTransition(al.id, 'acknowledged')}
                              className="rounded bg-blue-50 border border-blue-200 px-2 py-1 text-[11px] text-blue-700 font-medium"
                            >
                              Acknowledge
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleAlertTransition(al.id, 'escalated')}
                            className="rounded bg-amber-50 border border-amber-200 px-2 py-1 text-[11px] text-amber-800 font-medium"
                          >
                            Escalate
                          </button>
                          <button
                            type="button"
                            onClick={() => handleAlertTransition(al.id, 'resolved')}
                            className="rounded bg-emerald-50 border border-emerald-200 px-2 py-1 text-[11px] text-emerald-700 font-medium"
                          >
                            Resolve
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                  {deteriorationAlerts.length === 0 && (
                    <div className="text-xs text-slate-400">No deterioration alerts for this visit.</div>
                  )}
                </div>
              </div>
            </div>

            {/* Stage 3B: Admission Financial Summary & Consumables */}
            {finSummary && (
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-2">
                <h3 className="text-sm font-semibold text-slate-800">
                  Inpatient Financial Summary ({finSummary.visit_no})
                </h3>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                  <div className="rounded bg-white p-2 border border-slate-200">
                    <span className="text-slate-500">Bed Days ({finSummary.admission_linked?.bed_days_count || 0})</span>
                    <p className="font-semibold text-slate-900">{Number(finSummary.admission_linked?.accrued_bed_charges || 0).toLocaleString()} RWF</p>
                  </div>
                  <div className="rounded bg-white p-2 border border-slate-200">
                    <span className="text-slate-500">Consumables</span>
                    <p className="font-semibold text-slate-900">{Number(finSummary.admission_linked?.consumables_charges || 0).toLocaleString()} RWF</p>
                  </div>
                  <div className="rounded bg-white p-2 border border-slate-200">
                    <span className="text-slate-500">Approved Paid (Net)</span>
                    <p className="font-semibold text-emerald-700">{Number(finSummary.totals?.approved_payments_net || 0).toLocaleString()} RWF</p>
                  </div>
                  <div className="rounded bg-white p-2 border border-slate-200">
                    <span className="text-slate-500">Patient Balance Due</span>
                    <p className="font-semibold text-rose-700">{Number(finSummary.totals?.outstanding_patient_balance || 0).toLocaleString()} RWF</p>
                  </div>
                </div>
                <p className="text-[11px] text-slate-500">
                  Pending approvals: {finSummary.totals?.pending_payments_count || 0} ({Number(finSummary.totals?.pending_payments_amount || 0).toLocaleString()} RWF) · Rejected: {finSummary.totals?.rejected_payments_count || 0} · Visit-linked Rx/Lab/Proc: {(Number(finSummary.visit_linked?.pharmacy_charges || 0) + Number(finSummary.visit_linked?.lab_imaging_charges || 0) + Number(finSummary.visit_linked?.procedures_charges || 0)).toLocaleString()} RWF
                </p>
              </div>
            )}

            <div className="rounded-lg border border-slate-200 p-4 space-y-3">
              <h3 className="text-sm font-semibold text-slate-800">Consumables &amp; Medical Supplies</h3>
              {canRequestConsumables && selected.admission.status === 'admitted' && (
                <form onSubmit={handleRequestConsumable} className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                  <select
                    required
                    value={consumableForm.consumable_item_id}
                    onChange={(e) => setConsumableForm({ ...consumableForm, consumable_item_id: e.target.value })}
                    className="sm:col-span-2 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                  >
                    <option value="">Select consumable / supply...</option>
                    {consumableCatalog.map((ci) => (
                      <option key={ci.id} value={ci.id}>
                        {ci.name} ({ci.item_code}) — Avail: {ci.available_qty}
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min="1"
                    required
                    value={consumableForm.quantity}
                    onChange={(e) => setConsumableForm({ ...consumableForm, quantity: e.target.value })}
                    className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                  />
                  <button type="submit" className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700">
                    Request Supply
                  </button>
                </form>
              )}
              {consumableOrders.length > 0 && (
                <div className="space-y-1.5 text-xs">
                  {consumableOrders.map((co) => (
                    <div key={co.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 px-3 py-2">
                      <div>
                        <span className="font-semibold text-slate-800">{co.consumable_name}</span> · {co.fulfilled_quantity}/{co.quantity} issued · Gate: <span className="font-mono">{co.payment_gate_status}</span>
                      </div>
                      <div className="flex gap-1.5">
                        {canIssueConsumables && co.status === 'ordered' && (
                          <button type="button" onClick={() => handleIssueConsumable(co.id)} className="rounded bg-emerald-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-emerald-700">
                            Issue
                          </button>
                        )}
                        {canRequestConsumables && co.status === 'ordered' && Number(co.fulfilled_quantity || 0) === 0 && (
                          <button type="button" onClick={() => handleCancelConsumable(co.id)} className="rounded border border-slate-300 px-2 py-1 text-[11px] text-slate-700 hover:bg-slate-50">
                            Cancel
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Discharge (Clinician / Ward Authorization Only — Hidden from Nurses) */}
            {canDischarge && selected.admission.status === 'admitted' && (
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
                  placeholder="Discharge Summary"
                  value={dischargeForm.discharge_summary}
                  onChange={(e) => setDischargeForm({ ...dischargeForm, discharge_summary: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <input
                  type="text"
                  placeholder="Discharge & Follow-up Instructions"
                  value={dischargeForm.discharge_instructions}
                  onChange={(e) => setDischargeForm({ ...dischargeForm, discharge_instructions: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <button type="submit" className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-700">
                  Discharge &amp; Release Bed
                </button>
              </form>
            )}
          </div>
        </div>
      )}

      {hasAnyPermission(user, ['beds.status.view', 'admissions.view', 'admissions.manage']) && (
        <BedLifecyclePanel
          canManageCleaning={hasPermission(user, 'beds.cleaning.manage')}
          canVerifyCleaning={hasPermission(user, 'beds.cleaning.verify')}
          canManageMaintenance={hasPermission(user, 'beds.maintenance.manage')}
          canManageReservations={hasPermission(user, 'beds.reservations.manage')}
          onChanged={loadAll}
        />
      )}
    </div>
  );
}
