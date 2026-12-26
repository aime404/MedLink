import { useCallback, useEffect, useState } from 'react';
import {
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
} from 'recharts';
import { BedDouble, CheckCircle2, ClipboardList, Clock, RefreshCw, Wrench } from 'lucide-react';
import { getBedOccupancyAnalytics } from '../services/dashboardService';
import { normalizeApiError } from '../services/apiClient';
import { formatNumber, formatPercent } from '../utils/formatters';
import StatCard from '../components/common/StatCard';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import EmptyState from '../components/common/EmptyState';
import UnsupportedIndicatorsNotice from '../components/common/UnsupportedIndicatorsNotice';

const BED_COLORS = {
  Available: '#10b981',
  Occupied: '#2563eb',
  Reserved: '#f59e0b',
  Cleaning: '#06b6d4',
  Maintenance: '#64748b',
};

export default function BedOccupancyPage() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await getBedOccupancyAnalytics();
      setData(result);
    } catch (err) {
      setError(normalizeApiError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  if (loading && !data) {
    return <LoadingSpinner label="Loading bed occupancy and ward capacity..." />;
  }

  if (error && !data) {
    return (
      <ErrorState
        title="Unable to Load Bed Occupancy"
        message={error.message}
        onRetry={loadData}
      />
    );
  }

  const summary = data?.summary || {};
  const wards = data?.by_ward || [];

  const pieData = [
    { name: 'Available', value: summary.available_beds || 0 },
    { name: 'Occupied', value: summary.occupied_beds || 0 },
    { name: 'Reserved', value: summary.reserved_beds || 0 },
    { name: 'Maintenance', value: summary.maintenance_beds || 0 },
  ].filter((item) => item.value > 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Bed Occupancy & Ward Capacity</h2>
          <p className="mt-1 text-sm text-slate-600">
            Real-time bed counts across active wards using verified bed statuses (available, occupied, reserved, maintenance).
          </p>
        </div>
        <button
          type="button"
          onClick={loadData}
          disabled={loading}
          className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 transition-colors"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {error && (
        <ErrorState
          title="Refresh Failed"
          message={error.message}
          onRetry={loadData}
        />
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-6">
        <StatCard label="Total Beds" value={formatNumber(summary.total_beds)} icon={BedDouble} tone="blue" />
        <StatCard
          label="Occupied"
          value={formatNumber(summary.occupied_beds)}
          sublabel={`Rate: ${formatPercent(summary.occupancy_rate_percent)}`}
          icon={BedDouble}
          tone="indigo"
        />
        <StatCard label="Available" value={formatNumber(summary.available_beds)} icon={CheckCircle2} tone="emerald" />
        <StatCard label="Reserved" value={formatNumber(summary.reserved_beds)} icon={Clock} tone="amber" />
        <StatCard label="Maintenance" value={formatNumber(summary.maintenance_beds)} icon={Wrench} tone="slate" />
        <StatCard label="Active Admissions" value={formatNumber(summary.active_admissions)} icon={ClipboardList} tone="blue" />
      </div>

      {/* Chart + Ward Table */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <h3 className="text-sm font-semibold text-slate-900">Bed Status Distribution</h3>
          {pieData.length === 0 ? (
            <div className="mt-4">
              <EmptyState
                title="No beds registered yet"
                description="Once wards and beds are configured in MEDLINK, status distribution will appear here."
              />
            </div>
          ) : (
            <div className="mt-4 h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={pieData}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="50%"
                    innerRadius={52}
                    outerRadius={82}
                    paddingAngle={3}
                  >
                    {pieData.map((entry) => (
                      <Cell key={entry.name} fill={BED_COLORS[entry.name] || '#2563eb'} />
                    ))}
                  </Pie>
                  <Tooltip />
                </PieChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm lg:col-span-2">
          <h3 className="text-sm font-semibold text-slate-900">Ward-Level Occupancy</h3>
          {wards.length === 0 ? (
            <div className="mt-4">
              <EmptyState
                title="No active wards found"
                description="Active wards and their bed occupancy percentages will be listed here."
              />
            </div>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <thead>
                  <tr className="text-left text-xs font-semibold uppercase text-slate-500">
                    <th className="pb-2.5 pr-3">Ward</th>
                    <th className="pb-2.5 pr-3">Department</th>
                    <th className="pb-2.5 pr-3 text-right">Total</th>
                    <th className="pb-2.5 pr-3 text-right">Occupied</th>
                    <th className="pb-2.5 pr-3 text-right">Available</th>
                    <th className="pb-2.5 pr-3 text-right">Reserved</th>
                    <th className="pb-2.5 pr-3 text-right">Maint.</th>
                    <th className="pb-2.5 text-right">Occupancy</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {wards.map((w) => (
                    <tr key={w.ward_id} className="hover:bg-slate-50">
                      <td className="py-2.5 pr-3 font-medium text-slate-900">{w.ward_name}</td>
                      <td className="py-2.5 pr-3 text-slate-600">{w.department_name || '—'}</td>
                      <td className="py-2.5 pr-3 text-right font-medium">{formatNumber(w.total_beds)}</td>
                      <td className="py-2.5 pr-3 text-right text-blue-700">{formatNumber(w.occupied_beds)}</td>
                      <td className="py-2.5 pr-3 text-right text-emerald-700">{formatNumber(w.available_beds)}</td>
                      <td className="py-2.5 pr-3 text-right text-amber-700">{formatNumber(w.reserved_beds)}</td>
                      <td className="py-2.5 pr-3 text-right text-slate-600">{formatNumber(w.maintenance_beds)}</td>
                      <td className="py-2.5 text-right font-semibold text-slate-900">
                        {formatPercent(w.occupancy_rate_percent)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      <UnsupportedIndicatorsNotice
        title="Bed Attributes Not Yet Supported by Current Database Schema"
        indicators={data?.unsupported_indicators}
      />
    </div>
  );
}
