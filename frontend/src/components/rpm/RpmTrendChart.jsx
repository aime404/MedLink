import { useCallback, useEffect, useState } from 'react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
} from 'recharts';

const PARAMS = [
  'heart_rate',
  'blood_pressure',
  'spo2',
  'temperature',
  'blood_glucose',
  'respiratory_rate',
  'physical_activity',
  'sleep',
  'stress_estimate',
];

export default function RpmTrendChart({ enrollmentId, fetchTrends }) {
  const [parameterType, setParameterType] = useState('heart_rate');
  const [granularity, setGranularity] = useState('raw');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [trend, setTrend] = useState(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!enrollmentId || !fetchTrends) return;
    setLoading(true);
    try {
      const res = await fetchTrends(enrollmentId, {
        parameter_type: parameterType,
        granularity,
        from: from || undefined,
        to: to || undefined,
      });
      setTrend(res);
    } catch {
      setTrend(null);
    } finally {
      setLoading(false);
    }
  }, [enrollmentId, fetchTrends, parameterType, granularity, from, to]);

  useEffect(() => {
    load();
  }, [load]);

  const chartData =
    granularity === 'raw'
      ? (trend?.points || []).map((p) => ({
          label: String(p.measured_at || '').slice(5, 16).replace('T', ' '),
          value: p.value,
          secondary: p.secondary_value,
          unit: p.unit,
        }))
      : (trend?.series || []).map((s) => ({
          label: s.period,
          value: s.avg,
          min: s.min,
          max: s.max,
          unit: s.unit,
        }));

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-semibold text-slate-800">Historical Reading Trends</div>
        <div className="flex flex-wrap gap-1.5">
          <select value={parameterType} onChange={(e) => setParameterType(e.target.value)} className="rounded border px-2 py-1 bg-white">
            {PARAMS.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
          <select value={granularity} onChange={(e) => setGranularity(e.target.value)} className="rounded border px-2 py-1 bg-white">
            <option value="raw">Raw Readings</option>
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
          </select>
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="rounded border px-2 py-1" />
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="rounded border px-2 py-1" />
        </div>
      </div>

      {parameterType === 'stress_estimate' && (
        <div className="rounded border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-900">
          Stress indicators are physiological estimates only and must not be interpreted as medical diagnoses.
        </div>
      )}

      {trend?.aggregates && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-center">
          <div className="rounded bg-slate-50 p-2"><div className="text-[10px] text-slate-500">Min</div><div className="font-bold">{trend.aggregates.min ?? '—'}</div></div>
          <div className="rounded bg-slate-50 p-2"><div className="text-[10px] text-slate-500">Max</div><div className="font-bold">{trend.aggregates.max ?? '—'}</div></div>
          <div className="rounded bg-slate-50 p-2"><div className="text-[10px] text-slate-500">Average</div><div className="font-bold">{trend.aggregates.avg ?? '—'}</div></div>
          <div className="rounded bg-slate-50 p-2"><div className="text-[10px] text-slate-500">Delayed</div><div className="font-bold text-amber-700">{trend.aggregates.delayed_count}</div></div>
          <div className="rounded bg-slate-50 p-2"><div className="text-[10px] text-slate-500">Unreliable</div><div className="font-bold text-rose-700">{trend.aggregates.unreliable_count}</div></div>
        </div>
      )}

      {loading ? (
        <div className="py-8 text-center text-slate-400">Loading trend data...</div>
      ) : chartData.length === 0 ? (
        <div className="py-8 text-center text-slate-400">No readings recorded for {parameterType} in this period.</div>
      ) : (
        <div className="h-56 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chartData}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis dataKey="label" tick={{ fontSize: 10 }} />
              <YAxis tick={{ fontSize: 10 }} />
              <Tooltip />
              {(trend?.thresholds || []).map((t) => (
                t.high_warning != null ? (
                  <ReferenceLine key={`hw-${t.id}`} y={Number(t.high_warning)} stroke="#f59e0b" strokeDasharray="4 4" label="High Warn" />
                ) : null
              ))}
              {(trend?.thresholds || []).map((t) => (
                t.low_warning != null ? (
                  <ReferenceLine key={`lw-${t.id}`} y={Number(t.low_warning)} stroke="#3b82f6" strokeDasharray="4 4" label="Low Warn" />
                ) : null
              ))}
              <Line type="monotone" dataKey="value" stroke="#2563eb" strokeWidth={2} dot={{ r: 3 }} connectNulls={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}

      {trend?.missing_gaps?.length > 0 && (
        <div className="rounded border border-amber-200 bg-amber-50/70 p-2 text-[11px] text-amber-900">
          <strong>Missing Measurement Intervals ({trend.missing_gaps.length}):</strong> Gaps are shown without interpolation.
        </div>
      )}
    </div>
  );
}
