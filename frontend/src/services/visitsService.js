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

export async function getVisitOptions(params = {}) {
  const response = await apiClient.get('/visits/options', {
    params: cleanParams(params),
  });
  return response.data?.data;
}

export async function listEligibleAppointments(params = {}) {
  const response = await apiClient.get('/visits/eligible-appointments', {
    params: cleanParams(params),
  });
  return response.data?.data;
}

export async function listVisits(params = {}) {
  const response = await apiClient.get('/visits', {
    params: cleanParams(params),
  });
  return response.data?.data;
}

export async function getVisitById(visitId) {
  const response = await apiClient.get(`/visits/${visitId}`);
  return response.data?.data?.visit;
}

export async function openVisit(payload) {
  const response = await apiClient.post('/visits', payload);
  return response.data?.data?.visit;
}

export async function updateVisitQueue(visitId, payload) {
  const response = await apiClient.patch(`/visits/${visitId}/queue`, payload);
  return response.data?.data?.visit;
}

export async function listVisitTriage(visitId) {
  const response = await apiClient.get(`/visits/${visitId}/triage`);
  return response.data?.data;
}

export async function recordTriage(visitId, payload) {
  const response = await apiClient.post(`/visits/${visitId}/triage`, payload);
  return response.data?.data;
}
