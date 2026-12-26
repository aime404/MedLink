import apiClient from './apiClient';

export async function getPortalDashboard(params = {}) {
  const res = await apiClient.get('/portal/me', { params });
  return res.data?.data;
}

export async function getBookingOptions(params = {}) {
  const res = await apiClient.get('/portal/booking-options', { params });
  return res.data?.data;
}

export async function getAvailableSlots(params = {}) {
  const res = await apiClient.get('/portal/available-slots', { params });
  return res.data?.data;
}

export async function bookPortalAppointment(payload) {
  const res = await apiClient.post('/portal/appointments', payload);
  return res.data?.data;
}

export async function reschedulePortalAppointment(appointmentId, payload) {
  const res = await apiClient.post(`/portal/appointments/${appointmentId}/reschedule`, payload);
  return res.data?.data;
}

export async function cancelPortalAppointment(appointmentId, reason) {
  const res = await apiClient.post(`/portal/appointments/${appointmentId}/cancel`, { reason });
  return res.data?.data;
}

export async function downloadPortalDocument(documentId) {
  const res = await apiClient.get(`/portal/documents/${documentId}/content`, { responseType: 'blob' });
  return res.data;
}

export async function getPortalIps(params = {}) {
  const res = await apiClient.get('/portal/ips', { params });
  return res.data?.data;
}

export async function downloadPortalIpsPdf(params = {}) {
  const res = await apiClient.get('/portal/ips/pdf', { params, responseType: 'blob' });
  return res.data;
}
