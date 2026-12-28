export default function PortalWelcomeHeader({
  eyebrow,
  title,
  subtitle,
  user = null,
  actions = null,
}) {
  const firstName = user?.full_name ? String(user.full_name).trim() : null;

  return (
    <div className="rounded-xl border border-slate-200/90 bg-white px-5 py-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)] sm:px-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {eyebrow && (
              <span className="inline-flex items-center rounded-full bg-[#EEF5FF] px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-[#1677F2]">
                {eyebrow}
              </span>
            )}
            {firstName && (
              <span className="text-xs font-medium text-slate-500">
                Welcome back, <strong className="font-semibold text-slate-700">{firstName}</strong>
              </span>
            )}
          </div>
          <h1 className="mt-1.5 text-xl font-bold tracking-tight text-[#0B1F3A] sm:text-2xl">
            {title}
          </h1>
          {subtitle && (
            <p className="mt-1 text-sm text-slate-600">{subtitle}</p>
          )}
        </div>
        {actions && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {actions}
          </div>
        )}
      </div>
    </div>
  );
}
