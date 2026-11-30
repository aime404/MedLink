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
  CheckCircle2,
  CreditCard,
  FileText,
  Info,
  Landmark,
  RefreshCw,
  Wallet,
} from 'lucide-react';
import { getRevenueAnalytics } from '../services/dashboardService';
import { normalizeApiError } from '../services/apiClient';
import { formatNumber, formatRwf } from '../utils/formatters';
import StatCard from '../components/common/StatCard';
import DateRangeFilter from '../components/common/DateRangeFilter';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import EmptyState from '../components/common/EmptyState';
import UnsupportedIndicatorsNotice from '../components/common/UnsupportedIndicatorsNotice';

const VERIFIED_PAYMENT_METHODS = ['cash', 'momo', 'airtel', 'card', 'bank', 'insurance'];

export default function FinancialOverviewPage() {
  const [filters, setFilters] = useState({ from: '', to: '', method: '' });
  const [draftMethod, setDraftMethod] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const loadData = useCallback(async (activeFilters) => {
    setLoading(true);
    setError(null);
    try {
      const result = await getRevenueAnalytics(activeFilters);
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
    return <LoadingSpinner label="Loading financial overview and receivables..." />;
  }

  if (error && !data) {
    return (
      <ErrorState
        title="Unable to Load Financial Overview"
        message={error.message}
        onRetry={() => loadData(filters)}
      />
    );
  }

  const period = data?.reporting_period || {};
  const invoicing = data?.period_invoicing || {};
  const collections = data?.period_collections || {};
  const periodOut = data?.period_invoices_outstanding || {};
  const asOfOut = data?.as_of_outstanding_receivables || {};
  const byMethod = collections.by_method || [];
  const dailyInvoicing = data?.daily_trend?.invoicing || [];
  const dailyCollections = data?.daily_trend?.collections || [];

  const hasCollectionChartData = byMethod.some((m) => Number(m.total_amount) > 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Financial Overview & Receivables</h2>
          <p className="mt-1 text-sm text-slate-600">
            Strictly separates period invoicing, actual collections, and per-invoice patient vs. insurer receivables (as of {period.as_of_date || 'today'}).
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

      {/* Classification Rule Notice */}
      {data?.payment_classification_rule && (
        <div className="flex items-start gap-2.5 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs text-blue-900">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" />
          <div>
            <span className="font-semibold">Payment Classification Convention: </span>
            <span>{data.payment_classification_rule}</span>
          </div>
        </div>
      )}

      {/* Filters */}
      <DateRangeFilter
        from={filters.from}
        to={filters.to}
        onApply={({ from, to }) => setFilters({ from, to, method: draftMethod })}
        onReset={() => {
          setDraftMethod('');
          setFilters({ from: '', to: '', method: '' });
        }}
        extraFilters={
          <div>
            <label htmlFor="filter-pay-method" className="block text-xs font-medium text-slate-600">
              Payment Method (Collections)
            </label>
            <select
              id="filter-pay-method"
              value={draftMethod}
              onChange={(e) => setDraftMethod(e.target.value)}
              className="mt-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">All verified methods</option>
              {VERIFIED_PAYMENT_METHODS.map((m) => (
                <option key={m} value={m}>
                  {m.toUpperCase()}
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

      {/* Section 1 & 2: Period Invoicing vs. Period Collections */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Period Total Invoiced"
          value={formatRwf(invoicing.total_invoiced)}
          sublabel={`${formatNumber(invoicing.invoice_count)} invoice(s) issued in period`}
          icon={FileText}
          tone="indigo"
        />
        <StatCard
          label="Period Total Collected"
          value={formatRwf(collections.total_collected)}
          sublabel={`${formatNumber(collections.payment_count)} payment(s) received in period`}
          icon={Wallet}
          tone="emerald"
        />
        <StatCard
          label="Patient Collections (Period)"
          value={formatRwf(collections.patient_collected)}
          sublabel={`Billed to patients in period: ${formatRwf(invoicing.patient_billed)}`}
          icon={CreditCard}
          tone="blue"
        />
        <StatCard
          label="Insurance Settlements (Period)"
          value={formatRwf(collections.insurance_collected)}
          sublabel={`Billed to insurers in period: ${formatRwf(invoicing.insurance_billed)}`}
          icon={Landmark}
          tone="amber"
        />
      </div>

      {/* Section 3 & 4: Reconciled Outstanding Receivables */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Outstanding on Period Invoices
              </h3>
              <p className="text-xs text-slate-500">
                Invoices issued in the selected period, evaluated as of {periodOut.as_of_date}.
              </p>
            </div>
            {periodOut.reconciles && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Reconciled
              </span>
            )}
          </div>

          <dl className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-lg bg-slate-50 p-3.5">
              <dt className="text-xs text-slate-500">Patient Balance</dt>
              <dd className="mt-1 text-base font-bold text-amber-700">
                {formatRwf(periodOut.patient_outstanding)}
              </dd>
            </div>
            <div className="rounded-lg bg-slate-50 p-3.5">
              <dt className="text-xs text-slate-500">Insurer Balance</dt>
              <dd className="mt-1 text-base font-bold text-blue-700">
                {formatRwf(periodOut.insurance_outstanding)}
              </dd>
            </div>
            <div className="rounded-lg bg-slate-900 p-3.5 text-white">
              <dt className="text-xs text-slate-300">Total Outstanding</dt>
              <dd className="mt-1 text-base font-bold">
                {formatRwf(periodOut.total_outstanding)}
              </dd>
            </div>
          </dl>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Total Outstanding Receivables (As Of {asOfOut.as_of_date})
              </h3>
              <p className="text-xs text-slate-500">
                All unpaid invoices ({formatNumber(asOfOut.unpaid_invoice_count)}) issued on or before {asOfOut.as_of_date}.
              </p>
            </div>
            {asOfOut.reconciles && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Reconciled
              </span>
            )}
          </div>

          <dl className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-lg bg-slate-50 p-3.5">
              <dt className="text-xs text-slate-500">Patient Receivables</dt>
              <dd className="mt-1 text-base font-bold text-amber-700">
                {formatRwf(asOfOut.patient_outstanding)}
              </dd>
            </div>
            <div className="rounded-lg bg-slate-50 p-3.5">
              <dt className="text-xs text-slate-500">Insurer Receivables</dt>
              <dd className="mt-1 text-base font-bold text-blue-700">
                {formatRwf(asOfOut.insurance_outstanding)}
              </dd>
            </div>
            <div className="rounded-lg bg-blue-600 p-3.5 text-white">
              <dt className="text-xs text-blue-100">Total Receivables</dt>
              <dd className="mt-1 text-base font-bold">
                {formatRwf(asOfOut.total_outstanding)}
              </dd>
            </div>
          </dl>
        </section>
      </div>

      {/* Collections by Method Chart & Invoice Status Breakdown */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <h3 className="text-sm font-semibold text-slate-900">Collections by Payment Method</h3>
          {!hasCollectionChartData ? (
            <div className="mt-4">
              <EmptyState
                title="No payments recorded in period"
                description="Payment totals grouped by verified method (cash, momo, airtel, card, bank, insurance) will appear here."
              />
            </div>
          ) : (
            <div className="mt-4 h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={byMethod} margin={{ top: 8, right: 12, left: 8, bottom: 8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                  <XAxis dataKey="method" tick={{ fontSize: 11, fill: '#475569' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#475569' }} />
                  <Tooltip formatter={(val) => formatRwf(val)} />
                  <Bar dataKey="total_amount" name="Collected (RWF)" fill="#059669" radius={[6, 6, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <h3 className="text-sm font-semibold text-slate-900">Period Invoices by Status</h3>
          <p className="mt-1 text-xs text-slate-500">
            Using verified invoices.status ENUM (pending, partial, paid).
          </p>

          <div className="mt-4 space-y-3">
            {[
              { key: 'pending', label: 'Pending', badge: 'bg-amber-50 text-amber-700' },
              { key: 'partial', label: 'Partially Paid', badge: 'bg-blue-50 text-blue-700' },
              { key: 'paid', label: 'Paid', badge: 'bg-emerald-50 text-emerald-700' },
            ].map((st) => {
              const row = invoicing?.by_status?.[st.key] || { count: 0, total_amount: 0 };
              return (
                <div
                  key={st.key}
                  className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50 px-4 py-3"
                >
                  <div className="flex items-center gap-2.5">
                    <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${st.badge}`}>
                      {st.label}
                    </span>
                    <span className="text-xs text-slate-500">
                      {formatNumber(row.count)} invoice(s)
                    </span>
                  </div>
                  <span className="text-sm font-bold text-slate-900">
                    {formatRwf(row.total_amount)}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="mt-5 grid grid-cols-2 gap-3 text-xs text-slate-500">
            <div className="rounded-lg border border-slate-200 p-3">
              <p className="font-semibold text-slate-700">Daily Invoicing Days</p>
              <p className="mt-1 text-sm font-bold text-slate-900">{dailyInvoicing.length}</p>
            </div>
            <div className="rounded-lg border border-slate-200 p-3">
              <p className="font-semibold text-slate-700">Daily Collection Days</p>
              <p className="mt-1 text-sm font-bold text-slate-900">{dailyCollections.length}</p>
            </div>
          </div>
        </section>
      </div>

      {/* Explicitly Unsupported Financial Indicators */}
      <UnsupportedIndicatorsNotice
        title="Financial Indicators Not Yet Supported by Current Database Schema"
        indicators={data?.unsupported_indicators}
      />
    </div>
  );
}
