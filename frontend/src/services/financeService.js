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

export async function listPendingPayments(params = {}) {
  const res = await apiClient.get('/finance/payments/pending', { params });
  return res.data?.data;
}

export async function approvePayment(paymentId, payload = {}) {
  const res = await apiClient.post(`/finance/payments/${paymentId}/approve`, payload);
  return res.data?.data;
}

export async function rejectPayment(paymentId, payload) {
  const res = await apiClient.post(`/finance/payments/${paymentId}/reject`, payload);
  return res.data?.data;
}

export async function resolveRejectedPaymentCash(paymentId, payload) {
  const res = await apiClient.post(`/finance/payments/${paymentId}/resolve-rejected-cash`, payload);
  return res.data?.data;
}

export async function approveDeposit(depositId, payload = {}) {
  const res = await apiClient.post(`/finance/deposits/${depositId}/approve`, payload);
  return res.data?.data;
}

export async function rejectDeposit(depositId, payload) {
  const res = await apiClient.post(`/finance/deposits/${depositId}/reject`, payload);
  return res.data?.data;
}

export async function listPaymentArrangements(params = {}) {
  const res = await apiClient.get('/finance/payment-arrangements', { params });
  return res.data?.data;
}

export async function requestPaymentArrangement(payload) {
  const res = await apiClient.post('/finance/payment-arrangements', payload);
  return res.data?.data;
}

export async function approvePaymentArrangement(id, payload = {}) {
  const res = await apiClient.post(`/finance/payment-arrangements/${id}/approve`, payload);
  return res.data?.data;
}

export async function rejectPaymentArrangement(id, payload) {
  const res = await apiClient.post(`/finance/payment-arrangements/${id}/reject`, payload);
  return res.data?.data;
}

export async function revokePaymentArrangement(id, payload) {
  const res = await apiClient.post(`/finance/payment-arrangements/${id}/revoke`, payload);
  return res.data?.data;
}

export async function listPaymentApprovalLimits() {
  const res = await apiClient.get('/finance/approval-limits');
  return res.data?.data;
}

export async function upsertPaymentApprovalLimit(payload) {
  const res = await apiClient.put('/finance/approval-limits', payload);
  return res.data?.data;
}


// Stage 4C — Cash Flow, Extended Bank/Settlement Reconciliations, Financial Notes & Period Close
export async function getCashFlowStatement(params = {}) {
  const res = await apiClient.get('/finance/reports/cash-flow', { params });
  return res.data?.data;
}

export async function listSettlementReconciliations(params = {}) {
  const res = await apiClient.get('/finance/settlement-reconciliations', { params });
  return res.data?.data || [];
}

export async function createSettlementReconciliation(payload) {
  const res = await apiClient.post('/finance/settlement-reconciliations', payload);
  return res.data?.data;
}

export async function approveSettlementReconciliation(id) {
  const res = await apiClient.post(`/finance/settlement-reconciliations/${id}/approve`);
  return res.data?.data;
}

export async function listFinancialNotes(params = {}) {
  const res = await apiClient.get('/finance/notes', { params });
  return res.data?.data;
}

export async function upsertFinancialNote(payload) {
  const res = await apiClient.post('/finance/notes', payload);
  return res.data?.data;
}

export async function approveFinancialNote(id) {
  const res = await apiClient.post(`/finance/notes/${id}/approve`);
  return res.data?.data;
}

export async function listAccountingPeriods(params = {}) {
  const res = await apiClient.get('/finance/periods', { params });
  return res.data?.data || [];
}

export async function createAccountingPeriod(payload) {
  const res = await apiClient.post('/finance/periods', payload);
  return res.data?.data;
}

export async function runPeriodPreCloseCheck(id) {
  const res = await apiClient.post(`/finance/periods/${id}/pre-close-check`);
  return res.data?.data;
}

export async function closeAccountingPeriod(id, payload = {}) {
  const res = await apiClient.post(`/finance/periods/${id}/close`, payload);
  return res.data?.data;
}

export async function requestPeriodReopen(id, payload) {
  const res = await apiClient.post(`/finance/periods/${id}/request-reopen`, payload);
  return res.data?.data;
}

export async function approvePeriodReopen(id, payload = {}) {
  const res = await apiClient.post(`/finance/periods/${id}/approve-reopen`, payload);
  return res.data?.data;
}


// Stage 4D — Doctor Attribution, Consolidated Dashboard, Drilldowns, Saved Reports & Export/Print
export async function getDoctorAttribution(params = {}) {
  const res = await apiClient.get('/finance/management/doctor-attribution', { params });
  return res.data?.data;
}

export async function getDoctorComparisons(params = {}) {
  const res = await apiClient.get('/finance/management/doctor-comparisons', { params });
  return res.data?.data;
}

export async function getConsolidatedDashboard(params = {}) {
  const res = await apiClient.get('/finance/management/consolidated-dashboard', { params });
  return res.data?.data;
}

