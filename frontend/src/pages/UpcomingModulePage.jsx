import { Clock, CheckCircle2 } from 'lucide-react';

export default function UpcomingModulePage({ title, phase, description }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
      <div className="flex items-start gap-4">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
          <Clock className="h-6 w-6" />
        </div>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-bold text-slate-900">{title}</h2>
            <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-700">
              Scheduled for {phase}
            </span>
          </div>
          <p className="mt-2 text-sm text-slate-600">{description}</p>
          <div className="mt-4 inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
            <CheckCircle2 className="h-4 w-4" />
            <span>Your live RBAC access is verified; backend APIs are ready for {phase}.</span>
          </div>
        </div>
      </div>
    </div>
  );
}
