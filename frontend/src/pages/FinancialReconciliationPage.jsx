import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldAlert } from 'lucide-react';
import { getReconciliationReport } from '../services/billingService';
import DateRangeFilter from '../components/common/DateRangeFilter';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import { formatNumber, formatRwf } from '../utils/formatters';
import { PAYMENT_METHOD_OPTIONS } from '../utils/billingHelpers';

function getApiErrorMessage(err, fallback) {
  return err?.response?.data?.error?.message || err?.message || fallback;
}

export default function FinancialReconciliationPage() {
  const [filters, setFilters] = useState({ from: '', to: '', method: '' });
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const loadReport = useCallback(async (activeFilters) => {
    setLoading(true);
    setError(null);
    try {
      const res = await getReconciliationReport(activeFilters);
      setData(res);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load financial reconciliation report.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadReport(filters);
  }, [filters, loadReport]);

  if (loading && !data) {
    return <LoadingSpinner label="Calculating financial reconciliation..." />;
  }
  if (error && !data) {
    return <ErrorState title="Unable to Load Reconciliation" message={error} onRetry={() => loadReport(filters)} />;
  }

  const inv = data?.invoicing_summary || {};
  const col = data?.collections_summary || {};
  const clm = data?.insurance_claims_summary || {};
  const out = data?.outstanding_balances || {};
  const byMethod = col.by_method || [];
  const cashiers = data?.cashier_summary || [];
  const categories = data?.revenue_by_category || [];
  const aging = data?.claims_aging || {};
  const insurerReceivables = data?.insurer_receivables || [];
  const deptRevenue = data?.revenue_by_department || [];
  const shiftSummary = data?.shift_reconciliation_summary || [];
  const pendingClearance = data?.pending_discharge_clearance || [];
  const dailyTrend = data?.daily_collection_trend || [];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Financial Reconciliation & Audit Summary</h1>
          <p className="mt-1 text-xs text-slate-600">
            Strictly separates amounts invoiced, actual cash/bank collections, approved insurance claims, and uncollected balances.
          </p>
        </div>
        <button
          type="button"
          onClick={() => loadReport(filters)}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      {/* Filters */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs flex flex-wrap items-end justify-between gap-4">
        <DateRangeFilter
          from={filters.from}
          to={filters.to}
          onApply={({ from, to }) => setFilters((p) => ({ ...p, from, to }))}
          onReset={() => setFilters({ from: '', to: '', method: '' })}
        />
        <div className="w-56">
          <label className="block text-xs font-medium text-slate-700 mb-1">Payment Method Filter</label>
          <select
            value={filters.method}
            onChange={(e) => setFilters((p) => ({ ...p, method: e.target.value }))}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          >
            <option value="">All Payment Methods</option>
            {PAYMENT_METHOD_OPTIONS.map((m) => (
              <option key={m.value} value={m.value}>{m.label}</option>
            ))}
          </select>
        </div>
      </div>

      {/* Integrity Banner */}
      <div className="rounded-xl border border-blue-200 bg-blue-50/70 px-4 py-3 text-xs text-blue-900 flex items-center gap-2">
        <ShieldAlert className="h-4 w-4 text-blue-600 shrink-0" />
        <span>
          <strong>Accounting Separation Policy:</strong> Issued invoices and approved insurance claims are never counted as collected revenue until a verified receipt is recorded. Reversed payments and cancelled invoices are isolated below.
        </span>
      </div>

      {/* Strictly Separated KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-1">
          <p className="text-xs font-medium text-slate-500">1. Net Invoiced ({formatNumber(inv.active_invoice_count)} active)</p>
          <p className="text-lg font-bold text-slate-900">{formatRwf(inv.total_invoiced)}</p>
          <p className="text-[11px] text-slate-500">
            Patient Billed: {formatRwf(inv.patient_billed)} · Insurer Billed: {formatRwf(inv.insurance_billed)}
          </p>
          <p className="text-[11px] text-red-600">
            Cancelled Invoices: {formatNumber(inv.by_status?.cancelled)} ({formatRwf(inv.by_status?.cancelled_amount)})
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-1">
          <p className="text-xs font-medium text-slate-500">2. Actually Collected ({formatNumber(col.collected_count)} receipts)</p>
          <p className="text-lg font-bold text-emerald-700">{formatRwf(col.total_collected)}</p>
          <p className="text-[11px] text-slate-500">
            Patient Collected: {formatRwf(col.patient_collected)} · Insurance Remitted: {formatRwf(col.insurance_collected)}
          </p>
          <p className="text-[11px] text-red-600">
            Refunds: {formatRwf(col.refunds_total)} · Reversed: {formatNumber(col.reversed_count)} ({formatRwf(col.reversed_amount)})
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-1">
          <p className="text-xs font-medium text-slate-500">3. Insurance Claims ({formatNumber(clm.total_claims)} filed)</p>
          <p className="text-lg font-bold text-indigo-700">{formatRwf(clm.approved_total)} Approved</p>
          <p className="text-[11px] text-slate-500">
            Claimed: {formatRwf(clm.claimed_total)} · Actually Received: {formatRwf(clm.received_total)}
          </p>
          <p className="text-[11px] text-amber-700">
            Approved Unsettled: {formatRwf(clm.outstanding_approved_balance)}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-1">
          <p className="text-xs font-medium text-slate-500">4. Total Outstanding Receivables</p>
          <p className="text-lg font-bold text-amber-700">{formatRwf(out.total_outstanding)}</p>
          <p className="text-[11px] text-slate-500">
            Patient Due: {formatRwf(out.patient_outstanding)} · Insurance Due: {formatRwf(out.insurance_outstanding)}
          </p>
          <p className="text-[11px] text-slate-500">
            Unpaid Invoices: {formatNumber(out.unpaid_invoice_count)}
          </p>
        </div>
      </div>

      {/* Method Breakdown & Cashier Collections */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
          <div className="border-b border-slate-200 bg-slate-50 px-5 py-3">
            <h2 className="text-sm font-semibold text-slate-900">Collections by Payment Method</h2>
          </div>
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 font-semibold uppercase text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Method</th>
                <th className="px-4 py-2.5 text-right">Transactions</th>
                <th className="px-4 py-2.5 text-right">Net Collected</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {byMethod.map((m) => (
                <tr key={m.method}>
                  <td className="px-4 py-2.5 font-semibold uppercase text-slate-800">{m.method}</td>
                  <td className="px-4 py-2.5 text-right">{formatNumber(m.payment_count)}</td>
                  <td className="px-4 py-2.5 text-right font-semibold text-emerald-700">{formatRwf(m.total_amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
          <div className="border-b border-slate-200 bg-slate-50 px-5 py-3">
            <h2 className="text-sm font-semibold text-slate-900">Cashier Collection Summary</h2>
          </div>
          {cashiers.length === 0 ? (
            <p className="p-6 text-xs text-slate-500">No cashier transactions recorded in this period.</p>
          ) : (
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 font-semibold uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-2.5">Cashier</th>
                  <th className="px-4 py-2.5 text-right">Receipts</th>
                  <th className="px-4 py-2.5 text-right">Collected</th>
                  <th className="px-4 py-2.5 text-right">Reversed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {cashiers.map((c) => (
                  <tr key={c.user_id}>
                    <td className="px-4 py-2.5 font-semibold text-slate-900">{c.cashier_name}</td>
                    <td className="px-4 py-2.5 text-right">{formatNumber(c.collected_count)}</td>
                    <td className="px-4 py-2.5 text-right font-semibold text-emerald-700">{formatRwf(c.collected_amount)}</td>
                    <td className="px-4 py-2.5 text-right text-red-600">{formatRwf(c.reversed_amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Billed Revenue by Service Category */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        <div className="border-b border-slate-200 bg-slate-50 px-5 py-3">
          <h2 className="text-sm font-semibold text-slate-900">Billed Charges by Service Category</h2>
        </div>
        {categories.length === 0 ? (
          <p className="p-6 text-xs text-slate-500">No itemized billed revenue in the selected date range.</p>
        ) : (
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 font-semibold uppercase text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Category</th>
                <th className="px-4 py-2.5 text-right">Line Count</th>
                <th className="px-4 py-2.5 text-right">Billed Subtotal</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {categories.map((cat) => (
                <tr key={cat.category}>
                  <td className="px-4 py-2.5 font-semibold uppercase text-slate-800">{cat.category}</td>
                  <td className="px-4 py-2.5 text-right">{formatNumber(cat.item_count)}</td>
                  <td className="px-4 py-2.5 text-right font-semibold text-slate-900">{formatRwf(cat.billed_amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* 6H-D Insurance Claims Aging & Insurer Receivables */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
          <div className="border-b border-slate-200 bg-slate-50 px-5 py-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">Insurance Claims Aging</h2>
            <span className="text-[11px] text-slate-500">BNR benchmark: 30 days</span>
          </div>
          <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-4 text-xs">
            {[
              ['0_30_days', '0–30 Days'],
              ['31_60_days', '31–60 Days'],
              ['61_90_days', '61–90 Days'],
              ['90_plus_days', '90+ Days'],
            ].map(([k, lbl]) => {
              const b = aging[k] || { count: 0, claimed: 0, outstanding: 0 };
              return (
                <div key={k} className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <p className="font-semibold text-slate-700">{lbl}</p>
                  <p className="mt-1 text-sm font-bold text-indigo-700">{formatNumber(b.count)} claims</p>
                  <p className="text-[11px] text-slate-500">Claimed: {formatRwf(b.claimed)}</p>
                </div>
              );
            })}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
          <div className="border-b border-slate-200 bg-slate-50 px-5 py-3">
            <h2 className="text-sm font-semibold text-slate-900">Department Billed Events &amp; Shift Summary</h2>
          </div>
          <div className="p-4 grid grid-cols-1 gap-4 sm:grid-cols-2 text-xs">
            <div>
              <p className="font-semibold text-slate-700 mb-2">By Department</p>
              {deptRevenue.length === 0 ? (
                <p className="text-slate-500">No departmental billing events yet.</p>
              ) : (
                <ul className="space-y-1">
                  {deptRevenue.map((d) => (
                    <li key={d.department_name} className="flex justify-between">
                      <span className="text-slate-700">{d.department_name} ({d.event_count})</span>
                      <span className="font-semibold">{formatRwf(d.billed_gross)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div>
              <p className="font-semibold text-slate-700 mb-2">Cashier Shifts ({shiftSummary.reduce((a, b) => a + b.shift_count, 0)})</p>
              {shiftSummary.length === 0 ? (
                <p className="text-slate-500">No shifts opened yet.</p>
              ) : (
                <ul className="space-y-1">
                  {shiftSummary.map((s) => (
                    <li key={s.status} className="flex justify-between">
                      <span className="uppercase font-medium text-slate-700">{s.status} ({s.shift_count})</span>
                      <span className="font-semibold">Var: {formatRwf(s.total_variance)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      </div>

      {(insurerReceivables.length > 0 || pendingClearance.length > 0 || dailyTrend.length > 0) && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs text-xs space-y-2">
            <h3 className="text-sm font-semibold text-slate-900">Unsettled Insurer Receivables</h3>
            {insurerReceivables.length === 0 ? (
              <p className="text-slate-500">No open insurer receivables.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {insurerReceivables.map((im) => (
                  <li key={im.insurer_name} className="py-2 flex justify-between">
                    <span><strong>{im.insurer_name}</strong> ({im.claim_count} claims, {im.over_30_days_count} &gt;30d)</span>
                    <span className="font-semibold text-indigo-700">{formatRwf(im.claimed_amount)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs text-xs space-y-2">
            <h3 className="text-sm font-semibold text-slate-900">Discharged Clearance Exceptions ({pendingClearance.length})</h3>
            {pendingClearance.length === 0 ? (
              <p className="text-slate-500">No pending or exception-approved discharge clearances.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {pendingClearance.map((c) => (
                  <li key={c.admission_id} className="py-2 flex justify-between">
                    <span>{c.patient_name} ({c.patient_no})</span>
                    <span className="uppercase font-semibold text-amber-700">{c.discharge_financial_status}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
