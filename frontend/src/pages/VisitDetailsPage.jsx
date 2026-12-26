import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ClipboardList,
  HeartPulse,
  Lock,
  Plus,
  Stethoscope,
  UserRound,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasAnyPermission, hasPermission } from '../utils/permissions';
import {
  getVisitById,
  getVisitOptions,
  updateVisitQueue,
} from '../services/visitsService';
import {
  confirmVisitInsurance,
  listPatientInsurances,
  listServiceCatalog,
  previewVisitCoverage,
  recordNursingProcedure,
} from '../services/billingService';
import { authorizeEmergencyException, getVisitPaymentGates } from '../services/financeService';
import { completeServiceOrderProcedure } from '../services/consultationsService';
import { listVisitNursingAssessments, recordNursingAssessment } from '../services/operationsService';
import PaymentGateBadge from '../components/common/PaymentGateBadge';
import ClinicalClearanceBadge, { deriveClinicalClearance } from '../components/common/ClinicalClearanceBadge';
import { formatRwf } from '../utils/formatters';
import { COVERAGE_STATE_META } from '../utils/billingHelpers';
import StatusBadge from '../components/common/StatusBadge';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import RecordTriageModal from '../components/visits/RecordTriageModal';
import { formatDateTime, formatNumber } from '../utils/formatters';
import {
  QUEUE_STATUS_META,
  formatBloodPressure,
  formatPayerType,
  getQueueBadgeProps,
  getUrgencyBadgeProps,
  getVisitBadgeProps,
} from '../utils/visitsHelpers';

function getApiErrorMessage(err, fallback) {
  return err?.response?.data?.error?.message || err?.message || fallback;
}

