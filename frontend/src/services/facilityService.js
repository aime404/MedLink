import apiClient from './apiClient';

export async function getFacilityProfile() {
  const res = await apiClient.get('/facility/profile');
  return res.data?.data || { configured: false, facility: null };
}

export async function upsertFacilityProfile(payload) {
  const res = await apiClient.put('/facility/profile', payload);
  return res.data?.data;
}

export async function listLocations(params = {}) {
  const res = await apiClient.get('/facility/locations', { params });
  return res.data?.data || [];
}

export async function createLocation(payload) {
  const res = await apiClient.post('/facility/locations', payload);
  return res.data?.data;
}

export async function updateLocation(id, payload) {
  const res = await apiClient.put(`/facility/locations/${id}`, payload);
  return res.data?.data;
}

export async function listWards() {
  const res = await apiClient.get('/facility/wards');
  return res.data?.data || [];
}

export async function createWard(payload) {
  const res = await apiClient.post('/facility/wards', payload);
  return res.data?.data;
}

export async function updateWard(id, payload) {
  const res = await apiClient.put(`/facility/wards/${id}`, payload);
  return res.data?.data;
}

export async function listBeds(params = {}) {
  const res = await apiClient.get('/facility/beds', { params });
  return res.data?.data || [];
}

export async function createBed(payload) {
  const res = await apiClient.post('/facility/beds', payload);
  return res.data?.data;
}

export async function updateBed(id, payload) {
  const res = await apiClient.put(`/facility/beds/${id}`, payload);
  return res.data?.data;
}

export async function getOperationalReadiness() {
  const res = await apiClient.get('/facility/readiness');
  return res.data?.data;
}

export async function listDrugs() {
  const res = await apiClient.get('/pharmacy/drugs');
  return res.data?.data?.drugs || [];
}

export async function createDrug(payload) {
  const res = await apiClient.post('/pharmacy/drugs', payload);
  return res.data?.data;
}

export async function listStaffAssignments() {
  const res = await apiClient.get('/facility/staff-assignments');
  return res.data?.data || [];
}

export async function createStaffAssignment(payload) {
  const res = await apiClient.post('/facility/staff-assignments', payload);
  return res.data?.data;
}

export async function listStaffSchedules() {
  const res = await apiClient.get('/facility/staff-schedules');
  return res.data?.data || [];
}

export async function createStaffSchedule(payload) {
  const res = await apiClient.post('/facility/staff-schedules', payload);
  return res.data?.data;
}

export async function listDepartmentServices() {
  const res = await apiClient.get('/facility/department-services');
  return res.data?.data || [];
}

export async function upsertDepartmentService(payload) {
  const res = await apiClient.post('/facility/department-services', payload);
  return res.data?.data;
}

export async function listPaymentMethods() {
  const res = await apiClient.get('/facility/payment-methods');
  return res.data?.data || [];
}

export async function updatePaymentMethod(id, payload) {
  const res = await apiClient.put(`/facility/payment-methods/${id}`, payload);
  return res.data?.data;
}

export async function listStores() {
  const res = await apiClient.get('/facility/stores');
  return res.data?.data || [];
}

export async function createStore(payload) {
  const res = await apiClient.post('/facility/stores', payload);
  return res.data?.data;
}

export async function updateStore(id, payload) {
  const res = await apiClient.put(`/facility/stores/${id}`, payload);
  return res.data?.data;
}

export async function listUnpricedServices(params = {}) {
  const res = await apiClient.get('/facility/unpriced-services', { params });
  return res.data?.data || { total_unpriced: 0, services: [] };
}

export async function listServicesCatalog(params = {}) {
  const res = await apiClient.get('/facility/services-catalog', { params });
  return res.data?.data || { items: [], pagination: { page: 1, limit: 25, total: 0, total_pages: 1 } };
}

export async function listDepartments(params = {}) {
  const res = await apiClient.get('/admin/departments', { params });
  return res.data?.data?.departments || [];
}

export async function listActiveUsers(params = {}) {
  const res = await apiClient.get('/admin/users', { params: { is_active: true, limit: 100, ...params } });
  return res.data?.data?.users || [];
}

export async function updateStaffAssignment(id, payload) {
  const res = await apiClient.put(`/facility/staff-assignments/${id}`, payload);
  return res.data?.data;
}

export async function updateStaffSchedule(id, payload) {
  const res = await apiClient.put(`/facility/staff-schedules/${id}`, payload);
  return res.data?.data;
}

export async function updateDepartmentService(id, payload) {
  const res = await apiClient.put(`/facility/department-services/${id}`, payload);
  return res.data?.data;
}

// ==================== STAGE P8 EXTENSIONS ====================

export async function listFacilities(params = {}) {
  const res = await apiClient.get('/facility/facilities', { params });
  return res.data?.data || [];
}

export async function createFacility(payload) {
  const res = await apiClient.post('/facility/facilities', payload);
  return res.data?.data;
}

export async function updateFacility(id, payload) {
  const res = await apiClient.put(`/facility/facilities/${id}`, payload);
  return res.data?.data;
}

export async function listRooms(params = {}) {
  const res = await apiClient.get('/facility/rooms', { params });
  return res.data?.data || [];
}

export async function createRoom(payload) {
  const res = await apiClient.post('/facility/rooms', payload);
  return res.data?.data;
}

export async function updateRoom(id, payload) {
  const res = await apiClient.put(`/facility/rooms/${id}`, payload);
  return res.data?.data;
}

export async function listEquipment(params = {}) {
  const res = await apiClient.get('/facility/equipment', { params });
  return res.data?.data || [];
}

export async function createEquipment(payload) {
  const res = await apiClient.post('/facility/equipment', payload);
  return res.data?.data;
}

export async function updateEquipment(id, payload) {
  const res = await apiClient.put(`/facility/equipment/${id}`, payload);
  return res.data?.data;
}

export async function listEquipmentMaintenance(id) {
  const res = await apiClient.get(`/facility/equipment/${id}/maintenance`);
  return res.data?.data || [];
}

export async function recordEquipmentMaintenance(id, payload) {
  const res = await apiClient.post(`/facility/equipment/${id}/maintenance`, payload);
  return res.data?.data;
}

export async function listStaffAbsences(params = {}) {
  const res = await apiClient.get('/facility/staff-absences', { params });
  return res.data?.data || [];
}

export async function createStaffAbsence(payload) {
  const res = await apiClient.post('/facility/staff-absences', payload);
  return res.data?.data;
}

export async function updateStaffAbsence(id, payload) {
  const res = await apiClient.put(`/facility/staff-absences/${id}`, payload);
  return res.data?.data;
}
