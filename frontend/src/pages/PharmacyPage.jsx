import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  History,
  Package,
  Pill,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasAnyPermission, hasPermission } from '../utils/permissions';
import {
  adjustDrugStock,
  getPharmacyDashboard,
  listDispensations,
  listDrugsInventory,
  listPharmacyPrescriptions,
  listStockMovements,
  reverseDispensation,
} from '../services/pharmacyService';
import StatCard from '../components/common/StatCard';
import PortalWelcomeHeader from '../components/common/PortalWelcomeHeader';
import StatusBadge from '../components/common/StatusBadge';
import {
  PharmacyAnalyticsTab,
  PharmacyBatchesAndRecallsTab,
  PharmacyPosTab,
} from '../components/pharmacy/PharmacyStageP10Panels';
import PaymentGateBadge from '../components/common/PaymentGateBadge';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import EmptyState from '../components/common/EmptyState';
import Pagination from '../components/common/Pagination';
import ConfirmationModal from '../components/common/ConfirmationModal';
import { formatDateTime, formatNumber } from '../utils/formatters';
import {
  getDispensationStatusBadgeProps,
  getPharmacyStatusBadgeProps,
  validateReversalReason,
} from '../utils/pharmacyHelpers';

function getApiErrorMessage(err, fallback) {
  return err?.response?.data?.error?.message || err?.message || fallback;
}

