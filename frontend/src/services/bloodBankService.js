import api from './apiClient';

export async function getBloodBankDashboard() {
  const { data } = await api.get('/blood-bank/dashboard');
  return data.data;
}

export async function listBloodProtocols() {
  const { data } = await api.get('/blood-bank/protocols');
  return data.data || [];
}

export async function createBloodProtocol(payload) {
  const { data } = await api.post('/blood-bank/protocols', payload);
  return data.data;
}

export async function approveBloodProtocol(id) {
  const { data } = await api.post(`/blood-bank/protocols/${id}/approve`, {});
  return data.data;
}

export async function listBloodDonors(params = {}) {
  const { data } = await api.get('/blood-bank/donors', { params });
  return data.data || [];
}

export async function registerBloodDonor(payload) {
  const { data } = await api.post('/blood-bank/donors', payload);
  return data.data;
}

export async function recordDonorScreening(donorId, payload) {
  const { data } = await api.post(`/blood-bank/donors/${donorId}/screenings`, payload);
  return data.data;
}

export async function listBloodUnits(params = {}) {
  const { data } = await api.get('/blood-bank/units', { params });
  return data.data || [];
}

export async function collectBloodUnit(payload) {
  const { data } = await api.post('/blood-bank/units', payload);
  return data.data;
}

export async function recordBloodUnitTest(unitId, payload) {
  const { data } = await api.post(`/blood-bank/units/${unitId}/tests`, payload);
  return data.data;
}

export async function releaseBloodUnit(unitId) {
  const { data } = await api.post(`/blood-bank/units/${unitId}/release`, {});
  return data.data;
}

export async function recallBloodUnit(unitId, payload) {
  const { data } = await api.post(`/blood-bank/units/${unitId}/recall`, payload);
  return data.data;
}

export async function disposeBloodUnit(unitId, payload) {
  const { data } = await api.post(`/blood-bank/units/${unitId}/dispose`, payload);
  return data.data;
}

export async function getBloodUnitTraceability(unitId) {
  const { data } = await api.get(`/blood-bank/units/${unitId}/traceability`);
  return data.data;
}

export async function listBloodStorageUnits() {
  const { data } = await api.get('/blood-bank/storage-units');
  return data.data || [];
}

export async function createBloodStorageUnit(payload) {
  const { data } = await api.post('/blood-bank/storage-units', payload);
  return data.data;
}

export async function recordStorageTemperature(storageId, payload) {
  const { data } = await api.post(`/blood-bank/storage-units/${storageId}/temperature`, payload);
  return data.data;
}

export async function listBloodRequests(params = {}) {
  const { data } = await api.get('/blood-bank/requests', { params });
  return data.data || [];
}

export async function createBloodRequest(payload) {
  const { data } = await api.post('/blood-bank/requests', payload);
  return data.data;
}

export async function recordBloodCrossmatch(requestId, payload) {
  const { data } = await api.post(`/blood-bank/requests/${requestId}/crossmatches`, payload);
  return data.data;
}

export async function issueBloodUnit(requestId, payload) {
  const { data } = await api.post(`/blood-bank/requests/${requestId}/issue`, payload);
  return data.data;
}

export async function recordBloodTransfusion(issueId, payload) {
  const { data } = await api.post(`/blood-bank/issues/${issueId}/transfusion`, payload);
  return data.data;
}