export async function getReportDrilldown(params = {}) {
  const res = await apiClient.get('/finance/management/drilldown', { params });
  return res.data?.data;
}

export async function listSavedReports() {
  const res = await apiClient.get('/finance/saved-reports');
  return res.data?.data || [];
}

export async function createSavedReport(payload) {
  const res = await apiClient.post('/finance/saved-reports', payload);
  return res.data?.data;
}

export async function deleteSavedReport(id) {
  const res = await apiClient.delete(`/finance/saved-reports/${id}`);
  return res.data?.data;
}

export async function executeSavedReport(id) {
  const res = await apiClient.post(`/finance/saved-reports/${id}/execute`);
  return res.data;
}

export function getExportPrintUrl(params = {}) {
  const qs = new URLSearchParams(params).toString();
  return `/finance/reports/export-print?${qs}`;
}

// Stage 4F — Fixed Assets, Inventory Valuation, Borrowings, Related Parties & Subledger Reconciliation
export async function getAccountingPolicy(params = {}) {
  const res = await apiClient.get('/finance/accounting-policies', { params });
  return res.data?.data;
}

export async function upsertAccountingPolicy(payload) {
  const res = await apiClient.put('/finance/accounting-policies', payload);
  return res.data?.data;
}

export async function listFixedAssets(params = {}) {
  const res = await apiClient.get('/finance/fixed-assets', { params });
  return res.data?.data || [];
}

export async function registerFixedAsset(payload) {
  const res = await apiClient.post('/finance/fixed-assets', payload);
  return res.data?.data;
}

export async function capitalizeFixedAsset(assetId, payload = {}) {
  const res = await apiClient.post(`/finance/fixed-assets/${assetId}/capitalize`, payload);
  return res.data?.data;
}

export async function generateDepreciationRun(assetId, payload) {
  const res = await apiClient.post(`/finance/fixed-assets/${assetId}/depreciation-runs`, payload);
  return res.data?.data;
}

export async function approveDepreciationRun(runId) {
  const res = await apiClient.post(`/finance/fixed-assets/depreciation-runs/${runId}/approve`, {});
  return res.data?.data;
}

export async function requestAssetDisposal(assetId, payload) {
  const res = await apiClient.post(`/finance/fixed-assets/${assetId}/disposals`, payload);
  return res.data?.data;
}

export async function approveAssetDisposal(disposalId, payload = {}) {
  const res = await apiClient.post(`/finance/fixed-assets/disposals/${disposalId}/approve`, payload);
  return res.data?.data;
}

export async function getInventoryValuationSummary(params = {}) {
  const res = await apiClient.get('/finance/inventory-valuation', { params });
  return res.data?.data;
}

export async function recordInventoryValuationEvent(payload) {
  const res = await apiClient.post('/finance/inventory-valuation/events', payload);
  return res.data?.data;
}

export async function approveInventoryValuationEvent(eventId, payload = {}) {
  const res = await apiClient.post(`/finance/inventory-valuation/events/${eventId}/approve`, payload);
  return res.data?.data;
}

export async function listBorrowings(params = {}) {
  const res = await apiClient.get('/finance/borrowings', { params });
  return res.data?.data || [];
}

export async function createBorrowing(payload) {
  const res = await apiClient.post('/finance/borrowings', payload);
  return res.data?.data;
}

export async function approveAndDisburseBorrowing(id) {
  const res = await apiClient.post(`/finance/borrowings/${id}/approve-disburse`, {});
  return res.data?.data;
}

export async function recordBorrowingTransaction(borrowingId, payload) {
  const res = await apiClient.post(`/finance/borrowings/${borrowingId}/transactions`, payload);
  return res.data?.data;
}

export async function approveBorrowingTransaction(txId) {
  const res = await apiClient.post(`/finance/borrowings/transactions/${txId}/approve`, {});
  return res.data?.data;
}

export async function listRelatedParties(params = {}) {
  const res = await apiClient.get('/finance/related-parties', { params });
  return res.data?.data || { parties: [], transactions: [] };
}

export async function createRelatedParty(payload) {
  const res = await apiClient.post('/finance/related-parties', payload);
  return res.data?.data;
}

export async function approveRelatedParty(id, payload = {}) {
  const res = await apiClient.post(`/finance/related-parties/${id}/approve`, payload);
  return res.data?.data;
}

export async function recordRelatedPartyTransaction(partyId, payload) {
  const res = await apiClient.post(`/finance/related-parties/${partyId}/transactions`, payload);
  return res.data?.data;
}

export async function approveRelatedPartyTransaction(txId, payload = {}) {
  const res = await apiClient.post(`/finance/related-parties/transactions/${txId}/approve`, payload);
  return res.data?.data;
}

export async function getSubledgerGlReconciliation(params = {}) {
  const res = await apiClient.get('/finance/subledger-reconciliation', { params });
  return res.data?.data;
}
