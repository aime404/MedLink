import React, { useEffect, useState } from 'react';
import { Calendar, FileText, HeartPulse, Pill, Receipt, UserRound } from 'lucide-react';
import * as portalSvc from '../services/patientPortalService';
import * as rpmSvc from '../services/rpmService';
import { useAuth } from '../contexts/AuthContext';
import PortalWelcomeHeader from '../components/common/PortalWelcomeHeader';
import StatCard from '../components/common/StatCard';
import LiveKitTelehealthRoom from '../components/telehealth/LiveKitTelehealthRoom';
import RpmTrendChart from '../components/rpm/RpmTrendChart';
import {
  PatientBillingSelfServiceSection,
  PatientCustomerFeedbackSection,
} from '../components/portal/PatientBillingAndFeedbackPanel';

export default function PatientPortalPage() {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [selectedPatientId, setSelectedPatientId] = useState('');
  const [ipsData, setIpsData] = useState(null);
  const [tab, setTab] = useState('appointments');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [virtualRooms, setVirtualRooms] = useState([]);
  const [rpmEnrollments, setRpmEnrollments] = useState([]);
  const [rpmDetails, setRpmDetails] = useState(null);
  const [rpmAlerts, setRpmAlerts] = useState([]);
  const [rpmReminders, setRpmReminders] = useState([]);
  const [rpmManualForm, setRpmManualForm] = useState({ enrollment_id: '', parameter_type: 'heart_rate', numeric_value: '', unit: 'bpm' });
  const [joinNotice, setJoinNotice] = useState('');
  const [activeLiveKitRoom, setActiveLiveKitRoom] = useState(null);
  const [options, setOptions] = useState({ facilities: [], departments: [], doctors: [], services: [] });
  const [slotsInfo, setSlotsInfo] = useState({ available: false, reason: null, slots: [] });
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [form, setForm] = useState({
    facility_id: '',
    department_id: '',
    doctor_id: '',
    service_id: '',
    consultation_mode: 'in_person',
    appointment_date: '',
    appointment_time: '',
    reason: '',
  });
  const [reschedDraft, setReschedDraft] = useState({ id: null, appointment_date: '', appointment_time: '', reason: '' });

  async function loadDashboard(pid = selectedPatientId) {
    setLoading(true);
    setError('');
    try {
      const res = await portalSvc.getPortalDashboard(pid ? { patient_id: pid } : {});
      setData(res);
      const vRooms = await portalSvc.listPortalVirtualConsultations(pid ? { patient_id: pid } : {}).catch(() => []);
      setVirtualRooms(vRooms || []);
      const rEnrs = await rpmSvc.listPortalRpmEnrollments(pid ? { patient_id: pid } : {}).catch(() => []);
      setRpmEnrollments(rEnrs || []);
      const [pAlts, pRems] = await Promise.all([
        rpmSvc.listPortalRpmAlerts().catch(() => []),
        rpmSvc.listPortalRpmReminders().catch(() => []),
      ]);
      setRpmAlerts(pAlts || []);
      setRpmReminders(pRems || []);
      if (rEnrs && rEnrs.length > 0) {
        const det = await rpmSvc.getPortalRpmEnrollmentDetails(rEnrs[0].id).catch(() => null);
        setRpmDetails(det);
        setRpmManualForm((f) => ({ ...f, enrollment_id: String(rEnrs[0].id) }));
      } else {
        setRpmDetails(null);
      }
      try {
        const ipsRes = await portalSvc.getPortalIps(pid ? { patient_id: pid } : {});
        setIpsData(ipsRes);
      } catch {
        setIpsData(null);
      }
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Unable to load patient portal.');
      setData(null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadDashboard(selectedPatientId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPatientId]);

  useEffect(() => {
    if (!data) return;
    portalSvc
      .getBookingOptions({
        patient_id: selectedPatientId || data?.profile?.id,
        facility_id: form.facility_id || undefined,
        department_id: form.department_id || undefined,
      })
      .then((opts) => {
        setOptions(opts || { facilities: [], departments: [], doctors: [], services: [] });
        if (!form.facility_id && opts?.facilities?.length > 0) {
          setForm((f) => ({ ...f, facility_id: String(opts.facilities[0].id) }));
        }
      })
      .catch(() => {});
  }, [data, selectedPatientId, form.facility_id, form.department_id]);

  useEffect(() => {
    if (!form.facility_id || !form.doctor_id || !form.appointment_date) {
      setSlotsInfo({ available: false, reason: null, slots: [] });
      return;
    }
    setSlotsLoading(true);
    portalSvc
      .getAvailableSlots({
        patient_id: selectedPatientId || data?.profile?.id,
        facility_id: form.facility_id,
        department_id: form.department_id || undefined,
        doctor_id: form.doctor_id,
        appointment_date: form.appointment_date,
      })
      .then((res) => setSlotsInfo(res || { available: false, reason: null, slots: [] }))
      .catch(() => setSlotsInfo({ available: false, reason: 'LOAD_ERROR', slots: [] }))
      .finally(() => setSlotsLoading(false));
  }, [data, selectedPatientId, form.facility_id, form.department_id, form.doctor_id, form.appointment_date]);

  async function handleBook(e) {
    e.preventDefault();
    setError('');
    setFeedback('');
    try {
      const created = await portalSvc.bookPortalAppointment({
        patient_id: selectedPatientId || data?.profile?.id,
        facility_id: Number(form.facility_id),
        department_id: form.department_id ? Number(form.department_id) : undefined,
        doctor_id: form.doctor_id ? Number(form.doctor_id) : undefined,
        service_id: form.service_id ? Number(form.service_id) : undefined,
        consultation_mode: form.consultation_mode || 'in_person',
        appointment_date: form.appointment_date,
        appointment_time: form.appointment_time,
        reason: form.reason,
      });
      setFeedback(`Appointment requested (${created?.appointment_no || 'confirmed'}).`);
      setForm((f) => ({ ...f, appointment_date: '', appointment_time: '', reason: '' }));
      await loadDashboard();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Booking failed.');
    }
  }

  async function handleReschedule(e) {
    e.preventDefault();
    if (!reschedDraft.id) return;
    setError('');
    setFeedback('');
    try {
      await portalSvc.reschedulePortalAppointment(reschedDraft.id, {
        appointment_date: reschedDraft.appointment_date,
        appointment_time: reschedDraft.appointment_time,
        reason: reschedDraft.reason,
      });
      setFeedback('Appointment reschedule requested.');
      setReschedDraft({ id: null, appointment_date: '', appointment_time: '', reason: '' });
      await loadDashboard();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Reschedule failed.');
    }
  }

  async function handleCancel(apptId) {
    setError('');
    try {
      await portalSvc.cancelPortalAppointment(apptId, 'Cancelled by patient via portal');
      await loadDashboard();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Cancellation failed.');
    }
  }

  async function handleDownload(doc) {
    try {
      const blob = await portalSvc.downloadPortalDocument(doc.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = doc.original_filename || `document-${doc.id}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Download failed.');
    }
  }

  return (
    <div className="space-y-6">
      <PortalWelcomeHeader
        eyebrow="Patient Portal · Personal Health Record"
        title={data?.profile?.full_name ? `${data.profile.full_name} — Patient Portal` : 'Patient Portal'}
        subtitle="Manage your appointments, view released lab & imaging results, track prescriptions, and access clinical documents."
        user={user}
        actions={
          data?.dependents?.length > 0 ? (
            <select
              aria-label="Switch patient record"
              value={selectedPatientId}
              onChange={(e) => setSelectedPatientId(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 focus:border-[#1677F2] focus:outline-none focus:ring-2 focus:ring-[#1677F2]"
            >
              <option value="">My Record ({data.profile?.full_name})</option>
              {data.dependents.map((d) => (
                <option key={d.patient_id} value={d.patient_id}>{d.full_name} ({d.relationship})</option>
              ))}
            </select>
          ) : null
        }
      />

      {error && <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700">{error}</div>}
      {feedback && <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-700">{feedback}</div>}
      {loading && <div className="p-8 text-center text-sm text-slate-500">Loading patient portal...</div>}

      {!loading && data && (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              label="Patient Record"
              value={data.profile?.full_name || '—'}
              subtitle={data.profile?.patient_no || 'Verified account'}
              icon={UserRound}
              tone="blue"
            />
            <StatCard
              label="Appointments"
              value={data.appointments?.length || 0}
              subtitle="Upcoming & recent visits"
              icon={Calendar}
              tone="indigo"
            />
            <StatCard
              label="Released Results"
              value={data.released_results?.length || 0}
              subtitle="Lab & imaging reports"
              icon={HeartPulse}
              tone="emerald"
            />
            <StatCard
              label="Prescriptions & Billing"
              value={`${data.prescriptions?.length || 0} Rx · ${data.invoices?.length || 0} Inv`}
              subtitle="Medications & invoices"
              icon={Receipt}
              tone="amber"
            />
          </div>

          <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
            {[
              { id: 'appointments', label: 'Appointments' },
              { id: 'virtual', label: `Virtual Consultations (${virtualRooms.length})` },
              { id: 'rpm', label: `Remote Monitoring (${rpmEnrollments.length})` },
              { id: 'results', label: 'Released Results' },
              { id: 'prescriptions', label: 'Prescriptions' },
              { id: 'invoices', label: 'Invoices' },
              { id: 'documents', label: 'Documents' },
              { id: 'ips', label: 'Patient Summary (IPS)' },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                  tab === t.id
                    ? 'bg-[#1677F2] text-white shadow-xs'
                    : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {tab === 'appointments' && (
            <div className="space-y-4">
              <form onSubmit={handleBook} className="space-y-3 rounded-lg border bg-white p-4">
                <div className="text-xs font-semibold text-slate-700">Book Online Appointment</div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <select
                    required
                    aria-label="Facility"
                    value={form.facility_id}
                    onChange={(e) => setForm((f) => ({ ...f, facility_id: e.target.value, department_id: '', doctor_id: '', service_id: '', appointment_time: '' }))}
                    className="rounded border px-2 py-1.5 text-xs bg-white"
                  >
                    <option value="">Select Facility...</option>
                    {(options.facilities || []).map((fac) => (
                      <option key={fac.id} value={fac.id}>{fac.name}</option>
                    ))}
                  </select>
                  <select
                    aria-label="Department"
                    value={form.department_id}
                    onChange={(e) => setForm((f) => ({ ...f, department_id: e.target.value, doctor_id: '', appointment_time: '' }))}
                    className="rounded border px-2 py-1.5 text-xs bg-white"
                  >
                    <option value="">Select Department / Specialty...</option>
                    {(options.departments || []).map((d) => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                  </select>
                  <select
                    required
                    aria-label="Doctor"
                    value={form.doctor_id}
                    onChange={(e) => setForm((f) => ({ ...f, doctor_id: e.target.value, appointment_time: '' }))}
                    className="rounded border px-2 py-1.5 text-xs bg-white"
                  >
                    <option value="">Select Doctor...</option>
                    {(options.doctors || []).map((doc) => (
                      <option key={doc.id} value={doc.id}>{doc.full_name}</option>
                    ))}
                  </select>
                  <select
                    aria-label="Consultation Mode"
                    value={form.consultation_mode}
                    onChange={(e) => setForm((f) => ({ ...f, consultation_mode: e.target.value }))}
                    className="rounded border px-2 py-1.5 text-xs bg-white"
                  >
                    <option value="in_person">In-Person Visit</option>
                    <option value="virtual">Virtual Consultation</option>
                  </select>
                  <select
                    aria-label="Service"
                    value={form.service_id}
                    onChange={(e) => setForm((f) => ({ ...f, service_id: e.target.value }))}
                    className="rounded border px-2 py-1.5 text-xs bg-white"
                  >
                    <option value="">Select Consultation Service (optional)...</option>
                    {(options.services || []).map((srv) => (
                      <option key={srv.id} value={srv.id}>{srv.name}</option>
                    ))}
                  </select>
                  <input
                    type="date"
                    aria-label="Appointment Date"
                    value={form.appointment_date}
                    onChange={(e) => setForm((f) => ({ ...f, appointment_date: e.target.value, appointment_time: '' }))}
                    className="rounded border px-2 py-1.5 text-xs"
                    required
                  />
                  <input
                    type="text"
                    value={form.reason}
                    onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))}
                    placeholder="Reason for visit"
                    className="rounded border px-2 py-1.5 text-xs"
                  />
                </div>
                {form.doctor_id && form.appointment_date && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-medium text-slate-600">Available Time Slots</div>
                    {slotsLoading ? (
                      <div className="text-xs text-slate-500">Checking doctor availability...</div>
                    ) : (slotsInfo.slots || []).length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {slotsInfo.slots.map((s) => (
                          <button
                            key={s.time}
                            type="button"
                            onClick={() => setForm((f) => ({ ...f, appointment_time: s.time }))}
                            className={`rounded border px-2.5 py-1 text-xs ${form.appointment_time === s.time ? 'bg-slate-900 text-white border-slate-900' : 'bg-slate-50 text-slate-700 hover:bg-slate-100'}`}
                          >
                            {s.label}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <div className="text-xs text-amber-700">
                        No available slots ({slotsInfo.reason || 'Unavailable'}).
                      </div>
                    )}
                  </div>
                )}
                <button
                  type="submit"
                  disabled={!form.appointment_time}
                  className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                >
                  Request Appointment
                </button>
              </form>

              {reschedDraft.id && (
                <form onSubmit={handleReschedule} className="grid grid-cols-1 gap-2 rounded-lg border border-amber-200 bg-amber-50/60 p-3 sm:grid-cols-4">
                  <input type="date" required value={reschedDraft.appointment_date} onChange={(e) => setReschedDraft((d) => ({ ...d, appointment_date: e.target.value }))} className="rounded border px-2 py-1 text-xs bg-white" />
                  <input type="time" required value={reschedDraft.appointment_time.slice(0, 5)} onChange={(e) => setReschedDraft((d) => ({ ...d, appointment_time: `${e.target.value}:00` }))} className="rounded border px-2 py-1 text-xs bg-white" />
                  <input type="text" required placeholder="Reason for postponement..." value={reschedDraft.reason} onChange={(e) => setReschedDraft((d) => ({ ...d, reason: e.target.value }))} className="rounded border px-2 py-1 text-xs bg-white" />
                  <div className="flex gap-1">
                    <button type="submit" className="rounded bg-amber-600 px-3 py-1 text-xs font-medium text-white">Submit Reschedule</button>
                    <button type="button" onClick={() => setReschedDraft({ id: null, appointment_date: '', appointment_time: '', reason: '' })} className="rounded border px-2 py-1 text-xs bg-white">Close</button>
                  </div>
                </form>
              )}

              <div className="rounded-lg border bg-white p-4 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b text-slate-500">
                      <th className="py-1.5">Ref</th>
                      <th className="py-1.5">Facility / Dept</th>
                      <th className="py-1.5">Doctor</th>
                      <th className="py-1.5">Date &amp; Time</th>
                      <th className="py-1.5">Status</th>
                      <th className="py-1.5">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(data.appointments || []).map((a) => (
                      <tr key={a.id} className="border-b last:border-0">
                        <td className="py-1.5 font-mono">{a.appointment_no}</td>
                        <td className="py-1.5">{a.facility_name || '-'} {a.department_name ? `/ ${a.department_name}` : ''}</td>
                        <td className="py-1.5">{a.doctor_name || '-'}</td>
                        <td className="py-1.5">
                          {String(a.appointment_date).slice(0, 10)} {String(a.appointment_time || '').slice(0, 5)}
                          {a.previous_appointment_date && (
                            <div className="text-[10px] text-slate-400">
                              Prev: {String(a.previous_appointment_date).slice(0, 10)} {String(a.previous_appointment_time || '').slice(0, 5)}
                            </div>
                          )}
                        </td>
                        <td className="py-1.5 font-medium">{a.status}</td>
                        <td className="py-1.5 space-x-2">
                          {['requested', 'pending_confirmation', 'scheduled', 'confirmed', 'rescheduled'].includes(a.status) && (
                            <>
                              <button
                                type="button"
                                onClick={() => setReschedDraft({ id: a.id, appointment_date: String(a.appointment_date).slice(0, 10), appointment_time: String(a.appointment_time || '09:00:00'), reason: '' })}
                                className="text-amber-700 hover:underline"
                              >
                                Postpone
                              </button>
                              <button type="button" onClick={() => handleCancel(a.id)} className="text-rose-600 hover:underline">
                                Cancel
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {tab === 'virtual' && (
            <div className="space-y-3 rounded-lg border bg-white p-4">
              <div className="text-xs font-semibold text-slate-700">Upcoming Virtual Consultations</div>
              {joinNotice && <div className="rounded border border-blue-200 bg-blue-50 p-2 text-xs text-blue-800">{joinNotice}</div>}
              {activeLiveKitRoom && (
                <LiveKitTelehealthRoom
                  room={activeLiveKitRoom}
                  role="patient"
                  onRequestToken={portalSvc.requestPortalLiveKitToken}
                  onListMessages={portalSvc.listPortalRoomMessages}
                  onSendMessage={portalSvc.sendPortalRoomMessage}
                  onListDocuments={portalSvc.listPortalRoomDocuments}
                  onUploadDocument={portalSvc.uploadPortalRoomDocument}
                  onDownloadDocument={portalSvc.downloadPortalRoomDocument}
                  onLeave={() => setActiveLiveKitRoom(null)}
                />
              )}
              {virtualRooms.length === 0 ? (
                <p className="text-xs text-slate-400">No virtual consultations scheduled.</p>
              ) : (
                <div className="space-y-2">
                  {virtualRooms.map((vr) => (
                    <div key={vr.id} className="rounded border border-slate-200 p-3 text-xs space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-mono font-semibold">{vr.appointment_no}</span> · {vr.doctor_name} ({vr.department_name})
                          <div className="text-slate-500">{vr.appointment_date} {String(vr.appointment_time || '').slice(0, 5)} · {vr.service_name}</div>
                        </div>
                        <span className="rounded bg-slate-100 px-2 py-0.5 font-semibold uppercase text-[10px] text-slate-700">
                          {vr.patient_ui_state}
                        </span>
                      </div>
                      {vr.preparation_instructions && (
                        <div className="text-slate-600">Preparation: {vr.preparation_instructions}</div>
                      )}
                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        <span>Consent: <strong>{vr.consent_status}</strong></span>
                        <span>Payment: <strong>{vr.payment_cleared ? 'Cleared' : vr.payment_status}</strong></span>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {vr.consent_status !== 'consented' && !['completed', 'cancelled', 'expired', 'no_show'].includes(vr.status) && (
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                setError('');
                                await portalSvc.recordPortalVirtualConsent(vr.id, { relationship: selectedPatientId ? 'guardian' : 'self' });
                                setFeedback('Telehealth consent recorded.');
                                await loadDashboard();
                              } catch (err) {
                                setError(err?.response?.data?.error?.message || 'Failed to record consent.');
                              }
                            }}
                            className="rounded bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white"
                          >
                            Give Telehealth Consent
                          </button>
                        )}
                        {vr.consent_status === 'consented' && ['scheduled', 'waiting'].includes(vr.status) && (
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                setError('');
                                await portalSvc.withdrawPortalVirtualConsent(vr.id, 'Withdrawn by patient via portal');
                                setFeedback('Telehealth consent withdrawn.');
                                await loadDashboard();
                              } catch (err) {
                                setError(err?.response?.data?.error?.message || 'Failed to withdraw consent.');
                              }
                            }}
                            className="rounded border border-rose-300 px-2.5 py-1 text-xs text-rose-700"
                          >
                            Withdraw Consent
                          </button>
                        )}
                        {vr.patient_ui_state === 'ready_to_wait' && (
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                setError('');
                                await portalSvc.enterPortalVirtualWaitingRoom(vr.id);
                                setFeedback('Entered virtual waiting room.');
                                await loadDashboard();
                              } catch (err) {
                                setError(err?.response?.data?.error?.message || 'Cannot enter waiting room.');
                              }
                            }}
                            className="rounded bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white"
                          >
                            Enter Waiting Room
                          </button>
                        )}
                        {['admitted', 'in_progress'].includes(vr.status) && (
                          <button
                            type="button"
                            onClick={() => {
                              setError('');
                              setJoinNotice('');
                              setActiveLiveKitRoom(vr);
                            }}
                            className="rounded bg-blue-600 px-2.5 py-1 text-xs font-medium text-white"
                          >
                            Join Consultation
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'rpm' && (
            <div className="space-y-3 rounded-lg border bg-white p-4 text-xs">
              <div className="rounded border border-amber-200 bg-amber-50 p-2.5 text-amber-900">
                <strong>Important:</strong> Remote monitoring supports clinical care but does not replace direct clinical assessment or emergency services. Seek urgent medical help for serious symptoms even when no device alert is generated.
              </div>
              {rpmEnrollments.length === 0 ? (
                <p className="text-slate-400">No remote patient monitoring plans assigned.</p>
              ) : (
                <div className="space-y-3">
                  {rpmEnrollments.map((enr) => (
                    <div key={enr.id} className="rounded border border-slate-200 p-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-mono font-semibold">{enr.enrollment_no}</span> · {enr.condition_name} ({enr.clinician_name})
                        </div>
                        <span className="rounded bg-slate-100 px-2 py-0.5 font-semibold uppercase text-[10px]">{enr.status}</span>
                      </div>
                      <div className="flex flex-wrap gap-2 text-[11px]">
                        <span>Consent: <strong>{enr.consent_status || 'pending'}</strong></span>
                        <span>GPS Emergency Consent: <strong>{enr.gps_emergency_consented ? 'Yes' : 'No'}</strong></span>
                        {enr.active_plan_name && <span>Plan: <strong>{enr.active_plan_name}</strong></span>}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {enr.consent_status !== 'consented' && (
                          <button
                            type="button"
                            onClick={async () => {
                              await rpmSvc.recordPortalRpmConsent(enr.id, { consent_status: 'consented' });
                              setFeedback('RPM consent recorded.');
                              await loadDashboard();
                            }}
                            className="rounded bg-indigo-600 px-2.5 py-1 text-white"
                          >
                            Give RPM Consent
                          </button>
                        )}
                        {enr.consent_status === 'consented' && (
                          <button
                            type="button"
                            onClick={async () => {
                              await rpmSvc.recordPortalRpmConsent(enr.id, { consent_status: 'withdrawn', withdrawal_reason: 'Withdrawn by patient via portal' });
                              setFeedback('RPM consent withdrawn.');
                              await loadDashboard();
                            }}
                            className="rounded border border-rose-300 px-2.5 py-1 text-rose-700"
                          >
                            Withdraw RPM Consent
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={async () => {
                            const det = await rpmSvc.getPortalRpmEnrollmentDetails(enr.id);
                            setRpmDetails(det);
                            setRpmManualForm((f) => ({ ...f, enrollment_id: String(enr.id) }));
                          }}
                          className="rounded border border-slate-300 px-2.5 py-1 text-slate-700"
                        >
                          View Readings &amp; Devices
                        </button>
                      </div>
                    </div>
                  ))}
                  {rpmDetails && (
                    <div className="space-y-3 border-t pt-3">
                      {rpmDetails.enrollment.status === 'active' && rpmDetails.latest_consent?.consent_status === 'consented' && (
                        <form
                          onSubmit={async (e) => {
                            e.preventDefault();
                            try {
                              setError('');
                              await rpmSvc.recordPortalManualRpmReading(rpmDetails.enrollment.id, {
                                parameter_type: rpmManualForm.parameter_type,
                                numeric_value: Number(rpmManualForm.numeric_value),
                                unit: rpmManualForm.unit,
                                measured_at: new Date().toISOString(),
                                idempotency_key: `portal-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                              });
                              setRpmManualForm((f) => ({ ...f, numeric_value: '' }));
                              setFeedback('Manual reading submitted.');
                              const det = await rpmSvc.getPortalRpmEnrollmentDetails(rpmDetails.enrollment.id);
                              setRpmDetails(det);
                            } catch (err) {
                              setError(err?.response?.data?.error?.message || 'Failed to submit manual reading.');
                            }
                          }}
                          className="flex flex-wrap gap-2 items-center"
                        >
                          <select
                            value={rpmManualForm.parameter_type}
                            onChange={(e) => setRpmManualForm((f) => ({ ...f, parameter_type: e.target.value, unit: e.target.value === 'spo2' ? '%' : e.target.value === 'temperature' ? 'C' : 'bpm' }))}
                            className="rounded border px-2 py-1 bg-white"
                          >
                            <option value="heart_rate">Heart Rate (bpm)</option>
                            <option value="spo2">SpO2 (%)</option>
                            <option value="temperature">Temperature (C)</option>
                          </select>
                          <input
                            type="number"
                            step="0.1"
                            required
                            placeholder="Value"
                            value={rpmManualForm.numeric_value}
                            onChange={(e) => setRpmManualForm((f) => ({ ...f, numeric_value: e.target.value }))}
                            className="rounded border px-2 py-1 w-24"
                          />
                          <button type="submit" className="rounded bg-blue-600 px-2.5 py-1 text-white">Submit Manual Reading</button>
                        </form>
                      )}
                      <div className="space-y-1">
                        <div className="flex items-center justify-between">
                          <div className="font-semibold text-slate-700">Recent Readings ({rpmDetails.readings?.length || 0})</div>
                          <div className="flex gap-1.5">
                            <button
                              type="button"
                              onClick={async () => {
                                const blob = await rpmSvc.exportPortalRpmReport(rpmDetails.enrollment.id, 'csv');
                                const u = URL.createObjectURL(blob);
                                const a = document.createElement('a');
                                a.href = u;
                                a.download = `rpm-report-${rpmDetails.enrollment.enrollment_no}.csv`;
                                a.click();
                                URL.revokeObjectURL(u);
                              }}
                              className="rounded border border-slate-300 px-2 py-0.5 text-[11px]"
                            >
                              Download CSV Report
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                const blob = await rpmSvc.exportPortalRpmReport(rpmDetails.enrollment.id, 'pdf');
                                const u = URL.createObjectURL(blob);
                                const a = document.createElement('a');
                                a.href = u;
                                a.download = `rpm-report-${rpmDetails.enrollment.enrollment_no}.pdf`;
                                a.click();
                                URL.revokeObjectURL(u);
                              }}
                              className="rounded border border-slate-300 px-2 py-0.5 text-[11px]"
                            >
                              Download PDF Report
                            </button>
                          </div>
                        </div>
                        {(rpmDetails.readings || []).slice(0, 10).map((r) => (
                          <div key={r.id} className="flex flex-wrap justify-between border-b py-1 text-[11px]">
                            <span><strong>{r.parameter_type}</strong>: {r.secondary_value != null ? `${r.numeric_value}/${r.secondary_value}` : r.numeric_value} {r.unit} ({r.source_type}, {r.quality_status}{r.is_delayed ? ', delayed' : ''})</span>
                            <span className="text-slate-500">{String(r.measured_at || '').slice(0, 19).replace('T', ' ')}</span>
                          </div>
                        ))}
                      </div>
                      <RpmTrendChart enrollmentId={rpmDetails.enrollment.id} fetchTrends={rpmSvc.getPortalRpmTrends} />
                      <div className="space-y-1 border-t pt-2">
                        <div className="font-semibold text-slate-700">Monitoring Notices ({rpmAlerts.length})</div>
                        {rpmAlerts.map((a) => (
                          <div key={a.id} className="flex justify-between border-b py-1 text-[11px]">
                            <span>{a.title} ({a.severity})</span>
                            <span className="uppercase">{a.status}</span>
                          </div>
                        ))}
                      </div>
                      <div className="space-y-1 border-t pt-2">
                        <div className="font-semibold text-slate-700">Medication &amp; Appointment Reminders ({rpmReminders.length})</div>
                        {rpmReminders.map((rem) => (
                          <div key={rem.id} className="flex flex-wrap items-center justify-between gap-2 border-b py-1 text-[11px]">
                            <span><strong>{rem.reminder_type}</strong>: {rem.title} ({rem.status})</span>
                            {['scheduled', 'sent', 'delivered', 'overdue'].includes(rem.status) && (
                              <div className="flex gap-1.5">
                                <button type="button" onClick={async () => { await rpmSvc.acknowledgePortalRpmReminder(rem.id, { action: 'acknowledged' }); await loadDashboard(); }} className="rounded bg-slate-800 px-2 py-0.5 text-white">Acknowledge</button>
                                {rem.reminder_type === 'medication' && (
                                  <button type="button" onClick={async () => { await rpmSvc.acknowledgePortalRpmReminder(rem.id, { action: 'patient_reported_taken' }); await loadDashboard(); }} className="rounded bg-emerald-600 px-2 py-0.5 text-white">Report Taken (Self-Reported)</button>
                                )}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {tab === 'results' && (
            <div className="rounded-lg border bg-white p-4">
              {(data.released_results || []).map((r) => (
                <div key={r.id} className="border-b py-2 text-xs last:border-0">
                  <div className="font-semibold">{r.test_name} ({r.modality}) — {r.abnormal_flag}</div>
                  <div className="text-slate-600">{r.result_text || r.impression}</div>
                </div>
              ))}
              {(data.released_results || []).length === 0 && <p className="text-xs text-slate-400">No released diagnostic results available.</p>}
            </div>
          )}

          {tab === 'prescriptions' && (
            <div className="rounded-lg border bg-white p-4">
              {(data.prescriptions || []).map((p) => (
                <div key={p.id} className="border-b py-2 text-xs last:border-0">
                  <div className="font-semibold">{p.drug_name} — {p.dose} ({p.frequency}, {p.duration_days}d)</div>
                  <div className="text-slate-500">Status: {p.status}</div>
                </div>
              ))}
              {(data.prescriptions || []).length === 0 && <p className="text-xs text-slate-400">No prescriptions found.</p>}
            </div>
          )}

          {tab === 'invoices' && (
            <div className="rounded-lg border bg-white p-4">
              {(data.invoices || []).map((inv) => (
                <div key={inv.id} className="border-b py-2 text-xs last:border-0">
                  <span className="font-mono font-semibold">{inv.invoice_no}</span> — Total: {inv.total_amount} | Patient Share: {inv.patient_amount} | Paid: {inv.paid_amount} | Status: {inv.status}
                </div>
              ))}
              {(data.invoices || []).length === 0 && <p className="text-xs text-slate-400">No invoices found.</p>}
            </div>
          )}

          {tab === 'documents' && (
            <div className="rounded-lg border bg-white p-4">
              {(data.documents || []).map((doc) => (
                <div key={doc.id} className="flex items-center justify-between border-b py-2 text-xs last:border-0">
                  <span>{doc.title || doc.original_filename} ({doc.doc_type})</span>
                  <button type="button" onClick={() => handleDownload(doc)} className="rounded border px-2 py-0.5 text-[11px]">Download</button>
                </div>
              ))}
              {(data.documents || []).length === 0 && <p className="text-xs text-slate-400">No permitted documents available.</p>}
            </div>
          )}

          {tab === 'ips' && (
            <div className="rounded-lg border bg-white p-4 space-y-3 text-xs">
              {!ipsData?.available ? (
                <p className="text-slate-500">{ipsData?.message || 'No clinically approved International Patient Summary is available yet.'}</p>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
                    <div>
                      <span className="font-semibold text-slate-900">Approved IPS v{ipsData.ips.version_no}</span>
                      <span className="ml-2 text-slate-500">Approved by {ipsData.ips.approved_by_name || 'Clinician'}</span>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        const blob = await portalSvc.downloadPortalIpsPdf(selectedPatientId ? { patient_id: selectedPatientId } : {});
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = `IPS-v${ipsData.ips.version_no}.pdf`;
                        a.click();
                        URL.revokeObjectURL(url);
                      }}
                      className="rounded border px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Download IPS PDF
                    </button>
                  </div>
                  {ipsData.ips.needs_re_review && (
                    <div className="rounded border border-amber-200 bg-amber-50 p-2 text-amber-800">
                      Newer clinical updates exist; this approved summary is awaiting clinical re-review.
                    </div>
                  )}
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="rounded border p-2">
                      <div className="font-semibold">Allergies</div>
                      <div className="text-slate-600">{ipsData.ips.summary?.sections?.allergies?.summary_text}</div>
                    </div>
                    <div className="rounded border p-2">
                      <div className="font-semibold">Immunizations</div>
                      <div className="text-slate-600">{ipsData.ips.summary?.sections?.immunizations?.note}</div>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </>
      )}

      <div className="space-y-4">
        <PatientBillingSelfServiceSection activePatientId={selectedPatientId || null} />
        <PatientCustomerFeedbackSection activePatientId={selectedPatientId || null} />
      </div>
    </div>
  );
}
