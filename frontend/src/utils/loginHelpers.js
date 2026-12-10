/**
 * Pure helpers for the MEDLINK staff sign-in screen.
 * Extracted verbatim from the previous LoginPage logic so the behaviour
 * (validation messages, error mapping, request payload) stays identical
 * while being unit-testable without a browser.
 */

export const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Validates the sign-in form. Returns an object of field errors (empty when valid).
 */
export function validateLoginForm({ email = '', password = '' } = {}) {
  const errors = {};
  const trimmedEmail = String(email).trim();

  if (!trimmedEmail) {
    errors.email = 'Email address is required.';
  } else if (!EMAIL_REGEX.test(trimmedEmail)) {
    errors.email = 'Enter a valid email address.';
  }

  if (!password) {
    errors.password = 'Password is required.';
  }

  return errors;
}

/**
 * Builds the exact credentials payload sent to the existing AuthContext.login().
 * Email is trimmed and lower-cased; the password is passed through untouched.
 */
export function buildLoginPayload({ email = '', password = '' } = {}) {
  return {
    email: String(email).trim().toLowerCase(),
    password,
  };
}

/**
 * Maps a normalized API error (from apiClient.normalizeApiError) to the
 * user-facing sign-in message, preserving the previous behaviour.
 */
export function mapLoginErrorMessage(normalized = {}) {
  if (normalized.status === 429) {
    return normalized.message || 'Too many login attempts. Please wait 15 minutes and try again.';
  }
  if (normalized.status === 401) {
    return normalized.message || 'Invalid email or password.';
  }
  if (normalized.isNetworkError) {
    return normalized.message;
  }
  return normalized.message || 'Unable to sign in. Please try again.';
}

export const LOGIN_FEATURES = [
  { key: 'patient-care', title: 'Patient Care', description: 'Registration to discharge in one record' },
  { key: 'secure-access', title: 'Secure Access', description: 'Role-based permissions and audit trail' },
  { key: 'reports', title: 'Real-time Reports', description: 'Live clinical and financial insight' },
  { key: 'outcomes', title: 'Better Health Outcomes', description: 'Connected, coordinated care teams' },
];