export default function PharmacyPage() {
  const { user } = useAuth();
  const canDispense = hasPermission(user, 'pharmacy.dispense');
  const canManageStock = hasPermission(user, 'pharmacy.stock.manage');
  const canRequestStock = hasAnyPermission(user, ['requests.create', 'requests.view']);

  const [activeTab, setActiveTab] = useState('queue');
  const [dashboard, setDashboard] = useState(null);

  // Prescription Queue state
  const [rxList, setRxList] = useState([]);
  const [rxSummary, setRxSummary] = useState({
    pending_count: 0,
    partially_dispensed_count: 0,
    dispensed_count: 0,
    cancelled_count: 0,
  });
  const [rxPagination, setRxPagination] = useState({ page: 1, limit: 20, total: 0, total_pages: 1 });
  const [rxSearch, setRxSearch] = useState('');
  const [rxStatus, setRxStatus] = useState('pending_queue');
  const [rxPage, setRxPage] = useState(1);

  // Dispensing History state
  const [dispList, setDispList] = useState([]);
  const [dispPagination, setDispPagination] = useState({ page: 1, limit: 20, total: 0, total_pages: 1 });
  const [dispSearch, setDispSearch] = useState('');
  const [dispStatus, setDispStatus] = useState('');
  const [dispType, setDispType] = useState('');
  const [dispPage, setDispPage] = useState(1);

  // Inventory state
  const [drugs, setDrugs] = useState([]);
  const [drugSearch, setDrugSearch] = useState('');
  const [movements, setMovements] = useState([]);
  const [stockForm, setStockForm] = useState({
    drug_id: '',
    movement_type: 'restock',
    quantity_change: '',
    batch_number: '',
    expiry_date: '',
    reason: '',
  });
  const [adjustingStock, setAdjustingStock] = useState(false);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [feedback, setFeedback] = useState(null);

  // Reversal modal state
  const [reverseTarget, setReverseTarget] = useState(null);
  const [reversing, setReversing] = useState(false);
  const [reverseError, setReverseError] = useState(null);

  const loadDashboardAndQueue = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [dashData, queueData] = await Promise.all([
        getPharmacyDashboard(),
        listPharmacyPrescriptions({
          search: rxSearch.trim() || undefined,
          status: rxStatus || undefined,
          page: rxPage,
          limit: 20,
        }),
      ]);
      setDashboard(dashData);
      setDrugs(dashData?.drugs || []);
      setRxList(queueData?.prescriptions || []);
      if (queueData?.summary) setRxSummary(queueData.summary);
      if (queueData?.pagination) setRxPagination(queueData.pagination);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load pharmacy workstation.'));
    } finally {
      setLoading(false);
    }
  }, [rxSearch, rxStatus, rxPage]);

  const loadHistory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listDispensations({
        search: dispSearch.trim() || undefined,
        status: dispStatus || undefined,
        dispense_type: dispType || undefined,
        page: dispPage,
        limit: 20,
      });
      setDispList(data?.dispensations || []);
      if (data?.pagination) setDispPagination(data.pagination);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load dispensing history.'));
    } finally {
      setLoading(false);
    }
  }, [dispSearch, dispStatus, dispType, dispPage]);

  const loadDrugs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [data, movs] = await Promise.all([
        listDrugsInventory({ search: drugSearch.trim() || undefined }),
        listStockMovements().catch(() => []),
      ]);
      setDrugs(data?.drugs || []);
      setMovements(movs || []);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load drug stock inventory.'));
    } finally {
      setLoading(false);
    }
  }, [drugSearch]);

  const handleAdjustStock = async (e) => {
    e.preventDefault();
    if (!stockForm.drug_id || !stockForm.quantity_change) return;
    setAdjustingStock(true);
    setError(null);
    try {
      await adjustDrugStock(Number(stockForm.drug_id), {
        movement_type: stockForm.movement_type,
        quantity_delta: Number(stockForm.quantity_change),
        batch_number: stockForm.batch_number.trim() || undefined,
        expiry_date: stockForm.expiry_date || undefined,
        reason: stockForm.reason.trim(),
      });
      setStockForm({
        drug_id: '',
        movement_type: 'restock',
        quantity_change: '',
        batch_number: '',
        expiry_date: '',
        reason: '',
      });
      setFeedback({ type: 'success', message: 'Drug stock movement recorded and inventory updated.' });
      await loadDrugs();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to record stock movement.'));
    } finally {
      setAdjustingStock(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'queue') {
      const t = setTimeout(loadDashboardAndQueue, rxSearch.trim() ? 220 : 0);
      return () => clearTimeout(t);
    }
    if (activeTab === 'history') {
      const t = setTimeout(loadHistory, dispSearch.trim() ? 220 : 0);
      return () => clearTimeout(t);
    }
    if (activeTab === 'inventory') {
      const t = setTimeout(loadDrugs, drugSearch.trim() ? 220 : 0);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [activeTab, loadDashboardAndQueue, loadHistory, loadDrugs, rxSearch, dispSearch, drugSearch]);

  const handleConfirmReverse = async (reason) => {
    if (!reverseTarget) return;
    const check = validateReversalReason(reason);
    if (!check.valid) {
      setReverseError(check.error);
      return;
    }
    setReversing(true);
    setReverseError(null);
    try {
      await reverseDispensation(reverseTarget.id, { reason: check.reason });
      setReverseTarget(null);
      setFeedback({
        type: 'success',
        message: `Dispensation #${reverseTarget.id} reversed cleanly and stock restored.`,
      });
      await Promise.all([loadDashboardAndQueue(), loadHistory()]);
    } catch (err) {
      setReverseError(getApiErrorMessage(err, 'Failed to reverse dispensation.'));
    } finally {
      setReversing(false);
    }
  };

  const dashSummary = dashboard?.summary || {};

  return (
    <div className="space-y-6">
      <PortalWelcomeHeader
        eyebrow="Pharmacy Portal · Dispensing & Inventory"
        title="Pharmacy & Medication Dispensing Workstation"
        subtitle="Verify prescriptions, review patient allergy warnings and payment clearance, dispense safely, and manage stock replenishment."
        user={user}
        actions={
          <>
            {canRequestStock && (
              <Link
                to="/requests-requisitions"
                className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                <Package className="h-4 w-4 text-[#1677F2]" />
                Stock Requisitions
              </Link>
            )}
            <button
              type="button"
              onClick={() => {
                if (activeTab === 'queue') loadDashboardAndQueue();
                else if (activeTab === 'history') loadHistory();
                else loadDrugs();
              }}
              disabled={loading}
              className="inline-flex items-center gap-2 rounded-lg bg-[#1677F2] px-3.5 py-2 text-sm font-semibold text-white hover:bg-[#1262CA] disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </>
        }
      />

      {/* Feedback Banner */}
      {feedback && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            <span>{feedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Dismiss notification"
            className="rounded p-1 text-emerald-600 hover:bg-emerald-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {!canDispense && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <ShieldAlert className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
          <span>
            Read-only pharmacy access (<code>pharmacy.view</code>): recording or reversing dispensations requires the <code>pharmacy.dispense</code> permission.
          </span>
        </div>
      )}

      {/* KPI Dashboard */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Pending Dispense"
          value={formatNumber(rxSummary.pending_count)}
          subtitle="New prescriptions awaiting pharmacy"
          icon={Clock}
          tone="amber"
        />
        <StatCard
          label="Partially Dispensed"
          value={formatNumber(rxSummary.partially_dispensed_count)}
          subtitle="Remaining balance open"
          icon={Pill}
          tone="indigo"
        />
        <StatCard
          label="Fully Dispensed"
          value={formatNumber(rxSummary.dispensed_count)}
          subtitle={`${formatNumber(dashSummary.dispensed_today_count || 0)} transaction(s) recorded today`}
          icon={ClipboardCheck}
          tone="emerald"
        />
        <StatCard
          label="Low Stock Alerts"
          value={formatNumber(dashSummary.low_stock_drugs_count || 0)}
          subtitle={`Out of ${formatNumber(dashSummary.total_drugs || drugs.length)} catalog drugs`}
          icon={Package}
          tone={(dashSummary.low_stock_drugs_count || 0) > 0 ? 'red' : 'blue'}
        />
      </div>

      {/* Tabs */}
      <div className="border-b border-slate-200 flex flex-wrap items-center gap-6">
        <button
          type="button"
          onClick={() => setActiveTab('queue')}
          className={`pb-3 text-sm font-semibold border-b-2 transition-colors ${
            activeTab === 'queue'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-slate-500 hover:text-slate-700'
          }`}
        >
          Prescription Queue ({formatNumber(rxSummary.pending_count + rxSummary.partially_dispensed_count)})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('history')}
          className={`pb-3 text-sm font-semibold border-b-2 transition-colors inline-flex items-center gap-1.5 ${
            activeTab === 'history'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-slate-500 hover:text-slate-700'
          }`}
        >
          <History className="h-4 w-4" />
          Dispensing History
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('inventory')}
          className={`pb-3 text-sm font-semibold border-b-2 transition-colors inline-flex items-center gap-1.5 ${
            activeTab === 'inventory'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-slate-500 hover:text-slate-700'
          }`}
        >
          <Package className="h-4 w-4" />
          Drug Inventory ({formatNumber(drugs.length)})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('pos')}
          className={`pb-3 text-sm font-semibold border-b-2 transition-colors ${
            activeTab === 'pos'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-slate-500 hover:text-slate-700'
          }`}
        >
          OTC Point of Sale (POS)
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('batches')}
          className={`pb-3 text-sm font-semibold border-b-2 transition-colors ${
            activeTab === 'batches'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-slate-500 hover:text-slate-700'
          }`}
        >
          FEFO Batches, Recalls & Controlled
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('analytics')}
          className={`pb-3 text-sm font-semibold border-b-2 transition-colors ${
            activeTab === 'analytics'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-slate-500 hover:text-slate-700'
          }`}
        >
          Analytics
        </button>
      </div>

      {/* TAB 1: PRESCRIPTION QUEUE */}
      {activeTab === 'queue' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="relative flex-1 max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={rxSearch}
                onChange={(e) => {
                  setRxSearch(e.target.value);
                  setRxPage(1);
                }}
                placeholder="Search Patient, Patient #, Visit #, Drug, or Doctor..."
                className="block w-full rounded-lg border border-slate-300 py-2 pl-10 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {[
                { key: 'pending_queue', label: 'Awaiting / Partial' },
                { key: 'prescribed', label: 'Pending Only' },
                { key: 'partially_dispensed', label: 'Partial' },
                { key: 'dispensed', label: 'Dispensed' },
                { key: '', label: 'All Statuses' },
              ].map((opt) => (
                <button
                  key={opt.key || 'all'}
                  type="button"
                  onClick={() => {
                    setRxStatus(opt.key);
                    setRxPage(1);
                  }}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                    rxStatus === opt.key
                      ? 'border-blue-600 bg-blue-50 text-blue-700'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {error ? (
            <ErrorState title="Could not load prescriptions" message={error} onRetry={loadDashboardAndQueue} />
          ) : loading ? (
            <div className="rounded-xl border border-slate-200 bg-white py-14">
              <LoadingSpinner label="Loading pharmacy prescription queue..." />
            </div>
          ) : rxList.length === 0 ? (
            <EmptyState
              title="No matching prescriptions found"
              description="Prescriptions authored by clinicians in Doctor Consultation appear here for pharmacy review and dispensing."
            />
          ) : (
            <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                  <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-4 py-3">Patient & Visit</th>
                      <th className="px-4 py-3">Medication & Regimen</th>
                      <th className="px-4 py-3">Quantity / Progress</th>
                      <th className="px-4 py-3">Prescriber</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {rxList.map((rx) => {
                      const badge = getPharmacyStatusBadgeProps(rx.status);
                      const pct = rx.quantity > 0 ? Math.min(100, Math.round((rx.dispensed_quantity / rx.quantity) * 100)) : 0;
                      const lowStock = rx.drug_stock_qty < rx.remaining_quantity;

                      return (
                        <tr key={rx.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-3">
                            <p className="font-semibold text-slate-900">
                              <Link to={`/patients/${rx.patient_id}`} className="hover:text-blue-600 hover:underline">
                                {rx.patient_name}
                              </Link>
                            </p>
                            <p className="text-xs text-slate-500">
                              {rx.patient_no} · Visit {rx.visit_no}
                            </p>
                            {rx.patient_allergies && (
                              <span className="mt-1 inline-flex items-center gap-1 rounded bg-red-50 px-1.5 py-0.5 text-[11px] font-medium text-red-700 border border-red-200">
                                <AlertTriangle className="h-3 w-3" />
                                Allergy: {rx.patient_allergies}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            <p className="font-semibold text-slate-900">{rx.drug_name}</p>
                            <p className="text-xs text-slate-600">
                              {rx.dose || '—'} · {rx.frequency || '—'}
                              {rx.duration_days ? ` · ${rx.duration_days}d` : ''}
                            </p>
                            <p className={`text-[11px] mt-0.5 ${lowStock ? 'font-semibold text-red-600' : 'text-slate-500'}`}>
                              Stock: {formatNumber(rx.drug_stock_qty)} {rx.drug_unit || 'units'}
                            </p>
                          </td>
                          <td className="px-4 py-3 min-w-[160px]">
                            <div className="flex items-center justify-between text-xs font-medium text-slate-700">
                              <span>
                                {formatNumber(rx.dispensed_quantity)} / {formatNumber(rx.quantity)}
                              </span>
                              <span className="text-slate-500">Rem: {formatNumber(rx.remaining_quantity)}</span>
                            </div>
                            <div className="mt-1.5 h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                              <div
                                className={`h-full rounded-full ${
                                  pct >= 100 ? 'bg-emerald-500' : pct > 0 ? 'bg-indigo-500' : 'bg-amber-400'
                                }`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-600">
                            <p className="font-medium text-slate-800">{rx.prescribed_by_name || 'Clinician'}</p>
                            <p className="text-[11px] text-slate-400">{formatDateTime(rx.created_at)}</p>
                          </td>
                          <td className="px-4 py-3 space-y-1">
                            <div>
                              <StatusBadge label={badge.label} tone={badge.tone} />
                            </div>
                            {rx.payment_gate_enforced && rx.status !== 'cancelled' && (
                              <div>
                                <PaymentGateBadge status={rx.payment_gate_status} />
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <Link
                              to={`/pharmacy/prescriptions/${rx.id}`}
                              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ${
                                canDispense && rx.remaining_quantity > 0 && rx.status !== 'cancelled'
                                  ? 'bg-blue-600 text-white hover:bg-blue-700'
                                  : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              {canDispense && rx.remaining_quantity > 0 && rx.status !== 'cancelled'
                                ? 'Review & Dispense'
                                : 'View Details'}
                            </Link>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="border-t border-slate-200 px-4 py-3">
                <Pagination
                  page={rxPagination.page}
                  limit={rxPagination.limit}
                  totalPages={rxPagination.total_pages}
                  total={rxPagination.total}
                  onPageChange={setRxPage}
                />
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: DISPENSING HISTORY */}
      {activeTab === 'history' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs flex flex-col gap-3 sm:flex-row sm:items-center">
            <div className="relative flex-1 max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={dispSearch}
                onChange={(e) => {
                  setDispSearch(e.target.value);
                  setDispPage(1);
                }}
                placeholder="Search patient, visit #, drug, batch, or pharmacist..."
                className="block w-full rounded-lg border border-slate-300 py-2 pl-10 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <select
              aria-label="Filter dispensation type"
              value={dispType}
              onChange={(e) => {
                setDispType(e.target.value);
                setDispPage(1);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700"
            >
              <option value="">All Types</option>
              <option value="partial">Partial Dispensing</option>
              <option value="full">Full Completion</option>
            </select>
            <select
              aria-label="Filter dispensation status"
              value={dispStatus}
              onChange={(e) => {
                setDispStatus(e.target.value);
                setDispPage(1);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700"
            >
              <option value="">All Statuses</option>
              <option value="recorded">Recorded</option>
              <option value="reversed">Reversed</option>
            </select>
          </div>

          {error ? (
            <ErrorState title="Could not load history" message={error} onRetry={loadHistory} />
          ) : loading ? (
            <div className="rounded-xl border border-slate-200 bg-white py-14">
              <LoadingSpinner label="Loading dispensing ledger..." />
            </div>
          ) : dispList.length === 0 ? (
            <EmptyState
              title="No dispensing transactions recorded yet"
              description="Each partial or full medication dispensation is logged here with pharmacist attribution and batch details."
            />
          ) : (
            <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                  <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-4 py-3">Timestamp</th>
                      <th className="px-4 py-3">Patient & Visit</th>
                      <th className="px-4 py-3">Medication & Qty</th>
                      <th className="px-4 py-3">Type</th>
                      <th className="px-4 py-3">Pharmacist</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {dispList.map((d) => {
                      const sBadge = getDispensationStatusBadgeProps(d.status);
                      return (
                        <tr key={d.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-3 text-xs text-slate-600 whitespace-nowrap">
                            {formatDateTime(d.dispensed_at)}
                            {d.batch_number && <p className="text-[11px] text-slate-400">Batch: {d.batch_number}</p>}
                          </td>
                          <td className="px-4 py-3 text-xs">
                            <p className="font-semibold text-slate-900">{d.patient_name}</p>
                            <p className="text-slate-500">
                              {d.patient_no} · {d.visit_no}
                            </p>
                          </td>
                          <td className="px-4 py-3 text-xs">
                            <p className="font-semibold text-slate-900">
                              {d.drug_name} — <span className="text-blue-700">{formatNumber(d.quantity_dispensed)} {d.drug_unit || 'units'}</span>
                            </p>
                            {d.notes && <p className="text-slate-500 italic">{d.notes}</p>}
                            {d.reversal_reason && (
                              <p className="text-red-600">Reversed: {d.reversal_reason}</p>
                            )}
                          </td>
                          <td className="px-4 py-3 text-xs">
                            <StatusBadge
                              label={d.dispense_type === 'full' ? 'Full' : 'Partial'}
                              tone={d.dispense_type === 'full' ? 'blue' : 'indigo'}
                            />
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-700">
                            {d.dispensed_by_name || 'Pharmacist'}
                          </td>
                          <td className="px-4 py-3">
                            <StatusBadge label={sBadge.label} tone={sBadge.tone} />
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                            <Link
                              to={`/pharmacy/prescriptions/${d.prescription_id}`}
                              className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            >
                              Rx #{d.prescription_id}
                            </Link>
                            {canDispense && d.status === 'recorded' && (
                              <button
                                type="button"
                                onClick={() => {
                                  setReverseError(null);
                                  setReverseTarget(d);
                                }}
                                className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700 hover:bg-red-100"
                              >
                                <RotateCcw className="h-3 w-3" />
                                Reverse
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="border-t border-slate-200 px-4 py-3">
                <Pagination
                  page={dispPagination.page}
                  limit={dispPagination.limit}
                  totalPages={dispPagination.total_pages}
                  total={dispPagination.total}
                  onPageChange={setDispPage}
                />
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: DRUG INVENTORY */}
      {activeTab === 'inventory' && (
        <div className="space-y-4">
          {canManageStock && (
            <form onSubmit={handleAdjustStock} className="rounded-xl border border-blue-200 bg-white p-4 shadow-xs space-y-3">
              <div className="text-sm font-semibold text-slate-900">Record Stock Movement (Restock / Return / Adjustment)</div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-6">
                <select
                  required
                  aria-label="Stock medication"
                  value={stockForm.drug_id}
                  onChange={(e) => setStockForm((p) => ({ ...p, drug_id: e.target.value }))}
                  className="sm:col-span-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                >
                  <option value="">Select Medication...</option>
                  {drugs.map((d) => (
                    <option key={d.id} value={d.id}>{d.name} (Stock: {d.stock_qty})</option>
                  ))}
                </select>
                <select
                  value={stockForm.movement_type}
                  onChange={(e) => setStockForm((p) => ({ ...p, movement_type: e.target.value }))}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                >
                  <option value="restock">Restock (+)</option>
                  <option value="return">Ward Return (+)</option>
                  <option value="adjustment">Audit / Expiry Adjustment (+/-)</option>
                </select>
                <input
                  type="number"
                  required
                  placeholder="Qty (+/-)"
                  value={stockForm.quantity_change}
                  onChange={(e) => setStockForm((p) => ({ ...p, quantity_change: e.target.value }))}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
                <input
                  type="text"
                  placeholder="Batch / Lot #"
                  value={stockForm.batch_number}
                  onChange={(e) => setStockForm((p) => ({ ...p, batch_number: e.target.value }))}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
                <input
                  type="date"
                  aria-label="Expiry date"
                  value={stockForm.expiry_date}
                  onChange={(e) => setStockForm((p) => ({ ...p, expiry_date: e.target.value }))}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <input
                  type="text"
                  required
                  minLength={3}
                  placeholder="Documented stock movement reason (invoice #, audit ref, expiry write-off)..."
                  value={stockForm.reason}
                  onChange={(e) => setStockForm((p) => ({ ...p, reason: e.target.value }))}
                  className="flex-1 min-w-[240px] rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
                <button
                  type="submit"
                  disabled={adjustingStock}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                >
                  {adjustingStock ? 'Saving...' : 'Post Stock Movement'}
                </button>
              </div>
            </form>
          )}

          <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[240px] max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={drugSearch}
                onChange={(e) => setDrugSearch(e.target.value)}
                placeholder="Search medication name or code..."
                className="block w-full rounded-lg border border-slate-300 py-2 pl-10 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            {canRequestStock && (
              <Link
                to="/requests-requisitions"
                className="inline-flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-100"
              >
                <Package className="h-4 w-4" />
                Request Stock Replenishment →
              </Link>
            )}
          </div>

          {error ? (
            <ErrorState title="Could not load drug stock" message={error} onRetry={loadDrugs} />
          ) : loading ? (
            <div className="rounded-xl border border-slate-200 bg-white py-14">
              <LoadingSpinner label="Loading medication catalog & stock..." />
            </div>
          ) : drugs.length === 0 ? (
            <EmptyState title="No medications found" description="Try clearing the search query." />
          ) : (
            <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                  <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-4 py-3">Code</th>
                      <th className="px-4 py-3">Medication Name</th>
                      <th className="px-4 py-3">Batch &amp; Expiry</th>
                      <th className="px-4 py-3">Unit Price (RWF)</th>
                      <th className="px-4 py-3">Available Stock &amp; Alerts</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {drugs.map((dr) => (
                      <tr key={dr.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 font-mono text-xs text-slate-600">{dr.code || '—'}</td>
                        <td className="px-4 py-3 font-semibold text-slate-900">
                          {dr.name}
                          {dr.is_active === false && (
                            <span className="ml-2 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">INACTIVE</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600">
                          <div>Batch: <span className="font-mono">{dr.batch_number || '—'}</span></div>
                          <div>Expiry: {dr.expiry_date || '—'}</div>
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-700">{formatNumber(dr.unit_price)}</td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <StatusBadge
                              label={`${formatNumber(dr.stock_qty)} ${dr.unit || 'units'}`}
                              tone={dr.is_low_stock || dr.stock_qty <= 20 ? 'red' : 'emerald'}
                            />
                            {dr.is_expired && <StatusBadge label="EXPIRED — BLOCKED" tone="red" />}
                            {!dr.is_expired && dr.expiring_soon && <StatusBadge label="Expiring ≤30d" tone="amber" />}
                            {dr.is_low_stock && <StatusBadge label="Low Stock" tone="amber" />}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {movements.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
              <div className="border-b border-slate-200 bg-slate-50 px-5 py-3 text-xs font-semibold uppercase text-slate-600">
                Recent Stock Movement Ledger ({movements.length})
              </div>
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-100 text-xs">
                  <thead className="bg-white text-left text-slate-400">
                    <tr>
                      <th className="px-4 py-2">Timestamp</th>
                      <th className="px-4 py-2">Medication</th>
                      <th className="px-4 py-2">Type</th>
                      <th className="px-4 py-2">Change / Balance</th>
                      <th className="px-4 py-2">Reason &amp; Actor</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {movements.slice(0, 20).map((m) => {
                      const delta = Number(m.quantity_delta ?? m.quantity_change ?? 0);
                      return (
                        <tr key={m.id}>
                          <td className="px-4 py-2 text-slate-500">{formatDateTime(m.created_at)}</td>
                          <td className="px-4 py-2 font-semibold text-slate-800">{m.drug_name}</td>
                          <td className="px-4 py-2 uppercase font-mono text-slate-600">{m.movement_type}</td>
                          <td className="px-4 py-2">
                            <span className={delta >= 0 ? 'text-emerald-700 font-semibold' : 'text-red-700 font-semibold'}>
                              {delta >= 0 ? `+${delta}` : delta}
                            </span>{' '}
                            (Bal: {m.balance_after ?? m.new_qty ?? '—'})
                          </td>
                          <td className="px-4 py-2 text-slate-600">{m.reason || '—'} · {m.performed_by_name || m.recorded_by_name || ''}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {activeTab === 'pos' && (
        <PharmacyPosTab
          drugs={drugs}
          canSell={canDispense || hasPermission(user, 'finance.payments.collect')}
          canApproveReturn={canManageStock || hasPermission(user, 'finance.approve')}
          onSaleComplete={loadDrugs}
        />
      )}

      {activeTab === 'batches' && (
        <PharmacyBatchesAndRecallsTab
          drugs={drugs}
          canManageStock={canManageStock}
          onChanged={loadDrugs}
        />
      )}

      {activeTab === 'analytics' && <PharmacyAnalyticsTab />}

      {/* Reversal Confirmation Modal */}
      <ConfirmationModal
        open={Boolean(reverseTarget)}
        title={`Reverse Dispensation #${reverseTarget?.id || ''}?`}
        message={
          reverseTarget
            ? `This restores ${reverseTarget.quantity_dispensed} ${reverseTarget.drug_unit || 'unit(s)'} of ${reverseTarget.drug_name} back to stock and updates prescription #${reverseTarget.prescription_id} status.`
            : ''
        }
        confirmLabel="Confirm Reversal"
        variant="danger"
        showReasonInput={true}
        reasonLabel="Reversal reason (required, 3–255 chars)"
        reasonPlaceholder="e.g. Incorrect quantity dispensed at counter"
        loading={reversing}
        errorMessage={reverseError}
        onConfirm={handleConfirmReverse}
        onCancel={() => !reversing && setReverseTarget(null)}
      />
    </div>
  );
}
