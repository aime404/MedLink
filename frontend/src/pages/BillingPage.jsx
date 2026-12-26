import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  CheckCircle2,
  CreditCard,
  FilePlus2,
  FileText,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasAnyPermission, hasPermission } from '../utils/permissions';
import RefundRequestsPanel from '../components/billing/RefundRequestsPanel';
import PaymentAuthorizationQueuePanel from '../components/billing/PaymentAuthorizationQueuePanel';
import {
  autoGenerateVisitInvoice,
  createInvoice,
  getVisitChargeableEvents,
  listBillableVisits,
  listInvoices,
  listPayments,
  listTariffs,
  upsertTariff,
} from '../services/billingService';
import {
  InpatientBedsPanel,
  ServiceCatalogPanel,
  ShiftsAndAdvancesPanel,
} from '../components/billing/BillingOpsPanels';
import StatusBadge from '../components/common/StatusBadge';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import Pagination from '../components/common/Pagination';
import { formatDateTime, formatNumber, formatRwf } from '../utils/formatters';
import { PAYER_TYPE_LABELS, PAYMENT_METHOD_OPTIONS, getInvoiceStatusBadgeProps, extractPaginationProps } from '../utils/billingHelpers';

function getApiErrorMessage(err, fallback) {
  return err?.response?.data?.error?.message || err?.message || fallback;
}

