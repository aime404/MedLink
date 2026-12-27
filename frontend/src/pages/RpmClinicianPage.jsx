import { useCallback, useEffect, useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, Cpu, HeartPulse, ShieldCheck } from 'lucide-react';
import {
  listRpmEnrollments,
  createRpmEnrollment,
  getRpmEnrollmentDetails,
  configureRpmPlan,
  updateRpmStatus,
  recordRpmStaffConsent,
  linkRpmDevice,
  recordManualRpmReading,
  listRpmProviders,
  listRpmAlerts,
  transitionRpmAlert,
  recordRpmIntervention,
  listRpmReminders,
  createRpmReminder,
  getRpmClinicianDashboard,
  getRpmPatientTrends,
  exportRpmPatientReport,
  getRpmManagementReport,
  exportRpmManagementReport,
} from '../services/rpmService';
import RpmTrendChart from '../components/rpm/RpmTrendChart';

const RPM_PARAMETERS = [
  'heart_rate',
  'blood_pressure',
  'spo2',
  'temperature',
  'blood_glucose',
  'respiratory_rate',
  'physical_activity',
  'sleep',
  'fall_inactivity',
  'stress_estimate',
];

const DEFAULT_UNITS = {
  heart_rate: 'bpm',
  blood_pressure: 'mmHg',
  spo2: '%',
  temperature: 'C',
  blood_glucose: 'mg/dL',
  respiratory_rate: 'breaths/min',
  physical_activity: 'steps',
  sleep: 'hours',
  fall_inactivity: 'event',
  stress_estimate: 'score',
};

