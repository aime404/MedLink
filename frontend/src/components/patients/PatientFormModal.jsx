import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Loader2, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { checkPatientDuplicates } from '../../services/patientsService';
import { listInsuranceCatalog, listPatientInsurances } from '../../services/billingService';
import {
  BLOOD_GROUPS,
  INSURANCE_PROVIDER_OPTIONS,
  INSURANCE_RELATIONSHIPS,
  INSURANCE_VERIFICATION_STATUSES,
  NATIONALITY_GROUPS,
  NATIONALITY_LABELS,
  RELATIONSHIP_SUGGESTIONS,
  resolveInsuranceProvider,
  validateInsuranceCapture,
  validatePatientFormInput,
} from '../../utils/patientsHelpers';

const EMPTY_FORM = {
  full_name: '',
  sex: 'F',
  date_of_birth: '',
  national_id: '',
  phone: '',
  district: '',
  sector: '',
  cell: '',
  village: '',
  nationality_group: 'RWANDAN',
  in_catchment_area: true,
  blood_group: '',
  allergies: '',
  chronic_diseases: '',
  emergency_contact: {
    full_name: '',
    relationship: '',
    phone: '',
    alt_phone: '',
    address: '',
    notes: '',
  },
};

const EMPTY_INSURANCE_FORM = {
  coverage_mode: 'none',
  policy_id: '',
  insurer_id: '',
  insurer_name: '',
  plan_id: '',
  scheme_name: '',
  card_number: '',
  policy_number: '',
  principal_name: '',
  principal_member_number: '',
  relationship_to_principal: 'self',
  dependant_number: '',
  valid_from: '',
  valid_to: '',
  eligibility_status: 'pending',
  confirmed: false,
};

function getInsuranceFormFromPolicy(policy) {
  return {
    coverage_mode: 'existing',
    policy_id: String(policy.id),
    insurer_id: String(policy.insurer_id),
    insurer_name: policy.insurer_name || '',
    plan_id: policy.plan_id ? String(policy.plan_id) : '',
    scheme_name: policy.scheme_name || (policy.plan_id ? '' : policy.plan_name || ''),
    card_number: policy.card_number || '',
    policy_number: policy.policy_number || '',
    principal_name: policy.principal_name || '',
    principal_member_number: policy.principal_member_number || '',
    relationship_to_principal: policy.relationship_to_principal || 'self',
    dependant_number: policy.dependant_number || '',
    valid_from: policy.valid_from ? String(policy.valid_from).slice(0, 10) : '',
    valid_to: policy.valid_to ? String(policy.valid_to).slice(0, 10) : '',
    eligibility_status: policy.eligibility_status || 'pending',
    confirmed: false,
  };
}

