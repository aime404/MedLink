import apiClient from './apiClient';

function cleanParams(params = {}) {
  const cleaned = {};
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      cleaned[k] = v;
    }
  }
  return cleaned;
}

export async function getDiagnosticsDashboard() {
  const response = await apiClient.get('/diagnostics/dashboard');
  return response.data?.data;
}

export async function listLabOrders(params = {}) {
  const response = await apiClient.get('/diagnostics/lab/orders', { params: cleanParams(params) });
  return response.data?.data;
}

export async function getLabOrderDetail(orderId) {
  const response = await apiClient.get(`/diagnostics/lab/orders/${orderId}`);
  return response.data?.data;
}

export async function updateLabPriority(orderId, priority) {
  const response = await apiClient.patch(`/diagnostics/lab/orders/${orderId}/priority`, { priority });
  return response.data?.data;
}

export async function registerLabSpecimen(orderId, payload) {
  const response = await apiClient.post(`/diagnostics/lab/orders/${orderId}/specimens`, payload);
  return response.data?.data;
}

export async function rejectLabSpecimen(specimenId, payload) {
  const response = await apiClient.post(`/diagnostics/lab/specimens/${specimenId}/reject`, payload);
  return response.data?.data;
}

export async function saveLabDraftResult(orderId, payload) {
  const response = await apiClient.put(`/diagnostics/lab/orders/${orderId}/result`, payload);
  return response.data?.data;
}

export async function verifyLabResult(orderId, payload = {}) {
  const response = await apiClient.post(`/diagnostics/lab/orders/${orderId}/verify`, payload);
  return response.data?.data;
}

export async function releaseLabResult(orderId) {
  const response = await apiClient.post(`/diagnostics/lab/orders/${orderId}/release`, {});
  return response.data?.data;
}

export async function cancelLabOrder(orderId, payload) {
  const response = await apiClient.post(`/diagnostics/lab/orders/${orderId}/cancel`, payload);
  return response.data?.data;
}

export async function listImagingOrders(params = {}) {
  const response = await apiClient.get('/diagnostics/imaging/orders', { params: cleanParams(params) });
  return response.data?.data;
}

export async function getImagingOrderDetail(orderId) {
  const response = await apiClient.get(`/diagnostics/imaging/orders/${orderId}`);
  return response.data?.data;
}

export async function updateImagingPriority(orderId, priority) {
  const response = await apiClient.patch(`/diagnostics/imaging/orders/${orderId}/priority`, { priority });
  return response.data?.data;
}

export async function scheduleImagingOrder(orderId, payload) {
  const response = await apiClient.post(`/diagnostics/imaging/orders/${orderId}/schedule`, payload);
  return response.data?.data;
}

export async function startImagingExam(orderId, payload = {}) {
  const response = await apiClient.post(`/diagnostics/imaging/orders/${orderId}/start`, payload);
  return response.data?.data;
}

export async function completeImagingExam(orderId, payload = {}) {
  const response = await apiClient.post(`/diagnostics/imaging/orders/${orderId}/complete-exam`, payload);
  return response.data?.data;
}

export async function saveImagingDraftReport(orderId, payload) {
  const response = await apiClient.put(`/diagnostics/imaging/orders/${orderId}/report`, payload);
  return response.data?.data;
}

export async function verifyAndReleaseImagingReport(orderId, payload = {}) {
  const response = await apiClient.post(`/diagnostics/imaging/orders/${orderId}/verify-release`, payload);
  return response.data?.data;
}

export async function cancelImagingOrder(orderId, payload) {
  const response = await apiClient.post(`/diagnostics/imaging/orders/${orderId}/cancel`, payload);
  return response.data?.data;
}

export async function acknowledgeCriticalResult(reportId, payload = {}) {
  const response = await apiClient.post(`/diagnostics/reports/${reportId}/acknowledge-critical`, payload);
  return response.data?.data;
}

export async function amendDiagnosticReport(reportId, payload) {
  const response = await apiClient.post(`/diagnostics/reports/${reportId}/amend`, payload);
  return response.data?.data;
}
