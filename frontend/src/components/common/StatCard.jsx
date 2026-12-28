const TONE_STYLES = {
  blue: 'bg-blue-50 text-[#1677F2]',
  emerald: 'bg-emerald-50 text-emerald-600',
  amber: 'bg-amber-50 text-amber-600',
  red: 'bg-red-50 text-red-600',
  rose: 'bg-rose-50 text-rose-600',
  slate: 'bg-slate-100 text-slate-600',
  indigo: 'bg-indigo-50 text-indigo-600',
};

export default function StatCard({
  label,
  value,
  sublabel = null,
  subtitle = null,
  icon: Icon = null,
  tone = 'blue',
}) {
  const toneClass = TONE_STYLES[tone] || TONE_STYLES.blue;
  const caption = sublabel || subtitle;

  return (
    <div className="rounded-xl border border-slate-200/90 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition-shadow hover:shadow-md">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 truncate">
            {label}
          </p>
          <p className="mt-2 text-2xl font-bold tracking-tight text-[#0B1F3A] break-words">
            {value}
          </p>
          {caption && (
            <p className="mt-1 text-xs text-slate-500">{caption}</p>
          )}
        </div>
        {Icon && (
          <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${toneClass}`}>
            <Icon className="h-5 w-5" />
          </div>
        )}
      </div>
    </div>
  );
}
