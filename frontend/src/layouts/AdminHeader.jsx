import { Menu, LogOut, Shield } from 'lucide-react';

export default function AdminHeader({ user, pageTitle, onOpenMobileMenu, onLogout }) {
  const roles = Array.isArray(user?.roles) ? user.roles : [];

  return (
    <header className="sticky top-0 z-20 flex min-h-[68px] items-center justify-between gap-3 border-b border-[#E5EAF2] bg-white/95 px-4 backdrop-blur sm:px-6">
      <div className="flex min-w-0 items-center gap-3">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          aria-label="Open navigation menu"
          className="rounded-lg p-2 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 lg:hidden"
        >
          <Menu className="h-5 w-5" />
        </button>
        <div className="min-w-0">
          <p className="hidden text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400 sm:block">
            MEDLINK
          </p>
          <h1 className="truncate text-base font-semibold leading-tight text-[#102A56] sm:text-lg">
            {pageTitle}
          </h1>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2 sm:gap-3">
        {/* Verified user identity & roles */}
        <div className="hidden min-w-0 flex-col items-end sm:flex">
          <span className="max-w-[200px] truncate text-sm font-medium leading-tight text-slate-900">
            {user?.full_name || 'Authenticated User'}
          </span>
          <div className="mt-1 flex max-w-[240px] flex-wrap justify-end gap-1">
            {roles.map((role) => (
              <span
                key={role}
                className="inline-flex items-center gap-1 rounded-full bg-[#EEF5FF] px-2 py-0.5 text-[10px] font-medium capitalize text-[#1559A8]"
              >
                <Shield className="h-3 w-3 shrink-0" />
                {role}
              </span>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={onLogout}
          title="Sign out"
          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-red-200 hover:bg-red-50 hover:text-red-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 sm:px-3"
        >
          <LogOut className="h-3.5 w-3.5" />
          <span className="hidden md:inline">Logout</span>
        </button>
      </div>
    </header>
  );
}
