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

export async function listPatients(params = {}) {
  const response = await apiClient.get('/patients', {
    params: cleanParams(params),
  });
  return response.data?.data;
}

export async function checkPatientDuplicates(payload) {
  const response = await apiClient.post('/patients/check-duplicates', payload);
  return response.data?.data;
}

export async function getPatientById(patientId) {
  const response = await apiClient.get(`/patients/${patientId}`);
  return response.data?.data?.patient;
}

export async function createPatient(payload) {
  const response = await apiClient.post('/patients', payload);
  return response.data?.data?.patient;
}

export async function updatePatient(patientId, payload) {
  const response = await apiClient.patch(`/patients/${patientId}`, payload);
  return response.data?.data?.patient;
}

export async function listEmergencyContacts(patientId) {
  const response = await apiClient.get(`/patients/${patientId}/contacts`);
  return response.data?.data;
}

export async function addEmergencyContact(patientId, payload) {
  const response = await apiClient.post(`/patients/${patientId}/contacts`, payload);
  return response.data?.data?.contact;
}

export async function updateEmergencyContact(patientId, contactId, payload) {
  const response = await apiClient.patch(`/patients/${patientId}/contacts/${contactId}`, payload);
  return response.data?.data?.contact;
}

export async function deleteEmergencyContact(patientId, contactId) {
  const response = await apiClient.delete(`/patients/${patientId}/contacts/${contactId}`);
  return response.data?.data;
}

export async function getPatientHistory(patientId) {
  const response = await apiClient.get(`/patients/${patientId}/history`);
  return response.data?.data?.history;
}
