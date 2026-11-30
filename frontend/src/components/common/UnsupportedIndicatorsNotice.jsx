import { Info } from 'lucide-react';

export default function UnsupportedIndicatorsNotice({ indicators = [], title = 'Indicators Not Yet Supported by Current Database Schema' }) {
  if (!Array.isArray(indicators) || indicators.length === 0) {
    return null;
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-slate-50 p-4">
      <div className="flex items-start gap-2.5">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
        <div className="min-w-0 flex-1">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
            {title}
          </h3>
          <p className="mt-1 text-xs text-slate-600">
            MEDLINK does not fabricate zeros for guidebook indicators whose source modules or database columns have not yet been implemented:
          </p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {indicators.map((item) => {
              const key = typeof item === 'string' ? item : item.key;
              const reason = typeof item === 'string' ? null : item.reason;
              return (
                <span
                  key={key}
                  title={reason || 'Unavailable in current schema'}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-600"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-slate-400" />
                  <span className="font-mono text-[11px]">{key}</span>
                  <span className="text-[10px] text-slate-400">unavailable</span>
                </span>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
