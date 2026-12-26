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

export async function listTariffs(params = {}) {
  const res = await apiClient.get('/billing/tariffs', { params: cleanParams(params) });
  return res.data?.data;
}

export async function upsertTariff(payload) {
  const res = await apiClient.put('/billing/tariffs', payload);
  return res.data?.data;
}

export async function listInsurers(params = {}) {
  const res = await apiClient.get('/billing/insurers', { params: cleanParams(params) });
  return res.data?.data;
}

export async function createInsurer(payload) {
  const res = await apiClient.post('/billing/insurers', payload);
  return res.data?.data;
}

export async function listPatientInsurances(params = {}) {
  const res = await apiClient.get('/billing/patient-insurances', { params: cleanParams(params) });
  return res.data?.data;
}

export async function createPatientInsurance(payload) {
  const res = await apiClient.post('/billing/patient-insurances', payload);
  return res.data?.data;
}

export async function registerPatientInsurance(payload) {
  const res = await apiClient.post('/billing/patient-insurances/registration', payload);
  return res.data?.data;
}

export async function updatePatientInsuranceRegistration(policyId, payload) {
  const res = await apiClient.patch(
    `/billing/patient-insurances/${policyId}/registration`,
    payload
  );
  return res.data?.data;
}

export async function updatePatientInsurance(policyId, payload) {
  const res = await apiClient.patch(`/billing/patient-insurances/${policyId}`, payload);
  return res.data?.data;
}

export async function listBillableVisits(params = {}) {
  const res = await apiClient.get('/billing/visits', { params: cleanParams(params) });
  return res.data?.data;
}

export async function getVisitChargeableEvents(visitId) {
  const res = await apiClient.get(`/billing/visits/${visitId}/chargeable-events`);
  return res.data?.data;
}

export async function listInvoices(params = {}) {
  const res = await apiClient.get('/billing/invoices', { params: cleanParams(params) });
  return res.data?.data;
}

export async function getInvoiceDetail(invoiceId, params = {}) {
  const res = await apiClient.get(`/billing/invoices/${invoiceId}`, { params: cleanParams(params) });
  return res.data?.data;
}

export async function createInvoice(payload) {
  const res = await apiClient.post('/billing/invoices', payload);
  return res.data?.data;
}

export async function issueInvoice(invoiceId, payload = {}) {
  const res = await apiClient.post(`/billing/invoices/${invoiceId}/issue`, payload);
  return res.data?.data;
}

export async function addDraftInvoiceItem(invoiceId, payload) {
  const res = await apiClient.post(`/billing/invoices/${invoiceId}/items`, payload);
  return res.data?.data;
}

export async function adjustInvoice(invoiceId, payload) {
  const res = await apiClient.post(`/billing/invoices/${invoiceId}/adjustments`, payload);
  return res.data?.data;
}

export async function cancelInvoice(invoiceId, payload) {
  const res = await apiClient.post(`/billing/invoices/${invoiceId}/cancel`, payload);
  return res.data?.data;
}

export async function listPayments(params = {}) {
  const res = await apiClient.get('/billing/payments', { params: cleanParams(params) });
  return res.data?.data;
}

export async function recordPayment(invoiceId, payload) {
  const res = await apiClient.post(`/billing/invoices/${invoiceId}/payments`, payload);
  return res.data?.data;
}

export async function reversePayment(paymentId, payload) {
  const res = await apiClient.post(`/billing/payments/${paymentId}/reverse`, payload);
  return res.data?.data;
}

export async function listClaims(params = {}) {
  const res = await apiClient.get('/billing/claims', { params: cleanParams(params) });
  return res.data?.data;
}

export async function getClaimDetail(claimId) {
  const res = await apiClient.get(`/billing/claims/${claimId}`);
  return res.data?.data;
}

export async function createClaim(payload) {
  const res = await apiClient.post('/billing/claims', payload);
  return res.data?.data;
}

export async function adjudicateClaim(claimId, payload) {
  const res = await apiClient.post(`/billing/claims/${claimId}/adjudicate`, payload);
  return res.data?.data;
}

export async function getReconciliationReport(params = {}) {
  const res = await apiClient.get('/billing/reconciliation', { params: cleanParams(params) });
  return res.data?.data;
}

// 6H-A Service Catalogue, Billing Triggers, Visit Events & Nursing Procedures
export async function listServiceCatalog(params = {}) {
  const res = await apiClient.get('/billing/services', { params: cleanParams(params) });
  return res.data?.data;
}

export async function createCatalogService(payload) {
  const res = await apiClient.post('/billing/services', payload);
  return res.data?.data;
}

export async function updateCatalogService(serviceId, payload) {
  const res = await apiClient.patch(`/billing/services/${serviceId}`, payload);
  return res.data?.data;
}

export async function listVisitBillingEvents(visitId) {
  const res = await apiClient.get(`/billing/visits/${visitId}/billing-events`);
  return res.data?.data;
}

export async function recordNursingProcedure(visitId, payload) {
  const res = await apiClient.post(`/clinical/visits/${visitId}/nursing-procedures`, payload);
  return res.data?.data;
}

// 6H-B Insurance Catalogue, Plans, Coverage Rules, Snapshots & Auto-Invoicing
export async function listInsuranceCatalog(params = {}) {
  const res = await apiClient.get('/billing/insurance-catalog', { params: cleanParams(params) });
  return res.data?.data;
}

export async function createInsurancePlan(payload) {
  const res = await apiClient.post('/billing/insurance-plans', payload);
  return res.data?.data;
}

export async function createCoverageRule(planId, payload) {
  const res = await apiClient.post(`/billing/insurance-plans/${planId}/rules`, payload);
  return res.data?.data;
}

