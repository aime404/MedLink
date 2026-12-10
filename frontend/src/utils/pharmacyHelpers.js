export const PHARMACY_STATUS_META = {
  prescribed: { label: 'Pending Dispense', tone: 'amber' },
  paid: { label: 'Paid · Ready', tone: 'blue' },
  partially_dispensed: { label: 'Partially Dispensed', tone: 'indigo' },
  dispensed: { label: 'Dispensed', tone: 'emerald' },
  cancelled: { label: 'Cancelled', tone: 'slate' },
};

export const DISPENSATION_STATUS_META = {
  recorded: { label: 'Recorded', tone: 'emerald' },
  reversed: { label: 'Reversed', tone: 'red' },
};

export function getPharmacyStatusBadgeProps(status) {
  return PHARMACY_STATUS_META[status] || { label: status || 'Unknown', tone: 'slate' };
}

export function getDispensationStatusBadgeProps(status) {
  return DISPENSATION_STATUS_META[status] || { label: status || 'Unknown', tone: 'slate' };
}

export function validateDispenseForm({
  quantity_dispensed,
  remaining_quantity,
  drug_stock_qty,
  notes,
}) {
  const qty = Number(quantity_dispensed);
  if (!Number.isInteger(qty) || qty < 1) {
    return { valid: false, error: 'Quantity to dispense must be a whole number of at least 1.' };
  }
  const rem = Number(remaining_quantity || 0);
  if (qty > rem) {
    return {
      valid: false,
      error: `Cannot dispense ${qty}; only ${rem} remaining on this prescription.`,
    };
  }
  const stock = Number(drug_stock_qty ?? 0);
  if (qty > stock) {
    return {
      valid: false,
      error: `Insufficient stock (${stock} available) for requested quantity (${qty}).`,
    };
  }
  if (notes && String(notes).trim().length > 255) {
    return { valid: false, error: 'Dispensing notes must be 255 characters or fewer.' };
  }
  return { valid: true, error: null, quantity: qty, willComplete: qty === rem };
}

export function validateReversalReason(reason) {
  const trimmed = String(reason || '').trim();
  if (trimmed.length < 3 || trimmed.length > 255) {
    return {
      valid: false,
      error: 'Please enter a reversal reason between 3 and 255 characters.',
    };
  }
  return { valid: true, error: null, reason: trimmed };
}

export function validateCancelPrescriptionReason(reason) {
  const trimmed = String(reason || '').trim();
  if (trimmed.length < 3 || trimmed.length > 255) {
    return {
      valid: false,
      error: 'Please enter a rejection or cancellation reason between 3 and 255 characters.',
    };
  }
  return { valid: true, error: null, reason: trimmed };
}

export function generateDispenseRequestId() {
  const rand = Math.random().toString(36).slice(2, 10);
  return `rx-${Date.now()}-${rand}`;
}
