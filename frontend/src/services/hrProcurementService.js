import apiClient from './apiClient';

// HR & Payroll
export async function getMyHrSummary() {
  const res = await apiClient.get('/hr/me');
  return res.data?.data;
}

export async function listEmployees(params = {}) {
  const res = await apiClient.get('/hr/employees', { params });
  return res.data?.data || [];
}

export async function registerEmployee(payload) {
  const res = await apiClient.post('/hr/employees', payload);
  return res.data?.data;
}

export async function upsertEmployeePayrollConfig(employeeId, payload) {
  const res = await apiClient.put(`/hr/employees/${employeeId}/payroll-config`, payload);
  return res.data?.data;
}

export async function listAttendance(params = {}) {
  const res = await apiClient.get('/hr/attendance', { params });
  return res.data?.data || [];
}

export async function recordAttendance(payload) {
  const res = await apiClient.post('/hr/attendance', payload);
  return res.data?.data;
}

export async function listLeaveTypes() {
  const res = await apiClient.get('/hr/leave-types');
  return res.data?.data || [];
}

export async function listLeaveRequests(params = {}) {
  const res = await apiClient.get('/hr/leave-requests', { params });
  return res.data?.data || [];
}

export async function applyLeave(payload) {
  const res = await apiClient.post('/hr/leave-requests', payload);
  return res.data?.data;
}

export async function reviewLeave(id, payload) {
  const res = await apiClient.post(`/hr/leave-requests/${id}/review`, payload);
  return res.data?.data;
}

export async function listPayrollPeriods(params = {}) {
  const res = await apiClient.get('/hr/payroll/periods', { params });
  return res.data?.data || [];
}

export async function createPayrollPeriod(payload) {
  const res = await apiClient.post('/hr/payroll/periods', payload);
  return res.data?.data;
}

export async function listPayrollRuns(params = {}) {
  const res = await apiClient.get('/hr/payroll/runs', { params });
  return res.data?.data || [];
}

export async function preparePayrollRun(payload) {
  const res = await apiClient.post('/hr/payroll/runs', payload);
  return res.data?.data;
}

export async function approvePayrollRun(runId) {
  const res = await apiClient.post(`/hr/payroll/runs/${runId}/approve`, {});
  return res.data?.data;
}

export async function payPayrollRun(runId, payload) {
  const res = await apiClient.post(`/hr/payroll/runs/${runId}/pay`, payload);
  return res.data?.data;
}

// Procurement
export async function listSuppliers(params = {}) {
  const res = await apiClient.get('/procurement/suppliers', { params });
  return res.data?.data || [];
}

export async function registerSupplier(payload) {
  const res = await apiClient.post('/procurement/suppliers', payload);
  return res.data?.data;
}

export async function listPurchaseRequests(params = {}) {
  const res = await apiClient.get('/procurement/purchase-requests', { params });
  return res.data?.data || [];
}

export async function createPurchaseRequest(payload) {
  const res = await apiClient.post('/procurement/purchase-requests', payload);
  return res.data?.data;
}

export async function reviewPurchaseRequest(prId, payload) {
  const res = await apiClient.post(`/procurement/purchase-requests/${prId}/review`, payload);
  return res.data?.data;
}

export async function listPurchaseOrders(params = {}) {
  const res = await apiClient.get('/procurement/purchase-orders', { params });
  return res.data?.data || [];
}

export async function createPurchaseOrder(payload) {
  const res = await apiClient.post('/procurement/purchase-orders', payload);
  return res.data?.data;
}

export async function approvePurchaseOrder(poId) {
  const res = await apiClient.post(`/procurement/purchase-orders/${poId}/approve`, {});
  return res.data?.data;
}

export async function listGrns(params = {}) {
  const res = await apiClient.get('/procurement/grns', { params });
  return res.data?.data || [];
}

export async function recordGrn(payload) {
  const res = await apiClient.post('/procurement/grns', payload);
  return res.data?.data;
}

export async function createApBillFromGrn(grnId, payload = {}) {
  const res = await apiClient.post(`/procurement/grns/${grnId}/create-ap-bill`, payload);
  return res.data?.data;
}

export async function getHrDashboard(params = {}) {
  const res = await apiClient.get('/stage5c/hr', { params });
  return res.data?.data;
}

export async function getPayrollDashboard(params = {}) {
  const res = await apiClient.get('/stage5c/payroll', { params });
  return res.data?.data;
}

export async function getProcurementDashboard(params = {}) {
  const res = await apiClient.get('/stage5c/procurement', { params });
  return res.data?.data;
}

export async function getSupplierApDashboard(params = {}) {
  const res = await apiClient.get('/stage5c/suppliers-ap', { params });
  return res.data?.data;
}

export async function getInventoryPurchasingDashboard(params = {}) {
  const res = await apiClient.get('/stage5c/inventory-purchasing', { params });
  return res.data?.data;
}

