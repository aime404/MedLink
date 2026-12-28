import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import LoginPage from '../pages/LoginPage';

const mockUseAuth = vi.fn();
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

describe('Login & Authentication Flow', () => {
  const baseAuth = {
    user: null,
    isAuthenticated: false,
    hydrating: false,
    sessionNotice: null,
    clearSessionNotice: vi.fn(),
    login: vi.fn(),
    completeMfaLogin: vi.fn(),
  };

  beforeEach(() => {
    mockUseAuth.mockReturnValue({ ...baseAuth, login: vi.fn(), completeMfaLogin: vi.fn(), clearSessionNotice: vi.fn() });
  });

  function renderLogin() {
    return render(
      <MemoryRouter initialEntries={['/login']}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/doctor-workstation" element={<div>Doctor Landing</div>} />
          <Route path="/notifications" element={<div>Doctor Landing</div>} />
          <Route path="/profile" element={<div>MFA Enrollment Profile</div>} />
        </Routes>
      </MemoryRouter>
    );
  }

  it('renders login form and validates empty submission without calling API', async () => {
    const user = userEvent.setup();
    const loginFn = vi.fn();
    mockUseAuth.mockReturnValue({ ...baseAuth, login: loginFn });
    renderLogin();

    const submitBtn = screen.getByRole('button', { name: /Sign In/i });
    await user.click(submitBtn);

    expect(loginFn).not.toHaveBeenCalled();
    expect(screen.getByText('Email address is required.')).toBeInTheDocument();
  });

  it('shows safe user-facing feedback on failed login without leaking internal details', async () => {
    const user = userEvent.setup();
    const loginFn = vi.fn().mockRejectedValue({
      response: { status: 401, data: { error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' } } },
    });
    mockUseAuth.mockReturnValue({ ...baseAuth, login: loginFn });
    renderLogin();

    await user.type(screen.getByLabelText(/Email/i), 'test.user@medlink.test');
    await user.type(screen.getByLabelText(/^Password$/i), 'WrongPass123');
    await user.click(screen.getByRole('button', { name: /Sign In/i }));

    await waitFor(() => {
      expect(loginFn).toHaveBeenCalledWith({ email: 'test.user@medlink.test', password: 'WrongPass123' });
    });
    expect(await screen.findByText(/Invalid email or password/i)).toBeInTheDocument();
    expect(screen.queryByText(/password_hash/i)).not.toBeInTheDocument();
  });

  it('handles MFA challenge flow including recovery-code toggle and verification', async () => {
    const user = userEvent.setup();
    const loginFn = vi.fn().mockResolvedValue({
      mfa_required: true,
      challenge_token: 'test-mfa-challenge-token',
      expires_in_seconds: 300,
    });
    const completeMfaLogin = vi.fn().mockResolvedValue({
      id: 7,
      role: 'doctor',
      permissions: ['consultations.view'],
    });
    mockUseAuth.mockReturnValue({ ...baseAuth, login: loginFn, completeMfaLogin });
    renderLogin();

    await user.type(screen.getByLabelText(/Email/i), 'doc.mfa@medlink.test');
    await user.type(screen.getByLabelText(/^Password$/i), 'TestPass!2026');
    await user.click(screen.getByRole('button', { name: /Sign In/i }));

    expect(await screen.findByText(/two-factor verification is required/i)).toBeInTheDocument();

    const toggleRecovery = screen.getByRole('button', { name: /Use a recovery code/i });
    await user.click(toggleRecovery);
    expect(screen.getByPlaceholderText('XXXXX-XXXXX')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Use authenticator app code/i }));
    await user.type(screen.getByPlaceholderText('000000'), '123456');
    await user.click(screen.getByRole('button', { name: /Verify & Sign In/i }));

    await waitFor(() => {
      expect(completeMfaLogin).toHaveBeenCalledWith({
        challenge_token: 'test-mfa-challenge-token',
        totp_code: '123456',
        recovery_code: undefined,
      });
    });
    expect(await screen.findByText('Doctor Landing')).toBeInTheDocument();
  });

  it('redirects to /profile when mfa_enrollment_required is returned', async () => {
    const user = userEvent.setup();
    const loginFn = vi.fn().mockResolvedValue({ mfa_enrollment_required: true });
    mockUseAuth.mockReturnValue({ ...baseAuth, login: loginFn });
    renderLogin();

    await user.type(screen.getByLabelText(/Email/i), 'director@medlink.test');
    await user.type(screen.getByLabelText(/^Password$/i), 'TestPass!2026');
    await user.click(screen.getByRole('button', { name: /Sign In/i }));

    expect(await screen.findByText('MFA Enrollment Profile')).toBeInTheDocument();
  });
});
