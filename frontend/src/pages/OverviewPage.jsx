import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  BedDouble,
  Building2,
  CalendarClock,
  CheckCircle2,
  ClipboardList,
  FileText,
  RefreshCw,
  UserCheck,
  Users,
  Wallet,
} from 'lucide-react';
import { getDashboardOverview } from '../services/dashboardService';
import { normalizeApiError } from '../services/apiClient';
import { formatDateTime, formatNumber, formatPercent, formatRwf } from '../utils/formatters';
import StatCard from '../components/common/StatCard';
import DateRangeFilter from '../components/common/DateRangeFilter';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import EmptyState from '../components/common/EmptyState';
import UnsupportedIndicatorsNotice from '../components/common/UnsupportedIndicatorsNotice';

export default function OverviewPage() {
  const [filters, setFilters] = useState({ from: '', to: '' });
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const loadData = useCallback(async (activeFilters) => {
    setLoading(true);
    setError(null);
    try {
      const result = await getDashboardOverview(activeFilters);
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

  const handleApplyFilters = ({ from, to }) => {
    setFilters({ from, to });
  };

  if (loading && !data) {
    return <LoadingSpinner label="Loading executive hospital overview..." />;
  }

  if (error && !data) {
    return (
      <ErrorState
        title="Unable to Load Executive Overview"
        message={error.message}
        onRetry={() => loadData(filters)}
      />
    );
  }

  const stats = data?.stats || {};
  const financial = data?.financial_overview || {};
  const apptOverview = data?.appointments_overview || {};
  const departments = data?.department_overview || [];
  const activities = data?.recent_activities || [];
  const period = data?.reporting_period || {};

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#1677F2]">
            Executive dashboard
          </p>
          <h2 className="mt-1 text-2xl font-bold tracking-tight text-[#102A56]">
            Hospital overview
          </h2>
          <p className="mt-1 max-w-3xl text-sm leading-6 text-slate-600">
            Operational, clinical, bed, and financial summary from MEDLINK.
            {data?.generated_at && (
              <span className="mt-1 block text-xs text-slate-400 sm:inline sm:pl-2">
                Updated {formatDateTime(data.generated_at)}
              </span>
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={() => loadData(filters)}
          disabled={loading}
          className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 shadow-sm transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Filters */}
      <DateRangeFilter
        from={filters.from}
        to={filters.to}
        onApply={handleApplyFilters}
        onReset={() => setFilters({ from: '', to: '' })}
      />

      {error && (
        <ErrorState
          title="Refresh Failed"
          message={error.message}
          onRetry={() => loadData(filters)}
        />
      )}

      {/* Primary KPI Grid */}
      <section aria-label="Key hospital indicators">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5">
          <StatCard
            label="Total Patients"
            value={formatNumber(stats.total_patients)}
            sublabel={`${formatNumber(stats.total_visits)} recorded visits`}
            icon={Users}
            tone="blue"
          />
          <StatCard
            label="Active Staff"
            value={`${formatNumber(stats.active_staff)} / ${formatNumber(stats.total_staff)}`}
            sublabel="Active of total staff"
            icon={UserCheck}
            tone="emerald"
          />
          <StatCard
            label="Today's Appointments"
            value={formatNumber(stats.todays_appointments)}
            sublabel={`${formatNumber(stats.pending_appointments)} pending in period`}
            icon={CalendarClock}
            tone="indigo"
          />
          <StatCard
            label="Active Departments"
            value={`${formatNumber(stats.active_departments)} / ${formatNumber(stats.total_departments)}`}
            sublabel="Configured departments"
            icon={Building2}
            tone="slate"
          />
          <StatCard
            label="Available Beds"
            value={`${formatNumber(stats.available_beds)} / ${formatNumber(stats.total_beds)}`}
            sublabel={`Occupancy: ${formatPercent(stats.bed_occupancy_rate_percent)}`}
            icon={BedDouble}
            tone="amber"
          />
        </div>
      </section>

      {/* Secondary KPI Grid: Admissions & Reconciled Financial Totals */}
      <section aria-label="Admissions and financial summary">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard
            label="Admissions"
            value={formatNumber(stats.active_admissions)}
            sublabel={`${formatNumber(stats.total_admissions)} total admissions`}
            icon={ClipboardList}
            tone="blue"
          />
          <StatCard
            label="Period Invoiced"
            value={formatRwf(stats.total_invoiced_amount)}
            sublabel={`${formatNumber(stats.total_invoices)} invoice(s) in period`}
            icon={FileText}
            tone="indigo"
          />
          <StatCard
            label="Period Collected"
            value={formatRwf(stats.total_collected_amount)}
            sublabel="Actual payments received in period"
            icon={Wallet}
            tone="emerald"
          />
          <StatCard
            label={`Outstanding (As of ${period.as_of_date || 'Today'})`}
            value={formatRwf(stats.outstanding_payments)}
            sublabel={`Patient: ${formatRwf(stats.patient_outstanding)} · Insurer: ${formatRwf(stats.insurance_outstanding)}`}
            icon={Activity}
            tone="amber"
          />
        </div>
      </section>

      {/* Financial & Appointment Breakdown Row */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Financial Summary Card */}
        <section className="rounded-2xl border border-[#E5EAF2] bg-white p-5 shadow-[0_2px_12px_-8px_rgba(16,42,86,0.2)] sm:p-6">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900">Financial Reconciliation Summary</h3>
            {financial?.as_of_outstanding_receivables?.reconciles && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Balances Reconciled
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {financial.payment_classification_rule}
          </p>

          <dl className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-slate-100 bg-slate-50/80 p-3.5">
              <dt className="text-xs font-medium text-slate-500">Patient Collections (Period)</dt>
              <dd className="mt-1 text-base font-bold text-slate-900">
                {formatRwf(financial?.period_collections?.patient_collected)}
              </dd>
            </div>
            <div className="rounded-xl border border-slate-100 bg-slate-50/80 p-3.5">
              <dt className="text-xs font-medium text-slate-500">Insurance Settlements (Period)</dt>
              <dd className="mt-1 text-base font-bold text-slate-900">
                {formatRwf(financial?.period_collections?.insurance_collected)}
              </dd>
            </div>
            <div className="rounded-xl border border-slate-100 bg-slate-50/80 p-3.5">
              <dt className="text-xs font-medium text-slate-500">Patient Receivables (As Of)</dt>
              <dd className="mt-1 text-base font-bold text-amber-700">
                {formatRwf(financial?.as_of_outstanding_receivables?.patient_outstanding)}
              </dd>
            </div>
            <div className="rounded-xl border border-slate-100 bg-slate-50/80 p-3.5">
              <dt className="text-xs font-medium text-slate-500">Insurer Receivables (As Of)</dt>
              <dd className="mt-1 text-base font-bold text-blue-700">
                {formatRwf(financial?.as_of_outstanding_receivables?.insurance_outstanding)}
              </dd>
            </div>
          </dl>
        </section>

        {/* Appointment Status Summary Card */}
        <section className="rounded-2xl border border-[#E5EAF2] bg-white p-5 shadow-[0_2px_12px_-8px_rgba(16,42,86,0.2)] sm:p-6">
          <h3 className="text-sm font-semibold text-slate-900">Appointments Status Breakdown</h3>
          <p className="mt-1 text-xs text-slate-500">
            Using verified database statuses (total in period: {formatNumber(apptOverview.total)}).
          </p>

          <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
            {[
              { label: 'Scheduled', val: apptOverview?.by_status?.scheduled, color: 'text-blue-700 bg-blue-50' },
              { label: 'Confirmed', val: apptOverview?.by_status?.confirmed, color: 'text-indigo-700 bg-indigo-50' },
              { label: 'Checked In', val: apptOverview?.by_status?.checked_in, color: 'text-cyan-700 bg-cyan-50' },
              { label: 'Completed', val: apptOverview?.by_status?.completed, color: 'text-emerald-700 bg-emerald-50' },
              { label: 'Cancelled', val: apptOverview?.by_status?.cancelled, color: 'text-red-700 bg-red-50' },
              { label: 'No Show', val: apptOverview?.by_status?.no_show, color: 'text-amber-700 bg-amber-50' },
            ].map((item) => (
              <div key={item.label} className={`rounded-xl p-3 ${item.color}`}>
                <p className="text-xs font-medium opacity-80">{item.label}</p>
                <p className="mt-1 text-xl font-bold">{formatNumber(item.val)}</p>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* Department Overview & Recent Administrative Activity */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <section className="rounded-2xl border border-[#E5EAF2] bg-white p-5 shadow-[0_2px_12px_-8px_rgba(16,42,86,0.2)] sm:p-6 lg:col-span-2">
          <h3 className="text-sm font-semibold text-slate-900">Department Overview</h3>
          <p className="mt-1 text-xs text-slate-500">
            Staffing, active wards, and period appointment counts per department.
          </p>

          {departments.length === 0 ? (
            <div className="mt-4">
              <EmptyState title="No departments found" description="No departments match the current filter." />
            </div>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <thead>
                  <tr className="text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                    <th className="pb-2.5 pr-4">Department</th>
                    <th className="pb-2.5 pr-4">Type</th>
                    <th className="pb-2.5 pr-4">Status</th>
                    <th className="pb-2.5 pr-4 text-right">Active Staff</th>
                    <th className="pb-2.5 pr-4 text-right">Wards</th>
                    <th className="pb-2.5 text-right">Appointments</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {departments.map((dept) => (
                    <tr key={dept.id} className="hover:bg-slate-50">
                      <td className="py-2.5 pr-4 font-medium text-slate-900">{dept.name}</td>
                      <td className="py-2.5 pr-4 capitalize text-slate-600">{dept.type}</td>
                      <td className="py-2.5 pr-4">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                            dept.is_active
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {dept.is_active ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      <td className="py-2.5 pr-4 text-right text-slate-700">
                        {dept.active_staff_count} / {dept.staff_count}
                      </td>
                      <td className="py-2.5 pr-4 text-right text-slate-700">{dept.ward_count}</td>
                      <td className="py-2.5 text-right font-medium text-slate-900">
                        {formatNumber(dept.appointment_count)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-[#E5EAF2] bg-white p-5 shadow-[0_2px_12px_-8px_rgba(16,42,86,0.2)] sm:p-6">
          <h3 className="text-sm font-semibold text-slate-900">Recent Administrative Activity</h3>
          <p className="mt-1 text-xs text-slate-500">Latest 10 entries from audit_logs.</p>

          {activities.length === 0 ? (
            <div className="mt-4">
              <EmptyState title="No recent activity" description="Administrative audit logs will appear here." />
            </div>
          ) : (
            <ul className="mt-4 divide-y divide-slate-100">
              {activities.map((item) => (
                <li key={item.id} className="py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="rounded bg-blue-50 px-2 py-0.5 font-mono text-[11px] font-semibold uppercase text-blue-700">
                      {item.action}
                    </span>
                    <span className="text-[11px] text-slate-400">
                      {formatDateTime(item.created_at)}
                    </span>
                  </div>
                  <p className="mt-1 text-xs font-medium text-slate-800">
                    {item.reason || `${item.table_name || 'system'} #${item.record_id || '—'}`}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    {item.actor ? `${item.actor.full_name} (${item.actor.email})` : 'Unauthenticated / System'}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Explicit Unsupported Indicators */}
      <UnsupportedIndicatorsNotice indicators={data?.unsupported_indicators} />
    </div>
  );
}
