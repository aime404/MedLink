import { AlertTriangle } from 'lucide-react';

const SEVERITY_STYLE = {
  critical: 'border-rose-200 bg-rose-50/70 text-rose-900',
  high: 'border-amber-200 bg-amber-50/70 text-amber-900',
  medium: 'border-blue-200 bg-blue-50/60 text-blue-900',
  low: 'border-slate-200 bg-slate-50 text-slate-800',
};

export default function ClinicalAlertPanel({
  title = 'Clinical & Deterioration Alerts',
  alerts = [],
  emptyText = 'No active clinical alerts in your facility.',
  rightAction = null,
}) {
  return (
    <section className="rounded-xl border border-slate-200/90 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.04)] overflow-hidden">
      <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-5 py-3.5">
        <div className="flex items-center gap-2">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-rose-50 text-rose-600">
            <AlertTriangle className="h-4 w-4" />
          </span>
          <div>
            <h2 className="text-sm font-semibold text-[#0B1F3A]">
              {title} ({alerts.length})
            </h2>
          </div>
        </div>
        {rightAction}
      </div>
      <div className="p-4">
        {alerts.length === 0 ? (
          <p className="py-3 text-center text-xs text-slate-500">{emptyText}</p>
        ) : (
          <div className="space-y-2 max-h-60 overflow-y-auto">
            {alerts.map((al) => {
              const sev = String(al.severity || 'medium').toLowerCase();
              const cls = SEVERITY_STYLE[sev] || SEVERITY_STYLE.medium;
              return (
                <div key={al.id} className={`rounded-lg border px-3.5 py-2.5 text-xs ${cls}`}>
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-semibold">
                      [{sev.toUpperCase()}] {al.title}
                    </p>
                    {al.status && (
                      <span className="rounded bg-white/80 px-1.5 py-0.5 text-[10px] font-semibold uppercase">
                        {al.status}
                      </span>
                    )}
                  </div>
                  {al.description && <p className="mt-1 opacity-90">{al.description}</p>}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
