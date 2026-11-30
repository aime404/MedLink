import { useState } from 'react';
import { Calendar, Filter, RotateCcw } from 'lucide-react';
import { toIsoDate } from '../../utils/formatters';

export default function DateRangeFilter({
  from,
  to,
  onApply,
  onReset,
  extraFilters = null,
}) {
  const [draftFrom, setDraftFrom] = useState(from || '');
  const [draftTo, setDraftTo] = useState(to || '');
  const [validationError, setValidationError] = useState(null);

  const applyPreset = (preset) => {
    setValidationError(null);
    const today = new Date();
    let nextFrom = '';
    let nextTo = toIsoDate(today);

    if (preset === 'today') {
      nextFrom = nextTo;
    } else if (preset === 'this_month') {
      const start = new Date(today.getFullYear(), today.getMonth(), 1);
      nextFrom = toIsoDate(start);
    } else if (preset === 'last_30_days') {
      const start = new Date(today);
      start.setDate(today.getDate() - 29);
      nextFrom = toIsoDate(start);
    } else if (preset === 'all') {
      nextFrom = '';
      nextTo = '';
    }

    setDraftFrom(nextFrom);
    setDraftTo(nextTo);
    onApply({ from: nextFrom, to: nextTo });
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (draftFrom && draftTo && draftFrom > draftTo) {
      setValidationError('"From" date cannot be after "To" date.');
      return;
    }
    setValidationError(null);
    onApply({ from: draftFrom, to: draftTo });
  };

  const handleReset = () => {
    setDraftFrom('');
    setDraftTo('');
    setValidationError(null);
    if (onReset) {
      onReset();
    } else {
      onApply({ from: '', to: '' });
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
          <Calendar className="h-4 w-4 text-blue-600" />
          <span>Reporting Period & Filters</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {[
            { id: 'today', label: 'Today' },
            { id: 'this_month', label: 'This Month' },
            { id: 'last_30_days', label: 'Last 30 Days' },
            { id: 'all', label: 'All Time' },
          ].map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => applyPreset(preset.id)}
              className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-blue-50 hover:border-blue-200 hover:text-blue-700 transition-colors"
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor="filter-from" className="block text-xs font-medium text-slate-600">
            From
          </label>
          <input
            id="filter-from"
            type="date"
            value={draftFrom}
            onChange={(e) => setDraftFrom(e.target.value)}
            className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div>
          <label htmlFor="filter-to" className="block text-xs font-medium text-slate-600">
            To
          </label>
          <input
            id="filter-to"
            type="date"
            value={draftTo}
            onChange={(e) => setDraftTo(e.target.value)}
            className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        {extraFilters}

        <div className="flex items-center gap-2">
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-blue-700 transition-colors"
          >
            <Filter className="h-3.5 w-3.5" />
            Apply
          </button>
          <button
            type="button"
            onClick={handleReset}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset
          </button>
        </div>
      </div>

      {validationError && (
        <p role="alert" className="text-xs font-medium text-red-600">
          {validationError}
        </p>
      )}
    </form>
  );
}
