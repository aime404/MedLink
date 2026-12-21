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

export async function listAccounts(params = {}) {
  const res = await apiClient.get('/finance/accounts', { params: cleanParams(params) });
  return res.data?.data || [];
}

export async function createAccount(payload) {
  const res = await apiClient.post('/finance/accounts', payload);
  return res.data?.data;
}

export async function listJournalEntries(params = {}) {
  const res = await apiClient.get('/finance/journal-entries', { params: cleanParams(params) });
  return res.data;
}

export async function getJournalEntryDetail(id) {
  const res = await apiClient.get(`/finance/journal-entries/${id}`);
  return res.data?.data;
}

export async function createManualJournalEntry(payload) {
  const res = await apiClient.post('/finance/journal-entries', payload);
  return res.data?.data;
}

export async function reverseJournalEntry(id, reason) {
  const res = await apiClient.post(`/finance/journal-entries/${id}/reverse`, { reason });
  return res.data?.data;
}

export async function getTrialBalance(params = {}) {
  const res = await apiClient.get('/finance/reports/trial-balance', { params: cleanParams(params) });
  return res.data?.data;
}

export async function getIncomeStatement(params = {}) {
  const res = await apiClient.get('/finance/reports/income-statement', { params: cleanParams(params) });
  return res.data?.data;
}

export async function getBalanceSheet(params = {}) {
  const res = await apiClient.get('/finance/reports/balance-sheet', { params: cleanParams(params) });
  return res.data?.data;
}

export async function getAgingReport() {
  const res = await apiClient.get('/finance/reports/aging');
  return res.data?.data;
}

export async function getGlReconciliation() {
  const res = await apiClient.get('/finance/reports/gl-reconciliation');
  return res.data?.data;
}

export async function listExpenses(params = {}) {
  const res = await apiClient.get('/finance/expenses', { params: cleanParams(params) });
  return res.data?.data || [];
}

export async function createExpense(payload) {
  const res = await apiClient.post('/finance/expenses', payload);
  return res.data?.data;
}

export async function approveExpense(id, decisionReason) {
  const res = await apiClient.post(`/finance/expenses/${id}/approve`, { decision_reason: decisionReason });
  return res.data?.data;
}

export async function rejectExpense(id, decisionReason) {
  const res = await apiClient.post(`/finance/expenses/${id}/reject`, { decision_reason: decisionReason });
  return res.data?.data;
}

export async function payExpense(id, referenceNo) {
  const res = await apiClient.post(`/finance/expenses/${id}/pay`, { reference_no: referenceNo });
  return res.data?.data;
}

export async function listOtherIncome() {
  const res = await apiClient.get('/finance/other-income');
  return res.data?.data || [];
}

export async function recordOtherIncome(payload) {
  const res = await apiClient.post('/finance/other-income', payload);
  return res.data?.data;
}

export async function listVendors() {
  const res = await apiClient.get('/finance/vendors');
  return res.data?.data || [];
}

export async function createVendor(payload) {
  const res = await apiClient.post('/finance/vendors', payload);
  return res.data?.data;
}

export async function listApBills(params = {}) {
  const res = await apiClient.get('/finance/ap-bills', { params: cleanParams(params) });
  return res.data?.data || [];
}

export async function createApBill(payload) {
  const res = await apiClient.post('/finance/ap-bills', payload);
  return res.data?.data;
}

export async function approveApBill(id, decisionReason) {
  const res = await apiClient.post(`/finance/ap-bills/${id}/approve`, { decision_reason: decisionReason });
  return res.data?.data;
}

export async function payApBill(id, payload) {
  const res = await apiClient.post(`/finance/ap-bills/${id}/pay`, payload);
  return res.data?.data;
}

export async function listBankAccounts() {
  const res = await apiClient.get('/finance/bank-accounts');
  return res.data?.data || [];
}

export async function createBankAccount(payload) {
  const res = await apiClient.post('/finance/bank-accounts', payload);
  return res.data?.data;
}

export async function listBankReconciliations() {
  const res = await apiClient.get('/finance/bank-reconciliations');
  return res.data?.data || [];
}

export async function recordBankReconciliation(payload) {
  const res = await apiClient.post('/finance/bank-reconciliations', payload);
  return res.data?.data;
}

export async function approveBankReconciliation(id) {
  const res = await apiClient.post(`/finance/bank-reconciliations/${id}/approve`);
  return res.data?.data;
}

export async function listTariffChangeRequests(params = {}) {
  const res = await apiClient.get('/finance/tariff-requests', { params: cleanParams(params) });
  return res.data?.data || [];
}

export async function createTariffChangeRequest(payload) {
  const res = await apiClient.post('/finance/tariff-requests', payload);
  return res.data?.data;
}

export async function approveTariffChangeRequest(id, payload) {
  const res = await apiClient.post(`/finance/tariff-requests/${id}/approve`, payload);
  return res.data?.data;
}

export async function rejectTariffChangeRequest(id, payload) {
  const res = await apiClient.post(`/finance/tariff-requests/${id}/reject`, payload);
  return res.data?.data;
}

export async function getVisitPaymentGates(visitId) {
  const res = await apiClient.get(`/finance/visits/${visitId}/payment-gates`);
  return res.data?.data;
}

export async function authorizeEmergencyException(visitId, reasonOrPayload) {
  const payload =
    typeof reasonOrPayload === 'object' && reasonOrPayload !== null
      ? reasonOrPayload
      : { reason: reasonOrPayload };
  const res = await apiClient.post(`/finance/visits/${visitId}/emergency-exception`, payload);
  return res.data?.data;
}

export async function listEmergencyExceptions() {
  const res = await apiClient.get('/finance/emergency-exceptions');
  return res.data?.data || [];
}

export async function resolveEmergencyExceptionFollowup(visitId, payload) {
  const res = await apiClient.post(`/finance/emergency-exceptions/${visitId}/resolve`, payload);
  return res.data?.data;
}

export async function syncVisitPaymentGates(visitId) {
  const res = await apiClient.post(`/finance/visits/${visitId}/sync-gates`);
  return res.data?.data;
}

export async function getManagementFinanceOverview(params = {}) {
  const res = await apiClient.get('/finance/management/overview', { params });
  return res.data?.data;
}

export async function getManagementPatientAr(params = {}) {
  const res = await apiClient.get('/finance/management/patient-ar', { params });
  return res.data?.data;
}

export async function getManagementInsuranceReceivables(params = {}) {
  const res = await apiClient.get('/finance/management/insurance-receivables', { params });
  return res.data?.data;
}

export async function getManagementCashierPerformance(params = {}) {
  const res = await apiClient.get('/finance/management/cashier-performance', { params });
  return res.data?.data;
}
