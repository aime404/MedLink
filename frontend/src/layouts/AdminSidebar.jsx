import { NavLink } from 'react-router-dom';
import { LogOut, X } from 'lucide-react';
import { getPermittedNavigation } from '../app/navigation';
import MedlinkLogo from '../components/auth/MedlinkLogo';

export default function AdminSidebar({ user, onLogout, mobileOpen, onCloseMobile }) {
  const permittedItems = getPermittedNavigation(user);

  // Group permitted items cleanly by section preserving declarative order
  const sections = [];
  const sectionMap = new Map();
  for (const item of permittedItems) {
    if (!sectionMap.has(item.section)) {
      const group = { title: item.section, items: [] };
      sectionMap.set(item.section, group);
      sections.push(group);
    }
    sectionMap.get(item.section).items.push(item);
  }

  const sidebarContent = (
    <div className="flex h-full flex-col border-r border-[#193858] bg-[#0B1F3A] text-white">
      {/* Brand */}
      <div className="flex h-[76px] items-center justify-between border-b border-white/10 px-4">
        <MedlinkLogo size={38} variant="dark" subtitle="Hospital Management System" />
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          className="rounded-lg p-1.5 text-slate-300 transition-colors hover:bg-white/10 hover:text-white lg:hidden"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Permission-aware navigation */}
      <nav aria-label="Primary navigation" className="flex-1 space-y-5 overflow-y-auto px-3 py-5">
        {sections.map((group) => (
          <div key={group.title}>
            <p className="mb-2 px-3 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">
              {group.title}
            </p>
            <ul className="space-y-1">
              {group.items.map((item) => {
                const Icon = item.icon;
                return (
                  <li key={item.key}>
                    <NavLink
                      to={item.path}
                      onClick={onCloseMobile}
                      className={({ isActive }) =>
                        `flex min-h-10 items-center justify-between rounded-lg px-3 py-2 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#62B6FF] ${
                          isActive
                            ? 'bg-[#1677F2] text-white shadow-[0_6px_18px_-8px_rgba(13,139,255,0.9)]'
                            : 'text-slate-200 hover:bg-white/10 hover:text-white'
                        }`
                      }
                    >
                      <span className="flex items-center gap-2.5 truncate">
                        <Icon className="h-[17px] w-[17px] shrink-0" />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {!item.implemented && (
                        <span className="ml-2 shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-medium text-slate-300">
                          {item.scheduledPhase}
                        </span>
                      )}
                    </NavLink>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      {/* Footer Logout */}
      <div className="border-t border-white/10 p-3">
        <button
          type="button"
          onClick={onLogout}
          className="flex min-h-10 w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-[#FF817D] transition-colors hover:bg-red-500/10 hover:text-red-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#62B6FF]"
        >
          <LogOut className="h-4 w-4 shrink-0" />
          <span>Sign out</span>
        </button>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop fixed sidebar */}
      <aside className="hidden lg:fixed lg:inset-y-0 lg:left-0 lg:z-30 lg:block lg:w-64">
        {sidebarContent}
      </aside>

      {/* Tablet & Mobile slide-over drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true">
          <div
            className="fixed inset-0 bg-[#07172A]/65 backdrop-blur-[1px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="fixed inset-y-0 left-0 z-50 w-72 max-w-[85vw] shadow-2xl">
            {sidebarContent}
          </aside>
        </div>
      )}
    </>
  );
}
