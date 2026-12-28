import api from './apiClient';

export async function getPortalBillingOverview(params = {}) {
  const { data } = await api.get('/portal/billing', { params });
  return data.data;
}

export async function getPortalInvoiceDetail(invoiceId, params = {}) {
  const { data } = await api.get(`/portal/billing/invoices/${invoiceId}`, { params });
  return data.data;
}

export async function getPortalReceipt(paymentId, params = {}) {
  const { data } = await api.get(`/portal/billing/receipts/${paymentId}`, { params });
  return data.data;
}

export async function submitPortalBillingInquiry(payload) {
  const { data } = await api.post('/portal/billing/inquiries', payload);
  return data.data;
}

export async function listMyPortalFeedback(params = {}) {
  const { data } = await api.get('/portal/feedback', { params });
  return data.data || [];
}

export async function submitPortalFeedback(payload) {
  const { data } = await api.post('/portal/feedback', payload);
  return data.data;
}

export async function listStaffFeedbackQueue(params = {}) {
  const { data } = await api.get('/feedback', { params });
  return data.data || [];
}

export async function updateFeedbackWorkflow(id, payload) {
  const { data } = await api.post(`/feedback/${id}/workflow`, payload);
  return data.data;
}

export async function getFeedbackReport(params = {}) {
  const { data } = await api.get('/feedback/report', { params });
  return data.data;
}
