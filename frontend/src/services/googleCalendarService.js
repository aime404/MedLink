import apiClient from './apiClient';

export async function getGoogleCalendarStatus(params = {}) {
  const res = await apiClient.get('/calendar/google/status', { params });
  return res.data?.data;
}

export async function getGoogleOAuthUrl(params = {}) {
  const res = await apiClient.get('/calendar/google/oauth/url', { params });
  return res.data?.data;
}

export async function disconnectGoogleCalendar(connectionId) {
  const res = await apiClient.post(`/calendar/google/connections/${connectionId}/disconnect`);
  return res.data?.data;
}

export async function syncAppointmentToGoogleCalendar(appointmentId) {
  const res = await apiClient.post(`/calendar/google/appointments/${appointmentId}/sync`);
  return res.data?.data;
}
