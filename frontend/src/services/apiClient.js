import axios from 'axios';

const TOKEN_STORAGE_KEY = 'medlink_access_token';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api';

let unauthorizedHandler = null;

export function setUnauthorizedHandler(handler) {
  unauthorizedHandler = handler;
}

export function getStoredToken() {
  try {
    return window.sessionStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token) {
  try {
    if (token) {
      window.sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage access errors in restricted browsing contexts
  }
}

export function clearStoredToken() {
  try {
    window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // Ignore storage access errors
  }
}

export function normalizeApiError(error) {
  if (!error) {
    return {
      status: 0,
      code: 'UNKNOWN_ERROR',
      message: 'An unexpected error occurred.',
      isNetworkError: false,
    };
  }

  if (!error.response) {
    return {
      status: 0,
      code: 'NETWORK_ERROR',
      message: 'Unable to reach the MEDLINK server. Please check your connection and try again.',
      isNetworkError: true,
    };
  }

  const { status, data } = error.response;
  const serverError = data && data.error ? data.error : null;

  return {
    status,
    code: serverError?.code || `HTTP_${status}`,
    message:
      serverError?.message ||
      (status === 429
        ? 'Too many attempts. Please wait before trying again.'
        : status === 403
          ? 'You do not have permission to perform this action.'
          : status === 401
            ? 'Your session is invalid or has expired. Please sign in again.'
            : 'Request failed. Please try again.'),
    isNetworkError: false,
  };
}

const apiClient = axios.create({
  baseURL: API_BASE_URL,
  timeout: 15000,
  headers: {
    'Content-Type': 'application/json',
  },
});

apiClient.interceptors.request.use((config) => {
  const token = getStoredToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error?.response?.status;
    const requestUrl = String(error?.config?.url || '');
    const isAuthEndpoint =
      requestUrl.includes('/auth/login') ||
      requestUrl.includes('/auth/logout') ||
      requestUrl.includes('/auth/me');

    // Centralized 401 handling without redirect loops on auth endpoints;
    // never auto-logout on 403 Forbidden.
    if (status === 401 && !isAuthEndpoint && typeof unauthorizedHandler === 'function') {
      unauthorizedHandler(normalizeApiError(error));
    }

    return Promise.reject(error);
  }
);

export default apiClient;
