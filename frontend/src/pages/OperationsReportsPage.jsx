import React, { useCallback, useEffect, useState } from 'react';
import HmisReportingPanel from '../components/reports/HmisReportingPanel';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  BedDouble,
  Building2,
  Clock,
  Download,
  RefreshCw,
  Users,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import * as opsService from '../services/operationsService';
import { useAuth } from '../contexts/AuthContext';
import { normalizeApiError } from '../services/apiClient';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import EmptyState from '../components/common/EmptyState';

const TABS = [
  { id: 'flow', label: 'Patient Flow & Bottlenecks', icon: Activity },
  { id: 'departments', label: 'Department Performance & TAT', icon: Building2 },
  { id: 'staff', label: 'Staff Workload & Schedule Coverage', icon: Users },
  { id: 'resources', label: 'Resource Utilization & Export', icon: BedDouble },
];

function formatDuration(metric) {
  if (!metric || metric.insufficient_data || metric.avg_minutes === null || metric.avg_minutes === undefined) {
    return `Insufficient data (n=${metric?.sample_size ?? 0})`;
  }
  return `${metric.avg_minutes} min (n=${metric.sample_size})`;
}

function formatAlos(metric) {
  if (!metric || metric.insufficient_data || metric.avg_hours === null || metric.avg_hours === undefined) {
    return `Insufficient data (n=${metric?.sample_size ?? 0})`;
  }
  return `${metric.avg_hours} hrs (n=${metric.sample_size})`;
}

