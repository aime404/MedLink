import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  HeartPulse,
  MapPin,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  Search,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasPermission } from '../utils/permissions';
import {
  createPatient,
  listPatients,
  updatePatient,
} from '../services/patientsService';
import {
  registerPatientInsurance,
  updatePatientInsuranceRegistration,
} from '../services/billingService';
import StatCard from '../components/common/StatCard';
import StatusBadge from '../components/common/StatusBadge';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import EmptyState from '../components/common/EmptyState';
import Pagination from '../components/common/Pagination';
import PatientFormModal from '../components/patients/PatientFormModal';
import { formatNumber } from '../utils/formatters';
import {
  BLOOD_GROUPS,
  NATIONALITY_GROUPS,
  NATIONALITY_LABELS,
  formatPatientAddress,
  hasClinicalAlerts,
  isDemoPatient,
} from '../utils/patientsHelpers';

function getApiError(err, fallback) {
  return {
    message: err?.response?.data?.error?.message || err?.message || fallback,
    code: err?.response?.data?.error?.code || null,
    matches: err?.response?.data?.error?.details?.matches || [],
  };
}

export default function PatientsPage() {
  const { user } = useAuth();
  const canCreate = hasPermission(user, 'patients.create');
  const canUpdate = hasPermission(user, 'patients.update');
  const canManageInsurance = hasPermission(user, 'patients.insurance.manage');
  const canVerifyInsurance =
    hasPermission(user, 'insurance.claims.approve') || hasPermission(user, 'billing.manage');

  const [patients, setPatients] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 20, total: 0, total_pages: 1 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [feedback, setFeedback] = useState(null);

  const [search, setSearch] = useState('');
  const [sexFilter, setSexFilter] = useState('');
  const [bloodGroupFilter, setBloodGroupFilter] = useState('');
  const [nationalityFilter, setNationalityFilter] = useState('');
  const [page, setPage] = useState(1);

  // Register / Edit modal state
  const [formModal, setFormModal] = useState({
    open: false,
    mode: 'create',
    patient: null,
    pendingPatient: null,
  });
  const [pendingInsurancePatient, setPendingInsurancePatient] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState(null);
  const [duplicateState, setDuplicateState] = useState({ code: null, matches: [] });

  const fetchPatients = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listPatients({
        search,
        sex: sexFilter,
        blood_group: bloodGroupFilter,
        nationality_group: nationalityFilter,
        page,
        limit: 20,
      });
      setPatients(data?.patients || []);
      setPagination(data?.pagination || { page: 1, limit: 20, total: 0, total_pages: 1 });
    } catch (err) {
      setError(getApiError(err, 'Could not load patient directory.').message);
    } finally {
      setLoading(false);
    }
  }, [search, sexFilter, bloodGroupFilter, nationalityFilter, page]);

  useEffect(() => {
    fetchPatients();
  }, [fetchPatients]);

  const handleSubmitForm = async (payload) => {
    setSubmitting(true);
    setFormError(null);
    setDuplicateState({ code: null, matches: [] });
    try {
      const { insurance_capture: insuranceCapture, ...patientPayload } = payload;
      let patientRecord = formModal.pendingPatient;

      if (!patientRecord && formModal.mode === 'create') {
        patientRecord = await createPatient(patientPayload);
      } else if (!patientRecord && formModal.mode === 'edit' && formModal.patient) {
        patientRecord = await updatePatient(formModal.patient.id, patientPayload);
      }

      if (!patientRecord) {
        throw new Error('Patient record could not be saved.');
      }

      if (
        insuranceCapture &&
        insuranceCapture.coverage_mode !== 'none'
      ) {
        const policyId = insuranceCapture.policy_id;
        const insurancePayload = {
          patient_id: patientRecord.id,
          insurer_id: insuranceCapture.insurer_id,
          plan_id: insuranceCapture.plan_id,
          scheme_name: insuranceCapture.scheme_name,
          card_number: insuranceCapture.card_number,
          policy_number: insuranceCapture.policy_number,
          principal_name: insuranceCapture.principal_name,
          principal_member_number: insuranceCapture.principal_member_number,
          relationship_to_principal: insuranceCapture.relationship_to_principal,
          dependant_number: insuranceCapture.dependant_number,
          valid_from: insuranceCapture.valid_from,
          valid_to: insuranceCapture.valid_to,
          eligibility_status: insuranceCapture.eligibility_status,
        };

        try {
          if (policyId) {
            await updatePatientInsuranceRegistration(policyId, insurancePayload);
          } else {
            await registerPatientInsurance(insurancePayload);
          }
        } catch (err) {
          if (!formModal.pendingPatient) {
            setPendingInsurancePatient(patientRecord);
            setFormModal((current) => ({ ...current, pendingPatient: patientRecord }));
          }
          const parsed = getApiError(err, 'Could not save insurance details.');
          setFormError(
            `Patient ${patientRecord.patient_no} is saved, but insurance was not confirmed: ${parsed.message} Retry insurance capture; the patient will not be registered again.`
          );
          await fetchPatients();
          return;
        }
      }

      setFeedback({
        type: 'success',
        message: formModal.pendingPatient
          ? insuranceCapture?.coverage_mode === 'none'
            ? `No insurance policy was added for patient ${patientRecord.patient_no}; the receptionist confirmed no card was presented.`
            : `Insurance details confirmed for patient ${patientRecord.patient_no}.`
          : formModal.mode === 'edit'
            ? `Patient "${patientRecord.full_name}" (${patientRecord.patient_no}) profile updated.`
            : `Patient "${patientRecord.full_name}" registered with ID ${patientRecord.patient_no}.`,
      });
      if (formModal.pendingPatient?.id === patientRecord.id) {
        setPendingInsurancePatient(null);
      }
      setFormModal({ open: false, mode: 'create', patient: null, pendingPatient: null });
      await fetchPatients();
    } catch (err) {
      const parsed = getApiError(err, 'Failed to save patient record.');
      setFormError(parsed.message);
      setDuplicateState({ code: parsed.code, matches: parsed.matches });
    } finally {
      setSubmitting(false);
    }
  };

  const alertCount = patients.filter(hasClinicalAlerts).length;
  const nokReadyCount = patients.filter((p) => Number(p.emergency_contact_count || 0) > 0).length;
  const demoCount = patients.filter(isDemoPatient).length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Patient Management</h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Search patients, register unique patient IDs with duplicate prevention, and inspect demographics & emergency contacts.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={fetchPatients}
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
                setDuplicateState({ code: null, matches: [] });
                setFormModal({
                  open: true,
                  mode: 'create',
                  patient: null,
                  pendingPatient: pendingInsurancePatient,
                });
              }}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-blue-700"
            >
              <UserPlus className="h-4 w-4" />
              {pendingInsurancePatient ? 'Complete Insurance Capture' : 'Register Patient'}
            </button>
          )}
        </div>
      </div>

      {/* Feedback Banner */}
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

      {/* Demo Data Identification Notice */}
      {demoCount > 0 && (
        <div className="rounded-xl border border-blue-200 bg-blue-50/70 px-4 py-2.5 text-xs text-blue-800">
          <strong>Demonstration Data Notice:</strong> Records labeled{' '}
          <span className="font-mono font-semibold">PAT-DEMO-*</span> in <code>medlink_test</code>{' '}
          are seeded sample records for workflow validation and presentation.
        </div>
      )}

      {/* Summary KPIs */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Matching Patients"
          value={formatNumber(pagination.total)}
          subtitle="Total matching records"
          icon={Users}
          tone="blue"
        />
        <StatCard
          label="Page Records"
          value={formatNumber(patients.length)}
          subtitle={`Page ${pagination.page} of ${pagination.total_pages}`}
          icon={Plus}
          tone="indigo"
        />
        <StatCard
          label="Next-of-Kin Linked"
          value={formatNumber(nokReadyCount)}
          subtitle="With emergency contact (page)"
          icon={Phone}
          tone="emerald"
        />
        <StatCard
          label="Clinical Alerts"
          value={formatNumber(alertCount)}
          subtitle="Allergies / chronic flags (page)"
          icon={HeartPulse}
          tone="amber"
        />
      </div>

      {/* Search & Filters */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="relative flex-1 max-w-lg">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search by Patient ID (PAT-...), full name, National ID, or phone..."
              className="block w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter by sex"
              value={sexFilter}
              onChange={(e) => {
                setSexFilter(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">All Sexes</option>
              <option value="F">Female (F)</option>
              <option value="M">Male (M)</option>
            </select>

            <select
              aria-label="Filter by blood group"
              value={bloodGroupFilter}
              onChange={(e) => {
                setBloodGroupFilter(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">All Blood Groups</option>
              {BLOOD_GROUPS.map((bg) => (
                <option key={bg} value={bg}>
                  {bg}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by nationality"
              value={nationalityFilter}
              onChange={(e) => {
                setNationalityFilter(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">All Nationalities</option>
              {NATIONALITY_GROUPS.map((ng) => (
                <option key={ng} value={ng}>
                  {NATIONALITY_LABELS[ng]}
                </option>
              ))}
            </select>

            {(search || sexFilter || bloodGroupFilter || nationalityFilter) && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setSexFilter('');
                  setBloodGroupFilter('');
                  setNationalityFilter('');
                  setPage(1);
                }}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50"
              >
                Reset
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Directory Table */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        {loading ? (
          <div className="py-12">
            <LoadingSpinner label="Loading patient records..." />
          </div>
        ) : error ? (
          <div className="p-6">
            <ErrorState title="Could not load patients" message={error} onRetry={fetchPatients} />
          </div>
        ) : patients.length === 0 ? (
          <EmptyState
            title="No patients found"
            description="Adjust your search query or register a new patient master record."
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-5 py-3.5">Patient & ID</th>
                    <th className="px-5 py-3.5">Demographics</th>
                    <th className="px-5 py-3.5">Contact & NIDA</th>
                    <th className="px-5 py-3.5">Residence</th>
                    <th className="px-5 py-3.5">Clinical Alerts</th>
                    <th className="px-5 py-3.5 text-right">Records</th>
                    <th className="px-5 py-3.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {patients.map((p) => {
                    const demo = isDemoPatient(p);
                    const alert = hasClinicalAlerts(p);
                    return (
                      <tr key={p.id} className="hover:bg-slate-50/70">
                        <td className="px-5 py-3.5">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Link
                                to={`/patients/${p.id}`}
                                className="font-semibold text-slate-900 hover:text-blue-600"
                              >
                                {p.full_name}
                              </Link>
                              {demo && <StatusBadge label="Demo Data" tone="indigo" />}
                            </div>
                            <p className="font-mono text-xs text-blue-700">{p.patient_no}</p>
                          </div>
                        </td>
                        <td className="px-5 py-3.5 text-xs text-slate-700">
                          <p className="font-medium">
                            {p.sex === 'F' ? 'Female' : 'Male'} · {p.age_years ?? '—'} yrs
                          </p>
                          <p className="text-slate-500">DOB: {p.date_of_birth}</p>
                        </td>
                        <td className="px-5 py-3.5 text-xs text-slate-700">
                          <p>{p.phone || '—'}</p>
                          <p className="font-mono text-[11px] text-slate-500">
                            {p.national_id || 'No National ID'}
                          </p>
                        </td>
                        <td className="px-5 py-3.5 text-xs text-slate-600">
                          <div className="flex items-start gap-1">
                            <MapPin className="h-3.5 w-3.5 shrink-0 text-slate-400 mt-0.5" />
                            <span>{formatPatientAddress(p)}</span>
                          </div>
                        </td>
                        <td className="px-5 py-3.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {p.blood_group ? (
                              <StatusBadge label={p.blood_group} tone="red" />
                            ) : (
                              <StatusBadge label="Blood: —" tone="inactive" />
                            )}
                            {alert && (
                              <span
                                title={`Allergies: ${p.allergies || 'None'} | Chronic: ${p.chronic_diseases || 'None'}`}
                                className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800"
                              >
                                <AlertTriangle className="h-3 w-3" />
                                Clinical Flag
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-5 py-3.5 text-right text-xs text-slate-600">
                          <p>{formatNumber(p.visit_count || 0)} visit(s)</p>
                          <p className="text-slate-400">
                            {formatNumber(p.emergency_contact_count || 0)} contact(s)
                          </p>
                        </td>
                        <td className="px-5 py-3.5">
                          <div className="flex items-center justify-end gap-1.5">
                            <Link
                              to={`/patients/${p.id}`}
                              className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100"
                            >
                              <Eye className="h-3.5 w-3.5" />
                              Profile
                            </Link>
                            {canUpdate && (
                              <button
                                type="button"
                                onClick={() => {
                                  setFormError(null);
                                  setDuplicateState({ code: null, matches: [] });
                                  setFormModal({
                                    open: true,
                                    mode: 'edit',
                                    patient: p,
                                    pendingPatient: null,
                                  });
                                }}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                                Edit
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

      {/* Register / Edit Patient Modal */}
      <PatientFormModal
        open={formModal.open}
        mode={formModal.mode}
        patient={formModal.patient}
        pendingPatient={formModal.pendingPatient}
        canManageInsurance={canManageInsurance}
        canVerifyInsurance={canVerifyInsurance}
        submitting={submitting}
        errorMessage={formError}
        duplicateMatches={duplicateState.matches}
        duplicateErrorCode={duplicateState.code}
        onClose={() =>
          !submitting &&
          setFormModal({
            open: false,
            mode: 'create',
            patient: null,
            pendingPatient: null,
          })
        }
        onSubmit={handleSubmitForm}
      />
    </div>
  );
}
