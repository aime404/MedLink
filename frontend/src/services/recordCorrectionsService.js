import apiClient from './apiClient';

export async function listCorrectionRequests(params = {}) {
  const res = await apiClient.get('/record-corrections', { params });
  return res.data?.data || [];
}

export async function createCorrectionRequest(payload) {
  const res = await apiClient.post('/record-corrections', payload);
  return res.data?.data;
}

export async function approveCorrectionRequest(requestId, payload = {}) {
  const res = await apiClient.post(`/record-corrections/${requestId}/approve`, payload);
  return res.data?.data;
}

export async function rejectCorrectionRequest(requestId, payload) {
  const res = await apiClient.post(`/record-corrections/${requestId}/reject`, payload);
  return res.data?.data;
}
