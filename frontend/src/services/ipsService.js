import apiClient from './apiClient';

export async function getPatientIps(patientId) {
  const res = await apiClient.get(`/ips/patient/${patientId}`);
  return res.data?.data;
}

export async function generateIpsDraft(patientId, payload = {}) {
  const res = await apiClient.post(`/ips/patient/${patientId}/generate`, payload);
  return res.data?.data;
}

export async function approveIpsVersion(versionId, payload = {}) {
  const res = await apiClient.post(`/ips/${versionId}/approve`, payload);
  return res.data?.data;
}

export async function downloadIpsPdf(versionId) {
  const res = await apiClient.get(`/ips/${versionId}/pdf`, { responseType: 'blob' });
  return res.data;
}

export async function downloadPatientIpsPdf(patientId) {
  const res = await apiClient.get(`/ips/patient/${patientId}/pdf`, { responseType: 'blob' });
  return res.data;
}
