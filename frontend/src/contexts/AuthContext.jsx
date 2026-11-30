import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  clearStoredToken,
  getStoredToken,
  normalizeApiError,
  setStoredToken,
  setUnauthorizedHandler,
} from '../services/apiClient';
import { fetchCurrentUser, loginRequest, logoutRequest } from '../services/authService';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [hydrating, setHydrating] = useState(true);
  const [hydrationError, setHydrationError] = useState(null);
  const [sessionNotice, setSessionNotice] = useState(null);

  const clearLocalSession = useCallback((notice = null) => {
    clearStoredToken();
    setUser(null);
    setHydrationError(null);
    if (notice) {
      setSessionNotice(notice);
    }
  }, []);

  const hydrateSession = useCallback(async () => {
    const token = getStoredToken();
    if (!token) {
      setUser(null);
      setHydrationError(null);
      setHydrating(false);
      return;
    }

    setHydrating(true);
    setHydrationError(null);

    try {
      const verifiedUser = await fetchCurrentUser();
      if (!verifiedUser) {
        clearLocalSession('Your session could not be verified. Please sign in again.');
      } else {
        setUser(verifiedUser);
        setSessionNotice(null);
      }
    } catch (error) {
      const normalized = normalizeApiError(error);
      if (normalized.status === 401) {
        const notice =
          normalized.code === 'TOKEN_EXPIRED'
            ? 'Your session has expired. Please sign in again.'
            : normalized.code === 'ACCOUNT_INACTIVE'
              ? 'Your account is inactive. Please contact a system administrator.'
              : 'Your session is no longer valid. Please sign in again.';
        clearLocalSession(notice);
      } else if (normalized.isNetworkError) {
        // Temporary network problem: keep token and show retryable state rather than auto-logging out
        setHydrationError(normalized.message);
      } else {
        setHydrationError(normalized.message);
      }
    } finally {
      setHydrating(false);
    }
  }, [clearLocalSession]);

  useEffect(() => {
    hydrateSession();
  }, [hydrateSession]);

  useEffect(() => {
    setUnauthorizedHandler((normalizedError) => {
      const notice =
        normalizedError?.code === 'TOKEN_EXPIRED'
          ? 'Your session has expired. Please sign in again.'
          : normalizedError?.code === 'ACCOUNT_INACTIVE'
            ? 'Your account has been deactivated. Please contact an administrator.'
            : 'Authentication required. Please sign in again.';
      clearLocalSession(notice);
    });

    return () => {
      setUnauthorizedHandler(null);
    };
  }, [clearLocalSession]);

  const login = useCallback(async ({ email, password }) => {
    setSessionNotice(null);
    const data = await loginRequest({ email, password });
    if (!data?.token || !data?.user) {
      throw new Error('Unexpected authentication response from server.');
    }
    setStoredToken(data.token);
    setUser(data.user);
    setHydrationError(null);
    return data.user;
  }, []);

  /**
   * Stateless JWT logout:
   * Attempts POST /api/auth/logout for audit logging, then unconditionally clears
   * the local token and auth state. Does not claim server-side token revocation.
   */
  const logout = useCallback(async () => {
    try {
      if (getStoredToken()) {
        await logoutRequest();
      }
    } catch {
      // Ignore network/401 errors during logout; always clear local session
    } finally {
      clearLocalSession('You have been signed out from this browser session.');
    }
  }, [clearLocalSession]);

  const refreshSession = useCallback(async () => {
    const token = getStoredToken();
    if (!token) {
      return null;
    }
    const verifiedUser = await fetchCurrentUser();
    setUser(verifiedUser);
    return verifiedUser;
  }, []);

  const clearSessionNotice = useCallback(() => {
    setSessionNotice(null);
  }, []);

  const value = useMemo(
    () => ({
      user,
      isAuthenticated: Boolean(user),
      hydrating,
      hydrationError,
      sessionNotice,
      login,
      logout,
      refreshSession,
      retryHydration: hydrateSession,
      clearSessionNotice,
    }),
    [
      user,
      hydrating,
      hydrationError,
      sessionNotice,
      login,
      logout,
      refreshSession,
      hydrateSession,
      clearSessionNotice,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider.');
  }
  return ctx;
}
