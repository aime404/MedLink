import { useCallback, useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  CreditCard,
  FileText,
  Info,
  Landmark,
  RefreshCw,
  ShieldCheck,
  Users,
  Wallet,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasAnyPermission } from '../utils/permissions';
import {
  getManagementFinanceOverview,
  getManagementPatientAr,
  getManagementInsuranceReceivables,
  getManagementCashierPerformance,
} from '../services/financeService';
import { normalizeApiError } from '../services/apiClient';
import { formatNumber, formatRwf } from '../utils/formatters';
import StatCard from '../components/common/StatCard';
import DateRangeFilter from '../components/common/DateRangeFilter';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import EmptyState from '../components/common/EmptyState';
import { DoctorAttributionPanel, SavedReportsPanel } from '../components/finance/Stage4dAnalyticsPanels';

export default function FinancialOverviewPage() {
  const { user } = useAuth();
  const canViewMgmtOverview = hasAnyPermission(user, ['finance.reports.view', 'finance.approve', 'billing.manage']);
  const canViewPatientAr = hasAnyPermission(user, ['finance.patient_ar.view', 'finance.approve', 'billing.manage']);
  const canViewInsuranceRec = hasAnyPermission(user, ['finance.reports.view', 'finance.patient_ar.view', 'finance.approve', 'billing.manage', 'insurance.view']);
  const canViewAllCashiers = hasAnyPermission(user, ['finance.cashier_reports.view', 'finance.approve', 'billing.manage']);
  const canViewCashierPerf = canViewAllCashiers || hasAnyPermission(user, ['finance.payments.collect', 'finance.shifts.manage']);
  const canViewDoctorAnalytics = hasAnyPermission(user, ['finance.doctor_analytics.view', 'finance.reports.view', 'finance.approve']);
  const canManageSavedReports = hasAnyPermission(user, ['finance.saved_reports.manage']);

  const defaultTab = canViewMgmtOverview ? 'overview' : canViewInsuranceRec ? 'insurance' : 'cashiers';
  const [activeTab, setActiveTab] = useState(defaultTab);
  const [filters, setFilters] = useState({ from: '', to: '', facility_id: '' });
  const [trendGranularity, setTrendGranularity] = useState('daily');
  const [arBucketFilter, setArBucketFilter] = useState('');
  const [insFilters, setInsFilters] = useState({ insurer_id: '', status: '' });

  const [overview, setOverview] = useState(null);
  const [patientAr, setPatientAr] = useState(null);
  const [insuranceRec, setInsuranceRec] = useState(null);
  const [cashierPerf, setCashierPerf] = useState(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const loadTabData = useCallback(async () => {
    setLoading(true);
    setError(null);
    const baseParams = {
      ...(filters.from ? { from: filters.from } : {}),
      ...(filters.to ? { to: filters.to } : {}),
      ...(filters.facility_id ? { facility_id: filters.facility_id } : {}),
    };
    try {
      if (activeTab === 'overview' && canViewMgmtOverview) {
        setOverview(await getManagementFinanceOverview(baseParams));
      } else if (activeTab === 'patient_ar' && canViewPatientAr) {
        setPatientAr(
          await getManagementPatientAr({
            ...baseParams,
            ...(arBucketFilter ? { aging_bucket: arBucketFilter } : {}),
          })
        );
      } else if (activeTab === 'insurance' && canViewInsuranceRec) {
        setInsuranceRec(
          await getManagementInsuranceReceivables({
            ...baseParams,
            ...(insFilters.insurer_id ? { insurer_id: insFilters.insurer_id } : {}),
            ...(insFilters.status ? { status: insFilters.status } : {}),
          })
        );
      } else if (activeTab === 'cashiers' && canViewCashierPerf) {
        setCashierPerf(await getManagementCashierPerformance(baseParams));
      }
    } catch (err) {
      setError(normalizeApiError(err));
    } finally {
      setLoading(false);
    }
  }, [activeTab, filters, arBucketFilter, insFilters, canViewMgmtOverview, canViewPatientAr, canViewInsuranceRec, canViewCashierPerf]);

  useEffect(() => {
    loadTabData();
  }, [loadTabData]);

  const kpis = overview?.kpis || {};
  const trendData = overview?.trends?.[trendGranularity] || [];
  const recon = overview?.reconciliation_status || null;
  const facilities = overview?.facilities || [];

  const tabs = [
    ...(canViewMgmtOverview ? [{ id: 'overview', label: 'Financial Overview' }] : []),
    ...(canViewPatientAr ? [{ id: 'patient_ar', label: 'Patient Outstanding (AR)' }] : []),
    ...(canViewInsuranceRec ? [{ id: 'insurance', label: 'Insurance Receivables' }] : []),
    ...(canViewCashierPerf ? [{ id: 'cashiers', label: canViewAllCashiers ? 'Cashier Performance' : 'My Cashier Performance' }] : []),
    ...(canViewDoctorAnalytics ? [{ id: 'doctor_analytics', label: 'Doctor Attribution' }] : []),
    ...(canManageSavedReports ? [{ id: 'saved_reports', label: 'Saved Reports' }] : []),
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Management Finance Dashboards</h2>
          <p className="mt-1 text-sm text-slate-600">
            Verified database-backed collections, patient AR aging, insurer receivables, cashier reconciliation, and GL sync ({overview?.currency || patientAr?.currency || 'RWF'}).
          </p>
        </div>
        <button
          type="button"
          onClick={loadTabData}
          disabled={loading}
          className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setActiveTab(t.id)}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
              activeTab === t.id
                ? 'bg-blue-600 text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Filters */}
      <DateRangeFilter
        from={filters.from}
        to={filters.to}
        onApply={({ from, to }) => setFilters((prev) => ({ ...prev, from, to }))}
        onReset={() => setFilters({ from: '', to: '', facility_id: '' })}
      >
        {facilities.length > 0 && (
          <div>
            <label htmlFor="mgmt-fin-facility" className="block text-xs font-medium text-slate-600 mb-1">
              Facility
            </label>
            <select
              id="mgmt-fin-facility"
              value={filters.facility_id}
              onChange={(e) => setFilters((prev) => ({ ...prev, facility_id: e.target.value }))}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-800"
            >
              <option value="">All Facilities</option>
              {facilities.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name} ({f.code})
                </option>
              ))}
            </select>
          </div>
        )}
      </DateRangeFilter>

      {error && (
        <ErrorState
          title="Unable to Load Financial Report"
          message={error.message}
          onRetry={loadTabData}
        />
      )}

      {loading && !overview && !patientAr && !insuranceRec && !cashierPerf && (
        <LoadingSpinner label="Loading management financial report..." />
      )}

      {/* TAB 1: FINANCIAL OVERVIEW */}
      {activeTab === 'overview' && overview && (
        <div className="space-y-6">
          <div className="flex items-start gap-2.5 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs text-blue-900">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" />
            <div>
              <span className="font-semibold">
                Reporting Period: {overview.reporting_period?.from} to {overview.reporting_period?.to} · Currency: {overview.currency}
              </span>
              <p className="mt-0.5 text-blue-800">{overview.calculation_basis}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <StatCard
              title="Net Total Collections"
              value={formatRwf(kpis.total_collections)}
              subtitle={`Patient: ${formatRwf(kpis.patient_collections)} · Insurer: ${formatRwf(kpis.insurer_collections)}`}
              icon={Wallet}
              tone="emerald"
            />
            <StatCard
              title="Total Invoiced (Active)"
              value={formatRwf(kpis.total_invoiced)}
              subtitle={`${formatNumber(kpis.invoice_count)} invoices · Pat: ${formatRwf(kpis.patient_responsibility)} · Ins: ${formatRwf(kpis.insurer_responsibility)}`}
              icon={FileText}
              tone="blue"
            />
            <StatCard
              title="Outstanding Patient Balances"
              value={formatRwf(kpis.outstanding_patient_balances)}
              subtitle="Strict patient responsibility remaining"
              icon={CreditCard}
              tone="amber"
            />
            <StatCard
              title="Outstanding Insurer Receivables"
              value={formatRwf(kpis.outstanding_insurer_receivables)}
              subtitle="Separate from patient debt"
              icon={Landmark}
              tone="purple"
            />
            <StatCard
              title="Refunds & Reversals"
              value={`${formatRwf(kpis.refunds_total)} / ${formatRwf(kpis.reversals_total)}`}
              subtitle={`${kpis.refunds_count || 0} refunds · ${kpis.reversals_count || 0} reversals`}
              icon={AlertTriangle}
              tone="rose"
            />
            <StatCard
              title="Unbilled & Emergency Follow-Ups"
              value={formatRwf(Number(kpis.unbilled_events_amount || 0) + Number(kpis.pending_emergency_followups_amount || 0))}
              subtitle={`${kpis.unbilled_events_count || 0} pending events · ${kpis.pending_emergency_followups_count || 0} emergency follow-ups`}
              icon={ShieldCheck}
              tone="slate"
            />
          </div>

          {/* Trends + Payment Methods */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <h3 className="text-sm font-semibold text-slate-900">Collection Trends</h3>
                <div className="flex gap-1">
                  {['daily', 'weekly', 'monthly'].map((g) => (
                    <button
                      key={g}
                      type="button"
                      onClick={() => setTrendGranularity(g)}
                      className={`rounded px-2.5 py-1 text-xs font-medium capitalize ${
                        trendGranularity === g ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {g}
                    </button>
                  ))}
                </div>
              </div>
              {trendData.length > 0 ? (
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={trendData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis dataKey="period" tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} />
                      <Tooltip formatter={(val) => formatRwf(val)} />
                      <Bar dataKey="net_collected" name="Net Collected" fill="#2563eb" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <EmptyState title="No Collection Trend Data" description="No recorded payments in the selected period." />
              )}
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <h3 className="text-sm font-semibold text-slate-900 mb-3">Payment Method Breakdown</h3>
              {(overview.payment_method_breakdown || []).length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 text-slate-500">
                      <tr>
                        <th className="py-2">Method</th>
                        <th className="py-2 text-right">Transactions</th>
                        <th className="py-2 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {overview.payment_method_breakdown.map((m) => (
                        <tr key={m.method}>
                          <td className="py-2 font-medium uppercase text-slate-800">{m.method}</td>
                          <td className="py-2 text-right text-slate-600">{formatNumber(m.transaction_count)}</td>
                          <td className="py-2 text-right font-semibold text-slate-900">{formatRwf(m.total_amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <EmptyState title="No Payments Recorded" description="No payment methods recorded for this period." />
              )}
            </div>
          </div>

          {/* Department & Category Breakdown */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <h3 className="text-sm font-semibold text-slate-900 mb-3 flex items-center gap-1.5">
                <Building2 className="h-4 w-4 text-blue-600" /> Collections by Department
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="py-2">Department</th>
                      <th className="py-2 text-right">Billed</th>
                      <th className="py-2 text-right">Collected</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(overview.collections_by_department || []).map((d) => (
                      <tr key={d.department_name}>
                        <td className="py-2 font-medium text-slate-800">{d.department_name}</td>
                        <td className="py-2 text-right text-slate-600">{formatRwf(d.billed_amount)}</td>
                        <td className="py-2 text-right font-semibold text-emerald-700">{formatRwf(d.collected_amount)}</td>
                      </tr>
                    ))}
                    {(overview.collections_by_department || []).length === 0 && (
                      <tr><td colSpan={3} className="py-4 text-center text-slate-400">No departmental billing in period.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <h3 className="text-sm font-semibold text-slate-900 mb-3">Collections by Service Category</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="py-2">Category</th>
                      <th className="py-2 text-right">Billed</th>
                      <th className="py-2 text-right">Collected</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(overview.collections_by_service_category || []).map((c) => (
                      <tr key={c.service_category}>
                        <td className="py-2 font-medium capitalize text-slate-800">{c.service_category}</td>
                        <td className="py-2 text-right text-slate-600">{formatRwf(c.billed_amount)}</td>
                        <td className="py-2 text-right font-semibold text-emerald-700">{formatRwf(c.collected_amount)}</td>
                      </tr>
                    ))}
                    {(overview.collections_by_service_category || []).length === 0 && (
                      <tr><td colSpan={3} className="py-4 text-center text-slate-400">No service category billing in period.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* GL & Operational Reconciliation */}
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h3 className="text-sm font-semibold text-slate-900">GL &amp; Operational Reconciliation Status</h3>
              {recon ? (
                <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                  recon.trial_balance_balanced && recon.all_reconciled
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-rose-100 text-rose-800'
                }`}>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {recon.trial_balance_balanced && recon.all_reconciled ? 'Balanced & Reconciled' : 'Variance Detected'}
                </span>
              ) : (
                <span className="text-xs text-slate-500">Reconciliation unavailable</span>
              )}
            </div>
            {recon?.checks && (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="py-2">Control Account</th>
                      <th className="py-2 text-right">GL Balance</th>
                      <th className="py-2 text-right">Operational Sub-Ledger</th>
                      <th className="py-2 text-right">Variance</th>
                      <th className="py-2 text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {recon.checks.map((ch) => (
                      <tr key={ch.label}>
                        <td className="py-2 font-medium text-slate-800">{ch.label}</td>
                        <td className="py-2 text-right">{formatRwf(ch.gl_balance)}</td>
                        <td className="py-2 text-right">{formatRwf(ch.operational_balance)}</td>
                        <td className="py-2 text-right font-semibold">{formatRwf(ch.variance)}</td>
                        <td className="py-2 text-right">
                          <span className={ch.in_sync ? 'text-emerald-700 font-semibold' : 'text-rose-700 font-semibold'}>
                            {ch.in_sync ? 'In Sync' : 'Out of Sync'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: PATIENT OUTSTANDING BALANCES */}
      {activeTab === 'patient_ar' && patientAr && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-6">
            {[
              { key: '', label: 'Total Patient AR', val: patientAr.summary?.total_remaining_patient_balance },
              { key: 'current', label: 'Current', val: patientAr.summary?.buckets?.current },
              { key: '1_30', label: '1–30 Days', val: patientAr.summary?.buckets?.d1_30 },
              { key: '31_60', label: '31–60 Days', val: patientAr.summary?.buckets?.d31_60 },
              { key: '61_90', label: '61–90 Days', val: patientAr.summary?.buckets?.d61_90 },
              { key: 'over_90', label: '> 90 Days', val: patientAr.summary?.buckets?.over_90 },
            ].map((b) => (
              <button
                key={b.key || 'all'}
                type="button"
                onClick={() => setArBucketFilter(b.key)}
                className={`rounded-xl border p-3 text-left transition-colors ${
                  arBucketFilter === b.key ? 'border-blue-500 bg-blue-50' : 'border-slate-200 bg-white hover:bg-slate-50'
                }`}
              >
                <div className="text-[11px] font-medium text-slate-500">{b.label}</div>
                <div className="mt-1 text-sm font-bold text-slate-900">{formatRwf(b.val)}</div>
              </button>
            ))}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2">Patient</th>
                  <th className="py-2">Visit</th>
                  <th className="py-2">Invoice</th>
                  <th className="py-2 text-right">Invoice Total</th>
                  <th className="py-2 text-right">Patient Share</th>
                  <th className="py-2 text-right">Paid</th>
                  <th className="py-2 text-right">Remaining</th>
                  <th className="py-2">Due Date</th>
                  <th className="py-2">Aging</th>
                  <th className="py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(patientAr.items || []).map((row) => (
                  <tr key={row.invoice_id}>
                    <td className="py-2 font-medium text-slate-800">{row.patient_name} ({row.patient_no})</td>
                    <td className="py-2 font-mono">{row.visit_no || '—'}</td>
                    <td className="py-2 font-mono">{row.invoice_no}</td>
                    <td className="py-2 text-right">{formatRwf(row.original_invoice_amount)}</td>
                    <td className="py-2 text-right">{formatRwf(row.patient_responsibility)}</td>
                    <td className="py-2 text-right text-emerald-700">{formatRwf(row.amount_paid)}</td>
                    <td className="py-2 text-right font-semibold text-amber-700">{formatRwf(row.remaining_patient_balance)}</td>
                    <td className="py-2">{row.due_date || '—'}</td>
                    <td className="py-2">{row.days_past_due}d ({row.aging_bucket})</td>
                    <td className="py-2 uppercase">{row.payment_status}</td>
                  </tr>
                ))}
                {(patientAr.items || []).length === 0 && (
                  <tr><td colSpan={10} className="py-6 text-center text-slate-400">No outstanding patient balances in this view.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: INSURANCE RECEIVABLES */}
      {activeTab === 'insurance' && insuranceRec && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-3 rounded-xl border border-slate-200 bg-white p-4 text-xs">
            <select
              value={insFilters.insurer_id}
              onChange={(e) => setInsFilters((p) => ({ ...p, insurer_id: e.target.value }))}
              className="rounded-lg border border-slate-300 px-3 py-1.5"
            >
              <option value="">All Insurers</option>
              {(insuranceRec.insurers || []).map((ins) => (
                <option key={ins.id} value={ins.id}>{ins.name}</option>
              ))}
            </select>
            <select
              value={insFilters.status}
              onChange={(e) => setInsFilters((p) => ({ ...p, status: e.target.value }))}
              className="rounded-lg border border-slate-300 px-3 py-1.5"
            >
              <option value="">All Claim Statuses</option>
              {['submitted', 'approved', 'partially_approved', 'rejected', 'partially_settled', 'settled', 'cancelled'].map((st) => (
                <option key={st} value={st}>{st}</option>
              ))}
            </select>
            <span className="self-center text-slate-600">{insuranceRec.note}</span>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <StatCard title="Submitted" value={formatRwf(insuranceRec.summary?.total_submitted)} icon={FileText} tone="blue" />
            <StatCard title="Approved" value={formatRwf(insuranceRec.summary?.total_approved)} icon={CheckCircle2} tone="emerald" />
            <StatCard title="Rejected" value={formatRwf(insuranceRec.summary?.total_rejected)} icon={AlertTriangle} tone="rose" />
            <StatCard title="Received" value={formatRwf(insuranceRec.summary?.total_received)} icon={Wallet} tone="purple" />
            <StatCard title="Remaining Insurer AR" value={formatRwf(insuranceRec.summary?.total_remaining_receivable)} icon={Landmark} tone="amber" />
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2">Insurer</th>
                  <th className="py-2">Claim Ref</th>
                  <th className="py-2">Patient / Visit</th>
                  <th className="py-2 text-right">Submitted</th>
                  <th className="py-2 text-right">Approved</th>
                  <th className="py-2 text-right">Rejected</th>
                  <th className="py-2 text-right">Received</th>
                  <th className="py-2 text-right">Remaining</th>
                  <th className="py-2">Submitted / Settled</th>
                  <th className="py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(insuranceRec.items || []).map((c) => (
                  <tr key={c.claim_id}>
                    <td className="py-2 font-medium text-slate-800">{c.insurer_name}</td>
                    <td className="py-2 font-mono">{c.claim_no}</td>
                    <td className="py-2">{c.patient_name} · {c.visit_no || '—'}</td>
                    <td className="py-2 text-right">{formatRwf(c.submitted_amount)}</td>
                    <td className="py-2 text-right">{formatRwf(c.approved_amount)}</td>
                    <td className="py-2 text-right text-rose-700">{formatRwf(c.rejected_amount)}</td>
                    <td className="py-2 text-right text-emerald-700">{formatRwf(c.amount_received)}</td>
                    <td className="py-2 text-right font-semibold">{formatRwf(c.remaining_insurer_balance)}</td>
                    <td className="py-2 text-slate-500">
                      {c.submitted_at ? String(c.submitted_at).slice(0, 10) : '—'} / {c.settled_at ? String(c.settled_at).slice(0, 10) : '—'}
                    </td>
                    <td className="py-2 uppercase font-semibold">{c.claim_status}</td>
                  </tr>
                ))}
                {(insuranceRec.items || []).length === 0 && (
                  <tr><td colSpan={10} className="py-6 text-center text-slate-400">No insurance claims match the current filters.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: CASHIER PERFORMANCE */}
      {activeTab === 'cashiers' && cashierPerf && (
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-5 overflow-x-auto">
            <h3 className="text-sm font-semibold text-slate-900 mb-3 flex items-center gap-1.5">
              <Users className="h-4 w-4 text-blue-600" /> Collections, Refunds &amp; Reversals by Cashier
            </h3>
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2">Cashier</th>
                  <th className="py-2 text-right">Txns</th>
                  <th className="py-2 text-right">Collections</th>
                  <th className="py-2 text-right">Cash / MoMo / Airtel / Card / Bank</th>
                  <th className="py-2 text-right">Refund Req / Approved</th>
                  <th className="py-2 text-right">Reversals</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(cashierPerf.cashiers || []).map((c) => (
                  <tr key={c.cashier_id}>
                    <td className="py-2 font-medium text-slate-800">{c.cashier_name}</td>
                    <td className="py-2 text-right">{formatNumber(c.transaction_count)}</td>
                    <td className="py-2 text-right font-semibold text-emerald-700">{formatRwf(c.collections_total)}</td>
                    <td className="py-2 text-right text-slate-600">
                      {formatRwf(c.by_method.cash)} / {formatRwf(c.by_method.momo)} / {formatRwf(c.by_method.airtel)} / {formatRwf(c.by_method.card)} / {formatRwf(c.by_method.bank)}
                    </td>
                    <td className="py-2 text-right">{c.refund_requests_count} / {formatRwf(c.approved_refunds_total)}</td>
                    <td className="py-2 text-right text-rose-700">{c.reversals_count} ({formatRwf(c.reversals_total)})</td>
                  </tr>
                ))}
                {(cashierPerf.cashiers || []).length === 0 && (
                  <tr><td colSpan={6} className="py-6 text-center text-slate-400">No cashier transactions recorded in period.</td></tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 overflow-x-auto">
            <h3 className="text-sm font-semibold text-slate-900 mb-3">Cashier Shift Opening, Closing &amp; Variance Reconciliation</h3>
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2">Shift</th>
                  <th className="py-2">Cashier</th>
                  <th className="py-2 text-right">Opening Cash</th>
                  <th className="py-2 text-right">Expected Cash</th>
                  <th className="py-2 text-right">Actual Cash</th>
                  <th className="py-2 text-right">Pending / Held</th>
                  <th className="py-2 text-right">Variance</th>
                  <th className="py-2">Status / Reviewer &amp; Adjustments</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(cashierPerf.shifts || []).map((s) => (
                  <tr key={s.id}>
                    <td className="py-2 font-mono">{s.shift_no}</td>
                    <td className="py-2 font-medium">{s.cashier_name}</td>
                    <td className="py-2 text-right">{formatRwf(s.opening_balance ?? s.opening_cash)}</td>
                    <td className="py-2 text-right">{formatRwf(s.expected_cash_closing)}</td>
                    <td className="py-2 text-right">{s.actual_cash_closing !== null ? formatRwf(s.actual_cash_closing) : '—'}</td>
                    <td className="py-2 text-right">
                      <span className={Number(s.total_pending_approval || 0) > 0 ? 'font-semibold text-amber-700' : 'text-slate-400'}>
                        {formatRwf(s.total_pending_approval || 0)}
                      </span>
                      {Number(s.total_rejected_held || 0) > 0 && (
                        <div className="text-[11px] font-semibold text-rose-700">Held: {formatRwf(s.total_rejected_held)}</div>
                      )}
                    </td>
                    <td className={`py-2 text-right font-semibold ${Number(s.variance_amount || 0) !== 0 ? 'text-rose-700' : 'text-emerald-700'}`}>
                      {s.variance_amount !== null ? formatRwf(s.variance_amount) : '—'}
                    </td>
                    <td className="py-2">
                      <span className="uppercase">{s.status}</span> {s.reviewed_by_name ? `· ${s.reviewed_by_name}` : ''}
                      {Number(s.post_closure_adjustment_count || 0) > 0 && (
                        <div className="text-[11px] text-indigo-700">Post-closure adj: {s.post_closure_adjustment_count}</div>
                      )}
                      {Boolean(Number(s.exceptional_signoff) === 1 || s.exceptional_signoff === true) && (
                        <div className="text-[11px] text-amber-800">Exceptional: {s.exceptional_signoff_reason || 'Documented'}</div>
                      )}
                    </td>
                  </tr>
                ))}
                {(cashierPerf.shifts || []).length === 0 && (
                  <tr><td colSpan={8} className="py-6 text-center text-slate-400">No cashier shifts recorded in period.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeTab === 'doctor_analytics' && <DoctorAttributionPanel user={user} filters={filters} />}
      {activeTab === 'saved_reports' && <SavedReportsPanel user={user} filters={filters} />}
    </div>
  );
}
