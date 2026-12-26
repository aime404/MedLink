import React, { useEffect, useState, useCallback } from 'react';
import { GitFork, FileSignature, AlertTriangle, Award } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasPermission } from '../utils/permissions';
import * as opsService from '../services/operationsService';
import { getVisitOptions } from '../services/visitsService';

const TABS = [
  { id: 'referrals', label: 'Referrals', icon: GitFork },
  { id: 'consents', label: 'Consents & Refusals', icon: FileSignature },
  { id: 'incidents', label: 'Clinical Incidents', icon: AlertTriangle },
  { id: 'certificates', label: 'Medical Certificates', icon: Award },
];

export default function ClinicalOperationsPage() {
  const { user } = useAuth();
  const [tab, setTab] = useState('referrals');
  const [referrals, setReferrals] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [followupDrafts, setFollowupDrafts] = useState({});
  const [consents, setConsents] = useState([]);
  const [incidents, setIncidents] = useState([]);
  const [certificates, setCertificates] = useState([]);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  const canManageReferrals = hasPermission(user, 'referrals.manage');
  const canManageConsents = hasPermission(user, 'consents.manage');
  const canReportIncidents = hasPermission(user, 'incidents.report');
  const canInvestigate = hasPermission(user, 'incidents.investigate');
  const canIssueCert = hasPermission(user, 'certificates.issue');

  const [refForm, setRefForm] = useState({
    visit_id: '',
    referral_scope: 'internal',
    to_department_id: '',
    receiving_facility: '',
    urgency: 'routine',
    reason: '',
    transport_arrangements: '',
    accompanying_staff: '',
    handover_notes: '',
    transfer_service_id: '',
    transfer_quantity: '1',
  });
  const [conForm, setConForm] = useState({ patient_id: '', visit_id: '', procedure_name: '', consent_status: 'consented', refusal_reason: '', patient_or_guardian_name: '', signature_method: 'digital' });
  const [incForm, setIncForm] = useState({ patient_id: '', visit_id: '', incident_type: '', severity: 'moderate', description: '', immediate_action: '' });
  const [invForm, setInvForm] = useState({ id: '', investigation_status: 'resolved', investigation_findings: '', corrective_action: '' });
  const [certForm, setCertForm] = useState({ patient_id: '', visit_id: '', cert_type: 'MEDICAL_LEAVE', content: '' });

  const loadTab = useCallback(async () => {
    try {
      setError('');
      if (tab === 'referrals') {
        const [refs, opts] = await Promise.all([
          opsService.listReferrals(),
          getVisitOptions().catch(() => ({ departments: [] })),
        ]);
        setReferrals(refs);
        setDepartments(opts?.departments || []);
      }
      if (tab === 'consents') setConsents(await opsService.listConsents());
      if (tab === 'incidents') setIncidents(await opsService.listIncidents());
      if (tab === 'certificates') setCertificates(await opsService.listCertificates());
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to load clinical operations data.');
    }
  }, [tab]);

  useEffect(() => {
    loadTab();
  }, [loadTab]);

  async function submitReferral(e) {
    e.preventDefault();
    try {
      setError('');
      await opsService.createReferral({
        ...refForm,
        visit_id: Number(refForm.visit_id),
        to_department_id: refForm.to_department_id ? Number(refForm.to_department_id) : null,
        transport_arrangements: refForm.transport_arrangements || undefined,
        accompanying_staff: refForm.accompanying_staff || undefined,
        handover_notes: refForm.handover_notes || undefined,
        transfer_service_id: refForm.transfer_service_id ? Number(refForm.transfer_service_id) : undefined,
        transfer_quantity: refForm.transfer_quantity ? Number(refForm.transfer_quantity) : 1,
      });
      setFeedback('Referral / transfer created.');
      setRefForm({
        visit_id: '',
        referral_scope: 'internal',
        to_department_id: '',
        receiving_facility: '',
        urgency: 'routine',
        reason: '',
        transport_arrangements: '',
        accompanying_staff: '',
        handover_notes: '',
        transfer_service_id: '',
        transfer_quantity: '1',
      });
      await loadTab();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to create referral.');
    }
  }

  async function submitConsent(e) {
    e.preventDefault();
    try {
      setError('');
      await opsService.recordConsent({
        ...conForm,
        patient_id: Number(conForm.patient_id),
        visit_id: conForm.visit_id ? Number(conForm.visit_id) : null,
      });
      setFeedback('Consent/refusal recorded.');
      setConForm({ patient_id: '', visit_id: '', procedure_name: '', consent_status: 'consented', refusal_reason: '', patient_or_guardian_name: '', signature_method: 'digital' });
      await loadTab();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to record consent.');
    }
  }

  async function submitIncident(e) {
    e.preventDefault();
    try {
      setError('');
      await opsService.reportIncident({
        ...incForm,
        patient_id: incForm.patient_id ? Number(incForm.patient_id) : null,
        visit_id: incForm.visit_id ? Number(incForm.visit_id) : null,
      });
      setFeedback('Clinical incident reported.');
      setIncForm({ patient_id: '', visit_id: '', incident_type: '', severity: 'moderate', description: '', immediate_action: '' });
      await loadTab();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to report incident.');
    }
  }

  async function submitInvestigation(e) {
    e.preventDefault();
    try {
      setError('');
      await opsService.investigateIncident(Number(invForm.id), invForm);
      setFeedback('Incident investigation updated.');
      setInvForm({ id: '', investigation_status: 'resolved', investigation_findings: '', corrective_action: '' });
      await loadTab();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to update investigation.');
    }
  }

  async function submitCertificate(e) {
    e.preventDefault();
    try {
      setError('');
      await opsService.issueCertificate({
        ...certForm,
        patient_id: Number(certForm.patient_id),
        visit_id: certForm.visit_id ? Number(certForm.visit_id) : null,
      });
      setFeedback('Medical certificate issued.');
      setCertForm({ patient_id: '', visit_id: '', cert_type: 'MEDICAL_LEAVE', content: '' });
      await loadTab();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to issue certificate.');
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Clinical Operations & Governance</h1>
        <p className="text-sm text-slate-600">
          Referrals, informed consents & documented refusals, clinical incidents, and medical certificates.
        </p>
      </div>

      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        {TABS.map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium ${tab === t.id ? 'bg-blue-600 text-white' : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-50'}`}
            >
              <Icon className="w-4 h-4" /> {t.label}
            </button>
          );
        })}
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
      {feedback && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{feedback}</div>}

      {tab === 'referrals' && (
        <div className="space-y-4">
          {canManageReferrals && (
            <form onSubmit={submitReferral} className="rounded-xl border border-slate-200 bg-white p-4 grid grid-cols-1 md:grid-cols-3 gap-3">
              <input type="number" required placeholder="Visit ID" value={refForm.visit_id} onChange={(e) => setRefForm({ ...refForm, visit_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <select value={refForm.referral_scope} onChange={(e) => setRefForm({ ...refForm, referral_scope: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                <option value="internal">Internal Department</option>
                <option value="external">External Facility</option>
              </select>
              {refForm.referral_scope === 'internal' ? (
                departments.length > 0 ? (
                  <select required value={refForm.to_department_id} onChange={(e) => setRefForm({ ...refForm, to_department_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white">
                    <option value="">Select Destination Department...</option>
                    {departments.map((d) => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                  </select>
                ) : (
                  <input type="number" required placeholder="Destination Department ID" value={refForm.to_department_id} onChange={(e) => setRefForm({ ...refForm, to_department_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                )
              ) : (
                <input type="text" required placeholder="Receiving Facility" value={refForm.receiving_facility} onChange={(e) => setRefForm({ ...refForm, receiving_facility: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              )}
              <select value={refForm.urgency} onChange={(e) => setRefForm({ ...refForm, urgency: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white">
                <option value="routine">Routine</option>
                <option value="urgent">Urgent</option>
                <option value="emergency">Emergency</option>
              </select>
              <input type="text" required placeholder="Referral Reason & Clinical Summary" value={refForm.reason} onChange={(e) => setRefForm({ ...refForm, reason: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="text" placeholder="Transport Arrangements (e.g. Ambulance)" value={refForm.transport_arrangements} onChange={(e) => setRefForm({ ...refForm, transport_arrangements: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="text" placeholder="Accompanying Staff" value={refForm.accompanying_staff} onChange={(e) => setRefForm({ ...refForm, accompanying_staff: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="text" placeholder="Handover Notes" value={refForm.handover_notes} onChange={(e) => setRefForm({ ...refForm, handover_notes: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="number" min="1" placeholder="Transfer Service ID (optional, e.g. 3428)" value={refForm.transfer_service_id} onChange={(e) => setRefForm({ ...refForm, transfer_service_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="number" min="1" placeholder="Service Qty / km" value={refForm.transfer_quantity} onChange={(e) => setRefForm({ ...refForm, transfer_quantity: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white">Create Referral</button>
            </form>
          )}
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-2">Patient</th>
                  <th className="px-4 py-2">Scope / Urgency</th>
                  <th className="px-4 py-2">Destination</th>
                  <th className="px-4 py-2">Reason &amp; Follow-Up</th>
                  <th className="px-4 py-2">Status</th>
                  {canManageReferrals && <th className="px-4 py-2 text-right">Workflow</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {referrals.map((r) => (
                  <tr key={r.id}>
                    <td className="px-4 py-2 font-medium">{r.patient_name}</td>
                    <td className="px-4 py-2">{r.referral_scope} · <span className="uppercase text-xs font-semibold">{r.urgency}</span></td>
                    <td className="px-4 py-2">{r.to_department_name || r.receiving_facility || '-'}</td>
                    <td className="px-4 py-2 text-xs">
                      <div>{r.reason}</div>
                      {r.transport_arrangements && <div className="text-slate-600 mt-0.5">Transport: {r.transport_arrangements} {r.accompanying_staff ? `(${r.accompanying_staff})` : ''}</div>}
                      {r.handover_notes && <div className="text-slate-600 mt-0.5">Handover: {r.handover_notes}</div>}
                      {r.transfer_service_name && <div className="text-indigo-700 mt-0.5">Service: {r.transfer_service_name} ({Number(r.extra_cost || 0).toLocaleString()} RWF · {r.billing_event_status || 'pending'})</div>}
                      {r.followup_notes && <div className="text-emerald-700 mt-0.5">Follow-up: {r.followup_notes}</div>}
                      {r.cancellation_reason && <div className="text-red-700 mt-0.5">Cancelled: {r.cancellation_reason}</div>}
                    </td>
                    <td className="px-4 py-2 font-medium">{r.transfer_status}</td>
                    {canManageReferrals && (
                      <td className="px-4 py-2 text-right space-y-1">
                        {!['received', 'cancelled', 'rejected'].includes(r.transfer_status) && (
                          <div className="flex flex-wrap justify-end items-center gap-1">
                            <input
                              type="text"
                              placeholder="Handover / follow-up / reason..."
                              value={followupDrafts[r.id] || ''}
                              onChange={(e) => setFollowupDrafts((p) => ({ ...p, [r.id]: e.target.value }))}
                              className="rounded border border-slate-300 px-2 py-1 text-xs w-36"
                            />
                            {['requested', 'pending'].includes(r.transfer_status) && (
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    setError('');
                                    await opsService.updateReferralStatus(r.id, 'approved', followupDrafts[r.id] || undefined);
                                    setFeedback('Transfer approved.');
                                    await loadTab();
                                  } catch (err) {
                                    setError(err?.response?.data?.error?.message || 'Failed to approve transfer.');
                                  }
                                }}
                                className="rounded bg-blue-50 border border-blue-200 px-2 py-1 text-xs text-blue-700 font-medium"
                              >
                                Approve
                              </button>
                            )}
                            {r.transfer_status === 'approved' && (
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    setError('');
                                    await opsService.updateReferralStatus(r.id, 'in_transit', { handover_notes: followupDrafts[r.id] || undefined });
                                    setFeedback('Transfer dispatched (in transit).');
                                    await loadTab();
                                  } catch (err) {
                                    setError(err?.response?.data?.error?.message || 'Failed to dispatch transfer.');
                                  }
                                }}
                                className="rounded bg-amber-50 border border-amber-200 px-2 py-1 text-xs text-amber-800 font-medium"
                              >
                                Dispatch / In Transit
                              </button>
                            )}
                            {r.transfer_status === 'in_transit' && (
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    setError('');
                                    await opsService.updateReferralStatus(r.id, 'received', {
                                      handover_notes: followupDrafts[r.id] || undefined,
                                      receiving_confirmed: true,
                                    });
                                    setFeedback('Transfer received and handover confirmed.');
                                    await loadTab();
                                  } catch (err) {
                                    setError(err?.response?.data?.error?.message || 'Failed to complete transfer.');
                                  }
                                }}
                                className="rounded bg-emerald-50 border border-emerald-200 px-2 py-1 text-xs text-emerald-700 font-medium"
                              >
                                Confirm Received
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  setError('');
                                  await opsService.updateReferralStatus(r.id, 'cancelled', {
                                    cancellation_reason: followupDrafts[r.id] || 'Cancelled by clinician',
                                  });
                                  setFeedback('Transfer cancelled.');
                                  await loadTab();
                                } catch (err) {
                                  setError(err?.response?.data?.error?.message || 'Failed to cancel transfer.');
                                }
                              }}
                              className="rounded bg-red-50 border border-red-200 px-2 py-1 text-xs text-red-700 font-medium"
                            >
                              Cancel
                            </button>
                          </div>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
                {referrals.length === 0 && <tr><td colSpan={6} className="px-4 py-4 text-center text-slate-500">No referrals recorded.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'consents' && (
        <div className="space-y-4">
          {canManageConsents && (
            <form onSubmit={submitConsent} className="rounded-xl border border-slate-200 bg-white p-4 grid grid-cols-1 md:grid-cols-3 gap-3">
              <input type="number" required placeholder="Patient ID" value={conForm.patient_id} onChange={(e) => setConForm({ ...conForm, patient_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="text" required placeholder="Procedure Name" value={conForm.procedure_name} onChange={(e) => setConForm({ ...conForm, procedure_name: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <select value={conForm.consent_status} onChange={(e) => setConForm({ ...conForm, consent_status: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                <option value="consented">Consented</option>
                <option value="refused">Refused</option>
                <option value="withdrawn">Withdrawn</option>
              </select>
              <input type="text" required placeholder="Patient or Guardian Name" value={conForm.patient_or_guardian_name} onChange={(e) => setConForm({ ...conForm, patient_or_guardian_name: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="text" placeholder="Refusal Reason (required if refused)" value={conForm.refusal_reason} onChange={(e) => setConForm({ ...conForm, refusal_reason: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white">Save Consent</button>
            </form>
          )}
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                <tr><th className="px-4 py-2">Ref</th><th className="px-4 py-2">Patient</th><th className="px-4 py-2">Procedure</th><th className="px-4 py-2">Status</th><th className="px-4 py-2">Signed By</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {consents.map((c) => (
                  <tr key={c.id}>
                    <td className="px-4 py-2 font-mono text-xs">{c.consent_no}</td>
                    <td className="px-4 py-2">{c.patient_name}</td>
                    <td className="px-4 py-2">{c.procedure_name}</td>
                    <td className="px-4 py-2">{c.consent_status}</td>
                    <td className="px-4 py-2">{c.patient_or_guardian_name} ({c.signature_method})</td>
                  </tr>
                ))}
                {consents.length === 0 && <tr><td colSpan={5} className="px-4 py-4 text-center text-slate-500">No consent records found.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'incidents' && (
        <div className="space-y-4">
          {canReportIncidents && (
            <form onSubmit={submitIncident} className="rounded-xl border border-slate-200 bg-white p-4 grid grid-cols-1 md:grid-cols-3 gap-3">
              <input type="text" required placeholder="Incident Type (e.g. Medication Error)" value={incForm.incident_type} onChange={(e) => setIncForm({ ...incForm, incident_type: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <select value={incForm.severity} onChange={(e) => setIncForm({ ...incForm, severity: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                <option value="low">Low</option>
                <option value="moderate">Moderate</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
              <input type="number" placeholder="Patient ID (optional)" value={incForm.patient_id} onChange={(e) => setIncForm({ ...incForm, patient_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="text" required placeholder="Description" value={incForm.description} onChange={(e) => setIncForm({ ...incForm, description: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm md:col-span-2" />
              <button type="submit" className="rounded-lg bg-amber-600 px-4 py-2 text-sm font-medium text-white">Report Incident</button>
            </form>
          )}
          {canInvestigate && (
            <form onSubmit={submitInvestigation} className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 grid grid-cols-1 md:grid-cols-3 gap-3">
              <input type="number" required placeholder="Incident ID to Investigate" value={invForm.id} onChange={(e) => setInvForm({ ...invForm, id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white" />
              <select value={invForm.investigation_status} onChange={(e) => setInvForm({ ...invForm, investigation_status: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white">
                <option value="under_investigation">Under Investigation</option>
                <option value="resolved">Resolved</option>
                <option value="closed">Closed</option>
              </select>
              <input type="text" required placeholder="Investigation Findings" value={invForm.investigation_findings} onChange={(e) => setInvForm({ ...invForm, investigation_findings: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white" />
              <input type="text" placeholder="Corrective Action" value={invForm.corrective_action} onChange={(e) => setInvForm({ ...invForm, corrective_action: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white md:col-span-2" />
              <button type="submit" className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white">Record Investigation</button>
            </form>
          )}
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-2">ID / No</th>
                  <th className="px-4 py-2">Type</th>
                  <th className="px-4 py-2">Severity</th>
                  <th className="px-4 py-2">Status</th>
                  <th className="px-4 py-2">Investigation Findings</th>
                  <th className="px-4 py-2">Reporter</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {incidents.map((i) => (
                  <tr key={i.id}>
                    <td className="px-4 py-2 font-mono text-xs">#{i.id} · {i.incident_no}</td>
                    <td className="px-4 py-2">{i.incident_type}</td>
                    <td className="px-4 py-2">{i.severity}</td>
                    <td className="px-4 py-2">
                      {i.investigation_status}
                      {i.investigation_status === 'closed' && (
                        <span className="ml-1.5 inline-flex rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                          Immutable
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2 text-xs">
                      {i.investigation_restricted ? (
                        <span className="text-slate-400 italic">Restricted to authorized investigators</span>
                      ) : i.investigation_findings ? (
                        <div>
                          <div>{i.investigation_findings}</div>
                          {i.corrective_action && <div className="text-indigo-700">Action: {i.corrective_action}</div>}
                        </div>
                      ) : (
                        <span className="text-slate-400">Pending investigation</span>
                      )}
                    </td>
                    <td className="px-4 py-2">{i.reported_by_name}</td>
                  </tr>
                ))}
                {incidents.length === 0 && <tr><td colSpan={6} className="px-4 py-4 text-center text-slate-500">No incidents recorded.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'certificates' && (
        <div className="space-y-4">
          {canIssueCert && (
            <form onSubmit={submitCertificate} className="rounded-xl border border-slate-200 bg-white p-4 grid grid-cols-1 md:grid-cols-3 gap-3">
              <input type="number" required placeholder="Patient ID" value={certForm.patient_id} onChange={(e) => setCertForm({ ...certForm, patient_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <select value={certForm.cert_type} onChange={(e) => setCertForm({ ...certForm, cert_type: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                <option value="MEDICAL_LEAVE">Medical Leave</option>
                <option value="SICK_CHILD">Sick Child</option>
                <option value="DIETARY">Dietary</option>
                <option value="MEDICAL_FITNESS">Medical Fitness</option>
              </select>
              <input type="number" placeholder="Visit ID (optional)" value={certForm.visit_id} onChange={(e) => setCertForm({ ...certForm, visit_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="text" required placeholder="Certificate Details / Findings" value={certForm.content} onChange={(e) => setCertForm({ ...certForm, content: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm md:col-span-2" />
              <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white">Issue Certificate</button>
            </form>
          )}
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                <tr><th className="px-4 py-2">Doc Ref</th><th className="px-4 py-2">Patient</th><th className="px-4 py-2">Type</th><th className="px-4 py-2">Doctor</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {certificates.map((c) => (
                  <tr key={c.id}>
                    <td className="px-4 py-2 font-mono text-xs">{c.doc_ref}</td>
                    <td className="px-4 py-2">{c.patient_name}</td>
                    <td className="px-4 py-2">{c.cert_type}</td>
                    <td className="px-4 py-2">{c.doctor_name}</td>
                  </tr>
                ))}
                {certificates.length === 0 && <tr><td colSpan={4} className="px-4 py-4 text-center text-slate-500">No medical certificates issued.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
