import apiClient from './apiClient';

/**
 * Verified Milestone 2 Auth APIs:
 * - POST /api/auth/login
 * - GET  /api/auth/me
 * - POST /api/auth/logout
 */

export async function loginRequest({ email, password }) {
  const response = await apiClient.post('/auth/login', { email, password });
  return response.data?.data;
}

export async function fetchCurrentUser() {
  const response = await apiClient.get('/auth/me');
  return response.data?.data?.user || null;
}

export async function logoutRequest() {
  const response = await apiClient.post('/auth/logout');
  return response.data?.data;
}