export async function exportStage5cReport(params = {}) {
  const res = await apiClient.get('/stage5c/export', { params, responseType: 'blob' });
  return res.data;
}

export async function listShiftTemplates(params = {}) {
  const res = await apiClient.get('/stage5d/shift-templates', { params });
  return res.data?.data || [];
}

export async function createShiftTemplate(payload) {
  const res = await apiClient.post('/stage5d/shift-templates', payload);
  return res.data?.data;
}

export async function listShiftAssignments(params = {}) {
  const res = await apiClient.get('/stage5d/shifts', { params });
  return res.data?.data || [];
}

export async function assignShift(payload) {
  const res = await apiClient.post('/stage5d/shifts', payload);
  return res.data?.data;
}

export async function getCoverageReport(params = {}) {
  const res = await apiClient.get('/stage5d/coverage', { params });
  return res.data?.data || { items: [] };
}

export async function listOvertimeRequests(params = {}) {
  const res = await apiClient.get('/stage5d/overtime', { params });
  return res.data?.data || [];
}

export async function requestOvertime(payload) {
  const res = await apiClient.post('/stage5d/overtime', payload);
  return res.data?.data;
}

export async function reviewOvertime(id, payload) {
  const res = await apiClient.post(`/stage5d/overtime/${id}/review`, payload);
  return res.data?.data;
}

export async function listCredentials(params = {}) {
  const res = await apiClient.get('/stage5d/credentials', { params });
  return res.data?.data || [];
}

export async function verifyCredential(id, payload) {
  const res = await apiClient.post(`/stage5d/credentials/${id}/verify`, payload);
  return res.data?.data;
}

export async function listTrainingProgrammes(params = {}) {
  const res = await apiClient.get('/stage5d/training/programmes', { params });
  return res.data?.data || [];
}

export async function listPerformanceReviews(params = {}) {
  const res = await apiClient.get('/stage5d/performance-reviews', { params });
  return res.data?.data || [];
}

export async function acknowledgePerformanceReview(id, payload = {}) {
  const res = await apiClient.post(`/stage5d/performance-reviews/${id}/acknowledge`, payload);
  return res.data?.data;
}

export async function getWorkforceAlerts(params = {}) {
  const res = await apiClient.get('/stage5d/alerts', { params });
  return res.data?.data;
}

export async function getUnifiedOperationsDashboard(params = {}) {
  const res = await apiClient.get('/stage5e/overview', { params });
  return res.data?.data;
}

export async function getDepartmentOversight(departmentId, params = {}) {
  const res = await apiClient.get(`/stage5e/departments/${departmentId}`, { params });
  return res.data?.data;
}

export async function listPendingApprovals(params = {}) {
  const res = await apiClient.get('/stage5e/approvals', { params });
  return res.data?.data || [];
}

export async function decideApprovalItem(payload) {
  const res = await apiClient.post('/stage5e/approvals/decide', payload);
  return res.data?.data;
}

export async function syncOperationalAlerts(payload = {}) {
  const res = await apiClient.post('/stage5e/alerts/sync', payload);
  return res.data?.data;
}

export async function listOperationalAlerts(params = {}) {
  const res = await apiClient.get('/stage5e/alerts', { params });
  return res.data?.data || [];
}

export async function transitionOperationalAlert(alertId, payload) {
  const res = await apiClient.post(`/stage5e/alerts/${alertId}/transition`, payload);
  return res.data?.data;
}

export async function listMyNotifications(params = {}) {
  const res = await apiClient.get('/stage5f/notifications', { params });
  return res.data?.data || { items: [], unread_count: 0 };
}

export async function markNotificationAsRead(id) {
  const res = await apiClient.patch(`/stage5f/notifications/${id}/read`, {});
  return res.data?.data;
}

export async function markAllNotificationsAsRead() {
  const res = await apiClient.post('/stage5f/notifications/read-all', {});
  return res.data?.data;
}

export async function getNotificationPreferences() {
  const res = await apiClient.get('/stage5f/preferences');
  return res.data?.data || [];
}

export async function updateNotificationPreference(payload) {
  const res = await apiClient.put('/stage5f/preferences', payload);
  return res.data?.data;
}

export async function listNotificationProviders() {
  const res = await apiClient.get('/stage5f/providers');
  return res.data?.data || [];
}

export async function listNotificationDeliveries(params = {}) {
  const res = await apiClient.get('/stage5f/deliveries', { params });
  return res.data?.data || [];
}

export async function retryNotificationDelivery(id) {
  const res = await apiClient.post(`/stage5f/deliveries/${id}/retry`, {});
  return res.data?.data;
}

export async function listAutomationJobs() {
  const res = await apiClient.get('/stage5f/jobs');
  return res.data?.data || { jobs: [], recent_runs: [] };
}

export async function runAutomationJob(jobCode) {
  const res = await apiClient.post(`/stage5f/jobs/${jobCode}/run`, {});
  return res.data?.data;
}