export default function VisitDetailsPage() {
  const { id } = useParams();
  const { user } = useAuth();
  const canManageQueue = hasPermission(user, 'visits.manage_queue');
  const canRecordTriage = hasPermission(user, 'triage.record');
  const canOpenDoctorConsult = hasAnyPermission(user, ['consultations.create', 'consultations.update']);
  const canConfirmInsurance = hasAnyPermission(user, ['visits.create', 'patients.update', 'insurance.claims.manage', 'billing.manage']);
  const canViewCoverage = hasAnyPermission(user, ['finance.invoices.view', 'insurance.view', 'billing.manage']);
  const canRecordNursingProc = hasPermission(user, 'nursing.procedures.record');
  const canViewNursingAssess = hasAnyPermission(user, ['triage.view', 'triage.record', 'consultations.view', 'admissions.view']);
  const canRecordNursingAssess = hasAnyPermission(user, ['triage.record', 'nursing.procedures.record', 'admissions.update']);
  const canOpenBilling = hasAnyPermission(user, ['finance.invoices.create', 'finance.invoices.view', 'finance.payments.collect', 'billing.manage']);
  const canAuthorizeEmergency = hasAnyPermission(user, ['triage.record', 'consultations.create', 'consultations.update']);

  const [visit, setVisit] = useState(null);
  const [gateSummary, setGateSummary] = useState(null);
  const [emergReason, setEmergReason] = useState('');
  const [coverageData, setCoverageData] = useState(null);
  const [patientPolicies, setPatientPolicies] = useState([]);
  const [nursingServices, setNursingServices] = useState([]);
  const [insForm, setInsForm] = useState({ payer_type: 'self_pay', patient_insurance_id: '' });
  const [procForm, setProcForm] = useState({ service_id: '', quantity: '1', notes: '' });
  const [nursingAssessments, setNursingAssessments] = useState([]);
  const [nursingForm, setNursingForm] = useState({
    assessment_type: 'care_plan',
    findings: '',
    care_plan: '',
    escalation_required: false,
    escalated_to_doctor_id: '',
  });
  const [savingFin, setSavingFin] = useState(false);
  const [departments, setDepartments] = useState([]);
  const [clinicians, setClinicians] = useState([]);
  const [selectedDeptId, setSelectedDeptId] = useState('');
  const [selectedDoctorId, setSelectedDoctorId] = useState('');
  const [handoffNotes, setHandoffNotes] = useState('');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [updatingQueue, setUpdatingQueue] = useState(false);
  const [triageOpen, setTriageOpen] = useState(false);

  const loadVisit = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [visitData, optsData, gatesData, naRows] = await Promise.all([
        getVisitById(id),
        getVisitOptions(),
        getVisitPaymentGates(id).catch(() => null),
        canViewNursingAssess ? listVisitNursingAssessments(id).catch(() => []) : Promise.resolve([]),
      ]);
      setVisit(visitData);
      setGateSummary(gatesData);
      setNursingAssessments(naRows || []);
      setDepartments(optsData?.departments || []);
      setClinicians(optsData?.clinicians || []);
      setSelectedDeptId(visitData?.department_id ? String(visitData.department_id) : '');
      setSelectedDoctorId(
        visitData?.assigned_doctor_id ? String(visitData.assigned_doctor_id) : ''
      );
      setHandoffNotes(visitData?.handoff_notes || '');
      setInsForm({
        payer_type: visitData?.payer_type || 'self_pay',
        patient_insurance_id: visitData?.patient_insurance_id ? String(visitData.patient_insurance_id) : '',
      });
      if (visitData?.patient_id && (canViewCoverage || canConfirmInsurance || canRecordNursingProc)) {
        const [covRes, polRes, srvRes] = await Promise.all([
          canViewCoverage ? previewVisitCoverage(visitData.id).catch(() => null) : Promise.resolve(null),
          canConfirmInsurance ? listPatientInsurances({ patient_id: visitData.patient_id }).catch(() => ({ policies: [] })) : Promise.resolve({ policies: [] }),
          canRecordNursingProc ? listServiceCatalog({ active_only: 'true' }).catch(() => ({ services: [] })) : Promise.resolve({ services: [] }),
        ]);
        setCoverageData(covRes);
        setPatientPolicies(polRes?.policies || []);
        const nSrvs = (srvRes?.services || []).filter((s) => ['nursing', 'procedure'].includes(s.service_type));
        setNursingServices(nSrvs);
        if (nSrvs.length && !procForm.service_id) {
          setProcForm((p) => ({ ...p, service_id: String(nSrvs[0].id) }));
        }
      }
    } catch (err) {
      setError(getApiErrorMessage(err, 'Could not load visit details.'));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    loadVisit();
  }, [loadVisit]);

  const handleQueueUpdate = async ({ nextQueueStatus = undefined, saveRouting = false } = {}) => {
    if (!visit) return;
    setUpdatingQueue(true);
    setError(null);
    try {
      const payload = {};
      if (nextQueueStatus) payload.queue_status = nextQueueStatus;
      if (saveRouting) {
        if (selectedDeptId) payload.department_id = Number(selectedDeptId);
        payload.assigned_doctor_id = selectedDoctorId ? Number(selectedDoctorId) : null;
        payload.handoff_notes = handoffNotes.trim() || null;
      }
      const updated = await updateVisitQueue(visit.id, payload);
      setVisit(updated);
      setFeedback({
        type: 'success',
        message: nextQueueStatus
          ? `Queue status updated to "${QUEUE_STATUS_META[nextQueueStatus]?.label || nextQueueStatus}".`
          : 'Responsible department and clinician routing updated.',
      });
    } catch (err) {
      setFeedback(null);
      setError(getApiErrorMessage(err, 'Failed to update visit queue.'));
    } finally {
      setUpdatingQueue(false);
    }
  };

  if (loading) {
    return (
      <div className="py-16">
        <LoadingSpinner label="Loading visit record..." />
      </div>
    );
  }

  if (error && !visit) {
    return (
      <div className="space-y-4">
        <Link
          to="/visits"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-600 hover:underline"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Visits & Queue
        </Link>
        <ErrorState title="Could not load visit" message={error} onRetry={loadVisit} />
      </div>
    );
  }

  if (!visit) return null;

  const qBadge = getQueueBadgeProps(visit.queue_status);
  const vBadge = getVisitBadgeProps(visit.status);
  const isTerminal = ['completed', 'cancelled'].includes(visit.status);
  const allowedNext = visit.allowed_next_queue_statuses || [];

  return (
    <div className="space-y-6">
      {/* Breadcrumbs & Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-3 text-xs font-medium text-blue-600 mb-1">
            <Link to="/visits" className="inline-flex items-center gap-1 hover:underline">
              <ArrowLeft className="h-3.5 w-3.5" />
              Visits & Queue
            </Link>
            <span className="text-slate-300">|</span>
            <Link to={`/patients/${visit.patient_id}`} className="hover:underline">
              Open Patient Profile ({visit.patient_no})
            </Link>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-bold text-slate-900">Visit {visit.visit_no}</h1>
            {visit.queue_number && <StatusBadge label={`Queue: ${visit.queue_number}`} tone="blue" />}
            {visit.queue_status && <StatusBadge label={qBadge.label} tone={qBadge.tone} />}
            <StatusBadge label={`Visit: ${vBadge.label}`} tone={vBadge.tone} />
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Registered {formatDateTime(visit.created_at)}
            {visit.created_by_name ? ` by ${visit.created_by_name}` : ''} · Source:{' '}
            {visit.visit_source === 'appointment'
              ? `Appointment #${visit.appointment_id}`
              : 'Walk-In Intake'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canOpenDoctorConsult && (
            <Link
              to={`/doctor/visits/${visit.id}`}
              className="inline-flex items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-4 py-2 text-sm font-semibold text-indigo-700 hover:bg-indigo-100"
            >
              <Stethoscope className="h-4 w-4" />
              Open Doctor Consultation
            </Link>
          )}
          {canRecordTriage && !isTerminal && (
            <button
              type="button"
              onClick={() => setTriageOpen(true)}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-blue-700"
            >
              <HeartPulse className="h-4 w-4" />
              Record Triage / Vitals
            </button>
          )}
        </div>
      </div>

      {/* Notifications */}
      {feedback && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            <span>{feedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Dismiss notification"
            className="rounded p-1 text-emerald-600 hover:bg-emerald-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
          {error}
        </div>
      )}

      {/* Summary Cards */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Patient Context */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
            <UserRound className="h-4 w-4 text-blue-600" />
            Patient Information
          </h2>
          <div className="space-y-1 text-xs">
            <Link
              to={`/patients/${visit.patient_id}`}
              className="text-sm font-bold text-blue-700 hover:underline"
            >
              {visit.patient_name}
            </Link>
            <p className="font-mono text-slate-600">
              {visit.patient_no} · {visit.patient_sex} · DOB {visit.patient_dob}
            </p>
            <p className="text-slate-600">Phone: {visit.patient_phone || '—'}</p>
            <p className="text-slate-600">Blood Group: {visit.patient_blood_group || 'Unknown'}</p>
          </div>
          {(visit.patient_allergies || visit.patient_chronic_diseases) && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900 space-y-1">
              <p className="font-semibold flex items-center gap-1">
                <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                Clinical Baseline Alerts
              </p>
              {visit.patient_allergies && <p>Allergies: {visit.patient_allergies}</p>}
              {visit.patient_chronic_diseases && <p>Chronic: {visit.patient_chronic_diseases}</p>}
            </div>
          )}
        </div>

        {/* Encounter & Department Metadata */}
        <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
            <ClipboardList className="h-4 w-4 text-indigo-600" />
            Encounter & Queue Timeline
          </h2>
          <dl className="grid grid-cols-2 gap-4 text-xs sm:grid-cols-3">
            <div>
              <dt className="text-slate-500">Visit Type / Case</dt>
              <dd className="mt-0.5 font-semibold text-slate-900">
                {visit.visit_type} ({visit.is_new_case ? 'New Case' : 'Follow-Up'})
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Responsible Department</dt>
              <dd className="mt-0.5 font-semibold text-slate-900">
                {visit.department_name || 'Unassigned'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Configured Service</dt>
              <dd className="mt-0.5 font-semibold text-slate-900">
                {visit.service_name || 'General Consultation / Intake'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Payer Category</dt>
              <dd className="mt-0.5 font-semibold text-slate-900">
                {formatPayerType(visit.payer_type || 'self_pay')}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Assigned Clinician</dt>
              <dd className="mt-0.5 font-semibold text-slate-900">
                {visit.assigned_doctor_name ? `Dr. ${visit.assigned_doctor_name}` : 'Unassigned'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Handoff Recorded By</dt>
              <dd className="mt-0.5 font-medium text-slate-800">
                {visit.assigned_by_name
                  ? `${visit.assigned_by_name} (${formatDateTime(visit.assigned_at)})`
                  : '—'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Checked In</dt>
              <dd className="mt-0.5 font-medium text-slate-800">
                {formatDateTime(visit.checked_in_at)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Triaged At</dt>
              <dd className="mt-0.5 font-medium text-slate-800">
                {formatDateTime(visit.triaged_at)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Received by Doctor</dt>
              <dd className="mt-0.5 font-medium text-slate-800">
                {formatDateTime(visit.received_by_doctor_at)}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Completed / Discharged</dt>
              <dd className="mt-0.5 font-medium text-slate-800">
                {formatDateTime(visit.discharged_at)}
              </dd>
            </div>
          </dl>

          {visit.handoff_notes && (
            <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
              <strong>Handoff Notes:</strong> {visit.handoff_notes}
            </p>
          )}

          {/* Reception Queue Controls */}
          {canManageQueue && !isTerminal && (
            <div className="border-t border-slate-200 pt-4 space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-4 items-end">
                <div>
                  <label htmlFor="detail-dept" className="block text-xs font-medium text-slate-700">
                    Department Routing
                  </label>
                  <select
                    id="detail-dept"
                    value={selectedDeptId}
                    onChange={(e) => setSelectedDeptId(e.target.value)}
                    disabled={updatingQueue}
                    className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-700"
                  >
                    {departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="detail-doc" className="block text-xs font-medium text-slate-700">
                    Assigned Clinician
                  </label>
                  <select
                    id="detail-doc"
                    value={selectedDoctorId}
                    onChange={(e) => setSelectedDoctorId(e.target.value)}
                    disabled={updatingQueue}
                    className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-700"
                  >
                    <option value="">Unassigned</option>
                    {clinicians.map((c) => (
                      <option key={c.id} value={c.id}>
                        Dr. {c.full_name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="detail-handoff" className="block text-xs font-medium text-slate-700">
                    Handoff Note
                  </label>
                  <input
                    id="detail-handoff"
                    type="text"
                    maxLength={255}
                    value={handoffNotes}
                    onChange={(e) => setHandoffNotes(e.target.value)}
                    disabled={updatingQueue}
                    placeholder="Department / clinician routing note..."
                    className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-700"
                  />
                </div>
                <button
                  type="button"
                  disabled={updatingQueue}
                  onClick={() => handleQueueUpdate({ saveRouting: true })}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  Save Routing
                </button>
              </div>

              {allowedNext.length > 0 && (
                <div>
                  <p className="text-xs font-medium text-slate-600 mb-2">
                    Safe Queue Transitions:
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    {allowedNext.map((nextKey) => {
                      const meta = QUEUE_STATUS_META[nextKey] || { actionLabel: nextKey };
                      const isCancel = nextKey === 'cancelled';
                      return (
                        <button
                          key={nextKey}
                          type="button"
                          disabled={updatingQueue}
                          onClick={() => handleQueueUpdate({ nextQueueStatus: nextKey })}
                          className={`rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:opacity-50 ${
                            isCancel
                              ? 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100'
                              : 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100'
                          }`}
                        >
                          {meta.actionLabel}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Nursing Triage History Panel */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <HeartPulse className="h-4 w-4 text-red-500" />
              Nursing Triage & Vital Signs History ({formatNumber(visit.triage_count)})
            </h2>
            <p className="text-xs text-slate-500">
              All triage assessments are preserved chronologically in MariaDB (<code>triage</code>).
            </p>
          </div>
          {canRecordTriage && !isTerminal && (
            <button
              type="button"
              onClick={() => setTriageOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Triage Reading
            </button>
          )}
        </div>

        {visit.triage_restricted ? (
          <div className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
            <Lock className="h-4 w-4 shrink-0 text-slate-400 mt-0.5" />
            <span>
              Viewing clinical vital signs requires <code>triage.view</code> or <code>triage.record</code>.
            </span>
          </div>
        ) : !visit.triage_history || visit.triage_history.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-6 text-center text-xs text-slate-500">
            No vital signs recorded for this visit yet.
          </p>
        ) : (
          <div className="space-y-3">
            {visit.triage_history.map((tr) => {
              const urgBadge = getUrgencyBadgeProps(tr.urgency_category, tr.urgent);
              return (
              <div
                key={tr.id}
                className={`rounded-xl border p-4 space-y-2.5 text-xs ${
                  tr.urgent || tr.urgency_category === 'emergency' || tr.urgency_category === 'urgent'
                    ? 'border-red-200 bg-red-50/40'
                    : 'border-slate-200 bg-slate-50/50'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-slate-900">
                      Recorded by {tr.nurse_name || `Staff #${tr.nurse_id}`}
                    </span>
                    <span className="text-slate-400">·</span>
                    <span className="text-slate-500">{formatDateTime(tr.created_at)}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge label={urgBadge.label} tone={urgBadge.tone} />
                    {tr.referred_department_name && (
                      <span className="inline-flex items-center rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700">
                        Referred: {tr.referred_department_name}
                      </span>
                    )}
                    {tr.sent_to_doctor_name && (
                      <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700">
                        <Stethoscope className="h-3 w-3 text-blue-600" />
                        Sent to Dr. {tr.sent_to_doctor_name}
                      </span>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
                  <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                    <p className="text-[10px] text-slate-500">Blood Pressure</p>
                    <p className="font-semibold text-slate-900">
                      {formatBloodPressure(tr.bp_systolic, tr.bp_diastolic)}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                    <p className="text-[10px] text-slate-500">Heart Rate</p>
                    <p className="font-semibold text-slate-900">
                      {tr.heart_rate !== null ? `${tr.heart_rate} bpm` : '—'}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                    <p className="text-[10px] text-slate-500">Resp Rate</p>
                    <p className="font-semibold text-slate-900">
                      {tr.resp_rate !== null ? `${tr.resp_rate} /min` : '—'}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                    <p className="text-[10px] text-slate-500">Temperature</p>
                    <p className="font-semibold text-slate-900">
                      {tr.temperature !== null ? `${tr.temperature} °C` : '—'}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                    <p className="text-[10px] text-slate-500">SpO2</p>
                    <p className="font-semibold text-slate-900">
                      {tr.spo2 !== null ? `${tr.spo2}%` : '—'}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                    <p className="text-[10px] text-slate-500">Weight</p>
                    <p className="font-semibold text-slate-900">
                      {tr.weight_kg !== null ? `${tr.weight_kg} kg` : '—'}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                    <p className="text-[10px] text-slate-500">Height</p>
                    <p className="font-semibold text-slate-900">
                      {tr.height_cm !== null ? `${tr.height_cm} cm` : '—'}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                    <p className="text-[10px] text-slate-500">Pain Score</p>
                    <p className="font-semibold text-slate-900">
                      {tr.pain_score !== null && tr.pain_score !== undefined ? `${tr.pain_score} / 10` : '—'}
                    </p>
                  </div>
                </div>

                {tr.presenting_symptoms && (
                  <p className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-slate-700">
                    <strong>Presenting Symptoms:</strong> {tr.presenting_symptoms}
                  </p>
                )}

                {tr.notes && (
                  <p className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-slate-700">
                    <strong>Preliminary Nursing Assessment:</strong> {tr.notes}
                  </p>
                )}
              </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Stage 9: Nursing Assessments, Care Plans, Clinician Escalation & Shift Handover */}
      {canViewNursingAssess && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4 text-xs">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Nursing Assessments, Care Plans &amp; Shift Handovers ({nursingAssessments.length})
            </h2>
            <p className="text-slate-500">
              Structured nursing care plans, SBAR shift handovers, and urgent clinician escalations for this visit.
            </p>
          </div>

          {canRecordNursingAssess && !isTerminal && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!nursingForm.findings.trim()) return;
                setSavingFin(true);
                setError(null);
                try {
                  await recordNursingAssessment(visit.id, {
                    assessment_type: nursingForm.assessment_type,
                    findings: nursingForm.findings.trim(),
                    care_plan: nursingForm.care_plan.trim() || undefined,
                    escalation_required: nursingForm.escalation_required,
                    escalated_to_doctor_id: nursingForm.escalated_to_doctor_id ? Number(nursingForm.escalated_to_doctor_id) : undefined,
                  });
                  setNursingForm({
                    assessment_type: 'care_plan',
                    findings: '',
                    care_plan: '',
                    escalation_required: false,
                    escalated_to_doctor_id: '',
                  });
                  await loadVisit();
                  setFeedback({ type: 'success', message: 'Nursing assessment / care plan saved.' });
                } catch (err) {
                  setError(getApiErrorMessage(err, 'Failed to save nursing assessment.'));
                } finally {
                  setSavingFin(false);
                }
              }}
              className="grid grid-cols-1 gap-2.5 sm:grid-cols-4 rounded-lg border border-slate-200 bg-slate-50/60 p-3.5"
            >
              <select
                aria-label="Nursing documentation type"
                value={nursingForm.assessment_type}
                onChange={(e) => setNursingForm((p) => ({ ...p, assessment_type: e.target.value }))}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
              >
                <option value="care_plan">Nursing Care Plan</option>
                <option value="general">General Nursing Assessment</option>
                <option value="shift_handover">Shift Handover</option>
                <option value="wound">Wound Care Assessment</option>
                <option value="pain">Pain Assessment</option>
                <option value="fall_risk">Fall Risk Assessment</option>
              </select>
              <input
                type="text"
                required
                placeholder="Nursing findings / SBAR handover summary *"
                value={nursingForm.findings}
                onChange={(e) => setNursingForm((p) => ({ ...p, findings: e.target.value }))}
                className="sm:col-span-2 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
              />
              <input
                type="text"
                placeholder="Care plan interventions / goals"
                value={nursingForm.care_plan}
                onChange={(e) => setNursingForm((p) => ({ ...p, care_plan: e.target.value }))}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
              />
              <label className="flex items-center gap-2 text-slate-700">
                <input
                  type="checkbox"
                  checked={nursingForm.escalation_required}
                  onChange={(e) => setNursingForm((p) => ({ ...p, escalation_required: e.target.checked }))}
                />
                Escalate to Clinician
              </label>
              <select
                value={nursingForm.escalated_to_doctor_id}
                onChange={(e) => setNursingForm((p) => ({ ...p, escalated_to_doctor_id: e.target.value }))}
                disabled={!nursingForm.escalation_required}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 disabled:opacity-50"
              >
                <option value="">— Escalate to Doctor (optional) —</option>
                {clinicians.map((c) => (
                  <option key={c.id} value={c.id}>Dr. {c.full_name}</option>
                ))}
              </select>
              <div className="sm:col-span-2 flex justify-end">
                <button
                  type="submit"
                  disabled={savingFin}
                  className="rounded-lg bg-blue-600 px-3.5 py-1.5 font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                >
                  Save Nursing Documentation
                </button>
              </div>
            </form>
          )}

          {nursingAssessments.length > 0 && (
            <div className="space-y-2">
              {nursingAssessments.map((na) => (
                <div key={na.id} className="rounded-lg border border-slate-200 p-3 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 uppercase">
                      [{String(na.assessment_type).replace(/_/g, ' ')}] — {na.assessed_by_name}
                    </span>
                    <div className="flex items-center gap-2">
                      {Number(na.escalation_required) === 1 && (
                        <StatusBadge
                          label={na.escalated_to_doctor_name ? `Escalated to Dr. ${na.escalated_to_doctor_name}` : 'Clinician Escalation'}
                          tone="red"
                        />
                      )}
                      <span className="text-slate-400">{formatDateTime(na.assessed_at)}</span>
                    </div>
                  </div>
                  <p className="text-slate-800">{na.findings}</p>
                  {na.care_plan && <p className="text-slate-600"><strong>Care Plan:</strong> {na.care_plan}</p>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Visit Insurance Confirmation, Coverage Preview & Nursing Billable Procedures */}
      {(canViewCoverage || canConfirmInsurance || canRecordNursingProc) && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {canViewCoverage && (
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-slate-900">Visit Insurance &amp; Bill Coverage Preview</h2>
                {coverageData?.estimate?.coverage_state && (
                  <StatusBadge
                    label={COVERAGE_STATE_META[coverageData.estimate.coverage_state]?.label || coverageData.estimate.coverage_state}
                    tone={COVERAGE_STATE_META[coverageData.estimate.coverage_state]?.tone || 'slate'}
                  />
                )}
              </div>

              {coverageData?.estimate?.is_estimate_only && (
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">
                  <strong>Estimate Only:</strong> Insurance eligibility or pre-authorization is pending confirmation.
                </p>
              )}

              {canConfirmInsurance && !isTerminal && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setSavingFin(true);
                    setError(null);
                    try {
                      await confirmVisitInsurance(visit.id, {
                        payer_type: insForm.payer_type,
                        patient_insurance_id: insForm.patient_insurance_id ? Number(insForm.patient_insurance_id) : null,
                      });
                      await loadVisit();
                      setFeedback({ type: 'success', message: 'Visit payer & insurance snapshot saved cleanly.' });
                    } catch (err) {
                      setError(getApiErrorMessage(err, 'Failed to update visit insurance.'));
                    } finally {
                      setSavingFin(false);
                    }
                  }}
                  className="grid grid-cols-1 gap-2 sm:grid-cols-3 items-end border-b border-slate-100 pb-3"
                >
                  <select value={insForm.payer_type} onChange={(e) => setInsForm((p) => ({ ...p, payer_type: e.target.value }))} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
                    <option value="self_pay">Self-Pay</option>
                    <option value="shared_payment">Shared Payment (Insurance + Copay)</option>
                    <option value="insurance">Full Insurance</option>
                    <option value="institutional_sponsor">Institutional Sponsor</option>
                    <option value="approved_credit">Approved Credit</option>
                  </select>
                  <select value={insForm.patient_insurance_id} onChange={(e) => setInsForm((p) => ({ ...p, patient_insurance_id: e.target.value }))} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
                    <option value="">— No Policy —</option>
                    {patientPolicies.map((pl) => (
                      <option key={pl.id} value={pl.id}>{pl.insurer_name} · {pl.card_number} ({pl.eligibility_status})</option>
                    ))}
                  </select>
                  <button type="submit" disabled={savingFin} className="rounded-lg bg-blue-600 px-3 py-1.5 font-semibold text-white hover:bg-blue-700">
                    Confirm Payer
                  </button>
                </form>
              )}

              {coverageData?.estimate && (
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-lg bg-slate-50 p-2">
                    <p className="text-[11px] text-slate-500">Pending Gross</p>
                    <p className="font-bold text-slate-900">{formatRwf(coverageData.estimate.gross_total)}</p>
                  </div>
                  <div className="rounded-lg bg-blue-50 p-2">
                    <p className="text-[11px] text-blue-700">Insurer Est.</p>
                    <p className="font-bold text-blue-800">{formatRwf(coverageData.estimate.insurance_total)}</p>
                  </div>
                  <div className="rounded-lg bg-amber-50 p-2">
                    <p className="text-[11px] text-amber-800">Patient Est.</p>
                    <p className="font-bold text-amber-900">{formatRwf(coverageData.estimate.patient_total)}</p>
                  </div>
                </div>
              )}
            </div>
          )}

          {canRecordNursingProc && !isTerminal && (
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4 text-xs">
              <div>
                <h2 className="text-sm font-bold text-slate-900">Billable Nursing &amp; Clinical Procedures</h2>
                <p className="text-slate-500">
                  Routine triage vitals never generate charges. Order each billable procedure so Cashier can invoice and collect its individual patient responsibility before completion.
                </p>
              </div>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!procForm.service_id) return;
                  setSavingFin(true);
                  setError(null);
                  try {
                    await recordNursingProcedure(visit.id, {
                      service_id: Number(procForm.service_id),
                      mode: 'order',
                      quantity: Number(procForm.quantity || 1),
                      notes: procForm.notes.trim() || undefined,
                    });
                    setProcForm((p) => ({ ...p, quantity: '1', notes: '' }));
                    await loadVisit();
                    setFeedback({ type: 'success', message: 'Nursing procedure ordered and queued for individual payment clearance.' });
                  } catch (err) {
                    setError(getApiErrorMessage(err, 'Failed to order nursing procedure.'));
                  } finally {
                    setSavingFin(false);
                  }
                }}
                className="space-y-2.5"
              >
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <select required value={procForm.service_id} onChange={(e) => setProcForm((p) => ({ ...p, service_id: e.target.value }))} className="sm:col-span-2 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
                    <option value="">— Select Nursing/Procedure Service —</option>
                    {nursingServices.map((s) => (
                      <option key={s.id} value={s.id}>{s.name} ({s.service_type})</option>
                    ))}
                  </select>
                  <input type="number" min="1" max="50" value={procForm.quantity} onChange={(e) => setProcForm((p) => ({ ...p, quantity: e.target.value }))} className="rounded-lg border border-slate-300 px-2.5 py-1.5" />
                </div>
                <input value={procForm.notes} onChange={(e) => setProcForm((p) => ({ ...p, notes: e.target.value }))} placeholder="Procedure notes (e.g. sterile dressing changed)..." className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5" />
                <div className="flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    disabled={savingFin || !procForm.service_id}
                    onClick={async () => {
                      setSavingFin(true);
                      setError(null);
                      try {
                        await recordNursingProcedure(visit.id, {
                          service_id: Number(procForm.service_id),
                          mode: 'deliver',
                          quantity: Number(procForm.quantity || 1),
                          notes: procForm.notes.trim() || undefined,
                        });
                        setProcForm((p) => ({ ...p, quantity: '1', notes: '' }));
                        await loadVisit();
                        setFeedback({ type: 'success', message: 'Billable nursing procedure completed.' });
                      } catch (err) {
                        setError(getApiErrorMessage(err, 'Payment clearance required before delivering procedure.'));
                      } finally {
                        setSavingFin(false);
                      }
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                  >
                    Deliver Directly
                  </button>
                  <button type="submit" disabled={savingFin || nursingServices.length === 0} className="rounded-lg bg-blue-600 px-3.5 py-1.5 font-semibold text-white hover:bg-blue-700 disabled:opacity-60">
                    Order Procedure for Billing
                  </button>
                </div>
              </form>

              {(gateSummary?.service_orders || []).filter((o) => ['nursing', 'procedure'].includes(o.service_type)).length > 0 && (
                <div className="border-t border-slate-100 pt-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="font-semibold text-slate-900">Ordered Nursing Procedures</h3>
                    {canOpenBilling && (
                      <Link to={`/billing?visit_id=${visit.id}`} className="text-blue-600 font-semibold hover:underline">
                        Invoice &amp; Collect Payment →
                      </Link>
                    )}
                  </div>
                  <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                    {(gateSummary?.service_orders || [])
                      .filter((o) => ['nursing', 'procedure'].includes(o.service_type))
                      .map((ord) => (
                        <div key={ord.id} className="p-2.5 space-y-1">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-slate-900">
                              #{ord.id} {ord.service_name} (×{ord.quantity || 1})
                            </span>
                            <div className="flex items-center gap-1.5">
                              <PaymentGateBadge status={ord.payment_gate_status} />
                              <StatusBadge label={ord.status} tone={ord.status === 'done' ? 'emerald' : 'amber'} />
                            </div>
                          </div>
                          <div className="text-[11px] text-slate-600 flex flex-wrap gap-3">
                            <span>Patient Share: <strong>{formatRwf(ord.patient_responsibility)}</strong></span>
                            <span>Insurer Share: <strong>{formatRwf(ord.insurer_responsibility)}</strong></span>
                            <span>Paid: <strong>{formatRwf(ord.patient_paid)}</strong></span>
                          </div>
                          {!ord.cleared && ord.status !== 'done' && ord.block_reason && (
                            <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1">
                              {ord.block_reason}
                            </p>
                          )}
                          {ord.status !== 'done' && ord.status !== 'cancelled' && (
                            <div className="flex justify-end pt-1">
                              <button
                                type="button"
                                disabled={savingFin || !ord.cleared}
                                title={!ord.cleared ? 'Blocked until this specific procedure has individual payment clearance' : 'Complete cleared procedure'}
                                onClick={async () => {
                                  setSavingFin(true);
                                  setError(null);
                                  try {
                                    await completeServiceOrderProcedure(ord.id, { visit_id: visit.id });
                                    await loadVisit();
                                    setFeedback({ type: 'success', message: `Completed procedure "${ord.service_name}".` });
                                  } catch (err) {
                                    setError(getApiErrorMessage(err, 'Failed to complete procedure.'));
                                  } finally {
                                    setSavingFin(false);
                                  }
                                }}
                                className="rounded-lg bg-emerald-600 px-3 py-1 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed"
                              >
                                {ord.cleared ? 'Complete Procedure' : 'Blocked — Awaiting Payment'}
                              </button>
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

      {/* Stage 8: Individual Service Payment Clearance & Clinician Emergency Exception */}
      {gateSummary && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Universal Service-Level Payment Clearance</h2>
              <p className="text-slate-500">Each billable service requires its own invoice and payment clearance. Paying one service never clears another.</p>
            </div>
            <div className="flex items-center gap-2">
              {canOpenBilling && (
                <Link
                  to={`/billing?visit_id=${visit.id}`}
                  className="rounded-lg bg-blue-600 px-3 py-1.5 font-semibold text-white hover:bg-blue-700"
                >
                  Invoice &amp; Collect Payment
                </Link>
              )}
              <button
                type="button"
                onClick={loadVisit}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50"
              >
                Refresh Status
              </button>
            </div>
          </div>

          {gateSummary.consultation_gate && gateSummary.consultation_gate.mode !== 'non_billable' && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <div className="font-semibold text-slate-900">
                  {canOpenBilling
                    ? `Configured Consultation: ${gateSummary.consultation_gate.label}`
                    : 'Consultation Clinical Clearance'}
                </div>
                {canOpenBilling ? (
                  <>
                    <div className="text-[11px] text-slate-600">
                      Patient Share: <strong>{formatRwf(gateSummary.consultation_gate.patient_responsibility)}</strong> · Insurer Share: <strong>{formatRwf(gateSummary.consultation_gate.insurer_responsibility)}</strong> · Paid: <strong>{formatRwf(gateSummary.consultation_gate.patient_paid)}</strong>
                    </div>
                    {!gateSummary.consultation_gate.cleared && gateSummary.consultation_gate.block_reason && (
                      <div className="text-[11px] text-amber-800">{gateSummary.consultation_gate.block_reason}</div>
                    )}
                  </>
                ) : (
                  <div className="text-[11px] text-slate-700">
                    {deriveClinicalClearance(gateSummary.consultation_gate).message}
                  </div>
                )}
              </div>
              {canOpenBilling ? (
                <PaymentGateBadge status={gateSummary.consultation_gate.status} />
              ) : (
                <ClinicalClearanceBadge gate={gateSummary.consultation_gate} />
              )}
            </div>
          )}

          {canAuthorizeEmergency && !isTerminal && !gateSummary.visit?.is_emergency_exception && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!emergReason.trim() || emergReason.trim().length < 5) return;
                setSavingFin(true);
                setError(null);
                try {
                  await authorizeEmergencyException(visit.id, emergReason.trim());
                  setEmergReason('');
                  await loadVisit();
                  setFeedback({ type: 'success', message: 'Emergency clinical exception authorized and logged for financial follow-up.' });
                } catch (err) {
                  setError(getApiErrorMessage(err, 'Failed to authorize emergency exception.'));
                } finally {
                  setSavingFin(false);
                }
              }}
              className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3"
            >
              <input
                type="text"
                required
                minLength={5}
                value={emergReason}
                onChange={(e) => setEmergReason(e.target.value)}
                placeholder="Document clinical emergency reason (clinician authorization only)..."
                className="flex-1 min-w-[240px] rounded-lg border border-rose-200 px-3 py-1.5 text-xs"
              />
              <button
                type="submit"
                disabled={savingFin}
                className="rounded-lg bg-rose-600 px-3 py-1.5 font-semibold text-white hover:bg-rose-700 disabled:opacity-60"
              >
                Authorize Emergency Exception
              </button>
            </form>
          )}
        </div>
      )}

      {/* Record Triage Modal */}
      <RecordTriageModal
        open={triageOpen}
        visit={visit}
        onClose={() => setTriageOpen(false)}
        onSuccess={async (res) => {
          setTriageOpen(false);
          if (res?.visit) {
            setVisit(res.visit);
          } else {
            await loadVisit();
          }
          setFeedback({ type: 'success', message: 'Nursing triage & vital signs saved.' });
        }}
      />
    </div>
  );
}
