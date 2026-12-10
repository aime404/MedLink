import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CalendarCheck2, History, Search, X } from 'lucide-react';
import { getPatientHistory, listPatients } from '../../services/patientsService';
import {
  getVisitOptions,
  listEligibleAppointments,
  openVisit,
} from '../../services/visitsService';
import {
  PAYER_TYPES,
  VISIT_TYPES,
  formatPayerType,
  validateOpenVisitInput,
} from '../../utils/visitsHelpers';

export default function OpenVisitModal({
  open,
  fixedPatient = null,
  onClose,
  onSuccess,
}) {
  const [patients, setPatients] = useState([]);
  const [patientQuery, setPatientQuery] = useState('');
  const [selectedPatient, setSelectedPatient] = useState(null);

  const [departments, setDepartments] = useState([]);
  const [clinicians, setClinicians] = useState([]);
  const [services, setServices] = useState([]);
  const [payerTypes, setPayerTypes] = useState(PAYER_TYPES);
  const [patientInsurances, setPatientInsurances] = useState([]);
  const [appointments, setAppointments] = useState([]);
  const [previousVisits, setPreviousVisits] = useState([]);

  const [visitSource, setVisitSource] = useState('walk_in');
  const [appointmentId, setAppointmentId] = useState('');
  const [visitType, setVisitType] = useState('OPD');
  const [serviceId, setServiceId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [assignedDoctorId, setAssignedDoctorId] = useState('');
  const [payerType, setPayerType] = useState('self_pay');
  const [patientInsuranceId, setPatientInsuranceId] = useState('');
  const [initialQueueStatus, setInitialQueueStatus] = useState('waiting_triage');
  const [handoffNotes, setHandoffNotes] = useState('');
  const [isNewCase, setIsNewCase] = useState(true);

  const [loadingRefs, setLoadingRefs] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState(null);
  const [activeConflictVisit, setActiveConflictVisit] = useState(null);

  useEffect(() => {
    if (!open) return;
    setSelectedPatient(fixedPatient || null);
    setPatientQuery(fixedPatient ? `${fixedPatient.full_name} (${fixedPatient.patient_no})` : '');
    setVisitSource('walk_in');
    setAppointmentId('');
    setVisitType('OPD');
    setServiceId('');
    setAssignedDoctorId('');
    setPayerType('self_pay');
    setPatientInsuranceId('');
    setInitialQueueStatus('waiting_triage');
    setHandoffNotes('');
    setIsNewCase(true);
    setPatientInsurances([]);
    setPreviousVisits([]);
    setErrorMessage(null);
    setActiveConflictVisit(null);

    let active = true;
    setLoadingRefs(true);
    Promise.all([
      getVisitOptions(fixedPatient?.id ? { patient_id: fixedPatient.id } : {}),
      fixedPatient ? Promise.resolve({ patients: [fixedPatient] }) : listPatients({ limit: 25 }),
    ])
      .then(([opts, patData]) => {
        if (!active) return;
        const depts = opts?.departments || [];
        setDepartments(depts);
        setClinicians(opts?.clinicians || []);
        setServices(opts?.services || []);
        if (Array.isArray(opts?.payer_types) && opts.payer_types.length > 0) {
          setPayerTypes(opts.payer_types);
        }
        setPatientInsurances(opts?.patient_insurances || []);
        setDepartmentId(depts[0]?.id ? String(depts[0].id) : '');
        setPatients(patData?.patients || []);
      })
      .catch((err) => {
        if (!active) return;
        setErrorMessage(err?.response?.data?.error?.message || 'Failed to load visit options.');
      })
      .finally(() => {
        if (active) setLoadingRefs(false);
      });

    return () => {
      active = false;
    };
  }, [open, fixedPatient]);

  // Search patients when selecting patient inside queue view
  useEffect(() => {
    if (!open || fixedPatient) return undefined;
    const timer = setTimeout(async () => {
      try {
        const res = await listPatients({ search: patientQuery.trim(), limit: 20 });
        setPatients(res?.patients || []);
      } catch {
        // Ignore transient search error
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [open, fixedPatient, patientQuery]);

  // Load eligible appointments, active insurance policies, and recent previous visits
  useEffect(() => {
    if (!open || !selectedPatient?.id) {
      setAppointments([]);
      setPatientInsurances([]);
      setPreviousVisits([]);
      setPatientInsuranceId('');
      return;
    }
    let active = true;
    Promise.all([
      listEligibleAppointments({ patient_id: selectedPatient.id }).catch(() => ({ appointments: [] })),
      getVisitOptions({ patient_id: selectedPatient.id }).catch(() => ({ patient_insurances: [] })),
      getPatientHistory(selectedPatient.id).catch(() => null),
    ]).then(([apptRes, optRes, histRes]) => {
      if (!active) return;
      setAppointments(apptRes?.appointments || []);
      const insList = optRes?.patient_insurances || [];
      setPatientInsurances(insList);
      setPatientInsuranceId((prev) =>
        insList.some((i) => String(i.id) === prev) ? prev : ''
      );
      setPreviousVisits((histRes?.visits || []).slice(0, 3));
    });
    return () => {
      active = false;
    };
  }, [open, selectedPatient]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, submitting, onClose]);

  if (!open) return null;

  const handleSelectAppointment = (apptIdStr) => {
    setAppointmentId(apptIdStr);
    const appt = appointments.find((a) => String(a.id) === apptIdStr);
    if (appt) {
      if (appt.department_id) setDepartmentId(String(appt.department_id));
      if (appt.doctor_id) setAssignedDoctorId(String(appt.doctor_id));
      if (appt.service_id) setServiceId(String(appt.service_id));
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErrorMessage(null);
    setActiveConflictVisit(null);

    const payload = {
      patient_id: selectedPatient?.id ? Number(selectedPatient.id) : null,
      visit_source: visitSource,
      appointment_id:
        visitSource === 'appointment' && appointmentId ? Number(appointmentId) : null,
      visit_type: visitType,
      service_id: serviceId ? Number(serviceId) : null,
      department_id: departmentId ? Number(departmentId) : null,
      assigned_doctor_id: assignedDoctorId ? Number(assignedDoctorId) : null,
      payer_type: payerType || 'self_pay',
      patient_insurance_id:
        (payerType === 'insurance' || payerType === 'shared_payment') && patientInsuranceId
          ? Number(patientInsuranceId)
          : null,
      handoff_notes: handoffNotes.trim() || null,
      is_new_case: Boolean(isNewCase),
      initial_queue_status: initialQueueStatus,
    };

    const validationErr = validateOpenVisitInput(payload);
    if (validationErr) {
      setErrorMessage(validationErr);
      return;
    }

    setSubmitting(true);
    try {
      const created = await openVisit(payload);
      if (onSuccess) {
        onSuccess(created);
      }
    } catch (err) {
      const errObj = err?.response?.data?.error;
      setErrorMessage(errObj?.message || err?.message || 'Failed to open visit.');
      if (errObj?.code === 'ACTIVE_VISIT_EXISTS' && errObj?.details?.active_visit) {
        setActiveConflictVisit(errObj.details.active_visit);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="open-visit-modal-title"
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
            <h2 id="open-visit-modal-title" className="text-base font-semibold text-slate-900">
              Open Patient Visit
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Register a walk-in encounter or check in a scheduled appointment into the live queue.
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
          {/* Patient Selection */}
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Patient <span className="text-red-500">*</span>
            </label>
            {fixedPatient ? (
              <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-3.5 py-2.5 text-xs">
                <p className="font-semibold text-slate-900">
                  {fixedPatient.full_name}{' '}
                  <span className="font-mono text-blue-700">({fixedPatient.patient_no})</span>
                </p>
                <p className="text-slate-600">
                  {fixedPatient.sex === 'F' ? 'Female' : 'Male'} · DOB: {fixedPatient.date_of_birth}
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="search"
                    value={patientQuery}
                    onChange={(e) => setPatientQuery(e.target.value)}
                    placeholder="Filter patients by name, ID (PAT-...), or phone..."
                    className="block w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <select
                  aria-label="Select patient"
                  value={selectedPatient?.id || ''}
                  onChange={(e) => {
                    const pat = patients.find((p) => String(p.id) === e.target.value) || null;
                    setSelectedPatient(pat);
                    setAppointmentId('');
                  }}
                  disabled={submitting}
                  className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="">-- Select Registered Patient --</option>
                  {patients.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.patient_no} — {p.full_name} ({p.sex}, {p.date_of_birth})
                    </option>
                  ))}
                </select>
              </div>
            )}

            {selectedPatient && previousVisits.length > 0 && (
              <div className="mt-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
                <p className="font-semibold text-slate-700 flex items-center gap-1.5">
                  <History className="h-3.5 w-3.5 text-slate-500" />
                  Returning Patient — Recent Previous Visits (preserved)
                </p>
                <ul className="mt-1 space-y-0.5 text-[11px] text-slate-600">
                  {previousVisits.map((pv) => (
                    <li key={pv.id} className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        <code className="font-semibold text-slate-800">{pv.visit_no}</code> ·{' '}
                        {pv.visit_type} ({pv.status}) — {pv.department_name || 'General'}
                      </span>
                      <span className="text-slate-400">
                        {pv.created_at ? String(pv.created_at).slice(0, 10) : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {/* Visit Source Toggle: Walk-in vs Appointment Check-In */}
          <div>
            <span className="block text-xs font-medium text-slate-700 mb-2">
              Intake Mode <span className="text-red-500">*</span>
            </span>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => {
                  setVisitSource('walk_in');
                  setAppointmentId('');
                  setInitialQueueStatus('waiting_triage');
                }}
                className={`rounded-xl border px-3.5 py-2.5 text-left text-xs transition-colors ${
                  visitSource === 'walk_in'
                    ? 'border-blue-500 bg-blue-50 text-blue-900 font-semibold'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                Walk-In Registration
                <span className="block font-normal text-[11px] text-slate-500">
                  Direct arrival at reception / emergency
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setVisitSource('appointment');
                  setInitialQueueStatus('checked_in');
                }}
                className={`rounded-xl border px-3.5 py-2.5 text-left text-xs transition-colors ${
                  visitSource === 'appointment'
                    ? 'border-blue-500 bg-blue-50 text-blue-900 font-semibold'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span className="inline-flex items-center gap-1">
                  <CalendarCheck2 className="h-3.5 w-3.5" />
                  Appointment Check-In
                </span>
                <span className="block font-normal text-[11px] text-slate-500">
                  {selectedPatient
                    ? `${appointments.length} eligible appointment(s)`
                    : 'Select a patient first'}
                </span>
              </button>
            </div>
          </div>

          {/* Appointment Picker if appointment mode */}
          {visitSource === 'appointment' && (
            <div>
              <label htmlFor="visit-appt-select" className="block text-xs font-medium text-slate-700">
                Scheduled / Confirmed Appointment <span className="text-red-500">*</span>
              </label>
              {appointments.length === 0 ? (
                <p className="mt-1 rounded-lg border border-dashed border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-500">
                  No eligible un-checked-in appointments found for this patient. Switch to Walk-In Registration if needed.
                </p>
              ) : (
                <select
                  id="visit-appt-select"
                  value={appointmentId}
                  onChange={(e) => handleSelectAppointment(e.target.value)}
                  disabled={submitting}
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="">-- Select Appointment --</option>
                  {appointments.map((a) => (
                    <option key={a.id} value={a.id}>
                      #{a.id} · {a.appointment_date} · {a.department_name || 'Department'} (
                      {a.status})
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          {/* Visit Classification, Department, Initial Queue Stage */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="visit-type-select" className="block text-xs font-medium text-slate-700">
                Service / Visit Type <span className="text-red-500">*</span>
              </label>
              <select
                id="visit-type-select"
                value={visitType}
                onChange={(e) => setVisitType(e.target.value)}
                disabled={submitting}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {VISIT_TYPES.map((vt) => (
                  <option key={vt} value={vt}>
                    {vt === 'OPD'
                      ? 'OPD — Outpatient'
                      : vt === 'IPD'
                      ? 'IPD — Inpatient Follow-up'
                      : 'EMERGENCY — Emergency Intake'}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="visit-dept-select" className="block text-xs font-medium text-slate-700">
                Responsible Department <span className="text-red-500">*</span>
              </label>
              <select
                id="visit-dept-select"
                value={departmentId}
                onChange={(e) => setDepartmentId(e.target.value)}
                disabled={submitting || loadingRefs}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="">-- Select Active Department --</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.type})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="visit-queue-stage" className="block text-xs font-medium text-slate-700">
                Initial Queue Stage
              </label>
              <select
                id="visit-queue-stage"
                value={initialQueueStatus}
                onChange={(e) => setInitialQueueStatus(e.target.value)}
                disabled={submitting}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="waiting_triage">Send to Nursing Triage (Waiting Triage)</option>
                <option value="checked_in">Checked In at Reception</option>
                <option value="waiting_reception">Waiting Reception Processing</option>
              </select>
            </div>

            <div>
              <label htmlFor="visit-doc-select" className="block text-xs font-medium text-slate-700">
                Assigned Clinician (Optional)
              </label>
              <select
                id="visit-doc-select"
                value={assignedDoctorId}
                onChange={(e) => setAssignedDoctorId(e.target.value)}
                disabled={submitting || loadingRefs}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="">Assign after triage / Unassigned</option>
                {clinicians.map((doc) => (
                  <option key={doc.id} value={doc.id}>
                    Dr. {doc.full_name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="visit-service-select" className="block text-xs font-medium text-slate-700">
                Configured Service (Optional)
              </label>
              <select
                id="visit-service-select"
                value={serviceId}
                onChange={(e) => setServiceId(e.target.value)}
                disabled={submitting || loadingRefs}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="">General Intake / Determine in Clinical Stage</option>
                {services.map((svc) => (
                  <option key={svc.id} value={svc.id}>
                    {svc.name} ({svc.category})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="visit-payer-select" className="block text-xs font-medium text-slate-700">
                Payer Category
              </label>
              <select
                id="visit-payer-select"
                value={payerType}
                onChange={(e) => {
                  const next = e.target.value;
                  setPayerType(next);
                  if (next !== 'insurance' && next !== 'shared_payment') {
                    setPatientInsuranceId('');
                  }
                }}
                disabled={submitting}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {payerTypes.map((pt) => (
                  <option key={pt} value={pt}>
                    {formatPayerType(pt)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {(payerType === 'insurance' || payerType === 'shared_payment') && (
            <div>
              <label htmlFor="visit-insurance-select" className="block text-xs font-medium text-slate-700">
                Patient Active Insurance Policy
              </label>
              <select
                id="visit-insurance-select"
                value={patientInsuranceId}
                onChange={(e) => setPatientInsuranceId(e.target.value)}
                disabled={submitting}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="">
                  {patientInsurances.length === 0
                    ? 'No active insurance policy recorded on profile'
                    : '-- Select Insurance Policy (Optional) --'}
                </option>
                {patientInsurances.map((ins) => {
                  const insurerLabel = ins.insurer_name || ins.provider_name || 'Insurer';
                  const cardLabel = ins.card_number || ins.policy_number || `Policy #${ins.id}`;
                  const coveredPct =
                    ins.coverage_percent !== undefined && ins.coverage_percent !== null
                      ? ins.coverage_percent
                      : Math.max(0, 100 - Number(ins.copay_percent || 0));
                  return (
                    <option key={ins.id} value={ins.id}>
                      {insurerLabel} · {cardLabel} ({coveredPct}% covered)
                    </option>
                  );
                })}
              </select>
            </div>
          )}

          {visitType === 'EMERGENCY' && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-900">
              <strong>Emergency Priority Policy:</strong> Emergency cases bypass routine payment
              gating and are prioritized for immediate clinical stabilization.
            </div>
          )}

          <div>
            <label htmlFor="visit-handoff-notes" className="block text-xs font-medium text-slate-700">
              Intake & Department Handoff Notes (Optional)
            </label>
            <input
              id="visit-handoff-notes"
              type="text"
              maxLength={255}
              value={handoffNotes}
              onChange={(e) => setHandoffNotes(e.target.value)}
              disabled={submitting}
              placeholder="e.g., Referred from front desk for acute respiratory review..."
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
            <input
              type="checkbox"
              checked={isNewCase}
              onChange={(e) => setIsNewCase(e.target.checked)}
              disabled={submitting}
              className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
            />
            Mark as New Clinical Case (check off for follow-up visits)
          </label>

          {/* Active visit conflict deep link */}
          {activeConflictVisit && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
              <span className="flex items-center gap-1.5">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                Active visit <code>{activeConflictVisit.visit_no}</code> ({activeConflictVisit.status}) already exists.
              </span>
              <Link
                to={`/visits/${activeConflictVisit.id}`}
                onClick={onClose}
                className="font-semibold text-blue-700 hover:underline"
              >
                Open Active Visit →
              </Link>
            </div>
          )}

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
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-blue-700 disabled:opacity-60"
            >
              {submitting ? 'Opening Visit...' : 'Open Visit'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
