import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { canAccessGuard } from '../utils/permissions';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';

export default function ProtectedRoute({
  children,
  requireAdmin = false,
  requiredPermissions = [],
  anyPermissions = [],
  requireAdminOrAnyPermission = [],
}) {
  const { user, isAuthenticated, hydrating, hydrationError, retryHydration, logout } = useAuth();
  const location = useLocation();

  if (hydrating) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <LoadingSpinner label="Verifying your MEDLINK session..." />
      </div>
    );
  }

  if (hydrationError) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-4">
        <div className="max-w-md w-full">
          <ErrorState
            title="Connection Interrupted"
            message={hydrationError}
            onRetry={retryHydration}
            secondaryActionLabel="Sign Out"
            onSecondaryAction={logout}
          />
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }

  const allowed = canAccessGuard(user, {
    requireAdmin,
    requiredPermissions,
    anyPermissions,
    requireAdminOrAnyPermission,
  });

  if (!allowed) {
    return <Navigate to="/forbidden" replace state={{ attemptedPath: location.pathname }} />;
  }

  return children;
}
