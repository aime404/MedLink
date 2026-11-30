import { Suspense, lazy } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { getDefaultLandingPath } from '../app/navigation';
import ProtectedRoute from './ProtectedRoute';
import AdminLayout from '../layouts/AdminLayout';
import LoadingSpinner from '../components/common/LoadingSpinner';

// Route-level code splitting (Phase 4H performance optimization)
const LoginPage = lazy(() => import('../pages/LoginPage'));
const ProfilePage = lazy(() => import('../pages/ProfilePage'));
const ForbiddenPage = lazy(() => import('../pages/ForbiddenPage'));
const OverviewPage = lazy(() => import('../pages/OverviewPage'));
const AppointmentsAnalyticsPage = lazy(() => import('../pages/AppointmentsAnalyticsPage'));
const FinancialOverviewPage = lazy(() => import('../pages/FinancialOverviewPage'));
const BedOccupancyPage = lazy(() => import('../pages/BedOccupancyPage'));
const DepartmentsPage = lazy(() => import('../pages/DepartmentsPage'));
const UsersPage = lazy(() => import('../pages/UsersPage'));
const RolesPage = lazy(() => import('../pages/RolesPage'));
const PermissionsPage = lazy(() => import('../pages/PermissionsPage'));
const AuditLogsPage = lazy(() => import('../pages/AuditLogsPage'));

function PageFallback({ fullScreen = false }) {
  return (
    <div
      className={
        fullScreen
          ? 'min-h-screen flex items-center justify-center bg-slate-50'
          : 'flex items-center justify-center py-20'
      }
    >
      <LoadingSpinner label="Loading module..." />
    </div>
  );
}

function RootRedirect() {
  const { user, isAuthenticated, hydrating } = useAuth();
  if (hydrating) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <LoadingSpinner label="Loading MEDLINK..." />
      </div>
    );
  }
  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }
  return <Navigate to={getDefaultLandingPath(user)} replace />;
}

export default function AppRoutes() {
  return (
    <Routes>
      <Route
        path="/login"
        element={
          <Suspense fallback={<PageFallback fullScreen />}>
            <LoginPage />
          </Suspense>
        }
      />
      <Route path="/" element={<RootRedirect />} />

      {/* Authenticated application shell */}
      <Route
        element={
          <ProtectedRoute>
            <AdminLayout />
          </ProtectedRoute>
        }
      >
        <Route
          path="/profile"
          element={
            <Suspense fallback={<PageFallback />}>
              <ProfilePage />
            </Suspense>
          }
        />
        <Route
          path="/forbidden"
          element={
            <Suspense fallback={<PageFallback />}>
              <ForbiddenPage />
            </Suspense>
          }
        />

        {/* Phase 4C Dashboard Analytics (live verified APIs) */}
        <Route
          path="/admin/overview"
          element={
            <ProtectedRoute requireAdmin>
              <Suspense fallback={<PageFallback />}>
                <OverviewPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/appointments"
          element={
            <ProtectedRoute anyPermissions={['reports.view', 'appointments.manage']}>
              <Suspense fallback={<PageFallback />}>
                <AppointmentsAnalyticsPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/finance"
          element={
            <ProtectedRoute requiredPermissions={['reports.view', 'billing.manage']}>
              <Suspense fallback={<PageFallback />}>
                <FinancialOverviewPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/bed-occupancy"
          element={
            <ProtectedRoute anyPermissions={['reports.view', 'admissions.manage']}>
              <Suspense fallback={<PageFallback />}>
                <BedOccupancyPage />
              </Suspense>
            </ProtectedRoute>
          }
        />

        {/* Phase 4D Department Management (live verified APIs) */}
        <Route
          path="/admin/departments"
          element={
            <ProtectedRoute requireAdminOrAnyPermission={['users.view']}>
              <Suspense fallback={<PageFallback />}>
                <DepartmentsPage />
              </Suspense>
            </ProtectedRoute>
          }
        />

        {/* Phase 4E User Management (live verified APIs) */}
        <Route
          path="/admin/users"
          element={
            <ProtectedRoute requiredPermissions={['users.view']}>
              <Suspense fallback={<PageFallback />}>
                <UsersPage />
              </Suspense>
            </ProtectedRoute>
          }
        />

        {/* Phase 4F Roles & Permissions (live verified APIs) */}
        <Route
          path="/admin/roles"
          element={
            <ProtectedRoute requiredPermissions={['roles.manage']}>
              <Suspense fallback={<PageFallback />}>
                <RolesPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin/permissions"
          element={
            <ProtectedRoute requiredPermissions={['permissions.manage']}>
              <Suspense fallback={<PageFallback />}>
                <PermissionsPage />
              </Suspense>
            </ProtectedRoute>
          }
        />

        {/* Phase 4G Audit Logs (strictly read-only live verified APIs) */}
        <Route
          path="/admin/audit-logs"
          element={
            <ProtectedRoute requiredPermissions={['audit.view']}>
              <Suspense fallback={<PageFallback />}>
                <AuditLogsPage />
              </Suspense>
            </ProtectedRoute>
          }
        />
      </Route>

      <Route path="*" element={<RootRedirect />} />
    </Routes>
  );
}
