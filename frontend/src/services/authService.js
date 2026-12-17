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

export async function verifyMfaLoginRequest({ challenge_token, totp_code, recovery_code }) {
  const response = await apiClient.post('/auth/mfa/verify-login', {
    challenge_token,
    totp_code: totp_code || undefined,
    recovery_code: recovery_code || undefined,
  });
  return response.data?.data;
}

export async function fetchMfaStatus() {
  const response = await apiClient.get('/auth/mfa/status');
  return response.data?.data;
}

export async function beginMfaEnrollment() {
  const response = await apiClient.post('/auth/mfa/enroll');
  return response.data?.data;
}

export async function confirmMfaEnrollment(totp_code) {
  const response = await apiClient.post('/auth/mfa/enroll/confirm', { totp_code });
  return response.data?.data;
}

export async function regenerateRecoveryCodes(totp_code) {
  const response = await apiClient.post('/auth/mfa/recovery-codes/regenerate', { totp_code });
  return response.data?.data;
}

export async function createMfaResetRequest(target_user_id, reason) {
  const response = await apiClient.post('/auth/mfa/reset-requests', { target_user_id, reason });
  return response.data?.data;
}

export async function listMfaResetRequests(params = {}) {
  const response = await apiClient.get('/auth/mfa/reset-requests', { params });
  return response.data?.data;
}

export async function approveMfaResetRequest(requestId, decision_reason) {
  const response = await apiClient.post(`/auth/mfa/reset-requests/${requestId}/approve`, { decision_reason });
  return response.data?.data;
}

export async function executeMfaResetRequest(requestId) {
  const response = await apiClient.post(`/auth/mfa/reset-requests/${requestId}/execute`);
  return response.data?.data;
}

export async function pingSession() {
  const response = await apiClient.post('/auth/ping');
  return response.data?.data;
}
