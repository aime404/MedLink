import apiClient from './apiClient';

export async function getWardsAndBeds() {
  const res = await apiClient.get('/operations/wards-beds');
  return res.data?.data || { wards: [], beds: [] };
}

export async function listAdmissions(params = {}) {
  const res = await apiClient.get('/operations/admissions', { params });
  return res.data?.data || [];
}

export async function listAdmissionRequests(params = {}) {
  const res = await apiClient.get('/operations/admission-requests', { params });
  return res.data?.data || [];
}

export async function createAdmissionRequest(payload) {
  const res = await apiClient.post('/operations/admission-requests', payload);
  return res.data?.data;
}

export async function reviewAdmissionRequest(id, payload) {
  const res = await apiClient.post(`/operations/admission-requests/${id}/review`, payload);
  return res.data?.data;
}

export async function getAdmissionDetail(id) {
  const res = await apiClient.get(`/operations/admissions/${id}`);
  return res.data?.data;
}

export async function createAdmission(payload) {
  const res = await apiClient.post('/operations/admissions', payload);
  return res.data?.data;
}

export async function transferBed(admissionId, payload) {
  const res = await apiClient.post(`/operations/admissions/${admissionId}/transfer-bed`, payload);
  return res.data?.data;
}

export async function addAdmissionNote(admissionId, payload) {
  const res = await apiClient.post(`/operations/admissions/${admissionId}/notes`, payload);
  return res.data?.data;
}

export async function dischargeAdmission(admissionId, payload) {
  const res = await apiClient.post(`/operations/admissions/${admissionId}/discharge`, payload);
  return res.data?.data;
}

export async function requestAdmissionDischarge(admissionId, payload = {}) {
  const res = await apiClient.post(`/operations/admissions/${admissionId}/request-discharge`, payload);
  return res.data?.data;
}

export async function listConsumables(params = {}) {
  const res = await apiClient.get('/operations/consumables', { params });
  return res.data?.data || [];
}

export async function listAdmissionConsumables(admissionId) {
  const res = await apiClient.get(`/operations/admissions/${admissionId}/consumables`);
  return res.data?.data || [];
}

export async function requestAdmissionConsumable(admissionId, payload) {
  const res = await apiClient.post(`/operations/admissions/${admissionId}/consumables/request`, payload);
  return res.data?.data;
}

export async function issueConsumableOrder(orderId, payload = {}) {
  const res = await apiClient.post(`/operations/consumables/orders/${orderId}/issue`, payload);
  return res.data?.data;
}

export async function cancelConsumableOrder(orderId, payload = {}) {
  const res = await apiClient.post(`/operations/consumables/orders/${orderId}/cancel`, payload);
  return res.data?.data;
}

export async function getAdmissionFinancialSummary(admissionId) {
  const res = await apiClient.get(`/operations/admissions/${admissionId}/financial-summary`);
  return res.data?.data;
}

export async function listVisitMar(visitId) {
  const res = await apiClient.get(`/operations/visits/${visitId}/mar`);
  return res.data?.data || [];
}

export async function recordMar(visitId, payload) {
  const res = await apiClient.post(`/operations/visits/${visitId}/mar`, payload);
  return res.data?.data;
}

export async function listVisitNursingAssessments(visitId) {
  const res = await apiClient.get(`/operations/visits/${visitId}/nursing-assessments`);
  return res.data?.data || [];
}

export async function recordNursingAssessment(visitId, payload) {
  const res = await apiClient.post(`/operations/visits/${visitId}/nursing-assessments`, payload);
  return res.data?.data;
}

export async function listReferrals(params = {}) {
  const res = await apiClient.get('/operations/referrals', { params });
  return res.data?.data || [];
}

export async function createReferral(payload) {
  const res = await apiClient.post('/operations/referrals', payload);
  return res.data?.data;
}

export async function updateReferralStatus(id, status, followupNotes = undefined) {
  const body = { status };
  if (followupNotes !== undefined) body.followup_notes = followupNotes;
  const res = await apiClient.patch(`/operations/referrals/${id}/status`, body);
  return res.data?.data;
}

export async function listConsents(params = {}) {
  const res = await apiClient.get('/operations/consents', { params });
  return res.data?.data || [];
}

export async function recordConsent(payload) {
  const res = await apiClient.post('/operations/consents', payload);
  return res.data?.data;
}

export async function listIncidents(params = {}) {
  const res = await apiClient.get('/operations/incidents', { params });
  return res.data?.data || [];
}

export async function reportIncident(payload) {
  const res = await apiClient.post('/operations/incidents', payload);
  return res.data?.data;
}

export async function investigateIncident(id, payload) {
  const res = await apiClient.post(`/operations/incidents/${id}/investigate`, payload);
  return res.data?.data;
}

export async function listCertificates(params = {}) {
  const res = await apiClient.get('/operations/certificates', { params });
  return res.data?.data || [];
}

export async function issueCertificate(payload) {
  const res = await apiClient.post('/operations/certificates', payload);
  return res.data?.data;
}

export async function getOperationalReportsSummary() {
  const res = await apiClient.get('/operations/reports/summary');
  return res.data?.data;
}

export async function getManagementOperationsOverview(params = {}) {
  const res = await apiClient.get('/hospital-ops/management/overview', { params });
  return res.data?.data;
}

export async function getManagementDepartmentPerformance(params = {}) {
  const res = await apiClient.get('/hospital-ops/management/departments', { params });
  return res.data?.data;
}

export async function getManagementStaffWorkload(params = {}) {
  const res = await apiClient.get('/hospital-ops/management/staff-workload', { params });
  return res.data?.data;
}

export async function getManagementResources(params = {}) {
  const res = await apiClient.get('/hospital-ops/management/resources', { params });
  return res.data?.data;
}

export async function exportManagementOperationsCsv(params = {}) {
  const res = await apiClient.get('/hospital-ops/management/export', {
    params: { ...params, format: 'csv' },
    responseType: 'blob',
  });
  return res.data;
}