export default function RpmClinicianPage() {
  const [enrollments, setEnrollments] = useState([]);
  const [providers, setProviders] = useState([]);
  const [alerts, setAlerts] = useState([]);
  const [reminders, setReminders] = useState([]);
  const [dashboard, setDashboard] = useState(null);
  const [mgmtReport, setMgmtReport] = useState(null);
  const [dashFilter, setDashFilter] = useState({ status: '', severity: '', parameter_type: '' });
  const [selectedId, setSelectedId] = useState(null);
  const [details, setDetails] = useState(null);
  const [interventionDraft, setInterventionDraft] = useState({ alert_id: null, intervention_type: 'clinical_assessment', clinical_assessment: '', action_taken: '' });
  const [reminderDraft, setReminderDraft] = useState({ reminder_type: 'medication', title: '', scheduled_for: '' });
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  const [enrollForm, setEnrollForm] = useState({ patient_id: '', condition_name: '', condition_code: '' });
  const [planForm, setPlanForm] = useState({
    plan_name: 'Hypertension & Vitals Plan',
    measurement_frequency: 'daily',
    duration_days: 30,
    expected_interval_minutes: 1440,
    monitored_parameters: ['heart_rate', 'blood_pressure', 'spo2'],
    hr_high: '110',
    sbp_high: '140',
    spo2_low: '92',
  });
  const [deviceForm, setDeviceForm] = useState({
    device_name: '',
    device_category: 'bp_monitor',
    provider_code: 'manual',
    clinically_validated: true,
    supports_gps: false,
  });
  const [manualForm, setManualForm] = useState({
    parameter_type: 'heart_rate',
    numeric_value: '',
    secondary_value: '',
    unit: 'bpm',
  });

  const loadAll = useCallback(async () => {
    try {
      setError('');
      const [enrs, provs, alts, dash, mgmt] = await Promise.all([
        listRpmEnrollments().catch(() => []),
        listRpmProviders().catch(() => []),
        listRpmAlerts().catch(() => []),
        getRpmClinicianDashboard(dashFilter).catch(() => null),
        getRpmManagementReport().catch(() => null),
      ]);
      setEnrollments(enrs || []);
      setProviders(provs || []);
      setAlerts(alts || []);
      setDashboard(dash);
      setMgmtReport(mgmt);
      if (selectedId) {
        const [d, rems] = await Promise.all([
          getRpmEnrollmentDetails(selectedId),
          listRpmReminders(selectedId).catch(() => []),
        ]);
        setDetails(d);
        setReminders(rems || []);
      }
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Unable to load RPM workspace.');
    }
  }, [selectedId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  async function selectEnrollment(id) {
    setSelectedId(id);
    setError('');
    try {
      const [d, rems] = await Promise.all([
        getRpmEnrollmentDetails(id),
        listRpmReminders(id).catch(() => []),
      ]);
      setDetails(d);
      setReminders(rems || []);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Unable to load enrollment details.');
    }
  }

  async function handleCreateEnrollment(e) {
    e.preventDefault();
    setError('');
    setFeedback('');
    try {
      const created = await createRpmEnrollment({
        patient_id: Number(enrollForm.patient_id),
        condition_name: enrollForm.condition_name,
        condition_code: enrollForm.condition_code || null,
      });
      setEnrollForm({ patient_id: '', condition_name: '', condition_code: '' });
      setFeedback(`Created RPM enrollment ${created.enrollment_no}.`);
      await selectEnrollment(created.id);
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to create RPM enrollment.');
    }
  }

  async function handleConfigurePlan(e) {
    e.preventDefault();
    if (!selectedId) return;
    setError('');
    setFeedback('');
    try {
      const thresholds = [];
      if (planForm.monitored_parameters.includes('heart_rate') && planForm.hr_high) {
        thresholds.push({ parameter_type: 'heart_rate', unit: 'bpm', low_warning: 50, high_warning: Number(planForm.hr_high) });
      }
      if (planForm.monitored_parameters.includes('blood_pressure') && planForm.sbp_high) {
        thresholds.push({ parameter_type: 'blood_pressure_systolic', unit: 'mmHg', low_warning: 90, high_warning: Number(planForm.sbp_high) });
      }
      if (planForm.monitored_parameters.includes('spo2') && planForm.spo2_low) {
        thresholds.push({ parameter_type: 'spo2', unit: '%', low_warning: Number(planForm.spo2_low), high_warning: 100 });
      }
      await configureRpmPlan(selectedId, {
        plan_name: planForm.plan_name,
        measurement_frequency: planForm.measurement_frequency,
        duration_days: Number(planForm.duration_days),
        expected_interval_minutes: Number(planForm.expected_interval_minutes),
        monitored_parameters: planForm.monitored_parameters,
        thresholds,
      });
      setFeedback('Monitoring plan and thresholds saved.');
      await selectEnrollment(selectedId);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to configure monitoring plan.');
    }
  }

  async function handleLinkDevice(e) {
    e.preventDefault();
    if (!selectedId) return;
    setError('');
    setFeedback('');
    try {
      const dev = await linkRpmDevice(selectedId, deviceForm);
      setDeviceForm((f) => ({ ...f, device_name: '' }));
      setFeedback(`Device ${dev.device_code} linked (${dev.connection_status}).`);
      await selectEnrollment(selectedId);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to link device.');
    }
  }

  async function handleRecordManual(e) {
    e.preventDefault();
    if (!selectedId) return;
    setError('');
    setFeedback('');
    try {
      await recordManualRpmReading(selectedId, {
        parameter_type: manualForm.parameter_type,
        numeric_value: Number(manualForm.numeric_value),
        secondary_value: manualForm.secondary_value ? Number(manualForm.secondary_value) : null,
        unit: manualForm.unit,
        measured_at: new Date().toISOString(),
        idempotency_key: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      });
      setManualForm((f) => ({ ...f, numeric_value: '', secondary_value: '' }));
      setFeedback('Manual RPM reading recorded.');
      await selectEnrollment(selectedId);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to record manual reading.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <HeartPulse className="w-5 h-5 text-blue-600" />
            Remote Patient Monitoring (RPM)
          </h1>
          <p className="text-xs text-slate-500">
            Enroll patients, configure monitoring plans &amp; thresholds, link devices, manage consent, and review provenance-tagged readings.
          </p>
        </div>
      </div>

      <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 flex items-start gap-2">
        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
        <div>
          <strong>Clinical Safety Notice:</strong> Remote monitoring supports clinical care but does not replace direct clinical assessment or emergency services. Seek urgent medical help for serious symptoms even when no device alert is generated.
        </div>
      </div>

      {error && <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}</div>}
      {feedback && <div className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700">{feedback}</div>}

      {dashboard?.kpis && (
        <div className="space-y-2">
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 text-xs">
            <div className="rounded-lg border bg-white p-2.5"><div className="text-[10px] text-slate-500">Enrolled</div><div className="text-lg font-bold">{dashboard.kpis.total_enrolled}</div></div>
            <div className="rounded-lg border bg-white p-2.5"><div className="text-[10px] text-slate-500">Active Plans</div><div className="text-lg font-bold text-blue-700">{dashboard.kpis.active_plans}</div></div>
            <div className="rounded-lg border bg-white p-2.5"><div className="text-[10px] text-slate-500">Missing/Delayed</div><div className="text-lg font-bold text-amber-700">{dashboard.kpis.missing_or_delayed_patients}</div></div>
            <div className="rounded-lg border bg-white p-2.5"><div className="text-[10px] text-slate-500">Unresolved Alerts</div><div className="text-lg font-bold text-rose-700">{dashboard.kpis.unresolved_alerts}</div></div>
            <div className="rounded-lg border bg-white p-2.5"><div className="text-[10px] text-slate-500">Connected Devices</div><div className="text-lg font-bold text-emerald-700">{dashboard.kpis.connected_devices}</div></div>
            <div className="rounded-lg border bg-white p-2.5"><div className="text-[10px] text-slate-500">Adherence</div><div className="text-lg font-bold">{dashboard.kpis.adherence_pct != null ? `${dashboard.kpis.adherence_pct}%` : '—'}</div></div>
          </div>
          <div className="flex flex-wrap gap-2 text-xs">
            <select value={dashFilter.status} onChange={(e) => setDashFilter((f) => ({ ...f, status: e.target.value }))} className="rounded border px-2 py-1 bg-white">
              <option value="">All Statuses</option>
              <option value="active">Active</option>
              <option value="draft">Draft</option>
              <option value="suspended">Suspended</option>
              <option value="completed">Completed</option>
            </select>
            <select value={dashFilter.severity} onChange={(e) => setDashFilter((f) => ({ ...f, severity: e.target.value }))} className="rounded border px-2 py-1 bg-white">
              <option value="">All Severities</option>
              <option value="critical">Critical</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
            </select>
            <button type="button" onClick={loadAll} className="rounded bg-slate-800 px-3 py-1 text-white">Apply Filters</button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="space-y-4">
          <form onSubmit={handleCreateEnrollment} className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5">
            <div className="text-xs font-semibold text-slate-800">Enroll Patient in RPM</div>
            <input
              type="number"
              required
              placeholder="Patient ID"
              value={enrollForm.patient_id}
              onChange={(e) => setEnrollForm((f) => ({ ...f, patient_id: e.target.value }))}
              className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
            />
            <input
              type="text"
              required
              placeholder="Monitored condition (e.g. Hypertension)"
              value={enrollForm.condition_name}
              onChange={(e) => setEnrollForm((f) => ({ ...f, condition_name: e.target.value }))}
              className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
            />
            <input
              type="text"
              placeholder="Condition code (optional, e.g. I10)"
              value={enrollForm.condition_code}
              onChange={(e) => setEnrollForm((f) => ({ ...f, condition_code: e.target.value }))}
              className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
            />
            <button type="submit" className="w-full rounded bg-blue-600 py-1.5 text-xs font-medium text-white hover:bg-blue-700">
              Create RPM Enrollment
            </button>
          </form>

          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
            <div className="text-xs font-semibold text-slate-800">RPM Enrollments ({enrollments.length})</div>
            <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
              {enrollments.map((e) => (
                <button
                  key={e.id}
                  type="button"
                  onClick={() => selectEnrollment(e.id)}
                  className={`w-full text-left py-2 px-2 rounded text-xs ${selectedId === e.id ? 'bg-blue-50' : 'hover:bg-slate-50'}`}
                >
                  <div className="font-semibold text-slate-900">{e.patient_name} ({e.enrollment_no})</div>
                  <div className="text-slate-500">{e.condition_name} · Status: <strong>{e.status}</strong> · Consent: <strong>{e.consent_status || 'pending'}</strong></div>
                </button>
              ))}
              {enrollments.length === 0 && <div className="text-xs text-slate-400 py-2">No RPM enrollments found.</div>}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
            <div className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
              <Cpu className="w-3.5 h-3.5 text-slate-600" /> Device Provider Readiness
            </div>
            <div className="space-y-1.5 text-[11px]">
              {providers.map((p) => (
                <div key={p.provider_code} className="flex items-center justify-between border-b border-slate-100 pb-1 last:border-0">
                  <span className="font-medium text-slate-700">{p.display_name}</span>
                  <span className={`rounded px-1.5 py-0.5 font-semibold ${p.operational ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'}`}>
                    {p.operational ? 'Operational' : p.readiness_status}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="lg:col-span-2 space-y-4">
          {!details ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-400">
              Select an RPM enrollment on the left to configure monitoring plans, thresholds, devices, consent, and readings.
            </div>
          ) : (
            <>
              <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">
                      {details.enrollment.patient_name} · {details.enrollment.enrollment_no}
                    </h2>
                    <p className="text-xs text-slate-500">
                      Condition: {details.enrollment.condition_name} · Status: <strong>{details.enrollment.status}</strong> · Consent: <strong>{details.latest_consent?.consent_status || 'none'}</strong>
                      {details.latest_consent?.gps_emergency_consented ? ' · Emergency GPS Consented' : ''}
                    </p>
                  </div>
                    <div className="flex flex-wrap gap-1.5 text-xs">
                      <button
                        type="button"
                        onClick={async () => {
                          const blob = await exportRpmPatientReport(selectedId, 'csv');
                          const u = URL.createObjectURL(blob);
                          const a = document.createElement('a');
                          a.href = u;
                          a.download = `rpm-patient-${details.enrollment.enrollment_no}.csv`;
                          a.click();
                          URL.revokeObjectURL(u);
                        }}
                        className="rounded border border-slate-300 px-2 py-1 text-slate-700"
                      >
                        Export CSV
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          const blob = await exportRpmPatientReport(selectedId, 'pdf');
                          const u = URL.createObjectURL(blob);
                          const a = document.createElement('a');
                          a.href = u;
                          a.download = `rpm-patient-${details.enrollment.enrollment_no}.pdf`;
                          a.click();
                          URL.revokeObjectURL(u);
                        }}
                        className="rounded border border-slate-300 px-2 py-1 text-slate-700"
                      >
                        Export PDF
                      </button>
                      {details.latest_consent?.consent_status !== 'consented' && (
                      <button
                        type="button"
                        onClick={async () => {
                          await recordRpmStaffConsent(selectedId, { consent_status: 'consented', relationship: 'clinician_witnessed' });
                          await selectEnrollment(selectedId);
                        }}
                        className="rounded bg-indigo-600 px-2.5 py-1 text-white"
                      >
                        Record Consent
                      </button>
                    )}
                    {details.enrollment.status !== 'active' && (
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            setError('');
                            await updateRpmStatus(selectedId, { status: 'active' });
                            await selectEnrollment(selectedId);
                            await loadAll();
                          } catch (err) {
                            setError(err?.response?.data?.error?.message || 'Cannot activate enrollment.');
                          }
                        }}
                        className="rounded bg-emerald-600 px-2.5 py-1 text-white"
                      >
                        Activate
                      </button>
                    )}
                    {details.enrollment.status === 'active' && (
                      <>
                        <button
                          type="button"
                          onClick={async () => {
                            await updateRpmStatus(selectedId, { status: 'suspended', reason: 'Paused by clinician' });
                            await selectEnrollment(selectedId);
                            await loadAll();
                          }}
                          className="rounded border border-amber-300 px-2.5 py-1 text-amber-800"
                        >
                          Suspend
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await updateRpmStatus(selectedId, { status: 'completed', reason: 'Monitoring completed' });
                            await selectEnrollment(selectedId);
                            await loadAll();
                          }}
                          className="rounded bg-slate-800 px-2.5 py-1 text-white"
                        >
                          Complete
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <form onSubmit={handleConfigurePlan} className="rounded-xl border border-slate-200 bg-white p-4 space-y-2 text-xs">
                  <div className="font-semibold text-slate-800 flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-blue-600" /> Monitoring Plan &amp; Thresholds
                  </div>
                  <input
                    type="text"
                    required
                    value={planForm.plan_name}
                    onChange={(e) => setPlanForm((f) => ({ ...f, plan_name: e.target.value }))}
                    placeholder="Plan name"
                    className="w-full rounded border px-2 py-1"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={planForm.measurement_frequency}
                      onChange={(e) => setPlanForm((f) => ({ ...f, measurement_frequency: e.target.value }))}
                      className="rounded border px-2 py-1 bg-white"
                    >
                      <option value="daily">Daily</option>
                      <option value="twice_daily">Twice Daily</option>
                      <option value="hourly">Hourly</option>
                      <option value="continuous">Continuous</option>
                      <option value="weekly">Weekly</option>
                    </select>
                    <input
                      type="number"
                      min="1"
                      value={planForm.duration_days}
                      onChange={(e) => setPlanForm((f) => ({ ...f, duration_days: e.target.value }))}
                      placeholder="Days"
                      className="rounded border px-2 py-1"
                    />
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {RPM_PARAMETERS.map((p) => {
                      const active = planForm.monitored_parameters.includes(p);
                      return (
                        <button
                          key={p}
                          type="button"
                          onClick={() =>
                            setPlanForm((f) => ({
                              ...f,
                              monitored_parameters: active
                                ? f.monitored_parameters.filter((x) => x !== p)
                                : [...f.monitored_parameters, p],
                            }))
                          }
                          className={`rounded px-2 py-0.5 text-[10px] border ${active ? 'bg-blue-600 text-white border-blue-600' : 'bg-slate-50 text-slate-600'}`}
                        >
                          {p}
                        </button>
                      );
                    })}
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    <input type="number" placeholder="HR High" value={planForm.hr_high} onChange={(e) => setPlanForm((f) => ({ ...f, hr_high: e.target.value }))} className="rounded border px-2 py-1" />
                    <input type="number" placeholder="SBP High" value={planForm.sbp_high} onChange={(e) => setPlanForm((f) => ({ ...f, sbp_high: e.target.value }))} className="rounded border px-2 py-1" />
                    <input type="number" placeholder="SpO2 Low" value={planForm.spo2_low} onChange={(e) => setPlanForm((f) => ({ ...f, spo2_low: e.target.value }))} className="rounded border px-2 py-1" />
                  </div>
                  <button type="submit" className="w-full rounded bg-slate-900 py-1.5 text-white font-medium">
                    Save Plan &amp; Thresholds
                  </button>
                </form>

                <form onSubmit={handleLinkDevice} className="rounded-xl border border-slate-200 bg-white p-4 space-y-2 text-xs">
                  <div className="font-semibold text-slate-800 flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> Link Compatible Device
                  </div>
                  <input
                    type="text"
                    required
                    placeholder="Device name (e.g. Omron M7 Intelli)"
                    value={deviceForm.device_name}
                    onChange={(e) => setDeviceForm((f) => ({ ...f, device_name: e.target.value }))}
                    className="w-full rounded border px-2 py-1"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={deviceForm.device_category}
                      onChange={(e) => setDeviceForm((f) => ({ ...f, device_category: e.target.value, clinically_validated: e.target.value !== 'smartwatch' }))}
                      className="rounded border px-2 py-1 bg-white"
                    >
                      <option value="bp_monitor">BP Monitor</option>
                      <option value="glucose_meter">Glucose Meter</option>
                      <option value="cgm">CGM</option>
                      <option value="pulse_oximeter">Pulse Oximeter</option>
                      <option value="thermometer">Thermometer</option>
                      <option value="smartwatch">Smartwatch</option>
                      <option value="wearable">Wearable</option>
                    </select>
                    <select
                      value={deviceForm.provider_code}
                      onChange={(e) => setDeviceForm((f) => ({ ...f, provider_code: e.target.value }))}
                      className="rounded border px-2 py-1 bg-white"
                    >
                      {providers.map((p) => (
                        <option key={p.provider_code} value={p.provider_code}>{p.provider_code}</option>
                      ))}
                    </select>
                  </div>
                  {deviceForm.device_category === 'smartwatch' && (
                    <div className="text-[11px] text-amber-700 bg-amber-50 p-1.5 rounded">
                      Smartwatch blood pressure readings are marked unvalidated by default.
                    </div>
                  )}
                  <button type="submit" className="w-full rounded bg-indigo-600 py-1.5 text-white font-medium">
                    Link Device
                  </button>
                  <div className="pt-1 space-y-1 max-h-24 overflow-y-auto">
                    {(details.devices || []).map((d) => (
                      <div key={d.id} className="text-[11px] text-slate-600 flex justify-between">
                        <span>{d.device_name} ({d.device_category})</span>
                        <span className="font-mono">{d.connection_status}</span>
                      </div>
                    ))}
                  </div>
                </form>
              </div>

              <form onSubmit={handleRecordManual} className="rounded-xl border border-slate-200 bg-white p-4 space-y-2 text-xs">
                <div className="font-semibold text-slate-800 flex items-center gap-1.5">
                  <Activity className="w-3.5 h-3.5 text-blue-600" /> Record Authenticated Manual Reading
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-5 gap-2">
                  <select
                    value={manualForm.parameter_type}
                    onChange={(e) => setManualForm((f) => ({ ...f, parameter_type: e.target.value, unit: DEFAULT_UNITS[e.target.value] || '' }))}
                    className="rounded border px-2 py-1 bg-white"
                  >
                    {RPM_PARAMETERS.map((p) => <option key={p} value={p}>{p}</option>)}
                  </select>
                  <input
                    type="number"
                    step="0.1"
                    required
                    placeholder="Value"
                    value={manualForm.numeric_value}
                    onChange={(e) => setManualForm((f) => ({ ...f, numeric_value: e.target.value }))}
                    className="rounded border px-2 py-1"
                  />
                  {manualForm.parameter_type === 'blood_pressure' && (
                    <input
                      type="number"
                      step="0.1"
                      required
                      placeholder="Diastolic"
                      value={manualForm.secondary_value}
                      onChange={(e) => setManualForm((f) => ({ ...f, secondary_value: e.target.value }))}
                      className="rounded border px-2 py-1"
                    />
                  )}
                  <input
                    type="text"
                    required
                    value={manualForm.unit}
                    onChange={(e) => setManualForm((f) => ({ ...f, unit: e.target.value }))}
                    className="rounded border px-2 py-1"
                  />
                  <button type="submit" className="rounded bg-blue-600 px-3 py-1 text-white font-medium">
                    Record Manual
                  </button>
                </div>
              </form>

              <RpmTrendChart enrollmentId={selectedId} fetchTrends={getRpmPatientTrends} />

              <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2 text-xs">
                <div className="font-semibold text-slate-800">Reading History ({details.readings?.length || 0})</div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b text-[11px] text-slate-500">
                        <th className="py-1.5 pr-2">Parameter</th>
                        <th className="py-1.5 pr-2">Value</th>
                        <th className="py-1.5 pr-2">Source &amp; Quality</th>
                        <th className="py-1.5 pr-2">Measured</th>
                        <th className="py-1.5">Received</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(details.readings || []).map((r) => (
                        <tr key={r.id}>
                          <td className="py-1.5 pr-2 font-medium">
                            {r.parameter_type}
                            {r.parameter_type === 'stress_estimate' && (
                              <div className="text-[10px] text-amber-700">Estimate only — not a diagnosis</div>
                            )}
                          </td>
                          <td className="py-1.5 pr-2 font-mono">
                            {r.secondary_value != null ? `${r.numeric_value}/${r.secondary_value}` : r.numeric_value} {r.unit}
                          </td>
                          <td className="py-1.5 pr-2 space-x-1">
                            <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${r.source_type === 'manual' ? 'bg-slate-100 text-slate-700' : 'bg-blue-100 text-blue-800'}`}>
                              {r.source_type}
                            </span>
                            <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${r.quality_status === 'valid' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>
                              {r.quality_status}
                            </span>
                            {Boolean(r.is_delayed) && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-800">delayed</span>}
                            {Boolean(r.is_out_of_order) && <span className="rounded bg-purple-100 px-1.5 py-0.5 text-[10px] text-purple-800">out-of-order</span>}
                          </td>
                          <td className="py-1.5 pr-2 text-slate-500">{String(r.measured_at || '').slice(0, 19).replace('T', ' ')}</td>
                          <td className="py-1.5 text-slate-500">{String(r.received_at || '').slice(0, 19).replace('T', ' ')}</td>
                        </tr>
                      ))}
                      {(!details.readings || details.readings.length === 0) && (
                        <tr><td colSpan={5} className="py-3 text-center text-slate-400">No readings recorded yet.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3 text-xs">
                <div className="font-semibold text-slate-800">RPM Alerts &amp; Clinical Interventions ({alerts.filter((a) => a.enrollment_id === selectedId).length})</div>
                <div className="space-y-2">
                  {alerts.filter((a) => a.enrollment_id === selectedId).map((a) => (
                    <div key={a.id} className="rounded border border-slate-200 p-2.5 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-mono font-semibold">{a.alert_no}</span> · <strong>{a.title}</strong> ({a.severity})
                        </div>
                        <span className="rounded bg-slate-100 px-2 py-0.5 font-semibold uppercase text-[10px]">{a.status}</span>
                      </div>
                      <div className="text-slate-600">{a.summary}</div>
                      <div className="text-[11px] text-slate-400">Measured: {a.measured_at ? String(a.measured_at).slice(0, 19).replace('T', ' ') : 'N/A'} · Detected: {String(a.detected_at || '').slice(0, 19).replace('T', ' ')} · Responsible: {a.responsible_name || 'Assigned'}</div>
                      {!['resolved', 'dismissed'].includes(a.status) && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {a.status === 'open' && (
                            <button type="button" onClick={async () => { await transitionRpmAlert(a.id, { action: 'acknowledge' }); await loadAll(); }} className="rounded bg-amber-600 px-2 py-0.5 text-white">Acknowledge</button>
                          )}
                          <button type="button" onClick={async () => { await transitionRpmAlert(a.id, { action: 'review' }); await loadAll(); }} className="rounded bg-blue-600 px-2 py-0.5 text-white">Start Review</button>
                          <button type="button" onClick={() => setInterventionDraft((d) => ({ ...d, alert_id: a.id }))} className="rounded border border-slate-300 px-2 py-0.5 text-slate-700">Document Intervention</button>
                          <button type="button" onClick={async () => { await transitionRpmAlert(a.id, { action: 'resolve', reason: 'Resolved after clinical review' }); await loadAll(); }} className="rounded bg-emerald-600 px-2 py-0.5 text-white">Resolve</button>
                          <button type="button" onClick={async () => { const r = window.prompt('Mandatory dismissal reason:'); if (r) { await transitionRpmAlert(a.id, { action: 'dismiss', reason: r }); await loadAll(); } }} className="rounded border border-rose-300 px-2 py-0.5 text-rose-700">Dismiss</button>
                        </div>
                      )}
                    </div>
                  ))}
                  {alerts.filter((a) => a.enrollment_id === selectedId).length === 0 && (
                    <div className="text-slate-400">No alerts for this enrollment.</div>
                  )}
                </div>

                {interventionDraft.alert_id && (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      await recordRpmIntervention(interventionDraft.alert_id, interventionDraft);
                      setInterventionDraft({ alert_id: null, intervention_type: 'clinical_assessment', clinical_assessment: '', action_taken: '' });
                      setFeedback('Clinical intervention documented.');
                      await loadAll();
                    }}
                    className="rounded border border-blue-200 bg-blue-50/40 p-3 space-y-2"
                  >
                    <div className="font-semibold text-slate-800">Document Clinical Intervention for Alert #{interventionDraft.alert_id}</div>
                    <select value={interventionDraft.intervention_type} onChange={(e) => setInterventionDraft((d) => ({ ...d, intervention_type: e.target.value }))} className="rounded border px-2 py-1 bg-white">
                      <option value="clinical_assessment">Clinical Assessment</option>
                      <option value="patient_contact">Patient Contact</option>
                      <option value="treatment_adjustment">Treatment Adjustment</option>
                      <option value="follow_up_appointment">Follow-Up Appointment</option>
                      <option value="referral">Referral</option>
                    </select>
                    <textarea required placeholder="Clinical assessment & observations..." value={interventionDraft.clinical_assessment} onChange={(e) => setInterventionDraft((d) => ({ ...d, clinical_assessment: e.target.value }))} className="w-full rounded border px-2 py-1" rows={2} />
                    <input type="text" placeholder="Action taken / follow-up plan" value={interventionDraft.action_taken} onChange={(e) => setInterventionDraft((d) => ({ ...d, action_taken: e.target.value }))} className="w-full rounded border px-2 py-1" />
                    <div className="flex gap-2">
                      <button type="submit" className="rounded bg-blue-600 px-3 py-1 text-white">Save Intervention</button>
                      <button type="button" onClick={() => setInterventionDraft({ alert_id: null, intervention_type: 'clinical_assessment', clinical_assessment: '', action_taken: '' })} className="rounded border px-3 py-1">Cancel</button>
                    </div>
                  </form>
                )}
              </div>

              <RpmTrendChart enrollmentId={selectedId} fetchTrends={getRpmPatientTrends} />

              <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2 text-xs">
                <div className="font-semibold text-slate-800">Medication &amp; Appointment Reminders ({reminders.length})</div>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    await createRpmReminder(selectedId, reminderDraft);
                    setReminderDraft({ reminder_type: 'medication', title: '', scheduled_for: '' });
                    setFeedback('Reminder scheduled.');
                    await selectEnrollment(selectedId);
                  }}
                  className="flex flex-wrap gap-2"
                >
                  <select value={reminderDraft.reminder_type} onChange={(e) => setReminderDraft((r) => ({ ...r, reminder_type: e.target.value }))} className="rounded border px-2 py-1 bg-white">
                    <option value="medication">Medication</option>
                    <option value="appointment">Appointment</option>
                  </select>
                  <input type="text" required placeholder="Reminder title" value={reminderDraft.title} onChange={(e) => setReminderDraft((r) => ({ ...r, title: e.target.value }))} className="flex-1 rounded border px-2 py-1" />
                  <input type="datetime-local" required value={reminderDraft.scheduled_for} onChange={(e) => setReminderDraft((r) => ({ ...r, scheduled_for: e.target.value }))} className="rounded border px-2 py-1" />
                  <button type="submit" className="rounded bg-indigo-600 px-3 py-1 text-white">Schedule Reminder</button>
                </form>
                <div className="space-y-1">
                  {reminders.map((rem) => (
                    <div key={rem.id} className="flex justify-between border-b py-1 text-[11px]">
                      <span><strong>{rem.reminder_type}</strong>: {rem.title}</span>
                      <span>Status: <strong>{rem.status}</strong></span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
          {mgmtReport?.aggregates && (
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <div className="font-semibold text-slate-800">Facility &amp; Management Aggregate RPM Report</div>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={async () => {
                      const blob = await exportRpmManagementReport('csv');
                      const u = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = u;
                      a.download = 'rpm-management-aggregate.csv';
                      a.click();
                      URL.revokeObjectURL(u);
                    }}
                    className="rounded border border-slate-300 px-2 py-0.5 text-slate-700"
                  >
                    Aggregate CSV
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const blob = await exportRpmManagementReport('pdf');
                      const u = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = u;
                      a.download = 'rpm-management-aggregate.pdf';
                      a.click();
                      URL.revokeObjectURL(u);
                    }}
                    className="rounded border border-slate-300 px-2 py-0.5 text-slate-700"
                  >
                    Aggregate PDF
                  </button>
                </div>
              </div>
              <div className="text-slate-600">
                Total Enrolled: <strong>{mgmtReport.aggregates.total_enrolled}</strong> · Active Plans: <strong>{mgmtReport.aggregates.active_plans}</strong> · Connected Devices: <strong>{mgmtReport.aggregates.connected_devices}</strong> · Reminder Adherence: <strong>{mgmtReport.aggregates.reminder_adherence_pct != null ? `${mgmtReport.aggregates.reminder_adherence_pct}%` : '—'}</strong>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
