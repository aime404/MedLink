export const DISCHARGE_STATUS_OPTIONS = [
  { value: 'recovered', label: 'Recovered / Outpatient Discharge' },
  { value: 'transferred', label: 'Transferred' },
  { value: 'absconded', label: 'Absconded' },
  { value: 'died', label: 'Deceased' },
];

export const CONSULTATION_STATUS_META = {
  draft: { label: 'Draft', tone: 'amber' },
  finalized: { label: 'Finalized (Locked)', tone: 'emerald' },
  amended: { label: 'Amended', tone: 'indigo' },
  expired: { label: 'Expired (Read-Only)', tone: 'red' },
};

export const DIAGNOSIS_TYPE_META = {
  provisional: { label: 'Provisional', tone: 'amber' },
  differential: { label: 'Differential', tone: 'blue' },
  final: { label: 'Final', tone: 'emerald' },
};

export const DIAGNOSIS_TYPES = Object.keys(DIAGNOSIS_TYPE_META);

export function getConsultationBadgeProps(status) {
  return CONSULTATION_STATUS_META[status] || CONSULTATION_STATUS_META.draft;
}

export function canReopenConsultation(consultation, user) {
  if (!consultation || !user || consultation.status !== 'expired') {
    return false;
  }
  const permissions = Array.isArray(user.permissions) ? user.permissions : [];
  if (!permissions.includes('consultations.reopen')) {
    return false;
  }
  const roles = Array.isArray(user.roles) ? user.roles : [];
  const roleCodes = roles.map((r) => (typeof r === 'string' ? r : r?.code || r?.name)).filter(Boolean);
  if (roleCodes.includes('clinical_director') || user.role === 'clinical_director') {
    return true;
  }
  return Number(consultation.doctor_id) === Number(user.id);
}

export function validateReopenReason(reason) {
  const trimmed = String(reason || '').trim();
  if (trimmed.length < 5) {
    return 'Reopen reason must be at least 5 characters.';
  }
  if (trimmed.length > 500) {
    return 'Reopen reason must not exceed 500 characters.';
  }
  return null;
}

export function getDiagnosisTypeBadgeProps(diagnosisType) {
  return DIAGNOSIS_TYPE_META[diagnosisType] || DIAGNOSIS_TYPE_META.provisional;
}

export function formatPhysicalExamText(exam) {
  if (!exam) return '';
  if (typeof exam === 'string') return exam;
  if (typeof exam === 'object') {
    if (exam.findings) return String(exam.findings);
    if (exam.summary) return String(exam.summary);
    return JSON.stringify(exam);
  }
  return String(exam);
}

const CONSULTATION_FIELD_KEYS = [
  'complaints',
  'history_of_present_illness',
  'medical_history',
  'surgical_history',
  'family_history',
  'current_medications',
  'physical_exam',
  'clinical_findings',
  'clinical_notes',
  'assessment',
  'treatment_plan',
  'followup_instructions',
];

export function validateConsultationInput(values = {}) {
  const hasAny = CONSULTATION_FIELD_KEYS.some(
    (k) => values[k] !== undefined && values[k] !== null && String(values[k]).trim() !== ''
  );
  if (!hasAny) {
    return 'Enter at least one clinical documentation field (complaints, history, exam, assessment, or plan).';
  }
  if (String(values.complaints || '').trim().length > 4000) {
    return 'Complaints must not exceed 4000 characters.';
  }
  if (String(values.clinical_notes || '').trim().length > 5000) {
    return 'Clinical notes must not exceed 5000 characters.';
  }
  if (String(values.treatment_plan || '').trim().length > 4000) {
    return 'Treatment plan must not exceed 4000 characters.';
  }
  if (String(values.followup_instructions || '').trim().length > 3000) {
    return 'Follow-up instructions must not exceed 3000 characters.';
  }
  return null;
}

export function validateAmendmentInput(values = {}) {
  const reason = String(values.reason || '').trim();
  if (reason.length < 5 || reason.length > 500) {
    return 'Formal amendment reason is required (5–500 characters).';
  }
  return validateConsultationInput(values);
}

export function validatePrescriptionInput(values = {}) {
  if (!values.drug_id) {
    return 'Please select a medication from the catalog.';
  }
  const dose = String(values.dose || '').trim();
  if (!dose || dose.length > 100) {
    return 'Dose is required (1–100 characters).';
  }
  const frequency = String(values.frequency || '').trim();
  if (!frequency || frequency.length > 100) {
    return 'Frequency is required (1–100 characters).';
  }
  const qty = Number(values.quantity);
  if (!Number.isInteger(qty) || qty <= 0) {
    return 'Quantity must be a positive whole number.';
  }
  if (values.duration_days !== undefined && values.duration_days !== null && String(values.duration_days).trim() !== '') {
    const dur = Number(values.duration_days);
    if (!Number.isInteger(dur) || dur <= 0 || dur > 365) {
      return 'Duration days must be a whole number between 1 and 365.';
    }
  }
  if (String(values.instructions || '').trim().length > 500) {
    return 'Medication instructions must not exceed 500 characters.';
  }
  return null;
}

export function validateServiceOrderInput(values = {}) {
  if (!values.service_id) {
    return 'Please select a laboratory, imaging, or clinical service.';
  }
  const qty = Number(values.quantity || 1);
  if (!Number.isInteger(qty) || qty <= 0 || qty > 100) {
    return 'Order quantity must be a whole number between 1 and 100.';
  }
  if (String(values.clinical_notes || '').trim().length > 500) {
    return 'Clinical order indication must not exceed 500 characters.';
  }
  return null;
}

export function filterServicesByType(services = [], serviceType = 'all') {
  if (!serviceType || serviceType === 'all') return services;
  return services.filter((s) => s.service_type === serviceType);
}