export default function PatientFormModal({
  open,
  mode = 'create',
  patient = null,
  pendingPatient = null,
  canManageInsurance = false,
  canVerifyInsurance = false,
  submitting = false,
  errorMessage = null,
  duplicateMatches = [],
  duplicateErrorCode = null,
  onClose,
  onSubmit,
}) {
  const isEdit = mode === 'edit' && Boolean(patient);
  const [form, setForm] = useState(EMPTY_FORM);
  const [validationError, setValidationError] = useState(null);
  const [confirmNotDuplicate, setConfirmNotDuplicate] = useState(false);
  const [liveMatches, setLiveMatches] = useState([]);
  const [checkingDup, setCheckingDup] = useState(false);
  const [insuranceCatalog, setInsuranceCatalog] = useState([]);
  const [insurancePolicies, setInsurancePolicies] = useState([]);
  const [insuranceLoading, setInsuranceLoading] = useState(false);
  const [insuranceError, setInsuranceError] = useState(null);
  const [insuranceForm, setInsuranceForm] = useState(EMPTY_INSURANCE_FORM);

  useEffect(() => {
    if (!open) return;
    if (isEdit && patient) {
      setForm({
        full_name: patient.full_name || '',
        sex: patient.sex || 'F',
        date_of_birth: patient.date_of_birth ? String(patient.date_of_birth).slice(0, 10) : '',
        national_id: patient.national_id || '',
        phone: patient.phone || '',
        district: patient.district || '',
        sector: patient.sector || '',
        cell: patient.cell || '',
        village: patient.village || '',
        nationality_group: patient.nationality_group || 'RWANDAN',
        in_catchment_area: Boolean(patient.in_catchment_area),
        blood_group: patient.blood_group || '',
        allergies: patient.allergies || '',
        chronic_diseases: patient.chronic_diseases || '',
        emergency_contact: { ...EMPTY_FORM.emergency_contact },
      });
    } else {
      setForm({
        ...EMPTY_FORM,
        emergency_contact: { ...EMPTY_FORM.emergency_contact },
      });
    }
    setValidationError(null);
    setConfirmNotDuplicate(false);
    setLiveMatches([]);
    setInsuranceCatalog([]);
    setInsurancePolicies([]);
    setInsuranceError(null);
    setInsuranceForm(EMPTY_INSURANCE_FORM);
  }, [open, isEdit, patient]);

  useEffect(() => {
    if (!open || !canManageInsurance) return undefined;

    let active = true;
    setInsuranceLoading(true);
    setInsuranceError(null);

    Promise.all([
      listInsuranceCatalog({ active_only: true }),
      isEdit && patient?.id
        ? listPatientInsurances({ patient_id: patient.id })
        : Promise.resolve({ policies: [] }),
    ])
      .then(([catalog, policiesResult]) => {
        if (!active) return;
        const policies = policiesResult?.policies || [];
        setInsuranceCatalog(catalog?.insurers || []);
        setInsurancePolicies(policies);

        if (isEdit) {
          const currentPolicy =
            policies.find((policy) => Number(policy.is_active) === 1) || policies[0];
          setInsuranceForm(
            currentPolicy
              ? getInsuranceFormFromPolicy(currentPolicy)
              : { ...EMPTY_INSURANCE_FORM }
          );
        }
      })
      .catch((error) => {
        if (active) {
          setInsuranceError(
            error?.response?.data?.error?.message ||
              error?.message ||
              'Unable to load insurance providers or existing policies.'
          );
        }
      })
      .finally(() => {
        if (active) setInsuranceLoading(false);
      });

    return () => {
      active = false;
    };
  }, [open, canManageInsurance, isEdit, patient?.id]);

  useEffect(() => {
    if (!open) return undefined;
    const handleKey = (e) => {
      if (e.key === 'Escape' && !submitting) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, submitting, onClose]);

  // Debounced live duplicate check when National ID or Name+DOB changes during registration
  useEffect(() => {
    if (!open || isEdit || pendingPatient) return undefined;
    const nid = form.national_id.trim();
    const name = form.full_name.trim();
    const dob = form.date_of_birth.trim();
    const phone = form.phone.trim();

    const canCheckNid = nid.length >= 5;
    const canCheckDemo = name.length >= 2 && /^\d{4}-\d{2}-\d{2}$/.test(dob);
    if (!canCheckNid && !canCheckDemo) {
      setLiveMatches([]);
      return undefined;
    }

    const timer = setTimeout(async () => {
      setCheckingDup(true);
      try {
        const res = await checkPatientDuplicates({
          national_id: canCheckNid ? nid : null,
          full_name: name || null,
          date_of_birth: /^\d{4}-\d{2}-\d{2}$/.test(dob) ? dob : null,
          phone: phone || null,
        });
        setLiveMatches(res?.matches || []);
      } catch {
        // Non-blocking pre-check
      } finally {
        setCheckingDup(false);
      }
    }, 350);

    return () => clearTimeout(timer);
  }, [
    open,
    isEdit,
    pendingPatient,
    form.national_id,
    form.full_name,
    form.date_of_birth,
    form.phone,
  ]);

  if (!open) return null;

  const mergedMatches = duplicateMatches.length > 0 ? duplicateMatches : liveMatches;
  const insuranceStatusLabel =
    insuranceForm.eligibility_status === 'verified' &&
    insuranceForm.valid_to &&
    insuranceForm.valid_to < new Date().toISOString().slice(0, 10)
      ? 'expired'
      : insuranceForm.eligibility_status;
  const hasExactNationalIdMatch =
    !pendingPatient &&
    (duplicateErrorCode === 'DUPLICATE_NATIONAL_ID' ||
      mergedMatches.some((m) => m.match_reasons?.includes('exact_national_id')));

  const handleField = (key, value) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    if (validationError) setValidationError(null);
  };

  const handleEcField = (key, value) => {
    setForm((prev) => ({
      ...prev,
      emergency_contact: { ...prev.emergency_contact, [key]: value },
    }));
    if (validationError) setValidationError(null);
  };

  const handleInsuranceField = (key, value) => {
    setInsuranceForm((previous) => ({
      ...previous,
      [key]: value,
      confirmed: false,
    }));
    if (validationError) setValidationError(null);
  };

  const handleCoverageMode = (coverageMode) => {
    if (coverageMode === 'existing') {
      const currentPolicy =
        insurancePolicies.find((policy) => Number(policy.is_active) === 1) ||
        insurancePolicies[0];
      setInsuranceForm(
        currentPolicy
          ? getInsuranceFormFromPolicy(currentPolicy)
          : { ...EMPTY_INSURANCE_FORM, coverage_mode: 'existing' }
      );
      setValidationError(null);
      return;
    }

    setInsuranceForm({
      ...EMPTY_INSURANCE_FORM,
      coverage_mode: coverageMode,
    });
    setValidationError(null);
  };

  const handlePolicySelection = (policyId) => {
    const policy = insurancePolicies.find((item) => String(item.id) === policyId);
    setInsuranceForm(
      policy
        ? getInsuranceFormFromPolicy(policy)
        : { ...EMPTY_INSURANCE_FORM, coverage_mode: 'existing', policy_id: '' }
    );
    setValidationError(null);
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    const err = validatePatientFormInput(form, { isEdit });
    if (err) {
      setValidationError(err);
      return;
    }

    if (pendingPatient && !canManageInsurance) {
      setValidationError('You no longer have permission to complete this insurance capture.');
      return;
    }

    if (canManageInsurance) {
      const needsInsuranceData = isEdit || insuranceForm.coverage_mode !== 'none';
      if (
        (insuranceLoading && needsInsuranceData) ||
        (insuranceError && (isEdit || insuranceForm.coverage_mode !== 'none'))
      ) {
        setValidationError(
          insuranceError || 'Wait for insurance providers and existing policies to finish loading.'
        );
        return;
      }
      const insuranceErr = validateInsuranceCapture(insuranceForm);
      if (insuranceErr) {
        setValidationError(insuranceErr);
        return;
      }
    }

    const payload = {
      full_name: form.full_name.trim(),
      sex: form.sex,
      date_of_birth: form.date_of_birth.trim(),
      national_id: form.national_id.trim() || null,
      phone: form.phone.trim() || null,
      district: form.district.trim() || null,
      sector: form.sector.trim() || null,
      cell: form.cell.trim() || null,
      village: form.village.trim() || null,
      nationality_group: form.nationality_group,
      in_catchment_area: Boolean(form.in_catchment_area),
      blood_group: form.blood_group || null,
      allergies: form.allergies.trim() || null,
      chronic_diseases: form.chronic_diseases.trim() || null,
      ...(canManageInsurance
        ? {
            insurance_capture: {
              ...insuranceForm,
              policy_id: insuranceForm.policy_id ? Number(insuranceForm.policy_id) : null,
              insurer_id: insuranceForm.insurer_id ? Number(insuranceForm.insurer_id) : null,
              plan_id: insuranceForm.plan_id ? Number(insuranceForm.plan_id) : null,
              eligibility_status:
                canVerifyInsurance || insuranceForm.eligibility_status === 'pending'
                  ? insuranceForm.eligibility_status
                  : null,
            },
          }
        : {}),
    };

    if (!isEdit) {
      const ec = form.emergency_contact;
      const hasEc = [ec.full_name, ec.relationship, ec.phone, ec.alt_phone, ec.address, ec.notes].some(
        (v) => v && String(v).trim() !== ''
      );
      if (hasEc) {
        payload.emergency_contact = {
          full_name: ec.full_name.trim(),
          relationship: ec.relationship.trim(),
          phone: ec.phone.trim(),
          alt_phone: ec.alt_phone.trim() || null,
          address: ec.address.trim() || null,
          notes: ec.notes.trim() || null,
        };
      }
      if (confirmNotDuplicate) {
        payload.confirm_not_duplicate = true;
      }
    }

    onSubmit(payload);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="patient-form-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px]"
        onClick={() => !submitting && onClose()}
        aria-hidden="true"
      />
      <div className="relative z-10 flex max-h-[92vh] w-full max-w-5xl flex-col rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-6 py-4">
          <div>
            <h2 id="patient-form-modal-title" className="text-base font-semibold text-slate-900">
              {pendingPatient
                ? `Complete Insurance Capture — ${pendingPatient.patient_no}`
                : isEdit
                  ? `Edit Patient Profile — ${patient.patient_no}`
                  : 'Register New Patient'}
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              {pendingPatient
                ? 'The patient record is already saved. Retrying this step will not create another patient.'
                : isEdit
                  ? 'Update patient demographics, Rwanda residence details, clinical summary flags, and insurance information.'
                  : 'Assigns a unique Patient ID, checks for duplicates, and records demographics and insurance confirmation.'}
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

        <form onSubmit={handleSubmit} className="overflow-y-auto px-6 py-5 space-y-6">
          {pendingPatient && (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-relaxed text-amber-900"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <span>
                Patient {pendingPatient.patient_no} is registered. Only the insurance capture step is
                being retried; patient details will not be registered again.
              </span>
            </div>
          )}
          {pendingPatient && !canManageInsurance && (
            <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              Your insurance-registration permission is no longer available. Ask an administrator to
              complete this saved patient&apos;s insurance capture.
            </p>
          )}

          {!pendingPatient && (
            <>
          {/* Live Duplicate Screening Alert */}
          {!isEdit && (mergedMatches.length > 0 || checkingDup) && (
            <div
              role="alert"
              className={`rounded-xl border p-4 text-xs ${
                hasExactNationalIdMatch
                  ? 'border-red-300 bg-red-50 text-red-900'
                  : 'border-amber-300 bg-amber-50 text-amber-900'
              }`}
            >
              <div className="flex items-start gap-2.5">
                {hasExactNationalIdMatch ? (
                  <ShieldAlert className="h-4 w-4 shrink-0 text-red-600 mt-0.5" />
                ) : (
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
                )}
                <div className="flex-1 space-y-2">
                  <p className="font-semibold">
                    {checkingDup
                      ? 'Checking existing patient records...'
                      : hasExactNationalIdMatch
                      ? 'Exact National ID match found — duplicate registration blocked'
                      : 'Potential matching patient record(s) found'}
                  </p>
                  {mergedMatches.map((m) => (
                    <div
                      key={m.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-black/10 bg-white/80 px-3 py-2"
                    >
                      <div>
                        <span className="font-semibold">{m.full_name}</span>{' '}
                        <span className="font-mono text-[11px] text-slate-600">
                          ({m.patient_no})
                        </span>
                        <span className="block text-[11px] text-slate-500">
                          DOB: {m.date_of_birth} · Sex: {m.sex}
                          {m.national_id ? ` · NIDA: ${m.national_id}` : ''}
                          {m.phone ? ` · Phone: ${m.phone}` : ''}
                        </span>
                      </div>
                      <Link
                        to={`/patients/${m.id}`}
                        onClick={onClose}
                        className="rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 font-medium text-blue-700 hover:bg-blue-100"
                      >
                        Open Existing Record
                      </Link>
                    </div>
                  ))}
                  {!hasExactNationalIdMatch && mergedMatches.length > 0 && (
                    <label className="flex items-center gap-2 pt-1 font-medium">
                      <input
                        type="checkbox"
                        checked={confirmNotDuplicate}
                        onChange={(e) => setConfirmNotDuplicate(e.target.checked)}
                        className="h-4 w-4 rounded border-amber-400 text-amber-700 focus:ring-amber-500"
                      />
                      Confirm this is a distinct person and proceed with registration
                    </label>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Core Identity & Demographics */}
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 mb-3">
              Identity & Demographics
            </h3>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div className="sm:col-span-2">
                <label htmlFor="patient-full-name" className="block text-xs font-medium text-slate-700">
                  Full Name <span className="text-red-500">*</span>
                </label>
                <input
                  id="patient-full-name"
                  type="text"
                  value={form.full_name}
                  onChange={(e) => handleField('full_name', e.target.value)}
                  disabled={submitting}
                  maxLength={150}
                  placeholder="e.g. Aline Mukamana"
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label htmlFor="patient-sex" className="block text-xs font-medium text-slate-700">
                  Sex <span className="text-red-500">*</span>
                </label>
                <select
                  id="patient-sex"
                  value={form.sex}
                  onChange={(e) => handleField('sex', e.target.value)}
                  disabled={submitting}
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="F">Female (F)</option>
                  <option value="M">Male (M)</option>
                </select>
              </div>

              <div>
                <label htmlFor="patient-dob" className="block text-xs font-medium text-slate-700">
                  Date of Birth <span className="text-red-500">*</span>
                </label>
                <input
                  id="patient-dob"
                  type="date"
                  value={form.date_of_birth}
                  onChange={(e) => handleField('date_of_birth', e.target.value)}
                  disabled={submitting}
                  max={new Date().toISOString().slice(0, 10)}
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label htmlFor="patient-national-id" className="block text-xs font-medium text-slate-700">
                  National ID / Passport
                </label>
                <input
                  id="patient-national-id"
                  type="text"
                  value={form.national_id}
                  onChange={(e) => handleField('national_id', e.target.value)}
                  disabled={submitting}
                  maxLength={30}
                  placeholder="Optional (e.g. 1199... or Minor)"
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label htmlFor="patient-phone" className="block text-xs font-medium text-slate-700">
                  Phone Number
                </label>
                <input
                  id="patient-phone"
                  type="text"
                  value={form.phone}
                  onChange={(e) => handleField('phone', e.target.value)}
                  disabled={submitting}
                  maxLength={25}
                  placeholder="+250788..."
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div>
                <label htmlFor="patient-nationality" className="block text-xs font-medium text-slate-700">
                  Nationality Group
                </label>
                <select
                  id="patient-nationality"
                  value={form.nationality_group}
                  onChange={(e) => handleField('nationality_group', e.target.value)}
                  disabled={submitting}
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  {NATIONALITY_GROUPS.map((ng) => (
                    <option key={ng} value={ng}>
                      {NATIONALITY_LABELS[ng]}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="patient-blood-group" className="block text-xs font-medium text-slate-700">
                  Blood Group
                </label>
                <select
                  id="patient-blood-group"
                  value={form.blood_group}
                  onChange={(e) => handleField('blood_group', e.target.value)}
                  disabled={submitting}
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="">Unknown / Not Tested</option>
                  {BLOOD_GROUPS.map((bg) => (
                    <option key={bg} value={bg}>
                      {bg}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-end pb-2">
                <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={form.in_catchment_area}
                    onChange={(e) => handleField('in_catchment_area', e.target.checked)}
                    disabled={submitting}
                    className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                  />
                  Within Facility Catchment Area
                </label>
              </div>
            </div>
          </div>

          {/* Residence Address */}
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 mb-3">
              Residence Address (Rwanda Administrative Units)
            </h3>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {['district', 'sector', 'cell', 'village'].map((locKey) => (
                <div key={locKey}>
                  <label htmlFor={`patient-${locKey}`} className="block text-xs font-medium text-slate-700 capitalize">
                    {locKey}
                  </label>
                  <input
                    id={`patient-${locKey}`}
                    type="text"
                    value={form[locKey]}
                    onChange={(e) => handleField(locKey, e.target.value)}
                    disabled={submitting}
                    maxLength={60}
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              ))}
            </div>
          </div>
            </>
          )}

          <section className="space-y-4 rounded-2xl border border-[#D8E7FD] bg-[#F7FAFF] p-4 sm:p-5">
              <div className="flex items-start gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#E4F0FF] text-[#1677F2]">
                  <ShieldCheck className="h-5 w-5" />
                </span>
                <div>
                  <h3 className="text-sm font-semibold text-[#102A56]">Patient Insurance Information</h3>
                  <p className="mt-1 text-xs leading-relaxed text-slate-600">
                    Record a policy and its validity dates. Recording membership details does not
                    verify eligibility.
                  </p>
                </div>
              </div>

              {canManageInsurance && insuranceForm.policy_id && (
                <p className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">
                  Current status:{' '}
                  <span className="font-semibold capitalize">{insuranceStatusLabel}</span>
                  {!canVerifyInsurance && ' · Membership updates remain pending verification.'}
                </p>
              )}

              {!canManageInsurance ? (
                <p className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600">
                  Insurance details are restricted to users with patient insurance registration
                  permission. Existing policy information is not loaded or changed here.
                </p>
              ) : (
                <>
              {insuranceError && (
                <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                  {insuranceError}
                </p>
              )}

              {insuranceLoading ? (
                <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-4 text-xs text-slate-600">
                  <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
                  Loading insurance providers and existing patient policies...
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                      <label htmlFor="insurance-coverage-mode" className="block text-xs font-medium text-slate-700">
                        Coverage
                      </label>
                      <select
                        id="insurance-coverage-mode"
                        value={insuranceForm.coverage_mode}
                        onChange={(event) => handleCoverageMode(event.target.value)}
                        disabled={submitting}
                        className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                      >
                        <option value="none">Self-pay / no insurance card presented</option>
                        <option value="existing" disabled={insurancePolicies.length === 0}>
                          Confirm or update an existing policy
                        </option>
                        <option value="new">Add an insurance policy</option>
                      </select>
                    </div>

                    {insuranceForm.coverage_mode === 'existing' && insurancePolicies.length > 0 && (
                      <div>
                        <label htmlFor="insurance-policy-record" className="block text-xs font-medium text-slate-700">
                          Existing Patient Policy
                        </label>
                        <select
                          id="insurance-policy-record"
                          value={insuranceForm.policy_id}
                          onChange={(event) => handlePolicySelection(event.target.value)}
                          disabled={submitting}
                          className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        >
                          {insurancePolicies.map((policy) => (
                            <option key={policy.id} value={policy.id}>
                              {policy.insurer_name} · {policy.policy_number || policy.card_number} ·{' '}
                              {policy.is_active ? 'Active' : 'Inactive'} ·{' '}
                              {policy.eligibility_status}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>

                  {insuranceForm.coverage_mode !== 'none' && (
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div>
                        <label htmlFor="insurance-provider" className="block text-xs font-medium text-slate-700">
                          Insurance Provider <span className="text-red-500">*</span>
                        </label>
                        <input
                          id="insurance-provider"
                          type="text"
                          list="insurance-provider-options"
                          value={insuranceForm.insurer_name}
                          onChange={(event) => {
                            const insurerName = event.target.value;
                            const selectedInsurer = resolveInsuranceProvider(
                              insuranceCatalog,
                              insurerName
                            );
                            setInsuranceForm((previous) => ({
                              ...previous,
                              insurer_name: insurerName,
                              insurer_id: selectedInsurer ? String(selectedInsurer.id) : '',
                              plan_id: '',
                              scheme_name: '',
                              confirmed: false,
                            }));
                            if (validationError) setValidationError(null);
                          }}
                          disabled={submitting}
                          autoComplete="off"
                          placeholder="Search insurance providers"
                          className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                        <datalist id="insurance-provider-options">
                          {INSURANCE_PROVIDER_OPTIONS.map((provider) => (
                            <option key={provider} value={provider} />
                          ))}
                        </datalist>
                        {insuranceCatalog.length === 0 && (
                          <p role="alert" className="mt-1 text-[11px] text-amber-700">
                            No active providers are configured in the insurer directory. Provider
                            records must be configured before insurance can be saved.
                          </p>
                        )}
                        {insuranceForm.insurer_name && !insuranceForm.insurer_id && (
                          <p className="mt-1 text-[11px] text-amber-700">
                            This provider is not configured in the insurer directory. Ask an
                            administrator to configure it before saving a policy.
                          </p>
                        )}
                      </div>

                      <div>
                        <label htmlFor="insurance-plan" className="block text-xs font-medium text-slate-700">
                          Insurance Plan
                        </label>
                        <select
                          id="insurance-plan"
                          value={insuranceForm.plan_id}
                          onChange={(event) => {
                            setInsuranceForm((previous) => ({
                              ...previous,
                              plan_id: event.target.value,
                              scheme_name: event.target.value ? '' : previous.scheme_name,
                              confirmed: false,
                            }));
                            if (validationError) setValidationError(null);
                          }}
                          disabled={submitting || !insuranceForm.insurer_id}
                          className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        >
                          <option value="">
                            {insuranceCatalog.find(
                              (insurer) => String(insurer.id) === insuranceForm.insurer_id
                            )?.plans?.length
                              ? 'Choose a plan or enter plan name'
                              : 'Enter plan name below'}
                          </option>
                          {(
                            insuranceCatalog.find(
                              (insurer) => String(insurer.id) === insuranceForm.insurer_id
                            )?.plans || []
                          ).map((plan) => (
                            <option key={plan.id} value={plan.id}>
                              {plan.plan_name}
                            </option>
                          ))}
                        </select>
                        {!insuranceForm.plan_id && (
                          <input
                            aria-label="Insurance plan name"
                            type="text"
                            value={insuranceForm.scheme_name}
                            onChange={(event) => handleInsuranceField('scheme_name', event.target.value)}
                            disabled={submitting}
                            maxLength={100}
                            placeholder="Plan name"
                            className="mt-2 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                          />
                        )}
                      </div>

                      <div>
                        <label htmlFor="insurance-card-number" className="block text-xs font-medium text-slate-700">
                          Membership / Card Number
                        </label>
                        <input
                          id="insurance-card-number"
                          type="text"
                          value={insuranceForm.card_number}
                          onChange={(event) => handleInsuranceField('card_number', event.target.value)}
                          disabled={submitting}
                          maxLength={50}
                          autoComplete="off"
                          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      </div>

                      <div>
                        <label htmlFor="insurance-policy-number" className="block text-xs font-medium text-slate-700">
                          Insurance / Policy Number <span className="text-red-500">*</span>
                        </label>
                        <input
                          id="insurance-policy-number"
                          type="text"
                          value={insuranceForm.policy_number}
                          onChange={(event) => handleInsuranceField('policy_number', event.target.value)}
                          disabled={submitting}
                          maxLength={80}
                          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      </div>

                      <div>
                        <label htmlFor="insurance-principal-number" className="block text-xs font-medium text-slate-700">
                          Principal Member Number
                        </label>
                        <input
                          id="insurance-principal-number"
                          type="text"
                          value={insuranceForm.principal_member_number}
                          onChange={(event) =>
                            handleInsuranceField('principal_member_number', event.target.value)
                          }
                          disabled={submitting}
                          maxLength={80}
                          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      </div>

                      <div>
                        <label htmlFor="insurance-relationship" className="block text-xs font-medium text-slate-700">
                          Relationship to Principal Member
                        </label>
                        <select
                          id="insurance-relationship"
                          value={insuranceForm.relationship_to_principal}
                          onChange={(event) =>
                            handleInsuranceField('relationship_to_principal', event.target.value)
                          }
                          disabled={submitting}
                          className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        >
                          {INSURANCE_RELATIONSHIPS.map((relationship) => (
                            <option key={relationship} value={relationship}>
                              {relationship === 'self'
                                ? 'Self'
                                : relationship.charAt(0).toUpperCase() + relationship.slice(1)}
                            </option>
                          ))}
                        </select>
                      </div>

                      {insuranceForm.relationship_to_principal !== 'self' && (
                        <div>
                          <label htmlFor="insurance-principal-name" className="block text-xs font-medium text-slate-700">
                            Principal Member Name
                          </label>
                          <input
                            id="insurance-principal-name"
                            type="text"
                            value={insuranceForm.principal_name}
                            onChange={(event) => handleInsuranceField('principal_name', event.target.value)}
                            disabled={submitting}
                            maxLength={120}
                            className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                          />
                        </div>
                      )}

                      <div>
                        <label htmlFor="insurance-beneficiary-number" className="block text-xs font-medium text-slate-700">
                          Beneficiary Number
                        </label>
                        <input
                          id="insurance-beneficiary-number"
                          type="text"
                          value={insuranceForm.dependant_number}
                          onChange={(event) => handleInsuranceField('dependant_number', event.target.value)}
                          disabled={submitting}
                          maxLength={60}
                          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                        {insuranceForm.relationship_to_principal === 'child' && (
                          <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                            This beneficiary number is saved on the child&apos;s independent patient record.
                          </p>
                        )}
                      </div>

                      <div>
                        <label htmlFor="insurance-valid-from" className="block text-xs font-medium text-slate-700">
                          Valid From <span className="text-red-500">*</span>
                        </label>
                        <input
                          id="insurance-valid-from"
                          type="date"
                          value={insuranceForm.valid_from}
                          onChange={(event) => handleInsuranceField('valid_from', event.target.value)}
                          disabled={submitting}
                          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      </div>

                      <div>
                        <label htmlFor="insurance-valid-to" className="block text-xs font-medium text-slate-700">
                          Valid Until <span className="text-red-500">*</span>
                        </label>
                        <input
                          id="insurance-valid-to"
                          type="date"
                          value={insuranceForm.valid_to}
                          onChange={(event) => handleInsuranceField('valid_to', event.target.value)}
                          disabled={submitting}
                          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      </div>

                      <div>
                        <label htmlFor="insurance-verification-status" className="block text-xs font-medium text-slate-700">
                          Verification Status
                        </label>
                        <select
                          id="insurance-verification-status"
                          value={insuranceForm.eligibility_status}
                          onChange={(event) =>
                            handleInsuranceField('eligibility_status', event.target.value)
                          }
                          disabled={submitting}
                          className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        >
                          {(
                            canVerifyInsurance
                              ? INSURANCE_VERIFICATION_STATUSES
                              : [
                                  'pending',
                                  ...(insuranceForm.eligibility_status === 'pending'
                                    ? []
                                    : [insuranceForm.eligibility_status]),
                                ]
                          ).map((status) => (
                            <option
                              key={status}
                              value={status}
                              disabled={!canVerifyInsurance && status !== 'pending'}
                            >
                              {status.charAt(0).toUpperCase() + status.slice(1)}
                            </option>
                          ))}
                        </select>
                        {!canVerifyInsurance && (
                          <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                            Only an authorized insurance verifier can set eligibility outcomes.
                            Changes to a verified policy&apos;s membership details return it to pending.
                          </p>
                        )}
                      </div>
                    </div>
                  )}

                  <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-200 bg-white px-3.5 py-3 text-xs leading-relaxed text-slate-700">
                    <input
                      type="checkbox"
                      checked={insuranceForm.confirmed}
                      onChange={(event) => {
                        setInsuranceForm((previous) => ({
                          ...previous,
                          confirmed: event.target.checked,
                        }));
                        if (validationError) setValidationError(null);
                      }}
                      disabled={submitting}
                      className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                    />
                    <span className="flex items-start gap-1.5">
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
                      {insuranceForm.coverage_mode === 'none'
                        ? 'I confirm that no insurance card was presented for this registration.'
                        : 'I reviewed the provider, membership details, and validity dates. This does not verify eligibility.'}
                    </span>
                  </label>
                </>
              )}
                </>
              )}
            </section>

          {!pendingPatient && (
            <>
          {/* Clinical Baseline Summary */}
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500 mb-3">
              Clinical Baseline & Alerts
            </h3>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="patient-allergies" className="block text-xs font-medium text-slate-700">
                  Known Allergies / Drug Intolerances
                </label>
                <textarea
                  id="patient-allergies"
                  rows={2}
                  value={form.allergies}
                  onChange={(e) => handleField('allergies', e.target.value)}
                  disabled={submitting}
                  placeholder="e.g. Penicillin, Sulfa drugs"
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
              <div>
                <label htmlFor="patient-chronic" className="block text-xs font-medium text-slate-700">
                  Chronic Conditions / Non-Communicable Diseases
                </label>
                <textarea
                  id="patient-chronic"
                  rows={2}
                  value={form.chronic_diseases}
                  onChange={(e) => handleField('chronic_diseases', e.target.value)}
                  disabled={submitting}
                  placeholder="e.g. Hypertension, Diabetes Type 2, Asthma"
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            </div>
          </div>

          {/* Initial Next-of-Kin / Emergency Contact (on Registration) */}
          {!isEdit && (
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                  Initial Next-of-Kin / Emergency Contact (Optional)
                </h3>
                <p className="text-[11px] text-slate-500">
                  Recorded immediately on registration. Additional contacts can be managed on the patient profile.
                </p>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label htmlFor="ec-full-name" className="block text-xs font-medium text-slate-700">
                    Contact Full Name
                  </label>
                  <input
                    id="ec-full-name"
                    type="text"
                    value={form.emergency_contact.full_name}
                    onChange={(e) => handleEcField('full_name', e.target.value)}
                    disabled={submitting}
                    maxLength={150}
                    placeholder="e.g. Emmanuel Habimana"
                    className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label htmlFor="ec-relationship" className="block text-xs font-medium text-slate-700">
                    Relationship
                  </label>
                  <input
                    id="ec-relationship"
                    list="ec-relationship-options"
                    type="text"
                    value={form.emergency_contact.relationship}
                    onChange={(e) => handleEcField('relationship', e.target.value)}
                    disabled={submitting}
                    maxLength={60}
                    placeholder="e.g. Spouse, Mother"
                    className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <datalist id="ec-relationship-options">
                    {RELATIONSHIP_SUGGESTIONS.map((rel) => (
                      <option key={rel} value={rel} />
                    ))}
                  </datalist>
                </div>
                <div>
                  <label htmlFor="ec-phone" className="block text-xs font-medium text-slate-700">
                    Contact Phone
                  </label>
                  <input
                    id="ec-phone"
                    type="text"
                    value={form.emergency_contact.phone}
                    onChange={(e) => handleEcField('phone', e.target.value)}
                    disabled={submitting}
                    maxLength={25}
                    placeholder="+250788..."
                    className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              </div>
            </div>
          )}
            </>
          )}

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
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={
                submitting ||
                (pendingPatient && !canManageInsurance) ||
                (hasExactNationalIdMatch && !isEdit)
              }
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 disabled:opacity-60"
            >
              {submitting
                ? isEdit
                  ? 'Saving...'
                  : 'Registering...'
                : pendingPatient
                  ? 'Save Insurance Details'
                  : isEdit
                    ? 'Save Changes'
                    : 'Register Patient'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
