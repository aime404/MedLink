import { useCallback, useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { CalendarClock, CheckCircle2, Clock, RefreshCw, UserX, XCircle } from 'lucide-react';
import { getAppointmentsAnalytics } from '../services/dashboardService';
import { normalizeApiError } from '../services/apiClient';
import { formatNumber } from '../utils/formatters';
import StatCard from '../components/common/StatCard';
import DateRangeFilter from '../components/common/DateRangeFilter';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import EmptyState from '../components/common/EmptyState';
import UnsupportedIndicatorsNotice from '../components/common/UnsupportedIndicatorsNotice';

const VERIFIED_APPOINTMENT_STATUSES = [
  'scheduled',
  'confirmed',
  'checked_in',
  'completed',
  'cancelled',
  'no_show',
];

export default function AppointmentsAnalyticsPage() {
  const [filters, setFilters] = useState({ from: '', to: '', status: '' });
  const [draftStatus, setDraftStatus] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const loadData = useCallback(async (activeFilters) => {
    setLoading(true);
    setError(null);
    try {
      const result = await getAppointmentsAnalytics(activeFilters);
      setData(result);
    } catch (err) {
      setError(normalizeApiError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData(filters);
  }, [filters, loadData]);

  if (loading && !data) {
    return <LoadingSpinner label="Loading appointments analytics..." />;
  }

  if (error && !data) {
    return (
      <ErrorState
        title="Unable to Load Appointments Analytics"
        message={error.message}
        onRetry={() => loadData(filters)}
      />
    );
  }

  const summary = data?.summary || {};
  const byStatus = summary.by_status || {};
  const byDepartment = data?.by_department || [];
  const byDoctor = data?.by_doctor || [];
  const dailyTrend = data?.daily_trend || [];

  const statusChartData = [
    { name: 'Scheduled', count: byStatus.scheduled || 0 },
    { name: 'Confirmed', count: byStatus.confirmed || 0 },
    { name: 'Checked In', count: byStatus.checked_in || 0 },
    { name: 'Completed', count: byStatus.completed || 0 },
    { name: 'Cancelled', count: byStatus.cancelled || 0 },
    { name: 'No Show', count: byStatus.no_show || 0 },
  ];

  const unsupportedItems = (data?.unsupported_statuses || []).map((s) => ({
    key: `appointments.status.${s}`,
    reason: `Status '${s}' does not exist in the current appointments.status ENUM.`,
  }));

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Appointments Analytics</h2>
          <p className="mt-1 text-sm text-slate-600">
            Appointment volumes, verified status breakdowns, departmental load, and daily trends.
          </p>
        </div>
        <button
          type="button"
          onClick={() => loadData(filters)}
          disabled={loading}
          className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 transition-colors"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      <DateRangeFilter
        from={filters.from}
        to={filters.to}
        onApply={({ from, to }) => setFilters({ from, to, status: draftStatus })}
        onReset={() => {
          setDraftStatus('');
          setFilters({ from: '', to: '', status: '' });
        }}
        extraFilters={
          <div>
            <label htmlFor="filter-appt-status" className="block text-xs font-medium text-slate-600">
              Status
            </label>
            <select
              id="filter-appt-status"
              value={draftStatus}
              onChange={(e) => setDraftStatus(e.target.value)}
              className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">All verified statuses</option>
              {VERIFIED_APPOINTMENT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s.replace('_', ' ')}
                </option>
              ))}
            </select>
          </div>
        }
      />

      {error && (
        <ErrorState
          title="Refresh Failed"
          message={error.message}
          onRetry={() => loadData(filters)}
        />
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <StatCard label="Total Appointments" value={formatNumber(summary.total)} icon={CalendarClock} tone="blue" />
        <StatCard label="Today" value={formatNumber(summary.today)} icon={Clock} tone="indigo" />
        <StatCard
          label="Pending"
          value={formatNumber(summary.pending)}
          sublabel="Scheduled + Confirmed + Checked In"
          icon={Clock}
          tone="amber"
        />
        <StatCard label="Completed" value={formatNumber(byStatus.completed)} icon={CheckCircle2} tone="emerald" />
        <StatCard
          label="Cancelled / No-Show"
          value={`${formatNumber(byStatus.cancelled)} / ${formatNumber(byStatus.no_show)}`}
          icon={summary.total > 0 && (byStatus.cancelled || 0) > 0 ? XCircle : UserX}
          tone="red"
        />
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <h3 className="text-sm font-semibold text-slate-900">Appointments by Verified Status</h3>
          {summary.total === 0 ? (
            <div className="mt-4">
              <EmptyState
                title="No appointments recorded"
                description="Once appointments are scheduled in MEDLINK, status distribution will appear here."
              />
            </div>
          ) : (
            <div className="mt-4 h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={statusChartData} margin={{ top: 8, right: 12, left: 0, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="name" tick={{ fontSize: 11, fill: '#475569' }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} />
                  <Tooltip />
                  <Bar dataKey="count" name="Appointments" fill="#2563eb" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <h3 className="text-sm font-semibold text-slate-900">Daily Appointment Trend</h3>
          {dailyTrend.length === 0 ? (
            <div className="mt-4">
              <EmptyState
                title="No daily trend data"
                description="Select a broader period or record appointments to view daily volume trends."
              />
            </div>
          ) : (
            <div className="mt-4 h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={dailyTrend} margin={{ top: 8, right: 12, left: 0, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#475569' }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#475569' }} />
                  <Tooltip />
                  <Line type="monotone" dataKey="total" name="Total" stroke="#2563eb" strokeWidth={2} />
                  <Line type="monotone" dataKey="completed" name="Completed" stroke="#10b981" strokeWidth={2} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>
      </div>

      {/* Department & Doctor Breakdown Tables */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <h3 className="text-sm font-semibold text-slate-900">By Department</h3>
          {byDepartment.length === 0 ? (
            <div className="mt-4">
              <EmptyState title="No department breakdown" description="No appointments recorded for any department in this period." />
            </div>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <thead>
                  <tr className="text-left text-xs font-semibold uppercase text-slate-500">
                    <th className="pb-2 pr-3">Department</th>
                    <th className="pb-2 pr-3 text-right">Total</th>
                    <th className="pb-2 pr-3 text-right">Pending</th>
                    <th className="pb-2 pr-3 text-right">Completed</th>
                    <th className="pb-2 text-right">Cancelled</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {byDepartment.map((row) => (
                    <tr key={row.department_id ?? row.department_name}>
                      <td className="py-2 pr-3 font-medium text-slate-900">{row.department_name}</td>
                      <td className="py-2 pr-3 text-right">{formatNumber(row.total)}</td>
                      <td className="py-2 pr-3 text-right">{formatNumber(row.pending)}</td>
                      <td className="py-2 pr-3 text-right text-emerald-700">{formatNumber(row.completed)}</td>
                      <td className="py-2 text-right text-red-600">{formatNumber(row.cancelled)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <h3 className="text-sm font-semibold text-slate-900">By Doctor</h3>
          {byDoctor.length === 0 ? (
            <div className="mt-4">
              <EmptyState title="No doctor breakdown" description="No doctor-assigned appointments recorded in this period." />
            </div>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <thead>
                  <tr className="text-left text-xs font-semibold uppercase text-slate-500">
                    <th className="pb-2 pr-3">Doctor</th>
                    <th className="pb-2 pr-3 text-right">Total</th>
                    <th className="pb-2 pr-3 text-right">Pending</th>
                    <th className="pb-2 pr-3 text-right">Completed</th>
                    <th className="pb-2 text-right">No-Show</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {byDoctor.map((row) => (
                    <tr key={row.doctor_id ?? row.doctor_name}>
                      <td className="py-2 pr-3 font-medium text-slate-900">{row.doctor_name}</td>
                      <td className="py-2 pr-3 text-right">{formatNumber(row.total)}</td>
                      <td className="py-2 pr-3 text-right">{formatNumber(row.pending)}</td>
                      <td className="py-2 pr-3 text-right text-emerald-700">{formatNumber(row.completed)}</td>
                      <td className="py-2 text-right text-amber-700">{formatNumber(row.no_show)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      <UnsupportedIndicatorsNotice
        title="Appointment Statuses Not Yet in Current Schema"
        indicators={unsupportedItems}
      />
    </div>
  );
}
