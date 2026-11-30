import { useLocation, useNavigate } from 'react-router-dom';
import { ShieldAlert, ArrowLeft } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { getDefaultLandingPath } from '../app/navigation';

export default function ForbiddenPage() {
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  const attemptedPath = location.state?.attemptedPath;
  const fallbackPath = getDefaultLandingPath(user);

  return (
    <div className="flex min-h-[60vh] items-center justify-center px-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-amber-50 text-amber-600">
          <ShieldAlert className="h-7 w-7" />
        </div>
        <h2 className="text-xl font-bold text-slate-900">Access Restricted (403)</h2>
        <p className="mt-2 text-sm text-slate-600">
          Your current MEDLINK role does not have permission to view this page.
        </p>
        {attemptedPath && (
          <p className="mt-2 rounded-lg bg-slate-50 px-3 py-1.5 font-mono text-xs text-slate-500">
            {attemptedPath}
          </p>
        )}
        <div className="mt-6 flex justify-center">
          <button
            type="button"
            onClick={() => navigate(fallbackPath, { replace: true })}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 transition-colors"
          >
            <ArrowLeft className="h-4 w-4" />
            Return to Permitted Page
          </button>
        </div>
      </div>
    </div>
  );
}
