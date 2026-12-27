import api from './apiClient';

export async function getRequestsDashboard(params = {}) {
  const { data } = await api.get('/requests-requisitions/dashboard', { params });
  return data.data;
}

export async function listInternalRequests(params = {}) {
  const { data } = await api.get('/requests-requisitions/requests', { params });
  return data.data;
}

export async function getInternalRequestDetails(id) {
  const { data } = await api.get(`/requests-requisitions/requests/${id}`);
  return data.data;
}

export async function createInternalRequest(payload) {
  const { data } = await api.post('/requests-requisitions/requests', payload);
  return data.data;
}

export async function submitInternalRequest(id) {
  const { data } = await api.post(`/requests-requisitions/requests/${id}/submit`, {});
  return data.data;
}

export async function reviewInternalRequest(id, payload) {
  const { data } = await api.post(`/requests-requisitions/requests/${id}/review`, payload);
  return data.data;
}

export async function cancelInternalRequest(id, payload) {
  const { data } = await api.post(`/requests-requisitions/requests/${id}/cancel`, payload);
  return data.data;
}

export async function fulfillInternalRequest(id, payload) {
  const { data } = await api.post(`/requests-requisitions/requests/${id}/fulfill`, payload);
  return data.data;
}

export async function createShortageRequisition(id, payload) {
  const { data } = await api.post(`/requests-requisitions/requests/${id}/requisition`, payload);
  return data.data;
}

export async function financeReviewRequisition(prId, payload) {
  const { data } = await api.post(`/requests-requisitions/requisitions/${prId}/finance-review`, payload);
  return data.data;
}

export async function procurementReviewRequisition(prId, payload) {
  const { data } = await api.post(`/requests-requisitions/requisitions/${prId}/procurement-review`, payload);
  return data.data;
}

export async function mdApproveRequisition(prId, payload) {
  const { data } = await api.post(`/requests-requisitions/requisitions/${prId}/approve`, payload);
  return data.data;
}

export async function updatePoSupplierStatus(poId, payload) {
  const { data } = await api.patch(`/requests-requisitions/purchase-orders/${poId}/supplier-status`, payload);
  return data.data;
}
