import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertCircle, Eye, EyeOff, Info, Loader2, Lock, LogIn, Mail, ShieldCheck } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { normalizeApiError } from '../services/apiClient';
import { getDefaultLandingPath } from '../app/navigation';
import LoadingSpinner from '../components/common/LoadingSpinner';
import LoginHeroPanel from '../components/auth/LoginHeroPanel';
import MedlinkLogo from '../components/auth/MedlinkLogo';
import { buildLoginPayload, mapLoginErrorMessage, validateLoginForm } from '../utils/loginHelpers';

const inputBase =
  'block h-11 w-full rounded-lg border bg-white text-sm text-[#172033] placeholder:text-slate-400 shadow-[0_1px_2px_rgba(16,42,86,0.04)] transition-colors focus:outline-none focus:ring-4 disabled:cursor-not-allowed disabled:bg-slate-50';

function inputClass(hasError) {
  return `${inputBase} ${
    hasError
      ? 'border-red-300 focus:border-red-500 focus:ring-red-500/15'
      : 'border-[#E2E8F0] hover:border-slate-300 focus:border-[#1677F2] focus:ring-[#1677F2]/15'
  }`;
}

export default function LoginPage() {
  const { user, isAuthenticated, hydrating, sessionNotice, clearSessionNotice, login, completeMfaLogin } = useAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState(null);
  const [fieldErrors, setFieldErrors] = useState({});
  const [mfaChallenge, setMfaChallenge] = useState(null);
  const [mfaCode, setMfaCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const inFlightRef = useRef(false);

  useEffect(() => {
    if (!hydrating && isAuthenticated && user) {
      navigate(getDefaultLandingPath(user), { replace: true });
    }
  }, [hydrating, isAuthenticated, user, navigate]);

  if (hydrating) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F5F7FB]">
        <LoadingSpinner label="Checking existing session..." />
      </div>
    );
  }

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (inFlightRef.current) return;

    setFormError(null);
    clearSessionNotice();

    const errors = validateLoginForm({ email, password });
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      return;
    }

    inFlightRef.current = true;
    setSubmitting(true);
    try {
      const outcome = await login(buildLoginPayload({ email, password }));
      setPassword('');
      if (outcome?.mfa_required) {
        setMfaChallenge({
          challenge_token: outcome.challenge_token,
          expires_in_seconds: outcome.expires_in_seconds || 300,
        });
        setMfaCode('');
        setUseRecovery(false);
        return;
      }
      if (outcome?.mfa_enrollment_required) {
        navigate('/profile', { replace: true });
        return;
      }
      navigate(getDefaultLandingPath(outcome.user || outcome), { replace: true });
    } catch (error) {
      setFormError(mapLoginErrorMessage(normalizeApiError(error)));
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  };

  const handleMfaSubmit = async (e) => {
    e.preventDefault();
    if (inFlightRef.current || !mfaChallenge) return;
    setFormError(null);
    const trimmed = mfaCode.trim();
    if (!trimmed) {
      setFormError(useRecovery ? 'Enter a single-use recovery code.' : 'Enter the 6-digit authenticator code.');
      return;
    }
    inFlightRef.current = true;
    setSubmitting(true);
    try {
      const authenticatedUser = await completeMfaLogin({
        challenge_token: mfaChallenge.challenge_token,
        totp_code: useRecovery ? undefined : trimmed,
        recovery_code: useRecovery ? trimmed : undefined,
      });
      setMfaChallenge(null);
      setMfaCode('');
      navigate(getDefaultLandingPath(authenticatedUser), { replace: true });
    } catch (error) {
      setFormError(mapLoginErrorMessage(normalizeApiError(error)));
    } finally {
      inFlightRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen w-full overflow-x-hidden bg-[#F5F7FB] font-sans text-[#172033] antialiased">
      <LoginHeroPanel />

      <main className="relative flex min-h-screen flex-1 flex-col bg-[#F5F7FB]">
        {/* Subtle bottom-right decorative watermark cross */}
        <svg
          aria-hidden="true"
          viewBox="0 0 64 64"
          className="pointer-events-none absolute bottom-6 right-8 hidden h-20 w-20 text-[#102A56]/[0.04] lg:block"
          fill="currentColor"
        >
          <path d="M24 8h16v16h16v16H40v16H24V40H8V24h16z" />
        </svg>

        {/* Compact branded hero banner for mobile & tablet viewports (< lg) */}
        <div className="relative overflow-hidden bg-[#0B1F3A] px-6 pb-14 pt-7 text-white lg:hidden">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top_right,rgba(22,119,242,0.45),transparent_62%)]"
          />
          <div className="relative mx-auto max-w-[420px]">
            <MedlinkLogo size={40} variant="dark" subtitle="Hospital Management System" />
            <h1 className="mt-5 text-2xl font-bold leading-snug tracking-tight sm:text-[28px]">
              Better Healthcare.{' '}
              <span className="text-[#0D8BFF]">A Healthier Rwanda.</span>
            </h1>
            <p className="mt-1.5 text-xs font-medium text-slate-300">
              Integrated. Secure. Reliable.
            </p>
          </div>
        </div>

        <div className="relative z-10 flex flex-1 items-start justify-center px-4 pb-10 sm:px-6 lg:items-center lg:px-10 lg:py-12">
          <div className="-mt-8 w-full max-w-[420px] lg:mt-0">
            <div className="rounded-2xl border border-[#E2E8F0] bg-white px-6 py-8 shadow-[0_18px_45px_-20px_rgba(16,42,86,0.22)] sm:px-9 sm:py-9">
              {/* Centered logo inside card (desktop) */}
              <div className="hidden justify-center lg:flex">
                <MedlinkLogo size={46} variant="light" subtitle="Hospital Management System" />
              </div>

              <div className="text-center lg:mt-6">
                <h2 className="text-[24px] font-bold tracking-tight text-[#172033]">Welcome Back</h2>
                <p className="mt-1 text-sm text-[#64748B]">
                  Sign in to access your hospital dashboard
                </p>
              </div>

              {sessionNotice && (
                <div
                  role="status"
                  className="mt-5 flex items-start gap-2.5 rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-xs leading-relaxed text-blue-800"
                >
                  <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#1677F2]" />
                  <span>{sessionNotice}</span>
                </div>
              )}

              {formError && (
                <div
                  role="alert"
                  className="mt-5 flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs leading-relaxed text-red-700"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                  <span>{formError}</span>
                </div>
              )}

              {mfaChallenge ? (
                <form onSubmit={handleMfaSubmit} noValidate className="mt-6 space-y-4" aria-busy={submitting}>
                  <div className="rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-xs text-blue-900">
                    Director of Finance two-factor verification is required to complete sign-in.
                  </div>
                  <div>
                    <label htmlFor="mfa-code" className="block text-xs font-semibold text-slate-700 mb-1">
                      {useRecovery ? 'Single-Use Recovery Code' : '6-Digit Authenticator Code'}
                    </label>
                    <input
                      id="mfa-code"
                      type="text"
                      inputMode={useRecovery ? 'text' : 'numeric'}
                      autoComplete="one-time-code"
                      value={mfaCode}
                      onChange={(e) => setMfaCode(e.target.value)}
                      disabled={submitting}
                      placeholder={useRecovery ? 'XXXXX-XXXXX' : '000000'}
                      className={`${inputClass(false)} px-4 font-mono tracking-wider text-center`}
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full rounded-xl bg-[#1677F2] px-4 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-[#0F62D8] disabled:opacity-60"
                  >
                    {submitting ? 'Verifying...' : 'Verify & Sign In'}
                  </button>
                  <div className="flex items-center justify-between text-xs pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setUseRecovery((v) => !v);
                        setMfaCode('');
                        setFormError(null);
                      }}
                      className="text-[#1677F2] hover:underline font-medium"
                    >
                      {useRecovery ? 'Use authenticator app code' : 'Use a recovery code'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMfaChallenge(null);
                        setMfaCode('');
                        setFormError(null);
                      }}
                      className="text-slate-500 hover:underline"
                    >
                      Back to sign in
                    </button>
                  </div>
                </form>
              ) : (
              <form onSubmit={handleSubmit} noValidate className="mt-6 space-y-4" aria-busy={submitting}>
                <div>
                  <label htmlFor="email" className="sr-only">
                    Email Address
                  </label>
                  <div className="relative">
                    <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-slate-400" />
                    <input
                      id="email"
                      name="email"
                      type="email"
                      inputMode="email"
                      autoComplete="username"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        if (fieldErrors.email) setFieldErrors((prev) => ({ ...prev, email: undefined }));
                      }}
                      disabled={submitting}
                      placeholder="Email Address"
                      aria-invalid={Boolean(fieldErrors.email)}
                      aria-describedby={fieldErrors.email ? 'email-error' : undefined}
                      className={`${inputClass(fieldErrors.email)} pl-11 pr-4`}
                    />
                  </div>
                  {fieldErrors.email && (
                    <p id="email-error" className="mt-1.5 text-xs font-medium text-red-600">
                      {fieldErrors.email}
                    </p>
                  )}
                </div>

                <div>
                  <label htmlFor="password" className="sr-only">
                    Password
                  </label>
                  <div className="relative">
                    <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-slate-400" />
                    <input
                      id="password"
                      name="password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (fieldErrors.password) {
                          setFieldErrors((prev) => ({ ...prev, password: undefined }));
                        }
                      }}
                      disabled={submitting}
                      placeholder="Password"
                      aria-invalid={Boolean(fieldErrors.password)}
                      aria-describedby={fieldErrors.password ? 'password-error' : undefined}
                      className={`${inputClass(fieldErrors.password)} pl-11 pr-11`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      aria-pressed={showPassword}
                      aria-controls="password"
                      className="absolute right-1.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1677F2]/40"
                    >
                      {showPassword ? <EyeOff className="h-[18px] w-[18px]" /> : <Eye className="h-[18px] w-[18px]" />}
                    </button>
                  </div>
                  {fieldErrors.password && (
                    <p id="password-error" className="mt-1.5 text-xs font-medium text-red-600">
                      {fieldErrors.password}
                    </p>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="mt-1 flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-[#1677F2] px-4 text-[15px] font-semibold text-white shadow-[0_8px_20px_-8px_rgba(22,119,242,0.75)] transition-colors hover:bg-[#0F67D8] focus:outline-none focus-visible:ring-4 focus-visible:ring-[#1677F2]/30 disabled:cursor-not-allowed disabled:opacity-70"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="h-[18px] w-[18px] animate-spin" aria-hidden="true" />
                      <span>Signing in...</span>
                    </>
                  ) : (
                    <>
                      <LogIn className="h-[18px] w-[18px]" aria-hidden="true" />
                      <span>Sign In</span>
                    </>
                  )}
                </button>
              </form>
              )}

              <div className="my-5 border-t border-[#E2E8F0]" />

              <div className="flex items-center justify-center gap-2 rounded-lg border border-[#D8E7FD] bg-[#EEF5FF] px-3.5 py-2.5 text-center">
                <ShieldCheck className="h-4 w-4 shrink-0 text-[#1677F2]" />
                <span className="text-xs font-medium text-[#102A56]">
                  Secure access for authorized personnel only
                </span>
              </div>

              <p className="mt-4 text-center text-xs text-[#64748B]">
                Need access? Contact your system administrator.
              </p>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
