import apiClient from './apiClient';

function cleanParams(params = {}) {
  const cleaned = {};
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      cleaned[key] = value;
    }
  }
  return cleaned;
}

export async function getAppointmentOptions() {
  const response = await apiClient.get('/appointments/options');
  return response.data?.data;
}

export async function listAppointments(params = {}) {
  const response = await apiClient.get('/appointments', {
    params: cleanParams(params),
  });
  return response.data?.data;
}

export async function getAppointmentById(appointmentId) {
  const response = await apiClient.get(`/appointments/${appointmentId}`);
  return response.data?.data?.appointment;
}

export async function createAppointment(payload) {
  const response = await apiClient.post('/appointments', payload);
  return response.data?.data?.appointment;
}

export async function updateAppointment(appointmentId, payload) {
  const response = await apiClient.patch(`/appointments/${appointmentId}`, payload);
  return response.data?.data?.appointment;
}

export async function cancelAppointment(appointmentId, payload) {
  const response = await apiClient.post(`/appointments/${appointmentId}/cancel`, payload);
  return response.data?.data?.appointment;
}

export async function checkInAppointment(appointmentId, payload = {}) {
  const response = await apiClient.post(`/appointments/${appointmentId}/check-in`, payload);
  return response.data?.data;
}
