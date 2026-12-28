import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import PatientDocumentsPanel from '../components/common/PatientDocumentsPanel';
import IpsSummaryPanel from '../components/common/IpsSummaryPanel';
import RecordCorrectionsPanel from '../components/common/RecordCorrectionsPanel';
import PatientImmunizationsPanel from '../components/patients/PatientImmunizationsPanel';
import {
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  ClipboardList,
  Droplets,
  ExternalLink,
  FileText,
  HeartPulse,
  Lock,
  MapPin,
  Pencil,
  Phone,
  Pill,
  Plus,
  QrCode,
  ShieldCheck,
  Star,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasAnyPermission, hasPermission } from '../utils/permissions';
import {
  addEmergencyContact,
  deleteEmergencyContact,
  getPatientById,
  getPatientHistory,
  updateEmergencyContact,
  updatePatient,
} from '../services/patientsService';
import {
  registerPatientInsurance,
  updatePatientInsuranceRegistration,
} from '../services/billingService';
import StatusBadge from '../components/common/StatusBadge';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import ConfirmationModal from '../components/common/ConfirmationModal';
import PatientFormModal from '../components/patients/PatientFormModal';
import OpenVisitModal from '../components/visits/OpenVisitModal';
import { formatDateTime, formatNumber, formatRwf } from '../utils/formatters';
import {
  formatPayerType,
  getQueueBadgeProps,
  getUrgencyBadgeProps,
  getVisitBadgeProps,
} from '../utils/visitsHelpers';
import { getConsultationBadgeProps, getDiagnosisTypeBadgeProps } from '../utils/consultationsHelpers';
import {
  NATIONALITY_LABELS,
  RELATIONSHIP_SUGGESTIONS,
  formatPatientAddress,
  hasClinicalAlerts,
  isDemoPatient,
  summarizeHistoryCounts,
  validateEmergencyContactInput,
} from '../utils/patientsHelpers';

function getApiErrorMessage(err, fallback) {
  return err?.response?.data?.error?.message || err?.message || fallback;
}

