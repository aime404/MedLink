import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  clearStoredToken,
  getStoredToken,
  normalizeApiError,
  setStoredToken,
  setUnauthorizedHandler,
} from '../services/apiClient';
import {
  fetchCurrentUser,
  loginRequest,
  logoutRequest,
  pingSession,
  verifyMfaLoginRequest,
} from '../services/authService';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [hydrating, setHydrating] = useState(true);
  const [hydrationError, setHydrationError] = useState(null);
  const [sessionNotice, setSessionNotice] = useState(null);
  const [idleWarningSeconds, setIdleWarningSeconds] = useState(null);
  const lastActivityRef = useRef(Date.now());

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
        normalizedError?.code === 'SESSION_IDLE_EXPIRED'
          ? 'Your session expired due to inactivity. Please sign in again.'
          : normalizedError?.code === 'TOKEN_EXPIRED'
            ? 'Your session has expired. Please sign in again.'
            : normalizedError?.code === 'ACCOUNT_INACTIVE'
              ? 'Your account is inactive, suspended, or expired. Please contact an administrator.'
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
    if (data?.mfa_required) {
      return {
        mfa_required: true,
        mfa_method: data.mfa_method || 'totp',
        challenge_token: data.challenge_token,
        expires_in_seconds: data.expires_in_seconds || 300,
      };
    }
    if (!data?.token || !data?.user) {
      throw new Error('Unexpected authentication response from server.');
    }
    setStoredToken(data.token);
    setUser(data.user);
    lastActivityRef.current = Date.now();
    setIdleWarningSeconds(null);
    setHydrationError(null);
    return {
      mfa_required: false,
      mfa_enrollment_required: Boolean(data.mfa_enrollment_required),
      user: data.user,
    };
  }, []);

  const completeMfaLogin = useCallback(async ({ challenge_token, totp_code, recovery_code }) => {
    setSessionNotice(null);
    const data = await verifyMfaLoginRequest({ challenge_token, totp_code, recovery_code });
    if (!data?.token || !data?.user) {
      throw new Error('Unexpected MFA verification response from server.');
    }
    setStoredToken(data.token);
    setUser(data.user);
    lastActivityRef.current = Date.now();
    setIdleWarningSeconds(null);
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

  const extendSession = useCallback(async () => {
    try {
      await pingSession();
      lastActivityRef.current = Date.now();
      setIdleWarningSeconds(null);
    } catch {
      // Handled by apiClient interceptor if expired
    }
  }, []);

  // Idle session monitoring & warning (never auto-polls backend to extend session)
  useEffect(() => {
    if (!user) {
      setIdleWarningSeconds(null);
      return undefined;
    }
    const idleLimitMs = Math.max(1, Number(user.idle_timeout_minutes || 30)) * 60 * 1000;
    const warnBeforeMs = Math.min(120 * 1000, Math.floor(idleLimitMs / 3));

    const markActivity = () => {
      lastActivityRef.current = Date.now();
      setIdleWarningSeconds((prev) => (prev !== null ? null : prev));
    };
    const events = ['mousedown', 'keydown', 'touchstart', 'scroll'];
    events.forEach((ev) => window.addEventListener(ev, markActivity, { passive: true }));

    const timer = window.setInterval(() => {
      const elapsed = Date.now() - lastActivityRef.current;
      const remainingMs = idleLimitMs - elapsed;
      if (remainingMs <= 0) {
        setIdleWarningSeconds(null);
        clearLocalSession('Your session expired due to inactivity. Please sign in again.');
      } else if (remainingMs <= warnBeforeMs) {
        setIdleWarningSeconds(Math.ceil(remainingMs / 1000));
      } else {
        setIdleWarningSeconds(null);
      }
    }, 10000);

    return () => {
      events.forEach((ev) => window.removeEventListener(ev, markActivity));
      window.clearInterval(timer);
    };
  }, [user, clearLocalSession]);

  const value = useMemo(
    () => ({
      user,
      isAuthenticated: Boolean(user),
      hydrating,
      hydrationError,
      sessionNotice,
      idleWarningSeconds,
      login,
      completeMfaLogin,
      logout,
      extendSession,
      refreshSession,
      retryHydration: hydrateSession,
      clearSessionNotice,
    }),
    [
      user,
      hydrating,
      hydrationError,
      sessionNotice,
      idleWarningSeconds,
      login,
      completeMfaLogin,
      logout,
      extendSession,
      refreshSession,
      hydrateSession,
      clearSessionNotice,
    ]
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
      {user && idleWarningSeconds !== null && (
        <div className="fixed bottom-4 right-4 z-50 max-w-sm rounded-xl border border-amber-300 bg-amber-50 p-4 shadow-lg text-xs text-amber-900">
          <p className="font-bold">Session Inactivity Warning</p>
          <p className="mt-1">
            Your session will expire in approximately {idleWarningSeconds}s due to inactivity.
          </p>
          <div className="mt-3 flex justify-end gap-2">
            <button
              type="button"
              onClick={logout}
              className="rounded-lg border border-amber-300 px-2.5 py-1 font-medium hover:bg-amber-100"
            >
              Sign Out
            </button>
            <button
              type="button"
              onClick={extendSession}
              className="rounded-lg bg-amber-700 px-3 py-1 font-semibold text-white hover:bg-amber-800"
            >
              Stay Signed In
            </button>
          </div>
        </div>
      )}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider.');
  }
  return ctx;
}
