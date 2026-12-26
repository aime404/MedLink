import apiClient from './apiClient';

export async function listDoctorVirtualRooms(params = {}) {
  const res = await apiClient.get('/virtual-consultations/rooms', { params });
  return res.data?.data || [];
}

export async function transitionDoctorVirtualRoom(roomId, action, reason = undefined) {
  const body = reason ? { reason } : {};
  const res = await apiClient.post(`/virtual-consultations/rooms/${roomId}/${action}`, body);
  return res.data?.data;
}

export async function requestDoctorLiveKitToken(roomId) {
  const res = await apiClient.post(`/virtual-consultations/rooms/${roomId}/livekit-token`);
  return res.data?.data;
}

export async function listDoctorRoomMessages(roomId) {
  const res = await apiClient.get(`/virtual-consultations/rooms/${roomId}/messages`);
  return res.data?.data || [];
}

export async function sendDoctorRoomMessage(roomId, payload) {
  const res = await apiClient.post(`/virtual-consultations/rooms/${roomId}/messages`, payload);
  return res.data?.data;
}

export async function listDoctorRoomDocuments(roomId) {
  const res = await apiClient.get(`/virtual-consultations/rooms/${roomId}/documents`);
  return res.data?.data || [];
}

export async function uploadDoctorRoomDocument(roomId, payload) {
  const res = await apiClient.post(`/virtual-consultations/rooms/${roomId}/documents`, payload);
  return res.data?.data;
}

export async function downloadDoctorRoomDocument(roomId, documentId) {
  const res = await apiClient.get(`/virtual-consultations/rooms/${roomId}/documents/${documentId}/content`, { responseType: 'blob' });
  return res.data;
}
