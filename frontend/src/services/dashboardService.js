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

/**
 * Verified Phase 3E Dashboard Analytics APIs:
 * - GET /api/admin/dashboard/overview       (requireAdmin)
 * - GET /api/admin/dashboard/appointments   (reports.view OR appointments.manage)
 * - GET /api/admin/dashboard/revenue        (reports.view AND billing.manage)
 * - GET /api/admin/dashboard/bed-occupancy  (reports.view OR admissions.manage)
 */

export async function getDashboardOverview(params = {}) {
  const response = await apiClient.get('/admin/dashboard/overview', {
    params: cleanParams(params),
  });
  return response.data?.data;
}

export async function getAppointmentsAnalytics(params = {}) {
  const response = await apiClient.get('/admin/dashboard/appointments', {
    params: cleanParams(params),
  });
  return response.data?.data;
}

export async function getRevenueAnalytics(params = {}) {
  const response = await apiClient.get('/admin/dashboard/revenue', {
    params: cleanParams(params),
  });
  return response.data?.data;
}

export async function getBedOccupancyAnalytics(params = {}) {
  const response = await apiClient.get('/admin/dashboard/bed-occupancy', {
    params: cleanParams(params),
  });
  return response.data?.data;
}