export async function updateInsurancePlan(planId, payload) {
  const res = await apiClient.put(`/billing/insurance-plans/${planId}`, payload);
  return res.data?.data?.plan;
}

export async function updateCoverageRule(ruleId, payload) {
  const res = await apiClient.put(`/billing/coverage-rules/${ruleId}`, payload);
  return res.data?.data?.rule;
}

export async function confirmVisitInsurance(visitId, payload) {
  const res = await apiClient.post(`/billing/visits/${visitId}/confirm-insurance`, payload);
  return res.data?.data;
}

export async function previewVisitCoverage(visitId) {
  const res = await apiClient.get(`/billing/visits/${visitId}/coverage-preview`);
  return res.data?.data;
}

export async function autoGenerateVisitInvoice(visitId, payload = {}) {
  const res = await apiClient.post(`/billing/visits/${visitId}/auto-invoice`, payload);
  return res.data?.data;
}

// 6H-C Patient Deposits/Advances, Refunds & Claim Resubmission
export async function listDeposits(params = {}) {
  const res = await apiClient.get('/billing/deposits', { params: cleanParams(params) });
  return res.data?.data;
}

export async function recordDeposit(payload) {
  const res = await apiClient.post('/billing/deposits', payload);
  return res.data?.data;
}

export async function allocateDeposit(depositId, payload) {
  const res = await apiClient.post(`/billing/deposits/${depositId}/allocate`, payload);
  return res.data?.data;
}

export async function refundPayment(paymentId, payload) {
  const res = await apiClient.post(`/billing/payments/${paymentId}/refund`, payload);
  return res.data?.data;
}

export async function listRefundRequests(params = {}) {
  const res = await apiClient.get('/billing/refund-requests', { params: cleanParams(params) });
  return res.data?.data;
}

export async function getRefundRequestDetail(requestId) {
  const res = await apiClient.get(`/billing/refund-requests/${requestId}`);
  return res.data?.data;
}

export async function createRefundRequest(payload) {
  const res = await apiClient.post('/billing/refund-requests', payload);
  return res.data?.data;
}

export async function reviewRefundRequest(requestId, payload) {
  const res = await apiClient.post(`/billing/refund-requests/${requestId}/review`, payload);
  return res.data?.data;
}

export async function approveRefundRequest(requestId, payload = {}) {
  const res = await apiClient.post(`/billing/refund-requests/${requestId}/approve`, payload);
  return res.data?.data;
}

export async function requestRefundChallenge(requestId, action = 'approve') {
  const res = await apiClient.post(`/billing/refund-requests/${requestId}/challenge`, { action });
  return res.data?.data;
}

export async function rejectRefundRequest(requestId, payload) {
  const res = await apiClient.post(`/billing/refund-requests/${requestId}/reject`, payload);
  return res.data?.data;
}

export async function cancelRefundRequest(requestId, payload) {
  const res = await apiClient.post(`/billing/refund-requests/${requestId}/cancel`, payload);
  return res.data?.data;
}

export async function executeRefundRequest(requestId) {
  const res = await apiClient.post(`/billing/refund-requests/${requestId}/execute`);
  return res.data?.data;
}

export async function resubmitClaim(claimId, payload = {}) {
  const res = await apiClient.post(`/billing/claims/${claimId}/resubmit`, payload);
  return res.data?.data;
}

// 6H-D Cashier Shifts, Inpatient Wards/Beds & Non-Blocking Discharge Clearance
export async function listCashierShifts(params = {}) {
  const res = await apiClient.get('/billing/shifts', { params: cleanParams(params) });
  return res.data?.data;
}

export async function openCashierShift(payload = {}) {
  const res = await apiClient.post('/billing/shifts/open', payload);
  return res.data?.data;
}

export async function closeCashierShift(shiftId, payload) {
  const res = await apiClient.post(`/billing/shifts/${shiftId}/close`, payload);
  return res.data?.data;
}

export async function reviewCashierShift(shiftId, payload = {}) {
  const res = await apiClient.post(`/billing/shifts/${shiftId}/review`, payload);
  return res.data?.data;
}

export async function listWardsAndBeds() {
  const res = await apiClient.get('/billing/wards-beds');
  return res.data?.data;
}

export async function createWard(payload) {
  const res = await apiClient.post('/billing/wards', payload);
  return res.data?.data;
}

export async function createBed(payload) {
  const res = await apiClient.post('/billing/beds', payload);
  return res.data?.data;
}

export async function listAdmissions(params = {}) {
  const res = await apiClient.get('/billing/admissions', { params: cleanParams(params) });
  return res.data?.data;
}

export async function admitVisitPatient(visitId, payload) {
  const res = await apiClient.post(`/billing/visits/${visitId}/admit`, payload);
  return res.data?.data;
}

export async function postDailyBedCharge(admissionId, payload = {}) {
  const res = await apiClient.post(`/billing/admissions/${admissionId}/daily-bed-charge`, payload);
  return res.data?.data;
}

export async function dischargeAdmission(admissionId, payload = {}) {
  const res = await apiClient.post(`/billing/admissions/${admissionId}/discharge`, payload);
  return res.data?.data;
}

export async function approveDischargeBillingException(admissionId, payload) {
  const res = await apiClient.post(`/billing/admissions/${admissionId}/clearance-exception`, payload);
  return res.data?.data;
}

export async function attachArrangementToInvoice(invoiceId, arrangementId) {
  const res = await apiClient.post(`/billing/invoices/${invoiceId}/payment-arrangement`, {
    arrangement_id: arrangementId,
  });
  return res.data?.data;
}
