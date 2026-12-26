export const CLINICAL_CLEARANCE_STATES = {
  cleared: {
    status: 'cleared',
    label: 'Cleared',
    message: 'Consultation financial clearance is satisfied. You may proceed.',
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200',
    bannerClass: 'border-emerald-200 bg-emerald-50/70 text-emerald-950',
    cleared: true,
  },
  not_cleared: {
    status: 'not_cleared',
    label: 'Not Cleared',
    message: 'Consultation is not financially cleared. Refer the patient to Cashier / Finance.',
    badgeClass: 'bg-amber-100 text-amber-900 border-amber-300',
    bannerClass: 'border-amber-300 bg-amber-50 text-amber-950',
    cleared: false,
  },
  pending_authorization: {
    status: 'pending_authorization',
    label: 'Pending Authorization',
    message: 'Payment has been recorded and is awaiting Finance authorization. Do not proceed.',
    badgeClass: 'bg-orange-100 text-orange-900 border-orange-300',
    bannerClass: 'border-orange-300 bg-orange-50 text-orange-950',
    cleared: false,
  },
  emergency_authorized: {
    status: 'emergency_authorized',
    label: 'Emergency Authorized',
    message: 'Valid clinical emergency exception recorded. Proceed under the documented exception.',
    badgeClass: 'bg-rose-100 text-rose-800 border-rose-200',
    bannerClass: 'border-rose-200 bg-rose-50/70 text-rose-950',
    cleared: true,
  },
};

export function deriveClinicalClearance(gateOrStatus) {
  if (!gateOrStatus) return CLINICAL_CLEARANCE_STATES.not_cleared;
  if (typeof gateOrStatus === 'string') {
    if (CLINICAL_CLEARANCE_STATES[gateOrStatus]) return CLINICAL_CLEARANCE_STATES[gateOrStatus];
    if (gateOrStatus === 'emergency_exception') return CLINICAL_CLEARANCE_STATES.emergency_authorized;
    if (gateOrStatus === 'pending_authorization' || gateOrStatus === 'pending_approval') {
      return CLINICAL_CLEARANCE_STATES.pending_authorization;
    }
    if (['payment_confirmed', 'insurance_authorized', 'released_for_service'].includes(gateOrStatus)) {
      return CLINICAL_CLEARANCE_STATES.cleared;
    }
    return CLINICAL_CLEARANCE_STATES.not_cleared;
  }

  if (gateOrStatus.clinical_status?.status && CLINICAL_CLEARANCE_STATES[gateOrStatus.clinical_status.status]) {
    return CLINICAL_CLEARANCE_STATES[gateOrStatus.clinical_status.status];
  }
  const rawStatus = gateOrStatus.status || gateOrStatus.payment_gate_status;
  if (rawStatus === 'emergency_exception') return CLINICAL_CLEARANCE_STATES.emergency_authorized;
  if (gateOrStatus.cleared) return CLINICAL_CLEARANCE_STATES.cleared;
  if (rawStatus === 'pending_authorization' || gateOrStatus.pending_authorization) {
    return CLINICAL_CLEARANCE_STATES.pending_authorization;
  }
  return CLINICAL_CLEARANCE_STATES.not_cleared;
}