function EmergencyContactModal({
  open,
  mode,
  contact,
  submitting,
  errorMessage,
  onClose,
  onSubmit,
}) {
  const isEdit = mode === 'edit' && Boolean(contact);
  const [form, setForm] = useState({
    full_name: '',
    relationship: '',
    phone: '',
    alt_phone: '',
    address: '',
    notes: '',
    is_primary: false,
  });
  const [validationError, setValidationError] = useState(null);

  useEffect(() => {
    if (!open) return;
    if (isEdit && contact) {
      setForm({
        full_name: contact.full_name || '',
        relationship: contact.relationship || '',
        phone: contact.phone || '',
        alt_phone: contact.alt_phone || '',
        address: contact.address || '',
        notes: contact.notes || '',
        is_primary: Boolean(contact.is_primary),
      });
    } else {
      setForm({
        full_name: '',
        relationship: '',
        phone: '',
        alt_phone: '',
        address: '',
        notes: '',
        is_primary: false,
      });
    }
    setValidationError(null);
  }, [open, isEdit, contact]);

  if (!open) return null;

  const handleSubmit = (e) => {
    e.preventDefault();
    const err = validateEmergencyContactInput(form);
    if (err) {
      setValidationError(err);
      return;
    }
    onSubmit({
      full_name: form.full_name.trim(),
      relationship: form.relationship.trim(),
      phone: form.phone.trim(),
      alt_phone: form.alt_phone.trim() || null,
      address: form.address.trim() || null,
      notes: form.notes.trim() || null,
      is_primary: Boolean(form.is_primary),
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="ec-modal-title"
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
            <h2 id="ec-modal-title" className="text-base font-semibold text-slate-900">
              {isEdit ? 'Edit Emergency Contact' : 'Add Next-of-Kin / Emergency Contact'}
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Changes persist directly to MariaDB and are recorded in the audit trail.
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

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label htmlFor="modal-ec-name" className="block text-xs font-medium text-slate-700">
                Full Name <span className="text-red-500">*</span>
              </label>
              <input
                id="modal-ec-name"
                type="text"
                value={form.full_name}
                onChange={(e) => {
                  setForm((p) => ({ ...p, full_name: e.target.value }));
                  if (validationError) setValidationError(null);
                }}
                disabled={submitting}
                maxLength={150}
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label htmlFor="modal-ec-rel" className="block text-xs font-medium text-slate-700">
                Relationship <span className="text-red-500">*</span>
              </label>
              <input
                id="modal-ec-rel"
                list="modal-ec-rel-list"
                type="text"
                value={form.relationship}
                onChange={(e) => {
                  setForm((p) => ({ ...p, relationship: e.target.value }));
                  if (validationError) setValidationError(null);
                }}
                disabled={submitting}
                maxLength={60}
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <datalist id="modal-ec-rel-list">
                {RELATIONSHIP_SUGGESTIONS.map((rel) => (
                  <option key={rel} value={rel} />
                ))}
              </datalist>
            </div>

            <div>
              <label htmlFor="modal-ec-phone" className="block text-xs font-medium text-slate-700">
                Primary Phone <span className="text-red-500">*</span>
              </label>
              <input
                id="modal-ec-phone"
                type="text"
                value={form.phone}
                onChange={(e) => {
                  setForm((p) => ({ ...p, phone: e.target.value }));
                  if (validationError) setValidationError(null);
                }}
                disabled={submitting}
                maxLength={25}
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label htmlFor="modal-ec-alt" className="block text-xs font-medium text-slate-700">
                Alternate Phone
              </label>
              <input
                id="modal-ec-alt"
                type="text"
                value={form.alt_phone}
                onChange={(e) => setForm((p) => ({ ...p, alt_phone: e.target.value }))}
                disabled={submitting}
                maxLength={25}
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label htmlFor="modal-ec-addr" className="block text-xs font-medium text-slate-700">
                Address
              </label>
              <input
                id="modal-ec-addr"
                type="text"
                value={form.address}
                onChange={(e) => setForm((p) => ({ ...p, address: e.target.value }))}
                disabled={submitting}
                maxLength={150}
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div className="sm:col-span-2">
              <label htmlFor="modal-ec-notes" className="block text-xs font-medium text-slate-700">
                Notes
              </label>
              <input
                id="modal-ec-notes"
                type="text"
                value={form.notes}
                onChange={(e) => setForm((p) => ({ ...p, notes: e.target.value }))}
                disabled={submitting}
                maxLength={255}
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <label className="sm:col-span-2 flex items-center gap-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={form.is_primary}
                onChange={(e) => setForm((p) => ({ ...p, is_primary: e.target.checked }))}
                disabled={submitting}
                className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              Set as Primary Emergency Contact
            </label>
          </div>

          {(validationError || errorMessage) && (
            <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
              {validationError || errorMessage}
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
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
            >
              {submitting ? 'Saving...' : isEdit ? 'Save Contact' : 'Add Contact'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function PatientProfilePage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const canUpdate = hasPermission(user, 'patients.update');
  const canManageInsurance = hasPermission(user, 'patients.insurance.manage');
  const canVerifyInsurance =
    hasPermission(user, 'insurance.claims.approve') || hasPermission(user, 'billing.manage');
  const canOpenVisit = hasPermission(user, 'visits.create');
  const canBookAppointment = hasPermission(user, 'appointments.create');

  const [patient, setPatient] = useState(null);
  const [history, setHistory] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [activeTab, setActiveTab] = useState('contacts'); // 'contacts' | 'history'

  const [editOpen, setEditOpen] = useState(false);
  const [openVisitOpen, setOpenVisitOpen] = useState(false);
  const [editSubmitting, setEditSubmitting] = useState(false);
  const [editError, setEditError] = useState(null);

  const [contactModal, setContactModal] = useState({ open: false, mode: 'add', contact: null });
  const [contactSubmitting, setContactSubmitting] = useState(false);
  const [contactError, setContactError] = useState(null);

  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deletingContact, setDeletingContact] = useState(false);
  const [deleteContactError, setDeleteContactError] = useState(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [pat, hist] = await Promise.all([getPatientById(id), getPatientHistory(id)]);
      setPatient(pat);
      setHistory(hist);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Could not load patient profile.'));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleUpdatePatient = async (payload) => {
    setEditSubmitting(true);
    setEditError(null);
    let patientProfileSaved = false;
    try {
      const { insurance_capture: insuranceCapture, ...patientPayload } = payload;
      const updatedPatient = await updatePatient(id, patientPayload);
      patientProfileSaved = true;

      if (insuranceCapture && insuranceCapture.coverage_mode !== 'none') {
        const insurancePayload = {
          patient_id: updatedPatient.id,
          insurer_id: insuranceCapture.insurer_id,
          plan_id: insuranceCapture.plan_id,
          scheme_name: insuranceCapture.scheme_name,
          card_number: insuranceCapture.card_number || null,
          policy_number: insuranceCapture.policy_number,
          principal_name: insuranceCapture.principal_name,
          principal_member_number: insuranceCapture.principal_member_number,
          relationship_to_principal: insuranceCapture.relationship_to_principal,
          dependant_number: insuranceCapture.dependant_number,
          valid_from: insuranceCapture.valid_from,
          valid_to: insuranceCapture.valid_to,
          eligibility_status: insuranceCapture.eligibility_status,
        };

        if (insuranceCapture.policy_id) {
          await updatePatientInsuranceRegistration(
            insuranceCapture.policy_id,
            insurancePayload
          );
        } else {
          await registerPatientInsurance(insurancePayload);
        }
      }

      setEditOpen(false);
      setFeedback({
        type: 'success',
        message:
          insuranceCapture && insuranceCapture.coverage_mode !== 'none'
            ? 'Patient profile and insurance information updated.'
            : 'Patient demographics and clinical summary updated.',
      });
      await loadAll();
    } catch (err) {
      const message = getApiErrorMessage(err, 'Failed to update patient profile.');
      setEditError(
        patientProfileSaved
          ? `Patient profile was saved, but insurance information could not be updated: ${message}`
          : message
      );
    } finally {
      setEditSubmitting(false);
    }
  };

  const handleSaveContact = async (payload) => {
    setContactSubmitting(true);
    setContactError(null);
    try {
      if (contactModal.mode === 'add') {
        await addEmergencyContact(id, payload);
        setFeedback({ type: 'success', message: 'Next-of-kin / emergency contact added.' });
      } else if (contactModal.contact) {
        await updateEmergencyContact(id, contactModal.contact.id, payload);
        setFeedback({ type: 'success', message: 'Emergency contact updated.' });
      }
      setContactModal({ open: false, mode: 'add', contact: null });
      await loadAll();
    } catch (err) {
      setContactError(getApiErrorMessage(err, 'Failed to save emergency contact.'));
    } finally {
      setContactSubmitting(false);
    }
  };

  const handleMakePrimary = async (contact) => {
    try {
      await updateEmergencyContact(id, contact.id, { is_primary: true });
      setFeedback({ type: 'success', message: `${contact.full_name} set as primary contact.` });
      await loadAll();
    } catch (err) {
      setFeedback(null);
      setError(getApiErrorMessage(err, 'Could not update primary contact.'));
    }
  };

  const handleDeleteContact = async () => {
    if (!deleteTarget) return;
    setDeletingContact(true);
    setDeleteContactError(null);
    try {
      await deleteEmergencyContact(id, deleteTarget.id);
      setFeedback({ type: 'success', message: `Contact "${deleteTarget.full_name}" removed.` });
      setDeleteTarget(null);
      await loadAll();
    } catch (err) {
      setDeleteContactError(getApiErrorMessage(err, 'Could not delete contact.'));
    } finally {
      setDeletingContact(false);
    }
  };

  if (loading) {
    return (
      <div className="py-16">
        <LoadingSpinner label="Loading patient profile..." />
      </div>
    );
  }

  if (error || !patient) {
    return (
      <div className="space-y-4">
        <Link
          to="/patients"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-600 hover:underline"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Patient Directory
        </Link>
        <ErrorState title="Could not load patient" message={error || 'Patient not found.'} onRetry={loadAll} />
      </div>
    );
  }

  const counts = summarizeHistoryCounts(history);
  const demo = isDemoPatient(patient);
  const alertFlag = hasClinicalAlerts(patient);

  return (
    <div className="space-y-6">
      {/* Breadcrumb & Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <Link
            to="/patients"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 hover:underline mb-1"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Patient Directory
          </Link>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-bold text-slate-900">{patient.full_name}</h1>
            <StatusBadge label={patient.patient_no} tone="blue" />
            {demo && <StatusBadge label="Demonstration Record" tone="indigo" />}
            {patient.blood_group && <StatusBadge label={`Blood: ${patient.blood_group}`} tone="red" />}
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Registered {formatDateTime(patient.created_at)}
            {patient.created_by_name ? ` by ${patient.created_by_name}` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canBookAppointment && (
            <Link
              to={`/appointments?action=book&patient_id=${patient.id}`}
              className="inline-flex items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-4 py-2 text-sm font-semibold text-indigo-700 hover:bg-indigo-100"
            >
              <CalendarClock className="h-4 w-4" />
              Book Appointment
            </Link>
          )}
          {canOpenVisit && (
            <button
              type="button"
              onClick={() => setOpenVisitOpen(true)}
              className="inline-flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-100"
            >
              <ClipboardList className="h-4 w-4" />
              Open Visit
            </button>
          )}
          {canUpdate && (
            <button
              type="button"
              onClick={() => {
                setEditError(null);
                setEditOpen(true);
              }}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-blue-700"
            >
              <Pencil className="h-4 w-4" />
              Edit Demographics & Clinical Summary
            </button>
          )}
        </div>
      </div>

      {/* Feedback */}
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

      {/* Profile Overview Grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        {/* Identity & Demographics Card */}
        <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
          <h2 className="text-sm font-semibold text-slate-900">Demographics & Identification</h2>
          <dl className="grid grid-cols-1 gap-4 text-xs sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <dt className="text-slate-500">Sex & Age</dt>
              <dd className="mt-0.5 font-semibold text-slate-900">
                {patient.sex === 'F' ? 'Female' : 'Male'} · {patient.age_years ?? '—'} yrs
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Date of Birth</dt>
              <dd className="mt-0.5 font-semibold text-slate-900">{patient.date_of_birth}</dd>
            </div>
            <div>
              <dt className="text-slate-500">National ID / Passport</dt>
              <dd className="mt-0.5 font-mono font-semibold text-slate-900">
                {patient.national_id || 'Not recorded / Minor'}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Phone</dt>
              <dd className="mt-0.5 font-semibold text-slate-900">{patient.phone || '—'}</dd>
            </div>
            <div>
              <dt className="text-slate-500">Nationality Group</dt>
              <dd className="mt-0.5 font-semibold text-slate-900">
                {NATIONALITY_LABELS[patient.nationality_group] || patient.nationality_group}
              </dd>
            </div>
            <div>
              <dt className="text-slate-500">Catchment Area</dt>
              <dd className="mt-0.5 font-semibold text-slate-900">
                {patient.in_catchment_area ? 'Inside Catchment' : 'Out-of-Catchment'}
              </dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="flex items-center gap-1 text-slate-500">
                <MapPin className="h-3.5 w-3.5" />
                Residence (District / Sector / Cell / Village)
              </dt>
              <dd className="mt-0.5 font-semibold text-slate-900">{formatPatientAddress(patient)}</dd>
            </div>
            <div>
              <dt className="flex items-center gap-1 text-slate-500">
                <QrCode className="h-3.5 w-3.5" />
                QR Token Reference
              </dt>
              <dd className="mt-0.5 truncate font-mono text-[11px] text-slate-600" title={patient.qr_token || ''}>
                {patient.qr_token || '—'}
              </dd>
            </div>
          </dl>
        </div>

        {/* Clinical Baseline Card */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
              <HeartPulse className="h-4 w-4 text-red-500" />
              Clinical Summary
            </h2>
            {alertFlag && (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                <AlertTriangle className="h-3 w-3" />
                Alert
              </span>
            )}
          </div>
          <div className="space-y-3 text-xs">
            <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2">
              <span className="flex items-center gap-1.5 text-slate-600">
                <Droplets className="h-3.5 w-3.5 text-red-500" />
                Blood Group
              </span>
              <span className="font-semibold text-slate-900">{patient.blood_group || 'Unknown'}</span>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
              <p className="font-semibold text-slate-700">Known Allergies</p>
              <p className="mt-1 text-slate-600">{patient.allergies || 'None recorded'}</p>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
              <p className="font-semibold text-slate-700">Chronic Conditions</p>
              <p className="mt-1 text-slate-600">{patient.chronic_diseases || 'None recorded'}</p>
            </div>
          </div>
        </div>
      </div>

      {/* Section Tabs */}
      <div className="border-b border-slate-200 flex items-center gap-6">
        <button
          type="button"
          onClick={() => setActiveTab('contacts')}
          className={`pb-3 text-sm font-semibold border-b-2 transition-colors ${
            activeTab === 'contacts'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-slate-500 hover:text-slate-700'
          }`}
        >
          Next-of-Kin & Emergency Contacts ({formatNumber(patient.emergency_contacts?.length || 0)})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('history')}
          className={`pb-3 text-sm font-semibold border-b-2 transition-colors ${
            activeTab === 'history'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-slate-500 hover:text-slate-700'
          }`}
        >
          Clinical & Visit History ({formatNumber(counts.visits)} visits · {formatNumber(counts.appointments)} appts)
        </button>
      </div>

      {/* TAB 1: Next-of-Kin & Emergency Contacts */}
      {activeTab === 'contacts' && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Registered Emergency Contacts / Next-of-Kin
              </h2>
              <p className="text-xs text-slate-500">
                Walk-in emergency contacts saved in <code>patient_emergency_contacts</code> (independent of portal guardian login accounts).
              </p>
            </div>
            {canUpdate && (
              <button
                type="button"
                onClick={() => {
                  setContactError(null);
                  setContactModal({ open: true, mode: 'add', contact: null });
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Emergency Contact
              </button>
            )}
          </div>

          {!patient.emergency_contacts || patient.emergency_contacts.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-6 text-center text-xs text-slate-500">
              No emergency contacts or next-of-kin recorded yet for this patient.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {patient.emergency_contacts.map((c) => (
                <div
                  key={c.id}
                  className={`rounded-xl border p-4 space-y-2.5 ${
                    c.is_primary ? 'border-blue-200 bg-blue-50/40' : 'border-slate-200 bg-white'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-semibold text-slate-900">{c.full_name}</p>
                        {c.is_primary && <StatusBadge label="Primary" tone="blue" />}
                      </div>
                      <p className="text-xs font-medium text-slate-500">{c.relationship}</p>
                    </div>
                    {canUpdate && (
                      <div className="flex items-center gap-1">
                        {!c.is_primary && (
                          <button
                            type="button"
                            onClick={() => handleMakePrimary(c)}
                            title="Set as primary contact"
                            className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-slate-50 hover:text-blue-600"
                          >
                            <Star className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setContactError(null);
                            setContactModal({ open: true, mode: 'edit', contact: c });
                          }}
                          title="Edit contact"
                          className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-slate-50 hover:text-slate-700"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setDeleteContactError(null);
                            setDeleteTarget(c);
                          }}
                          title="Remove contact"
                          className="rounded-lg border border-red-200 bg-white p-1.5 text-red-500 hover:bg-red-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="space-y-1 text-xs text-slate-700">
                    <p className="flex items-center gap-1.5">
                      <Phone className="h-3.5 w-3.5 text-slate-400" />
                      <span>{c.phone}</span>
                      {c.alt_phone && <span className="text-slate-400">/ {c.alt_phone}</span>}
                    </p>
                    {c.address && (
                      <p className="flex items-center gap-1.5 text-slate-600">
                        <MapPin className="h-3.5 w-3.5 text-slate-400" />
                        <span>{c.address}</span>
                      </p>
                    )}
                    {c.notes && <p className="text-slate-500 italic">{c.notes}</p>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Patient History & Related Records */}
      {activeTab === 'history' && history && (
        <div className="space-y-5">
          {/* Visits & Admissions */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <ClipboardList className="h-4 w-4 text-blue-600" />
                Visits ({formatNumber(counts.visits)})
              </h3>
              {history.visits.length === 0 ? (
                <p className="text-xs text-slate-500">No outpatient, inpatient, or emergency visits recorded yet.</p>
              ) : (
                <div className="space-y-2.5">
                  {history.visits.map((v) => {
                    const vBadge = getVisitBadgeProps(v.status);
                    const qBadge = v.queue_status ? getQueueBadgeProps(v.queue_status) : null;
                    return (
                      <div key={v.id} className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <Link
                            to={`/visits/${v.id}`}
                            className="inline-flex items-center gap-1 font-mono font-semibold text-blue-700 hover:underline"
                          >
                            {v.visit_no} · {v.visit_type}
                            <ExternalLink className="h-3 w-3" />
                          </Link>
                          <div className="flex items-center gap-1.5">
                            {qBadge && <StatusBadge label={qBadge.label} tone={qBadge.tone} />}
                            <StatusBadge label={vBadge.label} tone={vBadge.tone} />
                          </div>
                        </div>
                        <p className="text-slate-600">
                          {v.department_name || 'Department unassigned'}
                          {v.service_name ? ` · ${v.service_name}` : ''}
                          {v.payer_type ? ` · ${formatPayerType(v.payer_type)}` : ''}
                          {v.queue_number ? ` · Queue ${v.queue_number}` : ''} · Triage: {v.triage_count}
                        </p>
                        {v.assigned_by_name && (
                          <p className="text-[11px] text-slate-500">
                            Assigned by {v.assigned_by_name}
                            {v.assigned_at ? ` · ${formatDateTime(v.assigned_at)}` : ''}
                          </p>
                        )}
                        <p className="text-[11px] text-slate-400">
                          Opened {formatDateTime(v.created_at)}
                        </p>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <CalendarClock className="h-4 w-4 text-indigo-600" />
                Appointments ({formatNumber(counts.appointments)})
              </h3>
              {history.appointments.length === 0 ? (
                <p className="text-xs text-slate-500">No scheduled or past appointments recorded yet.</p>
              ) : (
                <div className="space-y-2.5">
                  {history.appointments.map((a) => (
                    <div key={a.id} className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">
                          {a.appointment_no ? `${a.appointment_no} · ` : ''}
                          {a.appointment_date}
                          {a.appointment_time ? ` ${String(a.appointment_time).slice(0, 5)}` : ''}
                        </span>
                        <StatusBadge
                          label={a.status}
                          tone={
                            a.status === 'completed'
                              ? 'active'
                              : a.status === 'cancelled' || a.status === 'no_show'
                              ? 'red'
                              : 'amber'
                          }
                        />
                      </div>
                      <p className="text-slate-600">
                        {a.department_name || 'General'}
                        {a.service_name ? ` · ${a.service_name}` : ''}
                        {a.doctor_name ? ` · Dr. ${a.doctor_name}` : ''}
                      </p>
                      {a.reason && <p className="text-[11px] text-slate-500">{a.reason}</p>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Triage Vitals & Admissions */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <HeartPulse className="h-4 w-4 text-red-500" />
                Triage & Vitals ({formatNumber(counts.triage)})
              </h3>
              {history.triage_restricted ? (
                <div className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                  <Lock className="h-4 w-4 shrink-0 text-slate-400 mt-0.5" />
                  <span>
                    Triage vital signs require <code>triage.view</code> or <code>triage.record</code>.
                  </span>
                </div>
              ) : history.triage_records.length === 0 ? (
                <p className="text-xs text-slate-500">No triage vitals recorded yet.</p>
              ) : (
                <div className="space-y-2.5">
                  {history.triage_records.map((t) => {
                    const urgBadge = getUrgencyBadgeProps(t.urgency_category, t.urgent);
                    return (
                    <div key={t.id} className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <Link
                          to={`/visits/${t.visit_id}`}
                          className="font-mono font-semibold text-blue-700 hover:underline"
                        >
                          {t.visit_no}
                        </Link>
                        <div className="flex items-center gap-1.5">
                          <StatusBadge label={urgBadge.label} tone={urgBadge.tone} />
                          <span className="text-[11px] text-slate-400">{formatDateTime(t.created_at)}</span>
                        </div>
                      </div>
                      <p className="text-slate-700">
                        BP: {t.bp_systolic ?? '—'}/{t.bp_diastolic ?? '—'} · HR: {t.heart_rate ?? '—'} ·
                        Temp: {t.temperature ?? '—'}°C · SpO2: {t.spo2 ?? '—'}%
                        {t.pain_score !== null && t.pain_score !== undefined ? ` · Pain: ${t.pain_score}/10` : ''}
                      </p>
                      {t.referred_department_name && (
                        <p className="text-[11px] text-slate-500">
                          Referred Dept: {t.referred_department_name}
                        </p>
                      )}
                      {t.presenting_symptoms && (
                        <p className="text-slate-700">
                          <strong>Symptoms:</strong> {t.presenting_symptoms}
                        </p>
                      )}
                      {t.notes && <p className="text-slate-600 italic">{t.notes}</p>}
                    </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <UserCheck className="h-4 w-4 text-emerald-600" />
                Admissions & Insurances ({formatNumber(counts.admissions + counts.insurances)})
              </h3>
              {history.admissions.length === 0 && history.insurances.length === 0 ? (
                <p className="text-xs text-slate-500">No inpatient admissions or active insurance cards linked yet.</p>
              ) : (
                <div className="space-y-2.5 text-xs">
                  {history.admissions.map((adm) => (
                    <div key={`adm-${adm.id}`} className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">
                          {adm.ward_name || 'Ward'} · Bed {adm.bed_number || '—'}
                          {adm.visit_no ? ` (${adm.visit_no})` : ''}
                        </span>
                        <StatusBadge label={adm.status} tone={adm.status === 'admitted' ? 'blue' : 'emerald'} />
                      </div>
                      {adm.admission_reason && <p className="text-slate-700"><strong>Reason:</strong> {adm.admission_reason}</p>}
                      <p className="text-slate-500">
                        Admitted {formatDateTime(adm.admitted_at)}
                        {adm.admitting_doctor_name ? ` by Dr. ${adm.admitting_doctor_name}` : ''}
                      </p>
                      {adm.discharged_at && (
                        <div className="border-t border-slate-200 pt-1.5 mt-1 text-slate-700 space-y-0.5">
                          <p><strong>Discharged:</strong> {formatDateTime(adm.discharged_at)} {adm.discharge_doctor_name ? `by Dr. ${adm.discharge_doctor_name}` : ''}</p>
                          {adm.discharge_diagnosis && <p><strong>Discharge Dx:</strong> {adm.discharge_diagnosis}</p>}
                          {adm.discharge_summary && <p><strong>Summary:</strong> {adm.discharge_summary}</p>}
                          {adm.discharge_instructions && <p><strong>Instructions:</strong> {adm.discharge_instructions}</p>}
                        </div>
                      )}
                    </div>
                  ))}
                  {(history.bed_transfers || []).map((bt) => (
                    <div key={`bt-${bt.id}`} className="rounded-lg border border-indigo-100 bg-indigo-50/40 p-2.5 text-slate-700">
                      <span className="font-semibold text-indigo-900">
                        Bed Transfer: {bt.from_bed_number ? `Bed ${bt.from_bed_number}` : 'Initial'} → Bed {bt.to_bed_number} ({bt.to_ward_name})
                      </span>
                      <p className="text-[11px] text-slate-600">{bt.transfer_reason} · {formatDateTime(bt.transferred_at)}</p>
                    </div>
                  ))}
                  {history.insurances.map((ins) => (
                    <div key={`ins-${ins.id}`} className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">
                          {ins.insurer_name} · {ins.scheme_name || ins.plan_name || 'Plan not specified'}
                        </span>
                        <StatusBadge
                          label={ins.eligibility_status || 'pending'}
                          tone={ins.eligibility_status === 'verified' ? 'active' : 'amber'}
                        />
                      </div>
                      {history.insurance_details_restricted ? (
                        <p className="mt-1 text-slate-500">
                          Insurance identifiers are hidden for your role.
                        </p>
                      ) : (
                        <>
                          <p className="mt-1 text-slate-600">
                            Card <code>{ins.card_number || '—'}</code>
                            {ins.policy_number && <> · Policy <code>{ins.policy_number}</code></>}
                          </p>
                          {(ins.principal_member_number ||
                            ins.principal_name ||
                            ins.dependant_number ||
                            ins.relationship_to_principal !== 'self') && (
                            <p className="mt-1 text-slate-500">
                              {ins.principal_name && <>Principal: {ins.principal_name}</>}
                              {ins.principal_member_number &&
                                <> · Member <code>{ins.principal_member_number}</code></>}
                              {ins.relationship_to_principal &&
                                <> · Relationship: {ins.relationship_to_principal}</>}
                              {ins.dependant_number &&
                                <> · Beneficiary <code>{ins.dependant_number}</code></>}
                            </p>
                          )}
                          {(ins.valid_from || ins.valid_to) && (
                            <p className="mt-1 text-slate-500">
                              Coverage: {ins.valid_from || '—'} to {ins.valid_to || '—'}
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Prescriptions, Service Orders & Financial Invoices */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <Pill className="h-4 w-4 text-blue-600" />
                Prescriptions & Orders ({formatNumber(counts.prescriptions + counts.serviceOrders)})
              </h3>
              {history.prescriptions.length === 0 && history.service_orders.length === 0 ? (
                <p className="text-xs text-slate-500">No prescriptions or lab/imaging service orders recorded yet.</p>
              ) : (
                <div className="space-y-2 text-xs">
                  {history.prescriptions.map((pr) => {
                    const dispQty = Number(pr.dispensed_quantity || 0);
                    const totalQty = Number(pr.quantity || 0);
                    return (
                      <div key={`pr-${pr.id}`} className="rounded-lg border border-slate-200 p-2.5 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-slate-900">{pr.drug_name || 'Medication'}</span>
                          <StatusBadge
                            label={
                              pr.status === 'partially_dispensed'
                                ? 'Partially Dispensed'
                                : pr.status === 'dispensed'
                                  ? 'Dispensed'
                                  : pr.status === 'cancelled'
                                    ? 'Cancelled'
                                    : 'Pending Dispense'
                            }
                            tone={
                              pr.status === 'dispensed'
                                ? 'emerald'
                                : pr.status === 'partially_dispensed'
                                  ? 'indigo'
                                  : pr.status === 'cancelled'
                                    ? 'slate'
                                    : 'amber'
                            }
                          />
                        </div>
                        <p className="text-slate-600">
                          {pr.dose || ''} {pr.frequency || ''} · Qty: {totalQty} {pr.drug_unit || ''} · Dispensed:{' '}
                          <span className="font-semibold text-slate-800">
                            {dispQty}/{totalQty}
                          </span>
                          {pr.dispensed_by_name ? ` (by ${pr.dispensed_by_name})` : ''}
                        </p>
                      </div>
                    );
                  })}
                  {history.service_orders.map((so) => (
                    <div key={`so-${so.id}`} className="rounded-lg border border-slate-200 p-2.5 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">
                          {so.service_name || 'Order'}
                          {so.priority && so.priority !== 'routine' ? ` [${String(so.priority).toUpperCase()}]` : ''}
                        </span>
                        <StatusBadge
                          label={
                            so.workflow_stage === 'released' || so.status === 'done'
                              ? 'Released'
                              : so.status === 'cancelled'
                                ? 'Cancelled'
                                : (so.workflow_stage || so.status).replace(/_/g, ' ')
                          }
                          tone={
                            so.workflow_stage === 'released' || so.status === 'done'
                              ? 'emerald'
                              : so.status === 'cancelled' || so.workflow_stage === 'specimen_rejected'
                                ? 'red'
                                : 'amber'
                          }
                        />
                      </div>
                      {so.result_text && (
                        <p className="text-slate-700 bg-slate-50 rounded px-2 py-1 border border-slate-100">
                          {so.result_text}
                        </p>
                      )}
                      {(so.abnormal_flag === 'critical' || Number(so.amendment_count || 0) > 0) && (
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {so.abnormal_flag === 'critical' && (
                            <StatusBadge
                              label={so.critical_acknowledged_at ? 'Critical — Acknowledged' : 'Critical Finding'}
                              tone={so.critical_acknowledged_at ? 'emerald' : 'red'}
                            />
                          )}
                          {Number(so.amendment_count || 0) > 0 && (
                            <StatusBadge label={`Amended ×${so.amendment_count}`} tone="indigo" />
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <FileText className="h-4 w-4 text-amber-600" />
                Invoices & Billing Summary
              </h3>
              {history.billing_restricted ? (
                <div className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                  <Lock className="h-4 w-4 shrink-0 text-slate-400 mt-0.5" />
                  <span>
                    Billing history is restricted by role-based access control (<code>billing.manage</code> or{' '}
                    <code>reports.view</code> required).
                  </span>
                </div>
              ) : history.invoices.length === 0 ? (
                <p className="text-xs text-slate-500">No invoices generated for this patient yet.</p>
              ) : (
                <div className="space-y-2 text-xs">
                  {history.invoices.map((inv) => {
                    const canOpenBilling = hasAnyPermission(user, [
                      'finance.invoices.view',
                      'billing.manage',
                      'finance.payments.collect',
                    ]);
                    return (
                      <div key={inv.id} className="flex items-center justify-between rounded-lg border border-slate-200 p-3">
                        <div>
                          {canOpenBilling ? (
                            <Link to={`/billing/invoices/${inv.id}`} className="font-mono font-semibold text-blue-700 hover:underline">
                              {inv.invoice_no}
                            </Link>
                          ) : (
                            <p className="font-mono font-semibold text-slate-900">{inv.invoice_no}</p>
                          )}
                          <p className="text-slate-500">
                            Total: {formatRwf(inv.total_amount)} · Patient: {formatRwf(inv.patient_amount)}
                            {inv.balance_due !== undefined ? ` · Balance: ${formatRwf(inv.balance_due)}` : ''}
                          </p>
                        </div>
                        <StatusBadge label={inv.status} tone={inv.status === 'paid' ? 'active' : 'amber'} />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Doctor Consultations & Diagnoses */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <ClipboardList className="h-4 w-4 text-indigo-600" />
              Doctor Consultations & Diagnoses ({formatNumber(history.consultations?.length || 0)})
            </h3>
            {history.consultations_restricted ? (
              <div className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
                <Lock className="h-4 w-4 shrink-0 text-slate-400 mt-0.5" />
                <span>
                  Consultation notes and diagnoses require <code>consultations.view</code>.
                </span>
              </div>
            ) : !history.consultations || history.consultations.length === 0 ? (
              <p className="text-xs text-slate-500">No doctor consultations recorded for this patient yet.</p>
            ) : (
              <div className="space-y-3">
                {history.consultations.map((c) => {
                  const consBadge = getConsultationBadgeProps(c.status || 'draft');
                  return (
                  <div key={c.id} className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          to={`/doctor/visits/${c.visit_id}`}
                          className="font-mono font-semibold text-blue-700 hover:underline"
                        >
                          {c.visit_no} · Consultation #{c.id}
                        </Link>
                        <StatusBadge label={consBadge.label} tone={consBadge.tone} />
                      </div>
                      <span className="text-[11px] text-slate-500">
                        Dr. {c.doctor_name || c.doctor_id} · {formatDateTime(c.created_at)}
                      </span>
                    </div>
                    {c.complaints && (
                      <p className="text-slate-700">
                        <strong>Complaints:</strong> {c.complaints}
                      </p>
                    )}
                    {c.assessment && (
                      <p className="text-slate-700">
                        <strong>Assessment:</strong> {c.assessment}
                      </p>
                    )}
                    {c.clinical_notes && (
                      <p className="text-slate-700">
                        <strong>Notes:</strong> {c.clinical_notes}
                      </p>
                    )}
                    {c.treatment_plan && (
                      <p className="text-slate-700">
                        <strong>Treatment Plan:</strong> {c.treatment_plan}
                      </p>
                    )}
                    {c.followup_instructions && (
                      <p className="text-slate-600">
                        <strong>Follow-Up:</strong> {c.followup_instructions}
                      </p>
                    )}
                    {c.diagnoses && c.diagnoses.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {c.diagnoses.map((d) => {
                          const dBadge = getDiagnosisTypeBadgeProps(d.diagnosis_type);
                          return (
                            <StatusBadge
                              key={d.diagnosis_id}
                              label={`${d.name}${d.icd11_code ? ` [${d.icd11_code}]` : ''} · ${dBadge.label}${d.is_primary ? ' · Primary' : ''}`}
                              tone={d.is_primary ? 'blue' : dBadge.tone}
                            />
                          );
                        })}
                      </div>
                    )}
                  </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {/* Nursing Assessments, Care Plans & Shift Handovers */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <HeartPulse className="h-4 w-4 text-pink-600" />
                Nursing Care Plans, Assessments &amp; Handovers ({formatNumber(history.nursing_assessments?.length || 0)})
              </h3>
              {!history.nursing_assessments || history.nursing_assessments.length === 0 ? (
                <p className="text-xs text-slate-500">No nursing assessments, care plans, or shift handovers recorded yet.</p>
              ) : (
                <div className="space-y-2 text-xs">
                  {history.nursing_assessments.map((na) => (
                    <div key={`na-${na.id}`} className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold uppercase text-slate-900">
                          {String(na.assessment_type).replace(/_/g, ' ')}
                        </span>
                        <span className="text-[11px] text-slate-500">
                          {na.assessed_by_name} · {formatDateTime(na.assessed_at)}
                        </span>
                      </div>
                      <p className="text-slate-700">{na.findings}</p>
                      {na.care_plan && <p className="text-slate-600"><strong>Care Plan:</strong> {na.care_plan}</p>}
                      {Number(na.escalation_required) === 1 && (
                        <p className="text-red-700 font-semibold">
                          Escalated to clinician{na.escalated_to_doctor_name ? ` (Dr. ${na.escalated_to_doctor_name})` : ''}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Medication Administration Record (MAR) */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
              <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <Pill className="h-4 w-4 text-emerald-600" />
                Medication Administration Record — MAR ({formatNumber(history.mar_records?.length || 0)})
              </h3>
              {!history.mar_records || history.mar_records.length === 0 ? (
                <p className="text-xs text-slate-500">No administered medications recorded in MAR yet.</p>
              ) : (
                <div className="space-y-2 text-xs">
                  {history.mar_records.map((m) => (
                    <div key={`mar-${m.id}`} className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">
                          {m.drug_name} — {m.dose_given} ({m.route})
                        </span>
                        <StatusBadge
                          label={m.administration_status}
                          tone={m.administration_status === 'administered' ? 'emerald' : 'amber'}
                        />
                      </div>
                      {m.notes && <p className="text-slate-600">{m.notes}</p>}
                      <p className="text-[11px] text-slate-500">
                        By {m.administered_by_name} · {formatDateTime(m.administered_at)}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {/* Referrals & Consents */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">
                Referrals ({formatNumber(history.referrals?.length || 0)}) &amp; Informed Consents ({formatNumber(history.consents?.length || 0)})
              </h3>
              {(!history.referrals || history.referrals.length === 0) && (!history.consents || history.consents.length === 0) ? (
                <p className="text-xs text-slate-500">No internal/external referrals or procedure consents recorded yet.</p>
              ) : (
                <div className="space-y-2 text-xs">
                  {(history.referrals || []).map((r) => (
                    <div key={`ref-${r.id}`} className="rounded-lg border border-slate-200 p-2.5 space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">
                          Referral ({r.referral_scope}) → {r.to_department_name || r.receiving_facility || 'Destination'}
                        </span>
                        <StatusBadge label={r.transfer_status} tone={r.transfer_status === 'received' ? 'emerald' : 'blue'} />
                      </div>
                      <p className="text-slate-700">{r.reason}</p>
                      {r.followup_notes && <p className="text-emerald-700"><strong>Follow-Up:</strong> {r.followup_notes}</p>}
                    </div>
                  ))}
                  {(history.consents || []).map((c) => (
                    <div key={`con-${c.id}`} className="rounded-lg border border-slate-200 p-2.5 space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">
                          {c.consent_no} · {c.procedure_name}
                        </span>
                        <StatusBadge
                          label={c.consent_status}
                          tone={c.consent_status === 'consented' ? 'emerald' : 'red'}
                        />
                      </div>
                      <p className="text-slate-600">Signed by {c.patient_or_guardian_name} ({c.signature_method})</p>
                      {c.refusal_reason && <p className="text-red-700">Reason: {c.refusal_reason}</p>}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Medical Certificates & Clinical Incidents */}
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
              <h3 className="text-sm font-semibold text-slate-900">
                Medical Certificates ({formatNumber(history.certificates?.length || 0)}) &amp; Incidents ({formatNumber(history.incidents?.length || 0)})
              </h3>
              {(!history.certificates || history.certificates.length === 0) && (!history.incidents || history.incidents.length === 0) ? (
                <p className="text-xs text-slate-500">No medical certificates or patient-linked clinical incidents recorded.</p>
              ) : (
                <div className="space-y-2 text-xs">
                  {(history.certificates || []).map((cert) => (
                    <div key={`cert-${cert.id}`} className="rounded-lg border border-slate-200 p-2.5 flex items-center justify-between">
                      <div>
                        <p className="font-semibold text-slate-900">{cert.doc_ref} · {cert.cert_type}</p>
                        <p className="text-slate-500">Issued by Dr. {cert.doctor_name} · {formatDateTime(cert.issued_at)}</p>
                      </div>
                      <StatusBadge label="Issued" tone="emerald" />
                    </div>
                  ))}
                  {(history.incidents || []).map((inc) => (
                    <div key={`inc-${inc.id}`} className="rounded-lg border border-amber-200 bg-amber-50/40 p-2.5 space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">{inc.incident_no} · {inc.incident_type}</span>
                        <StatusBadge label={`${inc.severity} · ${inc.investigation_status}`} tone="amber" />
                      </div>
                      {inc.description && <p className="text-slate-700">{inc.description}</p>}
                      {!inc.investigation_restricted && inc.investigation_findings && (
                        <p className="text-indigo-800"><strong>Findings:</strong> {inc.investigation_findings}</p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <PatientDocumentsPanel patientId={patient.id} heading="Patient Documents & Clinical Attachments" />
          {hasPermission(user, 'ips.view') && (
            <IpsSummaryPanel
              patientId={patient.id}
              canManage={hasPermission(user, 'ips.manage')}
              canApprove={hasPermission(user, 'ips.approve')}
            />
          )}
          {hasPermission(user, 'records.correction.view') && (
            <RecordCorrectionsPanel
              patientId={patient.id}
              canRequest={hasPermission(user, 'records.correction.request')}
              canApprove={hasPermission(user, 'records.correction.approve')}
            />
          )}
        </div>
      )}

      {/* Edit Demographics Modal */}
      <PatientFormModal
        open={editOpen}
        mode="edit"
        patient={patient}
        canManageInsurance={canManageInsurance}
        canVerifyInsurance={canVerifyInsurance}
        submitting={editSubmitting}
        errorMessage={editError}
        onClose={() => !editSubmitting && setEditOpen(false)}
        onSubmit={handleUpdatePatient}
      />

      {/* Open Visit Modal (pre-bound to this patient) */}
      <OpenVisitModal
        open={openVisitOpen}
        fixedPatient={patient}
        onClose={() => setOpenVisitOpen(false)}
        onSuccess={(createdVisit) => {
          setOpenVisitOpen(false);
          navigate(`/visits/${createdVisit.id}`);
        }}
      />

      {/* Add / Edit Emergency Contact Modal */}
      <EmergencyContactModal
        open={contactModal.open}
        mode={contactModal.mode}
        contact={contactModal.contact}
        submitting={contactSubmitting}
        errorMessage={contactError}
        onClose={() => !contactSubmitting && setContactModal({ open: false, mode: 'add', contact: null })}
        onSubmit={handleSaveContact}
      />

      {/* Delete Contact Confirmation Modal */}
      <ConfirmationModal
        open={Boolean(deleteTarget)}
        title={`Remove contact "${deleteTarget?.full_name || ''}"?`}
        message="This will remove the emergency contact from this patient record and write an audit log entry."
        confirmLabel="Remove Contact"
        variant="danger"
        showReasonInput={false}
        loading={deletingContact}
        errorMessage={deleteContactError}
        onConfirm={handleDeleteContact}
        onCancel={() => !deletingContact && setDeleteTarget(null)}
      />

      {patient?.id && (
        <PatientImmunizationsPanel
          patientId={patient.id}
          canEdit={hasPermission(user, 'patients.update')}
        />
      )}
    </div>
  );
}
