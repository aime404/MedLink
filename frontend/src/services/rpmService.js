import api from './apiClient';

export async function listRpmEnrollments() {
  const { data } = await api.get('/rpm/enrollments');
  return data.data;
}

export async function createRpmEnrollment(payload) {
  const { data } = await api.post('/rpm/enrollments', payload);
  return data.data;
}

export async function getRpmEnrollmentDetails(id) {
  const { data } = await api.get(`/rpm/enrollments/${id}`);
  return data.data;
}

export async function assignRpmStaff(id, payload) {
  const { data } = await api.post(`/rpm/enrollments/${id}/assign-staff`, payload);
  return data.data;
}

export async function configureRpmPlan(id, payload) {
  const { data } = await api.post(`/rpm/enrollments/${id}/plan`, payload);
  return data.data;
}

export async function updateRpmStatus(id, payload) {
  const { data } = await api.patch(`/rpm/enrollments/${id}/status`, payload);
  return data.data;
}

export async function recordRpmStaffConsent(id, payload) {
  const { data } = await api.post(`/rpm/enrollments/${id}/consent`, payload);
  return data.data;
}

export async function linkRpmDevice(id, payload) {
  const { data } = await api.post(`/rpm/enrollments/${id}/devices`, payload);
  return data.data;
}

export async function recordManualRpmReading(id, payload) {
  const { data } = await api.post(`/rpm/enrollments/${id}/readings/manual`, payload);
  return data.data;
}

export async function listRpmProviders() {
  const { data } = await api.get('/rpm/providers');
  return data.data;
}

// Patient / Guardian Portal endpoints
export async function listPortalRpmEnrollments(params = {}) {
  const { data } = await api.get('/rpm/portal/enrollments', { params });
  return data.data;
}

export async function getPortalRpmEnrollmentDetails(id) {
  const { data } = await api.get(`/rpm/portal/enrollments/${id}`);
  return data.data;
}

export async function recordPortalRpmConsent(id, payload) {
  const { data } = await api.post(`/rpm/portal/enrollments/${id}/consent`, payload);
  return data.data;
}

export async function linkPortalRpmDevice(id, payload) {
  const { data } = await api.post(`/rpm/portal/enrollments/${id}/devices`, payload);
  return data.data;
}

export async function recordPortalManualRpmReading(id, payload) {
  const { data } = await api.post(`/rpm/portal/enrollments/${id}/readings/manual`, payload);
  return data.data;
}

// Module 7C: Alerts, Interventions, Reminders & Scheduler
export async function listRpmAlerts(params = {}) {
  const { data } = await api.get('/rpm/alerts', { params });
  return data.data;
}

export async function getRpmAlertDetails(alertId) {
  const { data } = await api.get(`/rpm/alerts/${alertId}`);
  return data.data;
}

export async function transitionRpmAlert(alertId, payload) {
  const { data } = await api.post(`/rpm/alerts/${alertId}/transition`, payload);
  return data.data;
}

export async function recordRpmIntervention(alertId, payload) {
  const { data } = await api.post(`/rpm/alerts/${alertId}/interventions`, payload);
  return data.data;
}

export async function listRpmReminders(enrollmentId) {
  const { data } = await api.get(`/rpm/enrollments/${enrollmentId}/reminders`);
  return data.data;
}

export async function createRpmReminder(enrollmentId, payload) {
  const { data } = await api.post(`/rpm/enrollments/${enrollmentId}/reminders`, payload);
  return data.data;
}

export async function runRpmMissingReadingsJob() {
  const { data } = await api.post('/rpm/jobs/missing-readings', {});
  return data.data;
}

export async function listPortalRpmAlerts() {
  const { data } = await api.get('/rpm/portal/alerts');
  return data.data;
}

export async function listPortalRpmReminders() {
  const { data } = await api.get('/rpm/portal/reminders');
  return data.data;
}

export async function acknowledgePortalRpmReminder(reminderId, payload) {
  const { data } = await api.post(`/rpm/portal/reminders/${reminderId}/acknowledge`, payload);
  return data.data;
}

// Module 7D: Dashboards, Trends, Reports & Exports
export async function getRpmClinicianDashboard(params = {}) {
  const { data } = await api.get('/rpm/dashboard', { params });
  return data.data;
}

export async function getRpmPatientTrends(enrollmentId, params = {}) {
  const { data } = await api.get(`/rpm/enrollments/${enrollmentId}/trends`, { params });
  return data.data;
}

export async function getRpmPatientReport(enrollmentId, params = {}) {
  const { data } = await api.get(`/rpm/enrollments/${enrollmentId}/report`, { params });
  return data.data;
}

export async function exportRpmPatientReport(enrollmentId, format = 'csv') {
  const res = await api.get(`/rpm/enrollments/${enrollmentId}/report/export`, {
    params: { format },
    responseType: 'blob',
  });
  return res.data;
}

export async function getRpmManagementReport(params = {}) {
  const { data } = await api.get('/rpm/reports/management', { params });
  return data.data;
}

export async function exportRpmManagementReport(format = 'csv', params = {}) {
  const res = await api.get('/rpm/reports/management/export', {
    params: { ...params, format },
    responseType: 'blob',
  });
  return res.data;
}

export async function getPortalRpmTrends(enrollmentId, params = {}) {
  const { data } = await api.get(`/rpm/portal/enrollments/${enrollmentId}/trends`, { params });
  return data.data;
}

export async function getPortalRpmReport(enrollmentId, params = {}) {
  const { data } = await api.get(`/rpm/portal/enrollments/${enrollmentId}/report`, { params });
  return data.data;
}

export async function exportPortalRpmReport(enrollmentId, format = 'csv') {
  const res = await api.get(`/rpm/portal/enrollments/${enrollmentId}/report/export`, {
    params: { format },
    responseType: 'blob',
  });
  return res.data;
}
