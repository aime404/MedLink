export const PRIORITY_META = {
  routine: { label: 'Routine', tone: 'slate' },
  urgent: { label: 'Urgent', tone: 'amber' },
  stat: { label: 'STAT', tone: 'red' },
};

export const WORKFLOW_STAGE_META = {
  pending: { label: 'Pending Intake', tone: 'amber' },
  specimen_collected: { label: 'Specimen Collected', tone: 'blue' },
  specimen_rejected: { label: 'Specimen Rejected', tone: 'red' },
  scheduled: { label: 'Scheduled', tone: 'blue' },
  in_progress: { label: 'In Progress', tone: 'indigo' },
  exam_completed: { label: 'Exam Completed', tone: 'blue' },
  draft_result: { label: 'Draft Result', tone: 'indigo' },
  verified: { label: 'Verified (Pending Release)', tone: 'blue' },
  released: { label: 'Released', tone: 'emerald' },
  cancelled: { label: 'Cancelled', tone: 'slate' },
  not_performed: { label: 'Not Performed', tone: 'slate' },
};

export const ABNORMAL_FLAG_META = {
  normal: { label: 'Normal', tone: 'emerald' },
  low: { label: 'Low', tone: 'amber' },
  high: { label: 'High', tone: 'amber' },
  critical: { label: 'Critical', tone: 'red' },
  abnormal: { label: 'Abnormal', tone: 'red' },
};

export const SPECIMEN_TYPE_OPTIONS = [
  'Whole Blood (EDTA)',
  'Serum / Clotted Blood',
  'Plasma (Citrate / Heparin)',
  'Urine (Midstream)',
  'Sputum',
  'Stool',
  'Swab / Culture',
  'Other Clinical Specimen',
];

export function getPriorityBadgeProps(priority) {
  return PRIORITY_META[priority] || PRIORITY_META.routine;
}

export function getWorkflowStageBadgeProps(stage) {
  return WORKFLOW_STAGE_META[stage] || { label: stage || 'Pending', tone: 'slate' };
}

export function getAbnormalFlagBadgeProps(flag) {
  return ABNORMAL_FLAG_META[flag] || ABNORMAL_FLAG_META.normal;
}

export function validateSpecimenForm({ specimen_type, container_code, notes }) {
  const type = String(specimen_type || '').trim();
  if (type.length < 2 || type.length > 80) {
    return { valid: false, error: 'Specimen type must be between 2 and 80 characters.' };
  }
  if (container_code && String(container_code).trim().length > 64) {
    return { valid: false, error: 'Container code must be 64 characters or fewer.' };
  }
  if (notes && String(notes).trim().length > 255) {
    return { valid: false, error: 'Collection notes must be 255 characters or fewer.' };
  }
  return { valid: true, error: null };
}

export function validateSpecimenRejectionForm({ rejection_reason }) {
  const reason = String(rejection_reason || '').trim();
  if (reason.length < 3 || reason.length > 255) {
    return { valid: false, error: 'Rejection reason must be between 3 and 255 characters.' };
  }
  return { valid: true, error: null, reason };
}

export function validateLabResultForm({ numeric_value, result_text }) {
  const rawNum = numeric_value !== undefined && numeric_value !== null ? String(numeric_value).trim() : '';
  const text = String(result_text || '').trim();
  if (rawNum !== '') {
    const parsed = Number(rawNum);
    if (!Number.isFinite(parsed)) {
      return { valid: false, error: 'Numeric value must be a valid finite number.' };
    }
  }
  if (!rawNum && !text) {
    return { valid: false, error: 'Enter either a numeric result value or textual interpretation.' };
  }
  if (text.length > 4000) {
    return { valid: false, error: 'Result interpretation must be 4000 characters or fewer.' };
  }
  return { valid: true, error: null };
}

export function validateImagingReportForm({ findings }) {
  const text = String(findings || '').trim();
  if (text.length < 3) {
    return { valid: false, error: 'Enter imaging findings (at least 3 characters).' };
  }
  if (text.length > 4000) {
    return { valid: false, error: 'Imaging findings must be 4000 characters or fewer.' };
  }
  return { valid: true, error: null };
}

export function validateCancelOrderForm({ mode = 'cancelled', reason }) {
  if (!['cancelled', 'not_performed'].includes(mode)) {
    return { valid: false, error: 'Cancellation mode must be cancelled or not_performed.' };
  }
  const trimmed = String(reason || '').trim();
  if (trimmed.length < 3 || trimmed.length > 255) {
    return {
      valid: false,
      error: 'Please provide a reason between 3 and 255 characters.',
    };
  }
  return { valid: true, error: null, mode, reason: trimmed };
}

export function validateDiagnosticAmendmentForm({ amendment_reason, result_text, numeric_value }) {
  const reason = String(amendment_reason || '').trim();
  if (reason.length < 5 || reason.length > 500) {
    return { valid: false, error: 'Amendment reason is required (5–500 characters).' };
  }
  const text = String(result_text || '').trim();
  const hasNum = numeric_value !== undefined && numeric_value !== null && String(numeric_value).trim() !== '';
  if (hasNum && !Number.isFinite(Number(numeric_value))) {
    return { valid: false, error: 'Amended numeric value must be a finite number.' };
  }
  if (!text && !hasNum) {
    return { valid: false, error: 'Amended report must include findings or a numeric result.' };
  }
  return { valid: true, error: null, reason };
}
