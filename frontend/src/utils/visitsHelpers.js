export const VISIT_TYPES = ['OPD', 'IPD', 'EMERGENCY'];

export const PAYER_TYPE_LABELS = {
  self_pay: 'Self-Pay Patient',
  insurance: 'Insurance Coverage',
  shared_payment: 'Shared Payment (Insurer + Co-pay)',
  institutional_sponsor: 'Institutional Sponsor',
  approved_credit: 'Approved Deferred Credit',
};

export const PAYER_TYPES = Object.keys(PAYER_TYPE_LABELS);

export const URGENCY_CATEGORY_META = {
  emergency: {
    label: 'Emergency',
    tone: 'red',
    description: 'Immediate clinical attention required (never delay for routine payment).',
  },
  urgent: {
    label: 'Urgent',
    tone: 'amber',
    description: 'Prompt clinician review prioritized ahead of routine cases.',
  },
  routine: {
    label: 'Routine',
    tone: 'blue',
    description: 'Standard outpatient / scheduled clinical queue progression.',
  },
};

export const URGENCY_CATEGORIES = Object.keys(URGENCY_CATEGORY_META);

export function getUrgencyBadgeProps(category, urgentFallback = false) {
  const key = category || (urgentFallback ? 'urgent' : 'routine');
  return URGENCY_CATEGORY_META[key] || URGENCY_CATEGORY_META.routine;
}

export function formatPayerType(payerType) {
  return PAYER_TYPE_LABELS[payerType] || 'Self-Pay Patient';
}

export const QUEUE_STATUS_META = {
  waiting_reception: { label: 'Waiting Reception', tone: 'inactive', actionLabel: 'Move to Reception Wait' },
  checked_in: { label: 'Checked In', tone: 'blue', actionLabel: 'Mark Checked In' },
  waiting_triage: { label: 'Waiting Triage', tone: 'amber', actionLabel: 'Send to Triage' },
  in_triage: { label: 'In Triage', tone: 'indigo', actionLabel: 'Start Triage' },
  awaiting_doctor: { label: 'Awaiting Doctor', tone: 'blue', actionLabel: 'Send to Doctor' },
  in_consultation: { label: 'In Consultation', tone: 'indigo', actionLabel: 'Start Consultation' },
  completed: { label: 'Completed', tone: 'active', actionLabel: 'Complete Visit' },
  cancelled: { label: 'Cancelled', tone: 'red', actionLabel: 'Cancel Visit' },
};

export const VISIT_STATUS_META = {
  pending: { label: 'Pending', tone: 'amber' },
  in_progress: { label: 'In Progress', tone: 'blue' },
  completed: { label: 'Completed', tone: 'active' },
  cancelled: { label: 'Cancelled', tone: 'red' },
};

export const ALLOWED_QUEUE_TRANSITIONS = {
  waiting_reception: ['checked_in', 'waiting_triage', 'cancelled'],
  checked_in: ['waiting_triage', 'in_triage', 'awaiting_doctor', 'cancelled'],
  waiting_triage: ['in_triage', 'awaiting_doctor', 'cancelled'],
  in_triage: ['awaiting_doctor', 'in_consultation', 'cancelled'],
  awaiting_doctor: ['in_consultation', 'completed', 'cancelled'],
  in_consultation: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
};

export function getQueueBadgeProps(queueStatus) {
  return QUEUE_STATUS_META[queueStatus] || { label: queueStatus || 'Unknown', tone: 'inactive' };
}

export function getVisitBadgeProps(status) {
  return VISIT_STATUS_META[status] || { label: status || 'pending', tone: 'inactive' };
}

export function getAllowedNextQueueStatuses(currentStatus) {
  return ALLOWED_QUEUE_TRANSITIONS[currentStatus] || [];
}

export function formatBloodPressure(bpSystolic, bpDiastolic) {
  if (bpSystolic !== null && bpSystolic !== undefined && bpDiastolic !== null && bpDiastolic !== undefined) {
    return `${bpSystolic}/${bpDiastolic} mmHg`;
  }
  if (bpSystolic !== null && bpSystolic !== undefined) {
    return `${bpSystolic}/— mmHg`;
  }
  return '—';
}

export function validateOpenVisitInput(values = {}) {
  if (!values.patient_id) {
    return 'Please select a patient.';
  }
  if (!VISIT_TYPES.includes(String(values.visit_type || '').toUpperCase())) {
    return 'Please choose a valid visit type (OPD, IPD, or EMERGENCY).';
  }
  if (values.visit_source === 'appointment' && !values.appointment_id) {
    return 'Please select an appointment to check in.';
  }
  if (!values.department_id) {
    return 'Please select a responsible department.';
  }
  return null;
}

export function validateTriageFormInput(values = {}) {
  const intChecks = [
    ['bp_systolic', 'Systolic BP', 30, 300],
    ['bp_diastolic', 'Diastolic BP', 20, 200],
    ['heart_rate', 'Heart Rate', 20, 260],
    ['resp_rate', 'Respiratory Rate', 5, 80],
    ['spo2', 'SpO2 (%)', 40, 100],
  ];
  let hasValue = false;

  for (const [key, label, min, max] of intChecks) {
    const raw = values[key];
    if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
      hasValue = true;
      const num = Number(raw);
      if (!Number.isInteger(num) || num < min || num > max) {
        return `${label} must be a whole number between ${min} and ${max}.`;
      }
    }
  }

  const decChecks = [
    ['temperature', 'Temperature (°C)', 30.0, 45.0],
    ['weight_kg', 'Weight (kg)', 0.3, 400],
    ['height_cm', 'Height (cm)', 20, 260],
  ];
  for (const [key, label, min, max] of decChecks) {
    const raw = values[key];
    if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
      hasValue = true;
      const num = Number(raw);
      if (!Number.isFinite(num) || num < min || num > max) {
        return `${label} must be between ${min} and ${max}.`;
      }
    }
  }

  const painRaw = values.pain_score;
  if (painRaw !== undefined && painRaw !== null && String(painRaw).trim() !== '') {
    hasValue = true;
    const painNum = Number(painRaw);
    if (!Number.isInteger(painNum) || painNum < 0 || painNum > 10) {
      return 'Pain Score must be a whole number between 0 and 10.';
    }
  }

  const symptoms = String(values.presenting_symptoms || '').trim();
  if (symptoms) {
    hasValue = true;
    if (symptoms.length > 2000) {
      return 'Presenting symptoms must not exceed 2000 characters.';
    }
  }

  const notes = String(values.notes || '').trim();
  if (notes) {
    hasValue = true;
    if (notes.length > 2000) {
      return 'Presenting complaint / triage notes must not exceed 2000 characters.';
    }
  }

  if (!hasValue) {
    return 'Enter at least one vital sign, pain score, presenting symptom, or assessment observation.';
  }
  return null;
}
