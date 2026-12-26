import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  CalendarCheck2,
  CalendarClock,
  CalendarPlus,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Eye,
  History,
  RefreshCw,
  Search,
  UserX,
  X,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasAnyPermission, hasPermission } from '../utils/permissions';
import { listPatients } from '../services/patientsService';
import {
  cancelAppointment,
  checkInAppointment,
  createAppointment,
  getAppointmentById,
  getAppointmentOptions,
  listAppointments,
  updateAppointment,
} from '../services/appointmentsService';
import StatCard from '../components/common/StatCard';
import StatusBadge from '../components/common/StatusBadge';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import EmptyState from '../components/common/EmptyState';
import Pagination from '../components/common/Pagination';
import GoogleCalendarSyncPanel from '../components/appointments/GoogleCalendarSyncPanel';
import { formatDateTime, formatNumber } from '../utils/formatters';
import { PAYER_TYPE_LABELS, VISIT_TYPES } from '../utils/visitsHelpers';
import {
  APPOINTMENT_STATUS_META,
  canCancelAppointment,
  canCheckInAppointment,
  canRescheduleOrConfirm,
  formatAppointmentSlot,
  getAppointmentBadgeProps,
  validateAppointmentFormInput,
} from '../utils/appointmentsHelpers';

function getApiErrorMessage(err, fallback) {
  return err?.response?.data?.error?.message || err?.message || fallback;
}

