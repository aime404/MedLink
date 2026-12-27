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

export async function getClinicalCatalogs(params = {}) {
  const response = await apiClient.get('/clinical/catalogs', {
    params: cleanParams(params),
  });
  return response.data?.data;
}

export async function listDoctorQueue(params = {}) {
  const response = await apiClient.get('/clinical/doctor-queue', {
    params: cleanParams(params),
  });
  return response.data?.data;
}

export async function getVisitClinicalWorkspace(visitId, params = {}) {
  const response = await apiClient.get(`/clinical/visits/${visitId}/workspace`, {
    params: cleanParams(params),
  });
  return response.data?.data;
}

export async function getConsultationById(consultationId, params = {}) {
  const response = await apiClient.get(`/clinical/consultations/${consultationId}`, {
    params: cleanParams(params),
  });
  return response.data?.data?.consultation;
}

export async function createConsultation(visitId, payload) {
  const response = await apiClient.post(`/clinical/visits/${visitId}/consultations`, payload);
  return response.data?.data?.consultation;
}

export async function updateConsultation(consultationId, payload) {
  const response = await apiClient.patch(`/clinical/consultations/${consultationId}`, payload);
  return response.data?.data?.consultation;
}

export async function finalizeConsultation(consultationId, payload = {}) {
  const response = await apiClient.post(`/clinical/consultations/${consultationId}/finalize`, payload);
  return response.data?.data?.consultation;
}

export async function amendConsultation(consultationId, payload) {
  const response = await apiClient.post(`/clinical/consultations/${consultationId}/amend`, payload);
  return response.data?.data?.consultation;
}

export async function addDiagnosis(consultationId, payload) {
  const response = await apiClient.post(`/clinical/consultations/${consultationId}/diagnoses`, payload);
  return response.data?.data?.consultation;
}

export async function updateDiagnosis(consultationId, diagnosisId, payload) {
  const response = await apiClient.patch(
    `/clinical/consultations/${consultationId}/diagnoses/${diagnosisId}`,
    payload
  );
  return response.data?.data?.consultation;
}

export async function removeDiagnosis(consultationId, diagnosisId) {
  const response = await apiClient.delete(
    `/clinical/consultations/${consultationId}/diagnoses/${diagnosisId}`
  );
  return response.data?.data?.consultation;
}

export async function createPrescription(visitId, payload) {
  const response = await apiClient.post(`/clinical/visits/${visitId}/prescriptions`, payload);
  return response.data?.data?.prescription;
}

export async function cancelPrescription(prescriptionId) {
  const response = await apiClient.post(`/clinical/prescriptions/${prescriptionId}/cancel`);
  return response.data?.data?.prescription;
}

export async function createServiceOrder(visitId, payload) {
  const response = await apiClient.post(`/clinical/visits/${visitId}/service-orders`, payload);
  return response.data?.data?.service_order;
}

export async function cancelServiceOrder(orderId, { reason = null } = {}) {
  const response = await apiClient.post(`/clinical/service-orders/${orderId}/cancel`, { reason });
  return response.data?.data?.service_order;
}

export async function getReleasedServiceOrderReport(visitId, orderId, params = {}) {
  const response = await apiClient.get(
    `/clinical/visits/${visitId}/service-orders/${orderId}/report`,
    { params: cleanParams(params) }
  );
  return response.data?.data;
}

export async function completeConsultationVisit(visitId, { discharge_status = 'recovered' } = {}) {
  const response = await apiClient.post(`/clinical/visits/${visitId}/complete`, {
    discharge_status,
  });
  return response.data?.data;
}

export async function completeServiceOrderProcedure(orderId, payload = {}) {
  const response = await apiClient.post(`/clinical/service-orders/${orderId}/complete`, payload);
  return response.data?.data;
}

export async function reopenConsultation(consultationId, payload) {
  const response = await apiClient.post(`/clinical/consultations/${consultationId}/reopen`, payload);
  return response.data?.data;
}

export async function getConsultationLifecycle(consultationId, params = {}) {
  const response = await apiClient.get(`/clinical/consultations/${consultationId}/lifecycle`, {
    params,
  });
  return response.data?.data;
}

export async function getDoctorDashboard(params = {}) {
  const response = await apiClient.get('/clinical/doctor-dashboard', { params });
  return response.data?.data;
}
