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

export async function getPharmacyDashboard() {
  const response = await apiClient.get('/pharmacy/dashboard');
  return response.data?.data;
}

export async function listPharmacyPrescriptions(params = {}) {
  const response = await apiClient.get('/pharmacy/prescriptions', {
    params: cleanParams(params),
  });
  return response.data?.data;
}

export async function getPharmacyPrescriptionDetail(prescriptionId) {
  const response = await apiClient.get(`/pharmacy/prescriptions/${prescriptionId}`);
  return response.data?.data;
}

export async function dispensePrescription(prescriptionId, payload) {
  const response = await apiClient.post(
    `/pharmacy/prescriptions/${prescriptionId}/dispense`,
    payload
  );
  return response.data?.data;
}

export async function cancelPharmacyPrescription(prescriptionId, payload) {
  const response = await apiClient.post(
    `/pharmacy/prescriptions/${prescriptionId}/cancel`,
    payload
  );
  return response.data?.data;
}

export async function reverseDispensation(dispensationId, payload) {
  const response = await apiClient.post(
    `/pharmacy/dispensations/${dispensationId}/reverse`,
    payload
  );
  return response.data?.data;
}

export async function listDispensations(params = {}) {
  const response = await apiClient.get('/pharmacy/dispensations', {
    params: cleanParams(params),
  });
  return response.data?.data;
}

export async function listDrugsInventory(params = {}) {
  const response = await apiClient.get('/pharmacy/drugs', {
    params: cleanParams(params),
  });
  return response.data?.data;
}

export async function listStockMovements(params = {}) {
  const response = await apiClient.get('/pharmacy/stock-movements', {
    params: cleanParams(params),
  });
  return response.data?.data?.movements || response.data?.data || [];
}

export async function adjustDrugStock(drugId, payload) {
  const response = await apiClient.post(`/pharmacy/drugs/${drugId}/stock-adjust`, payload);
  return response.data?.data;
}

export async function substitutePrescriptionDrug(prescriptionId, payload) {
  const response = await apiClient.post(`/pharmacy/prescriptions/${prescriptionId}/substitute`, payload);
  return response.data?.data;
}

// Stage P10 — Multi-batch FEFO, Recalls, Controlled Register, OTC POS & Analytics
export async function listDrugBatches(params = {}) {
  const response = await apiClient.get('/pharmacy/batches', { params: cleanParams(params) });
  return response.data?.data || [];
}

export async function createDrugBatch(payload) {
  const response = await apiClient.post('/pharmacy/batches', payload);
  return response.data?.data;
}

export async function quarantineDrugBatch(batchId, payload) {
  const response = await apiClient.post(`/pharmacy/batches/${batchId}/quarantine`, payload);
  return response.data?.data;
}

export async function listDrugRecalls(params = {}) {
  const response = await apiClient.get('/pharmacy/recalls', { params: cleanParams(params) });
  return response.data?.data || [];
}

export async function verifyDrugRecall(recallId, payload) {
  const response = await apiClient.post(`/pharmacy/recalls/${recallId}/verify`, payload);
  return response.data?.data;
}

export async function listControlledDrugLogs(params = {}) {
  const response = await apiClient.get('/pharmacy/controlled-logs', { params: cleanParams(params) });
  return response.data?.data || [];
}

export async function listPosSales(params = {}) {
  const response = await apiClient.get('/pharmacy/pos/sales', { params: cleanParams(params) });
  return response.data?.data || [];
}

export async function createPosSale(payload) {
  const response = await apiClient.post('/pharmacy/pos/sales', payload);
  return response.data?.data;
}

export async function returnPosSale(saleId, payload) {
  const response = await apiClient.post(`/pharmacy/pos/sales/${saleId}/return`, payload);
  return response.data?.data;
}

export async function getPharmacyAnalytics() {
  const response = await apiClient.get('/pharmacy/analytics');
  return response.data?.data;
}
