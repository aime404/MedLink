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

export async function listPortalVirtualConsultations(params = {}) {
  const res = await apiClient.get('/portal/virtual-consultations', { params });
  return res.data?.data || [];
}

export async function recordPortalVirtualConsent(roomId, payload = {}) {
  const res = await apiClient.post(`/portal/virtual-consultations/${roomId}/consent`, payload);
  return res.data?.data;
}

export async function withdrawPortalVirtualConsent(roomId, reason) {
  const res = await apiClient.post(`/portal/virtual-consultations/${roomId}/consent/withdraw`, { reason });
  return res.data?.data;
}

export async function enterPortalVirtualWaitingRoom(roomId) {
  const res = await apiClient.post(`/portal/virtual-consultations/${roomId}/wait`);
  return res.data?.data;
}

export async function requestPortalVirtualJoinToken(roomId) {
  const res = await apiClient.post(`/portal/virtual-consultations/${roomId}/join-token`);
  return res.data?.data;
}

export async function requestPortalLiveKitToken(roomId) {
  const res = await apiClient.post(`/portal/virtual-consultations/${roomId}/livekit-token`);
  return res.data?.data;
}

export async function listPortalRoomMessages(roomId) {
  const res = await apiClient.get(`/portal/virtual-consultations/${roomId}/messages`);
  return res.data?.data || [];
}

export async function sendPortalRoomMessage(roomId, payload) {
  const res = await apiClient.post(`/portal/virtual-consultations/${roomId}/messages`, payload);
  return res.data?.data;
}

export async function listPortalRoomDocuments(roomId) {
  const res = await apiClient.get(`/portal/virtual-consultations/${roomId}/documents`);
  return res.data?.data || [];
}

export async function uploadPortalRoomDocument(roomId, payload) {
  const res = await apiClient.post(`/portal/virtual-consultations/${roomId}/documents`, payload);
  return res.data?.data;
}

export async function downloadPortalRoomDocument(roomId, documentId) {
  const res = await apiClient.get(`/portal/virtual-consultations/${roomId}/documents/${documentId}/content`, { responseType: 'blob' });
  return res.data;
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