export default function OperationsReportsPage() {
  const { user, hasPermission } = useAuth();
  const [activeTab, setActiveTab] = useState('flow');
  const [filters, setFilters] = useState({
    from: '',
    to: '',
    granularity: 'daily',
    facility_id: '',
    department_id: '',
  });
  const [draftFilters, setDraftFilters] = useState(filters);

  const [overview, setOverview] = useState(null);
  const [departments, setDepartments] = useState(null);
  const [staffWorkload, setStaffWorkload] = useState(null);
  const [resources, setResources] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);

  const roleLower = String(user?.role || '').toLowerCase();
  const canExport =
    ['admin', 'managing_director', 'board_member', 'clinical_director', 'hmis_officer', 'auditor'].includes(roleLower) ||
    hasPermission?.('hmis.export');
  const isHrOnly = roleLower === 'hr_manager';

  const cleanParams = useCallback((f) => {
    const p = { granularity: f.granularity || 'daily' };
    if (f.from) p.from = f.from;
    if (f.to) p.to = f.to;
    if (f.facility_id) p.facility_id = f.facility_id;
    if (f.department_id) p.department_id = f.department_id;
    return p;
  }, []);

  const loadTabData = useCallback(
    async (tabId, activeFilters) => {
      setLoading(true);
      setError('');
      const params = cleanParams(activeFilters);
      try {
        if (tabId === 'flow') {
          setOverview(await opsService.getManagementOperationsOverview(params));
        } else if (tabId === 'departments') {
          setDepartments(await opsService.getManagementDepartmentPerformance(params));
        } else if (tabId === 'staff') {
          setStaffWorkload(await opsService.getManagementStaffWorkload(params));
        } else if (tabId === 'resources') {
          setResources(await opsService.getManagementResources(params));
        }
      } catch (err) {
        setError(normalizeApiError(err)?.message || 'Failed to load hospital operations report.');
      } finally {
        setLoading(false);
      }
    },
    [cleanParams]
  );

  useEffect(() => {
    loadTabData(activeTab, filters);
  }, [activeTab, filters, loadTabData]);

  const handleApplyFilters = (e) => {
    e.preventDefault();
    setFilters({ ...draftFilters });
  };

  const handleResetFilters = () => {
    const empty = { from: '', to: '', granularity: 'daily', facility_id: '', department_id: '' };
    setDraftFilters(empty);
    setFilters(empty);
  };

  const handleExportCsv = async () => {
    setExporting(true);
    setError('');
    try {
      const blob = await opsService.exportManagementOperationsCsv(cleanParams(filters));
      const url = window.URL.createObjectURL(new Blob([blob], { type: 'text/csv;charset=utf-8;' }));
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `medlink-operations-report-${new Date().toISOString().slice(0, 10)}.csv`);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      setError(normalizeApiError(err)?.message || 'Failed to export operational CSV report.');
    } finally {
      setExporting(false);
    }
  };

  const visibleTabs = isHrOnly ? TABS.filter((t) => t.id === 'flow' || t.id === 'staff') : TABS;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <BarChart3 className="w-6 h-6 text-blue-600" />
            Hospital Operations Management Dashboard
          </h1>
          <p className="text-sm text-slate-600">
            Live patient flow, queue wait times, department TAT, staff workload, and resource utilization from verified database records.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {canExport && (
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={exporting}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60"
            >
              <Download className="h-4 w-4" />
              {exporting ? 'Exporting...' : 'Export CSV'}
            </button>
          )}
          <button
            type="button"
            onClick={() => loadTabData(activeTab, filters)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Filters */}
      <form onSubmit={handleApplyFilters} className="grid grid-cols-1 sm:grid-cols-6 gap-3 rounded-xl border border-slate-200 bg-white p-4">
        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">From Date</label>
          <input
            type="date"
            value={draftFilters.from}
            onChange={(e) => setDraftFilters((p) => ({ ...p, from: e.target.value }))}
            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">To Date</label>
          <input
            type="date"
            value={draftFilters.to}
            onChange={(e) => setDraftFilters((p) => ({ ...p, to: e.target.value }))}
            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">Granularity</label>
          <select
            value={draftFilters.granularity}
            onChange={(e) => setDraftFilters((p) => ({ ...p, granularity: e.target.value }))}
            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm"
          >
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">Facility ID</label>
          <input
            type="number"
            min="1"
            placeholder="All facilities"
            value={draftFilters.facility_id}
            onChange={(e) => setDraftFilters((p) => ({ ...p, facility_id: e.target.value }))}
            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">Department ID</label>
          <input
            type="number"
            min="1"
            placeholder="All departments"
            value={draftFilters.department_id}
            onChange={(e) => setDraftFilters((p) => ({ ...p, department_id: e.target.value }))}
            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm"
          />
        </div>
        <div className="flex items-end gap-2">
          <button
            type="submit"
            className="flex-1 rounded-lg bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800"
          >
            Apply
          </button>
          <button
            type="button"
            onClick={handleResetFilters}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
          >
            Reset
          </button>
        </div>
      </form>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        {visibleTabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors ${
                active ? 'bg-blue-600 text-white' : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-50'
              }`}
            >
              <Icon className="h-4 w-4" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {error && <ErrorState title="Operations Report Error" message={error} onRetry={() => loadTabData(activeTab, filters)} />}
      {loading && <LoadingSpinner label="Loading live operational metrics..." />}

      {/* Tab 1: Patient Flow & Bottlenecks */}
      {!loading && !error && activeTab === 'flow' && overview && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs uppercase text-slate-500">Total Visits (OPD / IPD / ER)</div>
              <div className="mt-1 text-2xl font-bold text-slate-900">{overview.arrivals.total_visits}</div>
              <div className="mt-1 text-xs text-slate-600">
                OPD: {overview.arrivals.opd_visits} · IPD: {overview.arrivals.ipd_visits} · ER: {overview.arrivals.emergency_visits}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs uppercase text-slate-500">Walk-In vs Appointment</div>
              <div className="mt-1 text-2xl font-bold text-blue-600">
                {overview.arrivals.walk_in_visits} / {overview.arrivals.appointment_visits}
              </div>
              <div className="mt-1 text-xs text-slate-600">New Patients: {overview.arrivals.new_patients_registered}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs uppercase text-slate-500">Active Waiting Queue</div>
              <div className="mt-1 text-2xl font-bold text-amber-600">{overview.queues.active_waiting_total}</div>
              <div className="mt-1 text-xs text-slate-600">
                Awaiting Doctor: {overview.queues.awaiting_doctor} · In Triage: {overview.queues.in_triage}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-xs uppercase text-slate-500">Inpatient Activity & ALOS</div>
              <div className="mt-1 text-2xl font-bold text-indigo-600">
                {overview.inpatient.active_admissions} Active
              </div>
              <div className="mt-1 text-xs text-slate-600">
                Discharges: {overview.inpatient.discharges_in_period} · ALOS: {formatAlos(overview.inpatient.avg_length_of_stay)}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                <Clock className="h-4 w-4 text-blue-600" />
                Reception → Triage Wait
              </div>
              <div className="mt-2 text-lg font-bold text-slate-900">{formatDuration(overview.wait_times.reception_to_triage)}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                <Clock className="h-4 w-4 text-amber-600" />
                Triage → Doctor Wait
              </div>
              <div className="mt-2 text-lg font-bold text-slate-900">{formatDuration(overview.wait_times.triage_to_doctor)}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                <Clock className="h-4 w-4 text-emerald-600" />
                Doctor Consultation Duration
              </div>
              <div className="mt-2 text-lg font-bold text-slate-900">{formatDuration(overview.wait_times.doctor_consultation)}</div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="text-sm font-semibold text-slate-800 mb-3">Visit Arrival Trend ({overview.filters.granularity})</h2>
            {overview.trends.length === 0 ? (
              <EmptyState title="No visits in selected period" description="Adjust your date, facility, or department filters." />
            ) : (
              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={overview.trends}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="period" tick={{ fontSize: 12 }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
                    <Tooltip />
                    <Legend />
                    <Bar dataKey="opd_visits" name="OPD" fill="#2563eb" stackId="a" />
                    <Bar dataKey="ipd_visits" name="IPD" fill="#7c3aed" stackId="a" />
                    <Bar dataKey="emergency_visits" name="Emergency" fill="#dc2626" stackId="a" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>

          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-amber-900">
              <AlertTriangle className="h-4 w-4" />
              Operational Bottlenecks & Data Quality Disclosures
            </div>
            {overview.bottlenecks.length === 0 ? (
              <p className="text-sm text-amber-800">No active queue or diagnostic bottlenecks detected in the selected window.</p>
            ) : (
              <ul className="list-disc pl-5 text-sm text-amber-900 space-y-1">
                {overview.bottlenecks.map((b, idx) => (
                  <li key={idx}>
                    <strong>{b.area}:</strong> {b.indicator}
                  </li>
                ))}
              </ul>
            )}
            <ul className="list-disc pl-5 text-xs text-amber-800 space-y-0.5 pt-1 border-t border-amber-200">
              {overview.data_quality_notes.map((n, idx) => (
                <li key={idx}>{n}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* Tab 2: Department Performance & TAT */}
      {!loading && !error && activeTab === 'departments' && departments && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-1.5">
              <div className="text-sm font-semibold text-slate-900">Laboratory Performance & TAT</div>
              <div className="text-xs text-slate-600">Orders: {departments.laboratory.total_orders} (Pending: {departments.laboratory.pending_orders} · Completed: {departments.laboratory.completed_orders})</div>
              <div className="text-xs text-slate-600">Rejected Specimens: {departments.laboratory.rejected_specimens}</div>
              <div className="text-xs text-slate-700 pt-1">Collection TAT: <strong>{formatDuration(departments.laboratory.specimen_collection_tat)}</strong></div>
              <div className="text-xs text-slate-700">Processing TAT: <strong>{formatDuration(departments.laboratory.lab_processing_tat)}</strong></div>
              <div className="text-xs text-slate-700">Total Lab TAT: <strong>{formatDuration(departments.laboratory.total_lab_tat)}</strong></div>
              <div className="text-xs text-slate-700">Critical Ack Lag: <strong>{formatDuration(departments.laboratory.critical_ack_lag)}</strong></div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-1.5">
              <div className="text-sm font-semibold text-slate-900">Imaging Performance & TAT</div>
              <div className="text-xs text-slate-600">Orders: {departments.imaging.total_orders} (Pending: {departments.imaging.pending_orders} · Completed: {departments.imaging.completed_orders})</div>
              <div className="text-xs text-slate-700 pt-1">Exam Start TAT: <strong>{formatDuration(departments.imaging.exam_start_tat)}</strong></div>
              <div className="text-xs text-slate-700">Exam Duration: <strong>{formatDuration(departments.imaging.exam_duration_tat)}</strong></div>
              <div className="text-xs text-slate-700">Total Imaging TAT: <strong>{formatDuration(departments.imaging.total_imaging_tat)}</strong></div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-1.5">
              <div className="text-sm font-semibold text-slate-900">Pharmacy Dispensing & Alerts</div>
              <div className="text-xs text-slate-600">Prescriptions: {departments.pharmacy.prescriptions_total} (Dispensed: {departments.pharmacy.prescriptions_dispensed} · Partial: {departments.pharmacy.prescriptions_partial})</div>
              <div className="text-xs text-slate-600">Dispensations Recorded: {departments.pharmacy.dispensations_recorded} · Reversed: {departments.pharmacy.dispensations_reversed}</div>
              <div className="text-xs text-slate-700 pt-1">Dispensing TAT: <strong>{formatDuration(departments.pharmacy.dispensing_tat)}</strong></div>
              <div className="text-xs text-slate-700">Low Stock: {departments.pharmacy.low_stock_count} · Expiring (30d): {departments.pharmacy.expiring_soon_count} · Expired: {departments.pharmacy.expired_count}</div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 font-semibold text-slate-800">Department Service Order Volumes</div>
            {departments.departments.length === 0 ? (
              <div className="p-6"><EmptyState title="No active departments match filter" /></div>
            ) : (
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-2">Department</th>
                    <th className="px-4 py-2">Type</th>
                    <th className="px-4 py-2 text-right">Total Orders</th>
                    <th className="px-4 py-2 text-right">Completed</th>
                    <th className="px-4 py-2 text-right">Pending</th>
                    <th className="px-4 py-2 text-right">Completion %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {departments.departments.map((d) => (
                    <tr key={d.department_id}>
                      <td className="px-4 py-2 font-medium text-slate-900">{d.department_name}</td>
                      <td className="px-4 py-2 text-slate-600">{d.department_type}</td>
                      <td className="px-4 py-2 text-right">{d.service_orders_total}</td>
                      <td className="px-4 py-2 text-right text-emerald-700">{d.service_orders_completed}</td>
                      <td className="px-4 py-2 text-right text-amber-700">{d.service_orders_pending}</td>
                      <td className="px-4 py-2 text-right">{d.completion_rate_pct !== null ? `${d.completion_rate_pct}%` : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* Tab 3: Staff Workload & Schedule Coverage */}
      {!loading && !error && activeTab === 'staff' && staffWorkload && (
        <div className="space-y-6">
          <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs text-blue-900">
            <strong>Scheduled Capacity vs Actual Activity:</strong> {staffWorkload.scheduled_coverage.note}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 font-semibold text-sm text-slate-800">Doctor Consultation Workload</div>
              {staffWorkload.doctors.length === 0 ? (
                <div className="p-4 text-sm text-slate-500">No consultation activity recorded in this filter window.</div>
              ) : (
                <table className="min-w-full divide-y divide-slate-200 text-xs">
                  <thead className="bg-slate-50 text-left uppercase text-slate-500">
                    <tr><th className="px-3 py-2">Doctor</th><th className="px-3 py-2 text-right">Total</th><th className="px-3 py-2 text-right">Finalized</th><th className="px-3 py-2 text-right">Active Queue</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {staffWorkload.doctors.map((d) => (
                      <tr key={d.user_id}>
                        <td className="px-3 py-2 font-medium">{d.full_name}</td>
                        <td className="px-3 py-2 text-right">{d.consultations_total}</td>
                        <td className="px-3 py-2 text-right">{d.consultations_finalized}</td>
                        <td className="px-3 py-2 text-right">{d.active_queue_assigned}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 font-semibold text-sm text-slate-800">Nursing Triage, Assessments & MAR</div>
              {staffWorkload.nurses.length === 0 ? (
                <div className="p-4 text-sm text-slate-500">No nursing activity recorded in this filter window.</div>
              ) : (
                <table className="min-w-full divide-y divide-slate-200 text-xs">
                  <thead className="bg-slate-50 text-left uppercase text-slate-500">
                    <tr><th className="px-3 py-2">Nurse</th><th className="px-3 py-2 text-right">Triage</th><th className="px-3 py-2 text-right">Assessments</th><th className="px-3 py-2 text-right">MAR Admin.</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {staffWorkload.nurses.map((n) => (
                      <tr key={n.user_id}>
                        <td className="px-3 py-2 font-medium">{n.full_name}</td>
                        <td className="px-3 py-2 text-right">{n.triage_recorded}</td>
                        <td className="px-3 py-2 text-right">{n.nursing_assessments_recorded}</td>
                        <td className="px-3 py-2 text-right">{n.mar_administered}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 font-semibold text-sm text-slate-800">Lab & Imaging Staff Throughput</div>
              {staffWorkload.lab_technicians.length + staffWorkload.imaging_staff.length === 0 ? (
                <div className="p-4 text-sm text-slate-500">No diagnostic staff activity recorded in this filter window.</div>
              ) : (
                <table className="min-w-full divide-y divide-slate-200 text-xs">
                  <thead className="bg-slate-50 text-left uppercase text-slate-500">
                    <tr><th className="px-3 py-2">Staff</th><th className="px-3 py-2">Unit</th><th className="px-3 py-2 text-right">Entered</th><th className="px-3 py-2 text-right">Released</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {staffWorkload.lab_technicians.map((s) => (
                      <tr key={`lab-${s.user_id}`}>
                        <td className="px-3 py-2 font-medium">{s.full_name}</td>
                        <td className="px-3 py-2">Lab</td>
                        <td className="px-3 py-2 text-right">{s.results_entered}</td>
                        <td className="px-3 py-2 text-right">{s.results_released}</td>
                      </tr>
                    ))}
                    {staffWorkload.imaging_staff.map((s) => (
                      <tr key={`img-${s.user_id}`}>
                        <td className="px-3 py-2 font-medium">{s.full_name}</td>
                        <td className="px-3 py-2">Imaging</td>
                        <td className="px-3 py-2 text-right">{s.reports_entered}</td>
                        <td className="px-3 py-2 text-right">{s.reports_released}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 font-semibold text-sm text-slate-800">Pharmacy & Scheduled Shift Capacity</div>
              <div className="p-4 space-y-3 text-xs text-slate-700">
                <div>
                  <strong>Pharmacists Active:</strong> {staffWorkload.pharmacists.length} · Total Active Schedule Slots: <strong>{staffWorkload.scheduled_coverage.total_active_slots}</strong>
                </div>
                {staffWorkload.pharmacists.length > 0 && (
                  <ul className="list-disc pl-4 space-y-1">
                    {staffWorkload.pharmacists.map((p) => (
                      <li key={p.user_id}>{p.full_name}: {p.dispensations_recorded} dispensations ({p.quantity_dispensed} units), {p.dispensations_reversed} reversed</li>
                    ))}
                  </ul>
                )}
                {staffWorkload.scheduled_coverage.by_department_shift.length > 0 && (
                  <ul className="list-disc pl-4 space-y-1">
                    {staffWorkload.scheduled_coverage.by_department_shift.map((s, idx) => (
                      <li key={idx}>{s.department_name} ({s.shift_name}): {s.scheduled_staff_count} staff / {s.scheduled_slots_count} weekly slots</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tab 4: Resource Utilization & Export */}
      {!loading && !error && activeTab === 'resources' && resources && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
            <div className="rounded-xl border border-slate-200 bg-white p-3">
              <div className="text-xs text-slate-500">Total Beds</div>
              <div className="text-xl font-bold text-slate-900">{resources.beds_summary.total_beds}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3">
              <div className="text-xs text-slate-500">Available</div>
              <div className="text-xl font-bold text-emerald-600">{resources.beds_summary.available_beds}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3">
              <div className="text-xs text-slate-500">Occupied</div>
              <div className="text-xl font-bold text-blue-600">{resources.beds_summary.occupied_beds}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3">
              <div className="text-xs text-slate-500">Reserved</div>
              <div className="text-xl font-bold text-amber-600">{resources.beds_summary.reserved_beds}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3">
              <div className="text-xs text-slate-500">Cleaning</div>
              <div className="text-xl font-bold text-cyan-600">{resources.beds_summary.cleaning_beds}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3">
              <div className="text-xs text-slate-500">Maintenance</div>
              <div className="text-xl font-bold text-slate-600">{resources.beds_summary.maintenance_beds}</div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
              <div className="text-sm font-semibold text-slate-800">Rooms & Equipment Readiness</div>
              <div className="text-xs text-slate-600">
                Locations: {resources.rooms_and_equipment.total_locations} (Active: {resources.rooms_and_equipment.active_locations} · Equipment Verified: {resources.rooms_and_equipment.equipment_verified_count})
              </div>
              <p className="text-xs text-slate-500">{resources.limitations_note}</p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
              <div className="text-sm font-semibold text-slate-800">Pharmacy Stock & Expiry Summary</div>
              <div className="text-xs text-slate-600">
                Active Drugs: {resources.pharmacy_stock.total_active_drugs} · Low Stock: {resources.pharmacy_stock.low_stock_count} · Out of Stock: {resources.pharmacy_stock.out_of_stock_count} · Expiring (30d): {resources.pharmacy_stock.expiring_within_30_days_count} · Expired: {resources.pharmacy_stock.expired_count}
              </div>
            </div>
          </div>
        </div>
      )}

      <HmisReportingPanel canExport={canExport} />
    </div>
  );
}
