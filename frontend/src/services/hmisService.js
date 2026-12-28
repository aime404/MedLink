import api from './apiClient';

export async function listHmisReports(params = {}) {
  const { data } = await api.get('/hmis/reports', { params });
  return data.data || [];
}

export async function generateHmisReport(payload) {
  const { data } = await api.post('/hmis/reports', payload);
  return data.data;
}

export async function getHmisReport(id) {
  const { data } = await api.get(`/hmis/reports/${id}`);
  return data.data;
}

export async function reviewHmisReport(id) {
  const { data } = await api.post(`/hmis/reports/${id}/review`, {});
  return data.data;
}

export async function approveHmisReport(id) {
  const { data } = await api.post(`/hmis/reports/${id}/approve`, {});
  return data.data;
}

export async function reopenHmisReport(id, payload) {
  const { data } = await api.post(`/hmis/reports/${id}/reopen`, payload);
  return data.data;
}

export async function exportHmisReportJson(id) {
  const { data } = await api.get(`/hmis/reports/${id}/export`, { params: { format: 'json' } });
  return data.data;
}

export async function listPatientImmunizations(patientId) {
  const { data } = await api.get(`/patients/${patientId}/immunizations`);
  return data.data || [];
}

export async function recordPatientImmunization(patientId, payload) {
  const { data } = await api.post(`/patients/${patientId}/immunizations`, payload);
  return data.data;
}

export async function cancelPatientImmunization(patientId, immId, payload) {
  const { data } = await api.post(`/patients/${patientId}/immunizations/${immId}/cancel`, payload);
  return data.data;
}