export default function BillingPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const canCreateInvoice = hasAnyPermission(user, ['finance.invoices.create', 'billing.manage', 'finance.payments.collect']);
  const canAuthorManualPrices = hasAnyPermission(user, ['finance.invoices.create', 'billing.manage']);
  const canManageTariffs = hasAnyPermission(user, ['billing.manage', 'finance.approve']);
  const canApplyDiscount = hasAnyPermission(user, ['billing.manage', 'finance.approve']);

  const [tab, setTab] = useState('invoices');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [payerFilter, setPayerFilter] = useState('');
  const [outstandingOnly, setOutstandingOnly] = useState(false);
  const [page, setPage] = useState(1);

  const [invData, setInvData] = useState({ invoices: [], pagination: { page: 1, limit: 20, total: 0, total_pages: 1 } });
  const [payData, setPayData] = useState({ payments: [], pagination: { page: 1, limit: 20, total: 0, total_pages: 1 } });
  const [payMethodFilter, setPayMethodFilter] = useState('');
  const [payStatusFilter, setPayStatusFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [feedback, setFeedback] = useState(null);

  // Create invoice modal
  const [createOpen, setCreateOpen] = useState(false);
  const [recentVisits, setRecentVisits] = useState([]);
  const [selectedVisitId, setSelectedVisitId] = useState('');
  const [visitEvents, setVisitEvents] = useState(null);
  const [loadingEvents, setLoadingEvents] = useState(false);
  const [selectedSources, setSelectedSources] = useState({});
  const [customPrices, setCustomPrices] = useState({});
  const [manualItems, setManualItems] = useState([]);
  const [newManualDesc, setNewManualDesc] = useState('');
  const [newManualType, setNewManualType] = useState('consultation');
  const [newManualQty, setNewManualQty] = useState('1');
  const [newManualPrice, setNewManualPrice] = useState('');
  const [payerType, setPayerType] = useState('self_pay');
  const [patientInsuranceId, setPatientInsuranceId] = useState('');
  const [discountInput, setDiscountInput] = useState('0');
  const [invoiceNotes, setInvoiceNotes] = useState('');
  const [issueImmediately, setIssueImmediately] = useState(true);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState(null);

  // Tariffs modal
  const [tariffsOpen, setTariffsOpen] = useState(false);
  const [tariffCatalog, setTariffCatalog] = useState({ tariff_groups: [], services: [], drugs: [] });
  const [tariffForm, setTariffForm] = useState({ service_id: '', tariff_group_id: '1', price_level1: '' });
  const [savingTariff, setSavingTariff] = useState(false);
  const [tariffMsg, setTariffMsg] = useState(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (tab === 'invoices') {
        const res = await listInvoices({
          search,
          status: statusFilter,
          payer_type: payerFilter,
          outstanding_only: outstandingOnly ? 'true' : '',
          page,
          limit: 20,
        });
        setInvData(res);
      } else if (tab === 'payments') {
        const res = await listPayments({
          search,
          method: payMethodFilter,
          status: payStatusFilter,
          page,
          limit: 20,
        });
        setPayData(res);
      }
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load billing records.'));
    } finally {
      setLoading(false);
    }
  }, [tab, search, statusFilter, payerFilter, outstandingOnly, payMethodFilter, payStatusFilter, page]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    const qVisitId = searchParams.get('visit_id');
    if (qVisitId && canCreateInvoice) {
      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete('visit_id');
      setSearchParams(nextParams, { replace: true });
      setCreateOpen(true);
      setSelectedVisitId(String(qVisitId));
      listBillableVisits({ limit: 40 })
        .then((vRes) => setRecentVisits((vRes?.visits || []).filter((v) => v.status !== 'cancelled')))
        .catch(() => {});
      handleLoadVisitEvents(String(qVisitId));
    }
  }, [searchParams, canCreateInvoice]);

  const openCreateModal = async () => {
    setCreateOpen(true);
    setCreateError(null);
    setVisitEvents(null);
    setSelectedVisitId('');
    setSelectedSources({});
    setCustomPrices({});
    setManualItems([]);
    setPatientInsuranceId('');
    setDiscountInput('0');
    setInvoiceNotes('');
    setIssueImmediately(true);
    try {
      const vRes = await listBillableVisits({ limit: 40 }).catch(() => ({ visits: [] }));
      setRecentVisits((vRes?.visits || []).filter((v) => v.status !== 'cancelled'));
    } catch {
      setRecentVisits([]);
    }
  };

  const handleLoadVisitEvents = async (vid) => {
    const idToLoad = vid || selectedVisitId;
    if (!idToLoad) return;
    setLoadingEvents(true);
    setCreateError(null);
    try {
      const res = await getVisitChargeableEvents(idToLoad);
      setVisitEvents(res);
      setPayerType(res?.visit?.payer_type || 'self_pay');
      const suggestedPolicyId =
        res?.visit?.patient_insurance_id ||
        res?.active_policy?.id ||
        res?.patient_policies?.[0]?.id ||
        '';
      setPatientInsuranceId(suggestedPolicyId ? String(suggestedPolicyId) : '');
      const autoSel = {};
      const autoPrices = {};
      for (const ch of res?.chargeable_items || []) {
        const key = `${ch.source_type}:${ch.source_id}`;
        if (!ch.needs_tariff_price || ch.unit_price > 0) {
          autoSel[key] = true;
        }
        autoPrices[key] = ch.unit_price > 0 ? String(ch.unit_price) : '';
      }
      setSelectedSources(autoSel);
      setCustomPrices(autoPrices);
    } catch (err) {
      setCreateError(getApiErrorMessage(err, 'Could not load visit chargeable events.'));
    } finally {
      setLoadingEvents(false);
    }
  };

  const handleAddManualLine = () => {
    const desc = newManualDesc.trim();
    const qty = Number(newManualQty || 1);
    const price = Number(newManualPrice);
    if (!desc || !Number.isInteger(qty) || qty < 1 || !Number.isFinite(price) || price <= 0) {
      setCreateError('Enter valid description, positive integer quantity, and unit price > 0 for manual item.');
      return;
    }
    setCreateError(null);
    setManualItems((prev) => [
      ...prev,
      { source_type: 'manual_service', item_type: newManualType, description: desc, quantity: qty, unit_price: price },
    ]);
    setNewManualDesc('');
    setNewManualQty('1');
    setNewManualPrice('');
  };

  const handleSubmitInvoice = async (e) => {
    e.preventDefault();
    if (!selectedVisitId) {
      setCreateError('Select a patient visit first.');
      return;
    }
    const itemsPayload = [];
    for (const ch of visitEvents?.chargeable_items || []) {
      const key = `${ch.source_type}:${ch.source_id}`;
      if (!selectedSources[key]) continue;
      const pVal = Number(customPrices[key] ?? ch.unit_price);
      if (!Number.isFinite(pVal) || pVal <= 0) {
        setCreateError(`Supply an approved positive unit price for "${ch.description}".`);
        return;
      }
      itemsPayload.push(
        canAuthorManualPrices
          ? {
              source_type: ch.source_type,
              source_id: ch.source_id,
              description: ch.description,
              quantity: ch.quantity,
              unit_price: pVal,
            }
          : {
              source_type: ch.source_type,
              source_id: ch.source_id,
              quantity: ch.quantity,
            }
      );
    }
    for (const m of manualItems) {
      itemsPayload.push(m);
    }
    if (itemsPayload.length === 0) {
      setCreateError('Select at least one chargeable event or add a valid billing line item.');
      return;
    }

    setCreating(true);
    setCreateError(null);
    try {
      const created = await createInvoice({
        visit_id: Number(selectedVisitId),
        payer_type: payerType,
        patient_insurance_id:
          ['insurance', 'shared_payment'].includes(payerType) && patientInsuranceId
            ? Number(patientInsuranceId)
            : undefined,
        discount_amount: canApplyDiscount ? Number(discountInput || 0) : 0,
        notes: invoiceNotes.trim() || undefined,
        issue_immediately: issueImmediately,
        items: itemsPayload,
      });
      setCreateOpen(false);
      navigate(`/billing/invoices/${created.invoice.id}`);
    } catch (err) {
      setCreateError(getApiErrorMessage(err, 'Failed to create invoice.'));
    } finally {
      setCreating(false);
    }
  };

  const openTariffsModal = async () => {
    setTariffsOpen(true);
    setTariffMsg(null);
    try {
      const cat = await listTariffs();
      setTariffCatalog(cat || { tariff_groups: [], services: [], drugs: [] });
      if (cat?.services?.length && !tariffForm.service_id) {
        setTariffForm((p) => ({ ...p, service_id: String(cat.services[0].id) }));
      }
    } catch (err) {
      setTariffMsg({ type: 'error', text: getApiErrorMessage(err, 'Failed to load tariff catalog.') });
    }
  };

  const handleSaveTariff = async (e) => {
    e.preventDefault();
    if (!tariffForm.service_id || !tariffForm.tariff_group_id || tariffForm.price_level1 === '') {
      setTariffMsg({ type: 'error', text: 'Select a service, tariff group, and price.' });
      return;
    }
    setSavingTariff(true);
    setTariffMsg(null);
    try {
      const updated = await upsertTariff({
        service_id: Number(tariffForm.service_id),
        tariff_group_id: Number(tariffForm.tariff_group_id),
        price_level1: Number(tariffForm.price_level1),
        price_level2: Number(tariffForm.price_level1),
        price_level3: Number(tariffForm.price_level1),
      });
      setTariffCatalog(updated);
      setTariffForm((p) => ({ ...p, price_level1: '' }));
      setTariffMsg({ type: 'success', text: 'Controlled service tariff saved cleanly.' });
    } catch (err) {
      setTariffMsg({ type: 'error', text: getApiErrorMessage(err, 'Failed to save service tariff.') });
    } finally {
      setSavingTariff(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Billing & Cashier Desk</h1>
          <p className="mt-1 text-xs text-slate-600">
            Generate traceable visit invoices from actual pharmacy dispensations and verified diagnostics, collect payments, and print receipts.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canManageTariffs && (
            <button
              type="button"
              onClick={openTariffsModal}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Settings2 className="h-4 w-4 text-slate-500" />
              Service Tariffs
            </button>
          )}
          {canCreateInvoice && (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-blue-700"
            >
              <FilePlus2 className="h-4 w-4" />
              New Visit Invoice
            </button>
          )}
          <button
            type="button"
            onClick={loadData}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-4 w-4" />
            Refresh
          </button>
        </div>
      </div>

      {feedback && (
        <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            {feedback}
          </span>
          <button type="button" onClick={() => setFeedback(null)} className="text-emerald-700">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Tabs + Filters */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => { setTab('invoices'); setPage(1); }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold ${
                tab === 'invoices' ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              <FileText className="h-3.5 w-3.5" />
              Invoices Queue
            </button>
            <button
              type="button"
              onClick={() => { setTab('payments'); setPage(1); }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold ${
                tab === 'payments' ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              <CreditCard className="h-3.5 w-3.5" />
              Payments &amp; Receipts
            </button>
            <button
              type="button"
              onClick={() => setTab('services')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold ${
                tab === 'services' ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              <Settings2 className="h-3.5 w-3.5" />
              Service Catalogue
            </button>
            <button
              type="button"
              onClick={() => setTab('shifts')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold ${
                tab === 'shifts' ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              Shifts &amp; Advances
            </button>
            <button
              type="button"
              onClick={() => setTab('inpatient')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold ${
                tab === 'inpatient' ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              Inpatient &amp; Beds
            </button>
            <button
              type="button"
              onClick={() => setTab('refunds')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold ${
                tab === 'refunds' ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              Refund Requests
            </button>
            <button
              type="button"
              onClick={() => setTab('authorization')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold ${
                tab === 'authorization' ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              Payment Authorization
            </button>
          </div>
        </div>

        {(tab === 'invoices' || tab === 'payments') && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <div className="relative sm:col-span-2">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(1); }}
              placeholder={tab === 'invoices' ? 'Search invoice #, patient name, patient #, or visit #...' : 'Search receipt #, invoice #, patient, or payment reference...'}
              className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-xs"
            />
          </div>

          {tab === 'invoices' ? (
            <>
              <select
                value={statusFilter}
                onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
              >
                <option value="">All Statuses</option>
                <option value="draft">Draft</option>
                <option value="issued">Issued</option>
                <option value="pending">Pending</option>
                <option value="partial">Partially Paid</option>
                <option value="paid">Paid</option>
                <option value="cancelled">Cancelled</option>
              </select>
              <div className="flex items-center gap-2">
                <select
                  value={payerFilter}
                  onChange={(e) => { setPayerFilter(e.target.value); setPage(1); }}
                  className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                >
                  <option value="">All Payers</option>
                  {Object.entries(PAYER_TYPE_LABELS).map(([k, lbl]) => (
                    <option key={k} value={k}>{lbl}</option>
                  ))}
                </select>
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-700 whitespace-nowrap">
                  <input
                    type="checkbox"
                    checked={outstandingOnly}
                    onChange={(e) => { setOutstandingOnly(e.target.checked); setPage(1); }}
                  />
                  Unpaid Only
                </label>
              </div>
            </>
          ) : (
            <>
              <select
                value={payMethodFilter}
                onChange={(e) => { setPayMethodFilter(e.target.value); setPage(1); }}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
              >
                <option value="">All Methods</option>
                {PAYMENT_METHOD_OPTIONS.map((m) => (
                  <option key={m.value} value={m.value}>{m.label}</option>
                ))}
              </select>
              <select
                value={payStatusFilter}
                onChange={(e) => { setPayStatusFilter(e.target.value); setPage(1); }}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
              >
                <option value="">All States</option>
                <option value="recorded">Recorded</option>
                <option value="reversed">Reversed</option>
              </select>
            </>
          )}
        </div>
        )}
      </div>

      {error && <ErrorState title="Could not load billing data" message={error} onRetry={loadData} />}

      {tab === 'services' ? (
        <ServiceCatalogPanel canManageTariffs={canManageTariffs} onFeedback={setFeedback} />
      ) : tab === 'shifts' ? (
        <ShiftsAndAdvancesPanel
          user={user}
          canManageShifts={hasPermission(user, 'finance.shifts.manage')}
          canCollectPayment={hasPermission(user, 'finance.payments.collect')}
          canReviewShifts={hasAnyPermission(user, ['finance.approve', 'billing.manage'])}
          onFeedback={setFeedback}
        />
      ) : tab === 'authorization' ? (
        <PaymentAuthorizationQueuePanel onChanged={loadData} />
      ) : tab === 'refunds' ? (
        <RefundRequestsPanel />
      ) : tab === 'inpatient' ? (
        <InpatientBedsPanel
          canManageTariffs={canManageTariffs}
          canApproveClearance={hasAnyPermission(user, ['billing.clearance.approve', 'finance.payments.approve'])}
          onFeedback={setFeedback}
        />
      ) : loading ? (
        <LoadingSpinner label="Loading financial records..." />
      ) : tab === 'invoices' ? (
        <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
          {invData.invoices.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              No invoices matched your active filters.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 font-semibold uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Invoice / Visit</th>
                    <th className="px-4 py-3">Patient</th>
                    <th className="px-4 py-3">Payer</th>
                    <th className="px-4 py-3 text-right">Total</th>
                    <th className="px-4 py-3 text-right">Collected</th>
                    <th className="px-4 py-3 text-right">Outstanding</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {invData.invoices.map((inv) => {
                    const sBadge = getInvoiceStatusBadgeProps(inv.status);
                    return (
                      <tr key={inv.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <Link to={`/billing/invoices/${inv.id}`} className="font-mono font-semibold text-blue-700 hover:underline">
                            {inv.invoice_no}
                          </Link>
                          <p className="text-[11px] text-slate-500">
                            {inv.visit_no} · {formatDateTime(inv.created_at)}
                          </p>
                        </td>
                        <td className="px-4 py-3">
                          <p className="font-medium text-slate-900">{inv.patient_name}</p>
                          <p className="font-mono text-[11px] text-slate-500">{inv.patient_no}</p>
                        </td>
                        <td className="px-4 py-3">
                          <span className="text-slate-700">{PAYER_TYPE_LABELS[inv.payer_type] || inv.payer_type}</span>
                          {inv.insurer_name && (
                            <p className="text-[11px] text-blue-700">{inv.insurer_name}</p>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right font-semibold text-slate-900">{formatRwf(inv.total_amount)}</td>
                        <td className="px-4 py-3 text-right text-emerald-700 font-medium">{formatRwf(inv.paid_total)}</td>
                        <td className="px-4 py-3 text-right font-semibold text-amber-700">{formatRwf(inv.outstanding_balance)}</td>
                        <td className="px-4 py-3">
                          <StatusBadge label={sBadge.label} tone={sBadge.tone} />
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <Link
                            to={`/billing/invoices/${inv.id}`}
                            className="inline-flex items-center rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 font-semibold text-blue-700 hover:bg-blue-100"
                          >
                            {hasPermission(user, 'finance.payments.collect') && !['paid', 'cancelled', 'draft'].includes(inv.status)
                              ? 'Open / Collect'
                              : 'Open Invoice'}
                          </Link>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <Pagination {...extractPaginationProps(invData.pagination)} onPageChange={setPage} />
        </div>
      ) : (
        <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
          {payData.payments.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              No payment receipts matched your active filters.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 font-semibold uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Receipt #</th>
                    <th className="px-4 py-3">Invoice / Patient</th>
                    <th className="px-4 py-3">Method / Reference</th>
                    <th className="px-4 py-3 text-right">Amount</th>
                    <th className="px-4 py-3">Cashier</th>
                    <th className="px-4 py-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {payData.payments.map((pay) => (
                    <tr key={pay.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                        {pay.receipt_no || `#${pay.id}`}
                        <p className="font-sans font-normal text-[11px] text-slate-500">{formatDateTime(pay.paid_at)}</p>
                      </td>
                      <td className="px-4 py-3">
                        <Link to={`/billing/invoices/${pay.invoice_id}`} className="font-mono font-semibold text-blue-700 hover:underline">
                          {pay.invoice_no}
                        </Link>
                        <p className="text-slate-700">{pay.patient_name} ({pay.patient_no})</p>
                      </td>
                      <td className="px-4 py-3">
                        <span className="uppercase font-semibold text-slate-700">{pay.method}</span>
                        {pay.payment_reference && <p className="font-mono text-[11px] text-slate-500">Ref: {pay.payment_reference}</p>}
                      </td>
                      <td className="px-4 py-3 text-right font-semibold text-slate-900">{formatRwf(pay.amount)}</td>
                      <td className="px-4 py-3 text-slate-700">{pay.received_by_name || 'Cashier'}</td>
                      <td className="px-4 py-3">
                        <StatusBadge
                          label={pay.status === 'reversed' ? 'Reversed' : 'Recorded'}
                          tone={pay.status === 'reversed' ? 'red' : 'emerald'}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Pagination {...extractPaginationProps(payData.pagination)} onPageChange={setPage} />
        </div>
      )}

      {/* New Visit Invoice Modal */}
      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-3xl rounded-xl bg-white p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between border-b border-slate-200 pb-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">Create Visit-Linked Invoice</h2>
                <p className="text-xs text-slate-500">
                  Charges pull strictly from unbilled pharmacy dispensations, verified/released diagnostics, and finalized consultations.
                </p>
              </div>
              <button type="button" onClick={() => setCreateOpen(false)} className="rounded p-1 text-slate-400 hover:text-slate-700">
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitInvoice} className="space-y-4 text-xs">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 items-end">
                <div className="sm:col-span-2">
                  <label htmlFor="inv-visit" className="block font-medium text-slate-700 mb-1">
                    Select Visit *
                  </label>
                  <select
                    id="inv-visit"
                    value={selectedVisitId}
                    onChange={(e) => {
                      setSelectedVisitId(e.target.value);
                      if (e.target.value) handleLoadVisitEvents(e.target.value);
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                  >
                    <option value="">— Choose a patient visit —</option>
                    {recentVisits.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.visit_no} · {v.patient_name} ({v.patient_no}) · {v.status}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  disabled={!selectedVisitId || loadingEvents}
                  onClick={() => handleLoadVisitEvents()}
                  className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-60"
                >
                  {loadingEvents ? 'Loading Events...' : 'Load Chargeable Events'}
                </button>
              </div>

              {visitEvents && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">
                      Patient: {visitEvents.visit.patient_name} ({visitEvents.visit.patient_no})
                    </span>
                    <span className="text-slate-600">
                      Visit Payer: <strong>{PAYER_TYPE_LABELS[visitEvents.visit.payer_type]}</strong>
                      {visitEvents.active_policy ? ` · Policy ${visitEvents.active_policy.insurer_name} (${visitEvents.active_policy.copay_percent}% copay)` : ''}
                    </span>
                  </div>

                  {visitEvents.chargeable_items.length === 0 ? (
                    <p className="text-slate-500 italic">
                      No unbilled pending services, prescriptions, diagnostics, or consultations on this visit. You may still add an approved manual service charge below.
                    </p>
                  ) : (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] text-slate-600 px-1">
                        <span>Select the specific billable service(s) to invoice now (each service clears independently):</span>
                        <div className="space-x-2">
                          <button
                            type="button"
                            onClick={() => {
                              const all = {};
                              for (const ch of visitEvents.chargeable_items) {
                                all[`${ch.source_type}:${ch.source_id}`] = true;
                              }
                              setSelectedSources(all);
                            }}
                            className="font-semibold text-blue-600 hover:underline"
                          >
                            Select All
                          </button>
                          <button
                            type="button"
                            onClick={() => setSelectedSources({})}
                            className="font-semibold text-slate-600 hover:underline"
                          >
                            Clear All
                          </button>
                        </div>
                      </div>
                      <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
                      {visitEvents.chargeable_items.map((ch) => {
                        const key = `${ch.source_type}:${ch.source_id}`;
                        return (
                          <div key={key} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2">
                            <label className="flex items-center gap-2 flex-1 min-w-[220px]">
                              <input
                                type="checkbox"
                                checked={Boolean(selectedSources[key])}
                                onChange={(e) => setSelectedSources((p) => ({ ...p, [key]: e.target.checked }))}
                              />
                              <div>
                                <p className="font-medium text-slate-900">{ch.description}</p>
                                <p className="text-[11px] text-slate-500">{ch.item_type.toUpperCase()} · Qty {ch.quantity} · {ch.meta}</p>
                              </div>
                            </label>
                            <div className="flex items-center gap-2">
                              <span className="text-[11px] text-slate-500">Unit (RWF):</span>
                                <input
                                  type="number"
                                  min="0"
                                  step="0.01"
                                  disabled={!canAuthorManualPrices}
                                  readOnly={!canAuthorManualPrices}
                                  value={customPrices[key] ?? ''}
                                  onChange={(e) => setCustomPrices((p) => ({ ...p, [key]: e.target.value }))}
                                  placeholder={ch.needs_tariff_price ? 'Set price' : ''}
                                  className="w-28 rounded border border-slate-300 px-2 py-1 text-right text-xs disabled:bg-slate-100 disabled:text-slate-600"
                                />
                            </div>
                          </div>
                        );
                      })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Optional manual line addition (restricted to billing/finance invoice authors, hidden from cashier-only checkout) */}
              {canAuthorManualPrices && (
              <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                <p className="font-semibold text-slate-800">Add Approved Hospital / Consultation Line Item</p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-5 items-center">
                  <select
                    value={newManualType}
                    onChange={(e) => setNewManualType(e.target.value)}
                    className="rounded border border-slate-300 bg-white px-2 py-1.5"
                  >
                    <option value="consultation">Consultation</option>
                    <option value="service">Other Service</option>
                    <option value="procedure">Procedure</option>
                  </select>
                  <input
                    type="text"
                    value={newManualDesc}
                    onChange={(e) => setNewManualDesc(e.target.value)}
                    placeholder="Service description"
                    className="sm:col-span-2 rounded border border-slate-300 px-2.5 py-1.5"
                  />
                  <input
                    type="number"
                    min="1"
                    value={newManualQty}
                    onChange={(e) => setNewManualQty(e.target.value)}
                    placeholder="Qty"
                    className="rounded border border-slate-300 px-2 py-1.5"
                  />
                  <div className="flex gap-1">
                    <input
                      type="number"
                      min="1"
                      step="0.01"
                      value={newManualPrice}
                      onChange={(e) => setNewManualPrice(e.target.value)}
                      placeholder="Unit RWF"
                      className="w-full rounded border border-slate-300 px-2 py-1.5"
                    />
                    <button
                      type="button"
                      onClick={handleAddManualLine}
                      className="rounded bg-slate-800 px-2.5 py-1.5 text-white hover:bg-slate-900"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                {manualItems.length > 0 && (
                  <ul className="space-y-1 pt-1">
                    {manualItems.map((m, idx) => (
                      <li key={idx} className="flex items-center justify-between rounded bg-slate-50 px-2.5 py-1">
                        <span>{m.description} ({m.quantity} × {formatRwf(m.unit_price)})</span>
                        <button
                          type="button"
                          onClick={() => setManualItems((prev) => prev.filter((_, i) => i !== idx))}
                          className="text-red-600 hover:underline"
                        >
                          Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Payer Category</label>
                  <select
                    value={payerType}
                    onChange={(e) => setPayerType(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
                  >
                    {Object.entries(PAYER_TYPE_LABELS).map(([k, lbl]) => (
                      <option key={k} value={k}>{lbl}</option>
                    ))}
                  </select>
                </div>
                {(payerType === 'insurance' || payerType === 'shared_payment') && (
                  <div className="sm:col-span-2">
                    <label htmlFor="inv-policy" className="block font-medium text-slate-700 mb-1">
                      Patient Insurance Policy *
                    </label>
                    <select
                      id="inv-policy"
                      value={patientInsuranceId}
                      onChange={(e) => setPatientInsuranceId(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
                    >
                      <option value="">
                        {(visitEvents?.patient_policies || []).length === 0
                          ? 'No active policy found — register on /insurance first'
                          : '— Select patient insurance policy —'}
                      </option>
                      {(visitEvents?.patient_policies || []).map((pol) => (
                        <option key={pol.id} value={pol.id}>
                          {pol.insurer_name} · {pol.card_number || `#${pol.id}`} ({pol.copay_percent}% copay · {pol.eligibility_status})
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                {canApplyDiscount && (
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Authorized Discount (RWF)</label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={discountInput}
                      onChange={(e) => setDiscountInput(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2"
                    />
                  </div>
                )}
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Billing Notes</label>
                  <input
                    type="text"
                    value={invoiceNotes}
                    onChange={(e) => setInvoiceNotes(e.target.value)}
                    placeholder="Optional billing note..."
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-slate-700">
                <input
                  type="checkbox"
                  checked={issueImmediately}
                  onChange={(e) => setIssueImmediately(e.target.checked)}
                />
                Issue invoice immediately (ready for payment collection)
              </label>

              {createError && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-red-700">{createError}</p>}

              <div className="flex flex-wrap justify-between items-center gap-2 border-t border-slate-200 pt-3">
                {selectedVisitId && (
                  <button
                    type="button"
                    disabled={creating}
                    onClick={async () => {
                      setCreating(true);
                      setCreateError(null);
                      try {
                        const res = await autoGenerateVisitInvoice(Number(selectedVisitId), {
                          payer_type: payerType,
                          patient_insurance_id: ['insurance', 'shared_payment'].includes(payerType) && patientInsuranceId ? Number(patientInsuranceId) : undefined,
                          discount_amount: canApplyDiscount && discountInput ? Number(discountInput) : 0,
                          notes: invoiceNotes.trim() || undefined,
                          issue_immediately: issueImmediately,
                        });
                        setCreateOpen(false);
                        setFeedback(`Auto-generated invoice ${res.invoice?.invoice_no} from visit billing events.`);
                        await loadData();
                      } catch (err) {
                        setCreateError(err?.response?.data?.error?.message || err?.message || 'Auto-invoice failed.');
                      } finally {
                        setCreating(false);
                      }
                    }}
                    className="rounded-lg border border-emerald-300 bg-emerald-50 px-3.5 py-2 font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-60"
                  >
                    Auto-Generate from Billing Events
                  </button>
                )}
                <div className="flex gap-2 ml-auto">
                <button type="button" onClick={() => setCreateOpen(false)} className="rounded-lg border border-slate-300 px-4 py-2 font-medium text-slate-700">
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="rounded-lg bg-blue-600 px-4 py-2 font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                >
                  {creating ? 'Creating...' : issueImmediately ? 'Create & Issue Invoice' : 'Save Draft Invoice'}
                </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Controlled Tariffs Modal */}
      {tariffsOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-2xl rounded-xl bg-white p-6 shadow-xl space-y-4 max-h-[85vh] overflow-y-auto">
            <div className="flex items-start justify-between border-b border-slate-200 pb-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">Controlled Service Tariff Configuration</h2>
                <p className="text-xs text-slate-500">
                  Configure facility-approved tariffs per service and tariff group (note: baseline services have no pre-seeded official tariffs).
                </p>
              </div>
              <button type="button" onClick={() => setTariffsOpen(false)} className="rounded p-1 text-slate-400 hover:text-slate-700">
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveTariff} className="grid grid-cols-1 gap-3 sm:grid-cols-4 items-end text-xs">
              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-700 mb-1">Hospital Service</label>
                <select
                  value={tariffForm.service_id}
                  onChange={(e) => setTariffForm((p) => ({ ...p, service_id: e.target.value }))}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
                >
                  {tariffCatalog.services.map((s) => (
                    <option key={s.id} value={s.id}>{s.name} ({s.service_type})</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Tariff Group</label>
                <select
                  value={tariffForm.tariff_group_id}
                  onChange={(e) => setTariffForm((p) => ({ ...p, tariff_group_id: e.target.value }))}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
                >
                  {tariffCatalog.tariff_groups.map((t) => (
                    <option key={t.id} value={t.id}>{t.code}</option>
                  ))}
                </select>
              </div>
              <div className="flex gap-2">
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={tariffForm.price_level1}
                  onChange={(e) => setTariffForm((p) => ({ ...p, price_level1: e.target.value }))}
                  placeholder="RWF"
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                />
                <button
                  type="submit"
                  disabled={savingTariff}
                  className="rounded-lg bg-blue-600 px-3 py-2 font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                >
                  Save
                </button>
              </div>
            </form>

            {tariffMsg && (
              <p className={`rounded-lg px-3 py-2 text-xs ${tariffMsg.type === 'error' ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-700'}`}>
                {tariffMsg.text}
              </p>
            )}

            <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 text-xs">
              {tariffCatalog.services.map((s) => (
                <div key={s.id} className="px-3 py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-semibold text-slate-900">{s.name}</p>
                    <p className="text-[11px] text-slate-500">{s.service_type.toUpperCase()} · {s.rhic_code}</p>
                  </div>
                  <div className="text-right">
                    {s.prices.length === 0 ? (
                      <span className="text-amber-700 italic">No tariff configured</span>
                    ) : (
                      s.prices.map((pr) => (
                        <span key={pr.tariff_group_id} className="ml-2 inline-block rounded bg-slate-100 px-2 py-0.5 font-mono">
                          {pr.tariff_code}: {formatNumber(pr.price_level1)} RWF
                        </span>
                      ))
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
