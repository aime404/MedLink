import apiClient from './apiClient';

export async function listClinicalAlerts(params = {}) {
  const res = await apiClient.get('/clinical-alerts', { params });
  return res.data?.data || [];
}

export async function getConsultationClinicalAlerts(consultationId) {
  const res = await apiClient.get(`/clinical-alerts/consultation/${consultationId}`);
  return res.data?.data || [];
}

export async function acknowledgeClinicalAlert(alertId, payload) {
  const res = await apiClient.post(`/clinical-alerts/${alertId}/acknowledge`, payload);
  return res.data?.data;
}
