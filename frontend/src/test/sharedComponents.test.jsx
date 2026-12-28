import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Activity } from 'lucide-react';

import PortalWelcomeHeader from '../components/common/PortalWelcomeHeader';
import StatCard from '../components/common/StatCard';
import SectionCard from '../components/common/SectionCard';
import ClinicalAlertPanel from '../components/common/ClinicalAlertPanel';
import LoadingSpinner from '../components/common/LoadingSpinner';
import EmptyState from '../components/common/EmptyState';
import ErrorState from '../components/common/ErrorState';
import AdminSidebar from '../layouts/AdminSidebar';
import ProtectedRoute from '../routes/ProtectedRoute';

const mockUseAuth = vi.fn();
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

describe('Shared Portal & Common Components', () => {
  beforeEach(() => {
    mockUseAuth.mockReset();
  });

  it('PortalWelcomeHeader renders eyebrow, welcome name, title, subtitle, and actions', () => {
    render(
      <PortalWelcomeHeader
        eyebrow="DOCTOR PORTAL"
        title="Clinical Workstation"
        subtitle="Manage consultations and orders."
        user={{ full_name: 'Dr. Test Doctor' }}
        actions={<button type="button">New Consultation</button>}
      />
    );

    expect(screen.getByText('DOCTOR PORTAL')).toBeInTheDocument();
    expect(screen.getByText('Dr. Test Doctor')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Clinical Workstation' })).toBeInTheDocument();
    expect(screen.getByText('Manage consultations and orders.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New Consultation' })).toBeInTheDocument();
  });

  it('StatCard renders label, value, caption, and icon', () => {
    render(
      <StatCard
        label="Waiting Patients"
        value={14}
        sublabel="Cleared for consultation"
        icon={Activity}
        tone="emerald"
      />
    );

    expect(screen.getByText('Waiting Patients')).toBeInTheDocument();
    expect(screen.getByText('14')).toBeInTheDocument();
    expect(screen.getByText('Cleared for consultation')).toBeInTheDocument();
  });

  it('SectionCard renders title, badge, subtitle, headerAction, and children', () => {
    render(
      <SectionCard
        title="Active Queue"
        subtitle="Today's cleared patients"
        badge={3}
        icon={Activity}
        headerAction={<button type="button">Refresh</button>}
      >
        <div>Queue rows here</div>
      </SectionCard>
    );

    expect(screen.getByRole('heading', { name: 'Active Queue' })).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
    expect(screen.getByText("Today's cleared patients")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
    expect(screen.getByText('Queue rows here')).toBeInTheDocument();
  });

  it('ClinicalAlertPanel renders empty state and alert severities cleanly', () => {
    const { rerender } = render(<ClinicalAlertPanel alerts={[]} emptyText="All clear." />);
    expect(screen.getByText('Clinical & Deterioration Alerts (0)')).toBeInTheDocument();
    expect(screen.getByText('All clear.')).toBeInTheDocument();

    rerender(
      <ClinicalAlertPanel
        alerts={[
          { id: 1, severity: 'critical', title: 'Hypoxia Detected', status: 'open', description: 'SpO2 87%' },
          { id: 2, severity: 'high', title: 'Repeat Diagnosis (4th)', status: 'active', description: 'Malaria' },
        ]}
      />
    );

    expect(screen.getByText('Clinical & Deterioration Alerts (2)')).toBeInTheDocument();
    expect(screen.getByText('[CRITICAL] Hypoxia Detected')).toBeInTheDocument();
    expect(screen.getByText('SpO2 87%')).toBeInTheDocument();
    expect(screen.getByText('[HIGH] Repeat Diagnosis (4th)')).toBeInTheDocument();
  });

  it('LoadingSpinner, EmptyState, and ErrorState support interactive callbacks', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    const onSecondary = vi.fn();

    render(
      <>
        <LoadingSpinner label="Loading clinical records..." />
        <EmptyState title="No visits" description="Adjust your date filter." />
        <ErrorState
          title="Load Failed"
          message="Could not reach the server."
          onRetry={onRetry}
          retryLabel="Retry Now"
          secondaryActionLabel="Sign Out"
          onSecondaryAction={onSecondary}
        />
      </>
    );

    expect(screen.getByRole('status')).toHaveTextContent('Loading clinical records...');
    expect(screen.getByText('No visits')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Load Failed');

    await user.click(screen.getByRole('button', { name: 'Retry Now' }));
    await user.click(screen.getByRole('button', { name: 'Sign Out' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onSecondary).toHaveBeenCalledTimes(1);
  });

  it('AdminSidebar filters links by permissions and triggers logout & mobile close', async () => {
    const user = userEvent.setup();
    const onLogout = vi.fn();
    const onCloseMobile = vi.fn();

    const doctorUser = {
      id: 10,
      role: 'doctor',
      permissions: ['consultations.view', 'consultations.create', 'patients.view'],
    };

    render(
      <MemoryRouter initialEntries={['/doctor-workstation']}>
        <AdminSidebar
          user={doctorUser}
          onLogout={onLogout}
          mobileOpen={true}
          onCloseMobile={onCloseMobile}
        />
      </MemoryRouter>
    );

    // Doctor sees Doctor Queue, should NOT see Billing / Roles / Pharmacy Stock Management
    expect(screen.getAllByText('Doctor Queue').length).toBeGreaterThan(0);
    expect(screen.queryByText('Roles & Templates')).not.toBeInTheDocument();
    expect(screen.queryByText('Facility Setup')).not.toBeInTheDocument();

    const signOutButtons = screen.getAllByRole('button', { name: /Sign out/i });
    await user.click(signOutButtons[0]);
    expect(onLogout).toHaveBeenCalledTimes(1);

    const closeBtns = screen.getAllByRole('button', { name: 'Close navigation menu' });
    fireEvent.click(closeBtns[0]);
    expect(onCloseMobile).toHaveBeenCalled();
  });

  it('ProtectedRoute handles hydrating, error, unauthenticated, forbidden, and authorized states', async () => {
    const user = userEvent.setup();
    const retry = vi.fn();
    const logout = vi.fn();

    mockUseAuth.mockReturnValue({
      user: null,
      isAuthenticated: false,
      hydrating: true,
      hydrationError: null,
      retryHydration: retry,
      logout,
    });
    const { rerender } = render(
      <MemoryRouter initialEntries={['/doctor-workstation']}>
        <ProtectedRoute requiredPermissions={['consultations.view']}>
          <div>Protected Content</div>
        </ProtectedRoute>
      </MemoryRouter>
    );
    expect(screen.getByText('Verifying your MEDLINK session...')).toBeInTheDocument();

    mockUseAuth.mockReturnValue({
      user: null,
      isAuthenticated: false,
      hydrating: false,
      hydrationError: 'Network unavailable',
      retryHydration: retry,
      logout,
    });
    rerender(
      <MemoryRouter initialEntries={['/doctor-workstation']}>
        <ProtectedRoute requiredPermissions={['consultations.view']}>
          <div>Protected Content</div>
        </ProtectedRoute>
      </MemoryRouter>
    );
    expect(screen.getByText('Connection Interrupted')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(retry).toHaveBeenCalledTimes(1);

    mockUseAuth.mockReturnValue({
      user: null,
      isAuthenticated: false,
      hydrating: false,
      hydrationError: null,
    });
    rerender(
      <MemoryRouter initialEntries={['/doctor-workstation']}>
        <Routes>
          <Route path="/login" element={<div>Login Screen</div>} />
          <Route
            path="/doctor-workstation"
            element={
              <ProtectedRoute requiredPermissions={['consultations.view']}>
                <div>Protected Content</div>
              </ProtectedRoute>
            }
          />
        </Routes>
      </MemoryRouter>
    );
    expect(screen.getByText('Login Screen')).toBeInTheDocument();

    mockUseAuth.mockReturnValue({
      user: { id: 2, role: 'receptionist', permissions: ['patients.view'] },
      isAuthenticated: true,
      hydrating: false,
      hydrationError: null,
    });
    render(
      <MemoryRouter initialEntries={['/doctor-workstation']}>
        <Routes>
          <Route path="/forbidden" element={<div>403 Forbidden Screen</div>} />
          <Route
            path="/doctor-workstation"
            element={
              <ProtectedRoute requiredPermissions={['consultations.view']}>
                <div>Protected Content</div>
              </ProtectedRoute>
            }
          />
        </Routes>
      </MemoryRouter>
    );
    expect(screen.getByText('403 Forbidden Screen')).toBeInTheDocument();

    mockUseAuth.mockReturnValue({
      user: { id: 3, role: 'doctor', permissions: ['consultations.view'] },
      isAuthenticated: true,
      hydrating: false,
      hydrationError: null,
    });
    render(
      <MemoryRouter initialEntries={['/doctor-workstation']}>
        <ProtectedRoute requiredPermissions={['consultations.view']}>
          <div>Protected Content</div>
        </ProtectedRoute>
      </MemoryRouter>
    );
    expect(screen.getByText('Protected Content')).toBeInTheDocument();
  });
});
