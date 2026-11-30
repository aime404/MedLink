import { Menu, LogOut, Shield } from 'lucide-react';

export default function AdminHeader({ user, pageTitle, onOpenMobileMenu, onLogout }) {
  const roles = Array.isArray(user?.roles) ? user.roles : [];

  return (
    <header className="sticky top-0 z-20 flex h-16 items-center justify-between border-b border-slate-200 bg-white/95 px-4 backdrop-blur sm:px-6">
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Open navigation menu"
          className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 hover:text-slate-900 lg:hidden"
        >
          <Menu className="h-5 w-5" />
        </button>
        <div className="min-w-0">
          <h1 className="truncate text-base font-semibold text-slate-900 sm:text-lg">
            {pageTitle}
          </h1>
        </div>
      </div>

      <div className="flex items-center gap-3">
        {/* Verified user identity & roles */}
        <div className="hidden sm:flex flex-col items-end">
          <span className="text-sm font-medium text-slate-900 leading-tight">
            {user?.full_name || 'Authenticated User'}
          </span>
          <div className="mt-0.5 flex flex-wrap justify-end gap-1">
            {roles.map((role) => (
              <span
                key={role}
                className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-medium capitalize text-blue-700"
              >
                <Shield className="h-3 w-3" />
                {role}
              </span>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={onLogout}
          title="Sign out"
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-red-600 transition-colors"
        >
          <LogOut className="h-3.5 w-3.5" />
          <span className="hidden md:inline">Logout</span>
        </button>
      </div>
    </header>
  );
}
