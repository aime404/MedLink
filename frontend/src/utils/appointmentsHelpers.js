export const APPOINTMENT_STATUS_META = {
  scheduled: { label: 'Scheduled', tone: 'blue' },
  confirmed: { label: 'Confirmed', tone: 'indigo' },
  checked_in: { label: 'Checked In', tone: 'amber' },
  completed: { label: 'Completed', tone: 'active' },
  cancelled: { label: 'Cancelled', tone: 'red' },
  no_show: { label: 'No-Show', tone: 'inactive' },
};

export function getAppointmentBadgeProps(status) {
  return APPOINTMENT_STATUS_META[status] || { label: status || 'Scheduled', tone: 'inactive' };
}

export function canRescheduleOrConfirm(appointment) {
  return Boolean(appointment && ['scheduled', 'confirmed'].includes(appointment.status));
}

export function canCancelAppointment(appointment) {
  return Boolean(appointment && ['scheduled', 'confirmed'].includes(appointment.status));
}

export function canCheckInAppointment(appointment) {
  return Boolean(
    appointment &&
      ['scheduled', 'confirmed'].includes(appointment.status) &&
      !appointment.linked_visit_id
  );
}

export function formatAppointmentSlot(dateStr, timeStr) {
  if (!dateStr) return '—';
  return timeStr ? `${dateStr} · ${String(timeStr).slice(0, 5)}` : `${dateStr} (No fixed time)`;
}

export function validateAppointmentFormInput(values = {}, { allowPastDate = false } = {}) {
  if (!values.patient_id) {
    return 'Please select a registered patient.';
  }
  if (!values.department_id) {
    return 'Please select a destination department.';
  }
  const dateStr = String(values.appointment_date || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return 'Please enter a valid appointment date (YYYY-MM-DD).';
  }
  const parsed = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== dateStr) {
    return 'Appointment date is not a valid calendar date.';
  }
  if (!allowPastDate) {
    const todayStr = new Date().toISOString().slice(0, 10);
    if (dateStr < todayStr) {
      return 'Appointment date cannot be in the past.';
    }
  }
  const timeStr = String(values.appointment_time || '').trim();
  if (timeStr && !/^([01]\d|2[0-3]):[0-5]\d$/.test(timeStr)) {
    return 'Appointment time must use 24-hour HH:MM format.';
  }
  const reason = String(values.reason || '').trim();
  if (reason.length > 255) {
    return 'Reason must not exceed 255 characters.';
  }
  return null;
}
