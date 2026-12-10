export const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];

export const NATIONALITY_GROUPS = [
  'RWANDAN',
  'EAST_AFRICA',
  'OTHER_AFRICA',
  'REST_OF_WORLD',
];

export const NATIONALITY_LABELS = {
  RWANDAN: 'Rwandan',
  EAST_AFRICA: 'East Africa (EAC)',
  OTHER_AFRICA: 'Other African Country',
  REST_OF_WORLD: 'Rest of World',
};

export const RELATIONSHIP_SUGGESTIONS = [
  'Spouse',
  'Mother',
  'Father',
  'Parent',
  'Child',
  'Sibling',
  'Guardian',
  'Relative',
  'Friend',
  'Other',
];

export const INSURANCE_RELATIONSHIPS = ['self', 'spouse', 'child', 'dependant', 'parent', 'other'];
export const INSURANCE_VERIFICATION_STATUSES = ['pending', 'verified', 'rejected', 'expired', 'suspended'];

export function validateInsuranceCapture(values = {}) {
  if (!values.confirmed) {
    return 'Confirm the insurance details or confirm that no insurance card was presented.';
  }

  if (values.coverage_mode === 'none') {
    return null;
  }

  if (!['new', 'existing'].includes(values.coverage_mode)) {
    return 'Choose whether to use an existing policy, add a policy, or record self-pay.';
  }
  if (values.coverage_mode === 'existing' && !String(values.policy_id || '').trim()) {
    return 'Select an existing patient policy to confirm or update.';
  }
  if (!String(values.insurer_id || '').trim()) {
    return 'Select an insurance provider.';
  }
  if (String(values.card_number || '').trim().length < 2) {
    return 'Insurance card number is required.';
  }
  if (!String(values.plan_id || '').trim() && !String(values.scheme_name || '').trim()) {
    return 'Select an insurance plan or enter the plan name.';
  }
  if (!INSURANCE_RELATIONSHIPS.includes(values.relationship_to_principal)) {
    return 'Select the relationship to the principal member.';
  }
  if (
    values.eligibility_status &&
    !INSURANCE_VERIFICATION_STATUSES.includes(values.eligibility_status)
  ) {
    return 'Select a valid insurance verification status.';
  }
  if (values.valid_from && values.valid_to && values.valid_from > values.valid_to) {
    return 'Coverage end date cannot be before its start date.';
  }

  return null;
}

export function formatPatientAddress(patient) {
  if (!patient) return '—';
  const parts = [patient.district, patient.sector, patient.cell, patient.village].filter(
    (v) => v && String(v).trim() !== ''
  );
  return parts.length > 0 ? parts.join(' / ') : '—';
}

export function isDemoPatient(patient) {
  return Boolean(patient?.patient_no && String(patient.patient_no).startsWith('PAT-DEMO-'));
}

export function hasClinicalAlerts(patient) {
  if (!patient) return false;
  const allergies = String(patient.allergies || '').trim().toLowerCase();
  const chronic = String(patient.chronic_diseases || '').trim().toLowerCase();
  const noneValues = new Set(['', 'none', 'none reported', 'none reported [demo data]', 'no known drug allergies', 'no known drug allergies [demo data]', 'n/a', '-']);
  return Boolean((allergies && !noneValues.has(allergies)) || (chronic && !noneValues.has(chronic)));
}

export function validatePatientFormInput(values = {}, { isEdit = false } = {}) {
  const fullName = String(values.full_name || '').trim();
  if (!fullName || fullName.length < 2 || fullName.length > 150) {
    return 'Full name is required (2–150 characters).';
  }

  if (!['M', 'F'].includes(String(values.sex || '').toUpperCase())) {
    return 'Sex must be selected (Male or Female).';
  }

  const dob = String(values.date_of_birth || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
    return 'Date of birth is required (YYYY-MM-DD).';
  }
  const today = new Date().toISOString().slice(0, 10);
  if (dob > today) {
    return 'Date of birth cannot be in the future.';
  }
  if (dob < '1900-01-01') {
    return 'Date of birth must be on or after 1900-01-01.';
  }

  const nationalId = String(values.national_id || '').trim();
  if (nationalId && !/^[A-Za-z0-9\-\s]{5,30}$/.test(nationalId)) {
    return 'National ID / Passport must be 5–30 alphanumeric characters.';
  }

  const phone = String(values.phone || '').trim();
  if (phone && !/^[+0-9()\-\s]{6,25}$/.test(phone)) {
    return 'Phone number must be 6–25 valid phone characters.';
  }

  if (!isEdit && values.emergency_contact) {
    const ec = values.emergency_contact;
    const anyFilled = [ec.full_name, ec.relationship, ec.phone, ec.alt_phone, ec.address, ec.notes].some(
      (v) => v && String(v).trim() !== ''
    );
    if (anyFilled) {
      const ecErr = validateEmergencyContactInput(ec);
      if (ecErr) return ecErr;
    }
  }

  return null;
}

export function validateEmergencyContactInput(values = {}) {
  const fullName = String(values.full_name || '').trim();
  if (!fullName || fullName.length < 2 || fullName.length > 150) {
    return 'Emergency contact full name is required (2–150 characters).';
  }

  const relationship = String(values.relationship || '').trim();
  if (!relationship || relationship.length < 2 || relationship.length > 60) {
    return 'Emergency contact relationship is required (2–60 characters).';
  }

  const phone = String(values.phone || '').trim();
  if (!phone || !/^[+0-9()\-\s]{6,25}$/.test(phone)) {
    return 'Emergency contact phone number is required (6–25 valid characters).';
  }

  const altPhone = String(values.alt_phone || '').trim();
  if (altPhone && !/^[+0-9()\-\s]{6,25}$/.test(altPhone)) {
    return 'Alternate phone number must be 6–25 valid characters.';
  }

  return null;
}

export function summarizeHistoryCounts(history) {
  if (!history) {
    return {
      visits: 0,
      triage: 0,
      appointments: 0,
      admissions: 0,
      prescriptions: 0,
      serviceOrders: 0,
      insurances: 0,
      documents: 0,
      invoices: 0,
    };
  }
  return {
    visits: history.visits?.length || 0,
    triage: history.triage_records?.length || 0,
    appointments: history.appointments?.length || 0,
    admissions: history.admissions?.length || 0,
    prescriptions: history.prescriptions?.length || 0,
    serviceOrders: history.service_orders?.length || 0,
    insurances: history.insurances?.length || 0,
    documents: history.documents?.length || 0,
    invoices: history.invoices?.length || 0,
  };
}