function AppointmentFormModal({
  open,
  mode,
  appointment,
  departments = [],
  doctors = [],
  services = [],
  submitting,
  errorMessage,
  onClose,
  onSubmit,
}) {
  const isReschedule = mode === 'edit' && Boolean(appointment);
  const [patientQuery, setPatientQuery] = useState('');
  const [patients, setPatients] = useState([]);
  const [patientId, setPatientId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [doctorId, setDoctorId] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [appointmentDate, setAppointmentDate] = useState('');
  const [appointmentTime, setAppointmentTime] = useState('');
  const [status, setStatus] = useState('scheduled');
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');
  const [validationError, setValidationError] = useState(null);

  useEffect(() => {
    if (!open) return;
    setValidationError(null);
    if (isReschedule && appointment) {
      setPatientId(appointment.patient_id ? String(appointment.patient_id) : '');
      setDepartmentId(appointment.department_id ? String(appointment.department_id) : '');
      setDoctorId(appointment.doctor_id ? String(appointment.doctor_id) : '');
      setServiceId(appointment.service_id ? String(appointment.service_id) : '');
      setAppointmentDate(appointment.appointment_date || new Date().toISOString().slice(0, 10));
      setAppointmentTime(appointment.appointment_time || '');
      setStatus(appointment.status || 'scheduled');
      setReason(appointment.reason || '');
      setNotes(appointment.notes || '');
    } else {
      setPatientId(appointment?.patient_id ? String(appointment.patient_id) : '');
      setPatientQuery('');
      setDepartmentId(departments[0]?.id ? String(departments[0].id) : '');
      setDoctorId('');
      setServiceId('');
      setAppointmentDate(new Date().toISOString().slice(0, 10));
      setAppointmentTime('09:00');
      setStatus('scheduled');
      setReason('');
      setNotes('');
    }
  }, [open, isReschedule, appointment, departments]);

  useEffect(() => {
    if (!open || isReschedule) return undefined;
    const timer = setTimeout(async () => {
      try {
        const res = await listPatients({ search: patientQuery.trim(), limit: 25 });
        setPatients(res?.patients || []);
      } catch {
        // Ignore transient search errors
      }
    }, 200);
    return () => clearTimeout(timer);
  }, [open, isReschedule, patientQuery]);

  if (!open) return null;

  const handleSubmit = (e) => {
    e.preventDefault();
    const payload = {
      patient_id: patientId ? Number(patientId) : null,
      department_id: departmentId ? Number(departmentId) : null,
      doctor_id: doctorId ? Number(doctorId) : null,
      service_id: serviceId ? Number(serviceId) : null,
      appointment_date: appointmentDate.trim(),
      appointment_time: appointmentTime.trim() || null,
      status,
      reason: reason.trim() || null,
      notes: notes.trim() || null,
    };

    const err = validateAppointmentFormInput(payload);
    if (err) {
      setValidationError(err);
      return;
    }
    setValidationError(null);
    onSubmit(payload);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="appt-form-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px]"
        onClick={() => !submitting && onClose()}
        aria-hidden="true"
      />
      <div className="relative z-10 flex max-h-[90vh] w-full max-w-xl flex-col rounded-2xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-6 py-4">
          <div>
            <h2 id="appt-form-modal-title" className="text-base font-semibold text-slate-900">
              {isReschedule
                ? `Reschedule / Update ${appointment.appointment_no}`
                : 'Schedule Patient Appointment'}
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              {isReschedule
                ? 'Updates date, time, clinician, or status with automatic slot-conflict checking and audit history.'
                : 'Double-bookings for the same patient or exact doctor time slot are prevented automatically. Duty rosters are not auto-generated.'}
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

        <form onSubmit={handleSubmit} className="overflow-y-auto px-6 py-5 space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Patient <span className="text-red-500">*</span>
            </label>
            {isReschedule ? (
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
                <p className="font-semibold text-slate-900">
                  {appointment.patient_name}{' '}
                  <span className="font-mono text-blue-700">({appointment.patient_no})</span>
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
                    placeholder="Filter patients by name, Patient ID (PAT-...), or phone..."
                    className="block w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <select
                  id="appt-patient-select"
                  value={patientId}
                  onChange={(e) => setPatientId(e.target.value)}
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
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="appt-dept-select" className="block text-xs font-medium text-slate-700">
                Department <span className="text-red-500">*</span>
              </label>
              <select
                id="appt-dept-select"
                value={departmentId}
                onChange={(e) => setDepartmentId(e.target.value)}
                disabled={submitting}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="">-- Select Department --</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="appt-doc-select" className="block text-xs font-medium text-slate-700">
                Requested Clinician (Optional)
              </label>
              <select
                id="appt-doc-select"
                value={doctorId}
                onChange={(e) => setDoctorId(e.target.value)}
                disabled={submitting}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="">Any available clinician</option>
                {doctors.map((doc) => (
                  <option key={doc.id} value={doc.id}>
                    Dr. {doc.full_name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="appt-date-input" className="block text-xs font-medium text-slate-700">
                Appointment Date <span className="text-red-500">*</span>
              </label>
              <input
                id="appt-date-input"
                type="date"
                value={appointmentDate}
                min={new Date().toISOString().slice(0, 10)}
                onChange={(e) => setAppointmentDate(e.target.value)}
                disabled={submitting}
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label htmlFor="appt-time-input" className="block text-xs font-medium text-slate-700">
                Time Slot (Optional)
              </label>
              <input
                id="appt-time-input"
                type="time"
                value={appointmentTime}
                onChange={(e) => setAppointmentTime(e.target.value)}
                disabled={submitting}
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label htmlFor="appt-service-select" className="block text-xs font-medium text-slate-700">
                Configured Service (Optional)
              </label>
              <select
                id="appt-service-select"
                value={serviceId}
                onChange={(e) => setServiceId(e.target.value)}
                disabled={submitting}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="">General consultation / TBD at intake</option>
                {services.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.service_type})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="appt-status-select" className="block text-xs font-medium text-slate-700">
                Booking Status
              </label>
              <select
                id="appt-status-select"
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                disabled={submitting}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="scheduled">Scheduled</option>
                <option value="confirmed">Confirmed</option>
                {isReschedule && <option value="no_show">No-Show</option>}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="appt-reason-input" className="block text-xs font-medium text-slate-700">
              Booking Reason
            </label>
            <input
              id="appt-reason-input"
              type="text"
              maxLength={255}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              disabled={submitting}
              placeholder="e.g. Antenatal follow-up, post-lab review..."
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div>
            <label htmlFor="appt-notes-input" className="block text-xs font-medium text-slate-700">
              Reception Notes
            </label>
            <textarea
              id="appt-notes-input"
              rows={2}
              maxLength={2000}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              disabled={submitting}
              placeholder="Optional instructions or reminder preferences..."
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {(validationError || errorMessage) && (
            <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
              {validationError || errorMessage}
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
              {submitting
                ? 'Saving...'
                : isReschedule
                ? 'Save Changes'
                : 'Book Appointment'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function AppointmentCheckInModal({
  open,
  appointment,
  departments = [],
  doctors = [],
  services = [],
  submitting,
  errorMessage,
  onClose,
  onConfirm,
}) {
  const [visitType, setVisitType] = useState('OPD');
  const [departmentId, setDepartmentId] = useState('');
  const [assignedDoctorId, setAssignedDoctorId] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [payerType, setPayerType] = useState('self_pay');
  const [initialQueueStatus, setInitialQueueStatus] = useState('waiting_triage');
  const [handoffNotes, setHandoffNotes] = useState('');

  useEffect(() => {
    if (!open || !appointment) return;
    setVisitType('OPD');
    setDepartmentId(appointment.department_id ? String(appointment.department_id) : departments[0]?.id ? String(departments[0].id) : '');
    setAssignedDoctorId(appointment.doctor_id ? String(appointment.doctor_id) : '');
    setServiceId(appointment.service_id ? String(appointment.service_id) : '');
    setPayerType('self_pay');
    setInitialQueueStatus('waiting_triage');
    setHandoffNotes('');
  }, [open, appointment, departments]);

  if (!open || !appointment) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="appt-checkin-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px]"
        onClick={() => !submitting && onClose()}
        aria-hidden="true"
      />
      <div className="relative z-10 w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="appt-checkin-modal-title" className="text-base font-semibold text-slate-900">
              Check In Appointment {appointment.appointment_no}
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              {appointment.patient_name} ({appointment.patient_no}) · Opens a linked visit and places the patient in the queue.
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

        <form
          onSubmit={(e) => {
            e.preventDefault();
            onConfirm({
              visit_type: visitType,
              department_id: departmentId ? Number(departmentId) : null,
              assigned_doctor_id: assignedDoctorId ? Number(assignedDoctorId) : null,
              service_id: serviceId ? Number(serviceId) : null,
              payer_type: payerType,
              initial_queue_status: initialQueueStatus,
              handoff_notes: handoffNotes.trim() || null,
            });
          }}
          className="mt-4 space-y-4"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="checkin-vtype" className="block text-xs font-medium text-slate-700">
                Visit Type
              </label>
              <select
                id="checkin-vtype"
                value={visitType}
                onChange={(e) => setVisitType(e.target.value)}
                disabled={submitting}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700"
              >
                {VISIT_TYPES.map((vt) => (
                  <option key={vt} value={vt}>
                    {vt}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="checkin-payer" className="block text-xs font-medium text-slate-700">
                Payer Category
              </label>
              <select
                id="checkin-payer"
                value={payerType}
                onChange={(e) => setPayerType(e.target.value)}
                disabled={submitting}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700"
              >
                {Object.entries(PAYER_TYPE_LABELS).map(([k, lbl]) => (
                  <option key={k} value={k}>
                    {lbl}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="checkin-dept" className="block text-xs font-medium text-slate-700">
                Department
              </label>
              <select
                id="checkin-dept"
                value={departmentId}
                onChange={(e) => setDepartmentId(e.target.value)}
                disabled={submitting}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700"
              >
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="checkin-doc" className="block text-xs font-medium text-slate-700">
                Clinician
              </label>
              <select
                id="checkin-doc"
                value={assignedDoctorId}
                onChange={(e) => setAssignedDoctorId(e.target.value)}
                disabled={submitting}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700"
              >
                <option value="">Assign at triage / Unassigned</option>
                {doctors.map((doc) => (
                  <option key={doc.id} value={doc.id}>
                    Dr. {doc.full_name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="checkin-srv" className="block text-xs font-medium text-slate-700">
                Configured Service
              </label>
              <select
                id="checkin-srv"
                value={serviceId}
                onChange={(e) => setServiceId(e.target.value)}
                disabled={submitting}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700"
              >
                <option value="">Consultation / Standard intake</option>
                {services.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="checkin-stage" className="block text-xs font-medium text-slate-700">
                Initial Queue Stage
              </label>
              <select
                id="checkin-stage"
                value={initialQueueStatus}
                onChange={(e) => setInitialQueueStatus(e.target.value)}
                disabled={submitting}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700"
              >
                <option value="waiting_triage">Waiting Triage</option>
                <option value="checked_in">Checked In at Reception</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="checkin-handoff" className="block text-xs font-medium text-slate-700">
              Reception Handoff Note (Optional)
            </label>
            <input
              id="checkin-handoff"
              type="text"
              maxLength={255}
              value={handoffNotes}
              onChange={(e) => setHandoffNotes(e.target.value)}
              disabled={submitting}
              placeholder="e.g. Arrived with previous lab results for review"
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
            />
          </div>

          {errorMessage && (
            <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
              {errorMessage}
            </p>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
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
              className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
            >
              {submitting ? 'Checking In...' : 'Check In & Open Visit'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function AppointmentDetailModal({ open, loading, appointment, errorMessage, onClose }) {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="appt-detail-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <div className="relative z-10 flex max-h-[85vh] w-full max-w-2xl flex-col rounded-2xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-6 py-4">
          <div>
            <h2 id="appt-detail-modal-title" className="text-base font-semibold text-slate-900">
              {appointment ? `Appointment ${appointment.appointment_no}` : 'Appointment Details'}
            </h2>
            {appointment && (
              <p className="mt-1 text-xs text-slate-500">
                {appointment.patient_name} ({appointment.patient_no}) ·{' '}
                {formatAppointmentSlot(appointment.appointment_date, appointment.appointment_time)}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="overflow-y-auto px-6 py-5 space-y-5 text-xs">
          {loading ? (
            <div className="py-8">
              <LoadingSpinner label="Loading appointment audit trail..." />
            </div>
          ) : errorMessage ? (
            <ErrorState title="Could not load details" message={errorMessage} />
          ) : appointment ? (
            <>
              <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:grid-cols-3">
                <div>
                  <p className="text-slate-500">Status</p>
                  <div className="mt-1">
                    <StatusBadge {...getAppointmentBadgeProps(appointment.status)} />
                  </div>
                </div>
                <div>
                  <p className="text-slate-500">Department</p>
                  <p className="mt-1 font-semibold text-slate-900">{appointment.department_name || '—'}</p>
                </div>
                <div>
                  <p className="text-slate-500">Clinician</p>
                  <p className="mt-1 font-semibold text-slate-900">
                    {appointment.doctor_name ? `Dr. ${appointment.doctor_name}` : 'Unassigned'}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Service</p>
                  <p className="mt-1 font-medium text-slate-800">{appointment.service_name || 'Standard Booking'}</p>
                </div>
                <div>
                  <p className="text-slate-500">Linked Visit</p>
                  <p className="mt-1 font-mono font-semibold text-blue-700">
                    {appointment.linked_visit_id ? (
                      <Link to={`/visits/${appointment.linked_visit_id}`} onClick={onClose} className="hover:underline">
                        {appointment.linked_visit_no}
                      </Link>
                    ) : (
                      'Not checked in'
                    )}
                  </p>
                </div>
                <div>
                  <p className="text-slate-500">Reason</p>
                  <p className="mt-1 text-slate-800">{appointment.reason || '—'}</p>
                </div>
                {appointment.cancellation_reason && (
                  <div className="col-span-full rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-800">
                    <strong>Cancellation Reason:</strong> {appointment.cancellation_reason}
                  </div>
                )}
              </div>

              <div>
                <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5 mb-2">
                  <History className="h-4 w-4 text-blue-600" />
                  Rescheduling & Audit History ({appointment.audit_history?.length || 0})
                </h3>
                {!appointment.audit_history || appointment.audit_history.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-4 py-4 text-slate-500">
                    No audit entries recorded for this legacy booking yet.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {appointment.audit_history.map((entry) => (
                      <div key={entry.id} className="rounded-lg border border-slate-200 bg-white px-3.5 py-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-900">
                            {entry.action.toUpperCase()} by {entry.actor_name}
                          </span>
                          <span className="text-[11px] text-slate-400">{formatDateTime(entry.created_at)}</span>
                        </div>
                        {entry.reason && <p className="mt-1 text-slate-700">{entry.reason}</p>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export default function AppointmentsPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const canCreate = hasAnyPermission(user, ['appointments.create', 'appointments.manage']);
  const canUpdate = hasAnyPermission(user, ['appointments.update', 'appointments.manage']);
  const canCancel = hasAnyPermission(user, ['appointments.cancel', 'appointments.manage']);
  const canCheckIn = hasPermission(user, 'visits.create');

  const [appointments, setAppointments] = useState([]);
  const [summary, setSummary] = useState({
    scheduled: 0,
    confirmed: 0,
    checked_in: 0,
    completed: 0,
    cancelled: 0,
    no_show: 0,
    total: 0,
  });
  const [pagination, setPagination] = useState({ page: 1, limit: 20, total: 0, total_pages: 1 });
  const [departments, setDepartments] = useState([]);
  const [doctors, setDoctors] = useState([]);
  const [services, setServices] = useState([]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [feedback, setFeedback] = useState(null);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [doctorFilter, setDoctorFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);

  const [formModal, setFormModal] = useState({ open: false, mode: 'create', appointment: null });
  const [formSubmitting, setFormSubmitting] = useState(false);
  const [formError, setFormError] = useState(null);

  const [checkInTarget, setCheckInTarget] = useState(null);
  const [checkInSubmitting, setCheckInSubmitting] = useState(false);
  const [checkInError, setCheckInError] = useState(null);

  const [cancelTarget, setCancelTarget] = useState(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState(null);

  const [detailModal, setDetailModal] = useState({
    open: false,
    loading: false,
    data: null,
    error: null,
  });

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [listData, optsData] = await Promise.all([
        listAppointments({
          search,
          status: statusFilter,
          department_id: departmentFilter,
          doctor_id: doctorFilter,
          date_from: dateFrom,
          date_to: dateTo,
          page,
          limit: 20,
        }),
        getAppointmentOptions(),
      ]);
      setAppointments(listData?.appointments || []);
      setSummary(listData?.summary || {});
      setPagination(listData?.pagination || { page: 1, limit: 20, total: 0, total_pages: 1 });
      setDepartments(optsData?.departments || []);
      setDoctors(optsData?.doctors || []);
      setServices(optsData?.services || []);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Could not load appointments schedule.'));
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, departmentFilter, doctorFilter, dateFrom, dateTo, page]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEffect(() => {
    if (searchParams.get('action') === 'book' && canCreate) {
      const prefillPatId = searchParams.get('patient_id');
      setFormError(null);
      setFormModal({
        open: true,
        mode: 'create',
        appointment: prefillPatId ? { patient_id: Number(prefillPatId) } : null,
      });
      searchParams.delete('action');
      searchParams.delete('patient_id');
      setSearchParams(searchParams, { replace: true });
    }
  }, [searchParams, setSearchParams, canCreate]);

  const handleOpenDetail = async (apptId) => {
    setDetailModal({ open: true, loading: true, data: null, error: null });
    try {
      const data = await getAppointmentById(apptId);
      setDetailModal({ open: true, loading: false, data, error: null });
    } catch (err) {
      setDetailModal({
        open: true,
        loading: false,
        data: null,
        error: getApiErrorMessage(err, 'Failed to load appointment details.'),
      });
    }
  };

  const handleFormSubmit = async (payload) => {
    setFormSubmitting(true);
    setFormError(null);
    try {
      if (formModal.mode === 'edit' && formModal.appointment) {
        const updated = await updateAppointment(formModal.appointment.id, payload);
        setFeedback(`Appointment ${updated.appointment_no} updated.`);
      } else {
        const created = await createAppointment(payload);
        setFeedback(
          `Appointment ${created.appointment_no} scheduled for ${created.patient_name}.`
        );
      }
      setFormModal({ open: false, mode: 'create', appointment: null });
      await fetchData();
    } catch (err) {
      setFormError(getApiErrorMessage(err, 'Failed to save appointment.'));
    } finally {
      setFormSubmitting(false);
    }
  };

  const handleQuickStatus = async (appt, nextStatus) => {
    setError(null);
    try {
      const updated = await updateAppointment(appt.id, {
        status: nextStatus,
        audit_reason: `Status changed to ${nextStatus} from Appointments workspace`,
      });
      setFeedback(`Appointment ${updated.appointment_no} marked as ${nextStatus.replace('_', ' ')}.`);
      await fetchData();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to update appointment status.'));
    }
  };

  const handleConfirmCancel = async (e) => {
    e.preventDefault();
    if (!cancelTarget) return;
    if (cancelReason.trim().length < 3) {
      setCancelError('Enter a cancellation reason (at least 3 characters).');
      return;
    }
    setCancelling(true);
    setCancelError(null);
    try {
      const cancelled = await cancelAppointment(cancelTarget.id, {
        reason: cancelReason.trim(),
      });
      setFeedback(`Appointment ${cancelled.appointment_no} cancelled.`);
      setCancelTarget(null);
      setCancelReason('');
      await fetchData();
    } catch (err) {
      setCancelError(getApiErrorMessage(err, 'Failed to cancel appointment.'));
    } finally {
      setCancelling(false);
    }
  };

  const handleCheckInSubmit = async (payload) => {
    if (!checkInTarget) return;
    setCheckInSubmitting(true);
    setCheckInError(null);
    try {
      const res = await checkInAppointment(checkInTarget.id, payload);
      setCheckInTarget(null);
      setFeedback(
        `Appointment ${res.appointment.appointment_no} checked in — Visit ${res.visit.visit_no} (${res.visit.queue_number}) opened.`
      );
      await fetchData();
    } catch (err) {
      setCheckInError(getApiErrorMessage(err, 'Failed to check in appointment.'));
    } finally {
      setCheckInSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Appointments & Scheduling</h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Schedule patient bookings, confirm or reschedule slots safely, inspect audit logs, and check patients directly into visits.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/visits"
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            <ClipboardCheck className="h-4 w-4 text-slate-500" />
            Visits & Queue
          </Link>
          <button
            type="button"
            onClick={fetchData}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {canCreate && (
            <button
              type="button"
              onClick={() => {
                setFormError(null);
                setFormModal({ open: true, mode: 'create', appointment: null });
              }}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-blue-700"
            >
              <CalendarPlus className="h-4 w-4" />
              Book Appointment
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            <span>{feedback}</span>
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

      {/* KPI Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <StatCard label="Total Bookings" value={formatNumber(summary.total)} icon={CalendarClock} tone="blue" />
        <StatCard label="Scheduled" value={formatNumber(summary.scheduled)} icon={CalendarPlus} tone="indigo" />
        <StatCard label="Confirmed" value={formatNumber(summary.confirmed)} icon={CalendarCheck2} tone="emerald" />
        <StatCard
          label="Checked In / Done"
          value={formatNumber((summary.checked_in || 0) + (summary.completed || 0))}
          icon={ClipboardCheck}
          tone="amber"
        />
        <StatCard
          label="Cancelled / No-Show"
          value={`${formatNumber(summary.cancelled)} / ${formatNumber(summary.no_show)}`}
          icon={UserX}
          tone="red"
        />
      </div>

      {/* Filters */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search Appointment #, Patient ID, Name, or Phone..."
              className="block w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter appointment status"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700"
            >
              <option value="">All Statuses</option>
              {Object.entries(APPOINTMENT_STATUS_META).map(([key, meta]) => (
                <option key={key} value={key}>
                  {meta.label}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter appointment department"
              value={departmentFilter}
              onChange={(e) => {
                setDepartmentFilter(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700"
            >
              <option value="">All Departments</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter appointment doctor"
              value={doctorFilter}
              onChange={(e) => {
                setDoctorFilter(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700"
            >
              <option value="">All Clinicians</option>
              {doctors.map((doc) => (
                <option key={doc.id} value={doc.id}>
                  Dr. {doc.full_name}
                </option>
              ))}
            </select>

            <input
              type="date"
              aria-label="From date"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700"
            />
            <input
              type="date"
              aria-label="To date"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700"
            />
          </div>
        </div>
      </div>

      {hasPermission(user, 'calendar.google.sync') && (
        <GoogleCalendarSyncPanel canConnect={hasPermission(user, 'calendar.google.connect')} />
      )}

      {/* Appointments Table */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        {loading ? (
          <div className="py-12">
            <LoadingSpinner label="Loading appointments schedule..." />
          </div>
        ) : error ? (
          <div className="p-6">
            <ErrorState title="Could not load appointments" message={error} onRetry={fetchData} />
          </div>
        ) : appointments.length === 0 ? (
          <EmptyState
            title="No appointments match filters"
            description="Adjust filters or book a new appointment for a registered patient."
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-5 py-3.5">Booking & Slot</th>
                    <th className="px-5 py-3.5">Patient</th>
                    <th className="px-5 py-3.5">Department & Clinician</th>
                    <th className="px-5 py-3.5">Status</th>
                    <th className="px-5 py-3.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {appointments.map((appt) => {
                    const badge = getAppointmentBadgeProps(appt.status);
                    return (
                      <tr key={appt.id} className="hover:bg-slate-50/70">
                        <td className="px-5 py-3.5 text-xs">
                          <p className="font-mono font-semibold text-blue-700">{appt.appointment_no}</p>
                          <p className="font-medium text-slate-800">
                            {formatAppointmentSlot(appt.appointment_date, appt.appointment_time)}
                          </p>
                          {appt.linked_visit_id && (
                            <Link
                              to={`/visits/${appt.linked_visit_id}`}
                              className="inline-block font-mono text-[11px] text-emerald-700 hover:underline"
                            >
                              Visit: {appt.linked_visit_no}
                            </Link>
                          )}
                        </td>

                        <td className="px-5 py-3.5 text-xs">
                          {appt.patient_id ? (
                            <>
                              <Link
                                to={`/patients/${appt.patient_id}`}
                                className="text-sm font-semibold text-slate-900 hover:text-blue-600"
                              >
                                {appt.patient_name}
                              </Link>
                              <p className="font-mono text-[11px] text-slate-500">
                                {appt.patient_no} {appt.patient_phone ? `· ${appt.patient_phone}` : ''}
                              </p>
                            </>
                          ) : (
                            <span className="text-slate-500">Unlinked patient</span>
                          )}
                        </td>

                        <td className="px-5 py-3.5 text-xs">
                          <p className="font-medium text-slate-800">{appt.department_name || '—'}</p>
                          <p className="text-slate-500">
                            {appt.doctor_name ? `Dr. ${appt.doctor_name}` : 'Clinician unassigned'}
                          </p>
                          {appt.reason && (
                            <p className="mt-0.5 text-[11px] text-slate-400 truncate max-w-xs" title={appt.reason}>
                              {appt.reason}
                            </p>
                          )}
                        </td>

                        <td className="px-5 py-3.5">
                          <StatusBadge label={badge.label} tone={badge.tone} />
                        </td>

                        <td className="px-5 py-3.5">
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleOpenDetail(appt.id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            >
                              <Eye className="h-3.5 w-3.5" />
                              Details
                            </button>

                            {canUpdate && appt.status === 'scheduled' && (
                              <button
                                type="button"
                                onClick={() => handleQuickStatus(appt, 'confirmed')}
                                className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100"
                              >
                                <Check className="h-3.5 w-3.5" />
                                Confirm
                              </button>
                            )}

                            {canUpdate && canRescheduleOrConfirm(appt) && (
                              <button
                                type="button"
                                onClick={() => {
                                  setFormError(null);
                                  setFormModal({ open: true, mode: 'edit', appointment: appt });
                                }}
                                className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100"
                              >
                                <CalendarClock className="h-3.5 w-3.5" />
                                Reschedule
                              </button>
                            )}

                            {canCheckIn && canCheckInAppointment(appt) && (
                              <button
                                type="button"
                                onClick={() => {
                                  setCheckInError(null);
                                  setCheckInTarget(appt);
                                }}
                                className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
                              >
                                <ClipboardCheck className="h-3.5 w-3.5" />
                                Check In
                              </button>
                            )}

                            {appt.linked_visit_id && (
                              <button
                                type="button"
                                onClick={() => navigate(`/visits/${appt.linked_visit_id}`)}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                              >
                                View Visit
                              </button>
                            )}

                            {canCancel && canCancelAppointment(appt) && (
                              <button
                                type="button"
                                onClick={() => {
                                  setCancelError(null);
                                  setCancelReason('');
                                  setCancelTarget(appt);
                                }}
                                className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50"
                              >
                                <XCircle className="h-3.5 w-3.5" />
                                Cancel
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination
              page={pagination.page}
              limit={pagination.limit}
              total={pagination.total}
              totalPages={pagination.total_pages}
              onPageChange={setPage}
            />
          </>
        )}
      </div>

      {/* Create / Reschedule Modal */}
      <AppointmentFormModal
        open={formModal.open}
        mode={formModal.mode}
        appointment={formModal.appointment}
        departments={departments}
        doctors={doctors}
        services={services}
        submitting={formSubmitting}
        errorMessage={formError}
        onClose={() => !formSubmitting && setFormModal({ open: false, mode: 'create', appointment: null })}
        onSubmit={handleFormSubmit}
      />

      {/* Check-In to Visit Modal */}
      <AppointmentCheckInModal
        open={Boolean(checkInTarget)}
        appointment={checkInTarget}
        departments={departments}
        doctors={doctors}
        services={services}
        submitting={checkInSubmitting}
        errorMessage={checkInError}
        onClose={() => !checkInSubmitting && setCheckInTarget(null)}
        onConfirm={handleCheckInSubmit}
      />

      {/* Detail & Audit Modal */}
      <AppointmentDetailModal
        open={detailModal.open}
        loading={detailModal.loading}
        appointment={detailModal.data}
        errorMessage={detailModal.error}
        onClose={() => setDetailModal({ open: false, loading: false, data: null, error: null })}
      />

      {/* Cancel Appointment Reason Modal */}
      {cancelTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="cancel-appt-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px]"
            onClick={() => !cancelling && setCancelTarget(null)}
            aria-hidden="true"
          />
          <form
            onSubmit={handleConfirmCancel}
            className="relative z-10 w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl space-y-4"
          >
            <h2 id="cancel-appt-title" className="text-base font-semibold text-slate-900">
              Cancel Appointment {cancelTarget.appointment_no}
            </h2>
            <p className="text-xs text-slate-600">
              Provide a clear cancellation reason. Cancellation preserves the booking and records an audit entry.
            </p>
            <div>
              <label htmlFor="cancel-reason-input" className="block text-xs font-medium text-slate-700">
                Cancellation Reason <span className="text-red-500">*</span>
              </label>
              <input
                id="cancel-reason-input"
                type="text"
                maxLength={255}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="e.g. Patient requested postponement"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>
            {cancelError && (
              <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
                {cancelError}
              </p>
            )}
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={cancelling}
                onClick={() => setCancelTarget(null)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Keep Booking
              </button>
              <button
                type="submit"
                disabled={cancelling}
                className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-60"
              >
                {cancelling ? 'Cancelling...' : 'Confirm Cancellation'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
