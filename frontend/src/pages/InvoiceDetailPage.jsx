import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  CheckCircle2,
  CreditCard,
  FileCheck2,
  Printer,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasAnyPermission, hasPermission } from '../utils/permissions';
import {
  adjustInvoice,
  allocateDeposit,
  cancelInvoice,
  createClaim,
  createRefundRequest,
  getInvoiceDetail,
  issueInvoice,
  listDeposits,
  recordPayment,
  reversePayment,
} from '../services/billingService';
import RefundRequestsPanel from '../components/billing/RefundRequestsPanel';
import StatusBadge from '../components/common/StatusBadge';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import ConfirmationModal from '../components/common/ConfirmationModal';
import { formatDateTime, formatNumber, formatRwf } from '../utils/formatters';
import {
  PAYER_TYPE_LABELS,
  PAYMENT_METHOD_OPTIONS,
  generatePaymentRequestId,
  getClaimStatusBadgeProps,
  getInvoiceStatusBadgeProps,
  validatePaymentForm,
  validateReasonInput,
} from '../utils/billingHelpers';

function getApiErrorMessage(err, fallback) {
  return err?.response?.data?.error?.message || err?.message || fallback;
}

export default function InvoiceDetailPage() {
  const { id } = useParams();
  const { user } = useAuth();

  const canIssue = hasAnyPermission(user, ['finance.invoices.create', 'billing.manage', 'finance.approve']);
  const canCollectPayment = hasPermission(user, 'finance.payments.collect');
  const canApproveFinance = hasAnyPermission(user, ['finance.approve', 'billing.manage']);
  const canRefund = hasAnyPermission(user, ['finance.payments.collect', 'finance.refunds.manage', 'finance.approve', 'billing.manage']);
  const canSubmitClaim = hasAnyPermission(user, ['insurance.claims.manage', 'billing.manage']);

  const [detail, setDetail] = useState(null);
  const [activeDeposits, setActiveDeposits] = useState([]);
  const [selectedDepositId, setSelectedDepositId] = useState('');
  const [depositAllocAmt, setDepositAllocAmt] = useState('');
  const [refundTarget, setRefundTarget] = useState(null);
  const [refundForm, setRefundForm] = useState({
    amount: '',
    method: 'cash',
    reason: '',
    supporting_info: '',
    is_exceptional: false,
  });
  const [refundRefreshKey, setRefundRefreshKey] = useState(0);
  const [refundError, setRefundError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [busyAction, setBusyAction] = useState('');

  // Payment form
  const [payType, setPayType] = useState('patient');
  const [claimIdInput, setClaimIdInput] = useState('');
  const [method, setMethod] = useState('cash');
  const [amountInput, setAmountInput] = useState('');
  const [payRef, setPayRef] = useState('');
  const [payNotes, setPayNotes] = useState('');
  const [itemAllocations, setItemAllocations] = useState({});
  const [clientReqId, setClientReqId] = useState(() => generatePaymentRequestId());

  // Reversal & Cancel & Adjustment modals
  const [reverseTarget, setReverseTarget] = useState(null);
  const [reverseError, setReverseError] = useState(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelError, setCancelError] = useState(null);
  const [adjOpen, setAdjOpen] = useState(false);
  const [adjForm, setAdjForm] = useState({ adjustment_type: 'credit_note', amount: '', reason: '' });
  const [adjError, setAdjError] = useState(null);

  // Submit claim state
  const [claimOpen, setClaimOpen] = useState(false);
  const [claimForm, setClaimForm] = useState({ claimed_amount: '', claim_reference: '', submission_notes: '' });
  const [claimError, setClaimError] = useState(null);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getInvoiceDetail(id);
      setDetail(data);
      const inv = data?.invoice;
      if (inv) {
        const defaultMax = inv.patient_balance > 0 ? inv.patient_balance : inv.outstanding_balance;
        setAmountInput(defaultMax > 0 ? String(defaultMax) : '');
        const depRes = await listDeposits({ patient_id: inv.patient_id, status: 'active' }).catch(() => ({ deposits: [] }));
        const actDeps = (depRes?.deposits || []).filter((d) => d.available_balance > 0);
        setActiveDeposits(actDeps);
        if (actDeps.length > 0) {
          setSelectedDepositId(String(actDeps[0].id));
          setDepositAllocAmt(String(Math.min(actDeps[0].available_balance, Math.max(0, inv.patient_balance || inv.outstanding_balance))));
        }
      }
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load invoice details.'));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    loadDetail();
  }, [loadDetail]);

  const applyUpdated = (data, msg) => {
    setDetail(data);
    setActionError(null);
    setFeedback(msg);
    const inv = data?.invoice;
    if (inv) {
      const rem = payType === 'insurance' ? inv.insurance_balance : inv.patient_balance || inv.outstanding_balance;
      setAmountInput(rem > 0 ? String(rem) : '');
    }
  };

  const handleIssue = async () => {
    setBusyAction('issue');
    setActionError(null);
    try {
      const updated = await issueInvoice(id, {});
      applyUpdated(updated, `Invoice ${updated.invoice.invoice_no} issued for payment collection.`);
    } catch (err) {
      setActionError(getApiErrorMessage(err, 'Failed to issue invoice.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleRecordPayment = async (e) => {
    e.preventDefault();
    const inv = detail?.invoice;
    if (!inv) return;

    const approvedClaim = (detail?.claims || []).find((c) => Number(c.id) === Number(claimIdInput));
    const maxPayable =
      payType === 'insurance'
        ? approvedClaim
          ? Math.min(inv.insurance_balance, Math.max(0, approvedClaim.approved_amount - approvedClaim.paid_amount))
          : inv.insurance_balance
        : inv.insurance_amount > 0 && ['insurance', 'shared_payment'].includes(inv.payer_type)
          ? inv.patient_balance
          : inv.outstanding_balance;

    const check = validatePaymentForm({
      amount: amountInput,
      maxPayable,
      method,
      payment_type: payType,
      claim_id: claimIdInput || null,
    });
    if (!check.valid) {
      setActionError(check.error);
      return;
    }

    const allocEntries = Object.entries(itemAllocations)
      .map(([itemId, val]) => ({ invoice_item_id: Number(itemId), amount: Number(val) }))
      .filter((a) => Number.isFinite(a.amount) && a.amount > 0);
    const allocSum = allocEntries.reduce((s, a) => s + a.amount, 0);
    if (allocSum > check.amount + 0.001) {
      setActionError(`Total item allocations (${formatRwf(allocSum)}) cannot exceed payment amount (${formatRwf(check.amount)}).`);
      return;
    }

    setBusyAction('pay');
    setActionError(null);
    try {
      const updated = await recordPayment(id, {
        payment_type: payType,
        claim_id: payType === 'insurance' && claimIdInput ? Number(claimIdInput) : undefined,
        amount: check.amount,
        method,
        payment_reference: payRef.trim() || undefined,
        notes: payNotes.trim() || undefined,
        client_request_id: clientReqId,
        item_allocations: payType !== 'insurance' && allocEntries.length > 0 ? allocEntries : undefined,
      });
      setPayRef('');
      setPayNotes('');
      setItemAllocations({});
      setClientReqId(generatePaymentRequestId());
      applyUpdated(updated, `Recorded receipt ${updated.payment?.receipt_no || ''} (${formatRwf(check.amount)}).`);
    } catch (err) {
      setActionError(getApiErrorMessage(err, 'Failed to record payment.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleConfirmReversePayment = async (reason) => {
    if (!reverseTarget) return;
    const check = validateReasonInput(reason, 'Reversal reason');
    if (!check.valid) {
      setReverseError(check.error);
      return;
    }
    setBusyAction('reverse');
    setReverseError(null);
    try {
      const updated = await reversePayment(reverseTarget.id, { reason: check.reason });
      setReverseTarget(null);
      applyUpdated(updated, `Payment ${reverseTarget.receipt_no || `#${reverseTarget.id}`} reversed cleanly.`);
    } catch (err) {
      setReverseError(getApiErrorMessage(err, 'Failed to reverse payment.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleAllocateDeposit = async (e) => {
    e.preventDefault();
    if (!selectedDepositId) return;
    setBusyAction('allocate-dep');
    setActionError(null);
    try {
      const updated = await allocateDeposit(Number(selectedDepositId), {
        invoice_id: Number(id),
        amount: depositAllocAmt ? Number(depositAllocAmt) : undefined,
      });
      await loadDetail();
      setFeedback(`Allocated advance deposit receipt ${updated.payment?.receipt_no || ''}.`);
    } catch (err) {
      setActionError(getApiErrorMessage(err, 'Failed to allocate deposit.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleSubmitRefund = async (e) => {
    e.preventDefault();
    if (!refundTarget) return;
    setBusyAction('refund');
    setRefundError(null);
    try {
      const created = await createRefundRequest({
        payment_id: refundTarget.id,
        invoice_id: Number(id),
        amount: refundForm.amount ? Number(refundForm.amount) : undefined,
        method: refundForm.method,
        reason: refundForm.reason.trim(),
        supporting_info: refundForm.supporting_info?.trim() || undefined,
        is_exceptional: Boolean(refundForm.is_exceptional),
        client_request_id: generatePaymentRequestId(),
      });
      setRefundTarget(null);
      setRefundRefreshKey((k) => k + 1);
      setFeedback(
        `Submitted refund request ${created?.refund_request?.request_no || ''} for Director of Finance approval.`
      );
    } catch (err) {
      setRefundError(getApiErrorMessage(err, 'Failed to submit refund request.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleConfirmCancelInvoice = async (reason) => {
    const check = validateReasonInput(reason, 'Cancellation reason');
    if (!check.valid) {
      setCancelError(check.error);
      return;
    }
    setBusyAction('cancel-inv');
    setCancelError(null);
    try {
      const updated = await cancelInvoice(id, { reason: check.reason });
      setCancelOpen(false);
      applyUpdated(updated, `Invoice ${updated.invoice.invoice_no} cancelled cleanly.`);
    } catch (err) {
      setCancelError(getApiErrorMessage(err, 'Failed to cancel invoice.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleSubmitAdjustment = async (e) => {
    e.preventDefault();
    const rCheck = validateReasonInput(adjForm.reason, 'Adjustment reason');
    const amt = Number(adjForm.amount);
    if (!rCheck.valid || !Number.isFinite(amt) || amt <= 0) {
      setAdjError(rCheck.valid ? 'Enter adjustment amount > 0.' : rCheck.error);
      return;
    }
    setBusyAction('adjust');
    setAdjError(null);
    try {
      const updated = await adjustInvoice(id, {
        adjustment_type: adjForm.adjustment_type,
        amount: amt,
        reason: rCheck.reason,
      });
      setAdjOpen(false);
      setAdjForm({ adjustment_type: 'credit_note', amount: '', reason: '' });
      applyUpdated(updated, 'Authorized invoice adjustment recorded cleanly.');
    } catch (err) {
      setAdjError(getApiErrorMessage(err, 'Failed to record adjustment.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleSubmitClaim = async (e) => {
    e.preventDefault();
    setBusyAction('claim');
    setClaimError(null);
    try {
      await createClaim({
        invoice_id: Number(id),
        claimed_amount: claimForm.claimed_amount ? Number(claimForm.claimed_amount) : undefined,
        claim_reference: claimForm.claim_reference.trim() || undefined,
        submission_notes: claimForm.submission_notes.trim() || undefined,
      });
      setClaimOpen(false);
      setClaimForm({ claimed_amount: '', claim_reference: '', submission_notes: '' });
      await loadDetail();
      setFeedback('Insurance claim submitted cleanly.');
    } catch (err) {
      setClaimError(getApiErrorMessage(err, 'Failed to submit insurance claim.'));
    } finally {
      setBusyAction('');
    }
  };

  if (loading) {
    return <LoadingSpinner label="Loading invoice workspace..." />;
  }
  if (error && !detail?.invoice) {
    return (
      <div className="space-y-4">
        <Link to="/billing" className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-600 hover:underline">
          <ArrowLeft className="h-4 w-4" /> Back to Billing & Cashier Desk
        </Link>
        <ErrorState title="Could not load invoice" message={error} onRetry={loadDetail} />
      </div>
    );
  }

  const inv = detail?.invoice;
  const items = detail?.items || [];
  const payments = detail?.payments || [];
  const claims = detail?.claims || [];
  const adjustments = detail?.adjustments || [];
  const auditHistory = detail?.audit_history || [];
  if (!inv) return null;

  const badge = getInvoiceStatusBadgeProps(inv.status);
  const payableClaims = claims.filter((c) => ['approved', 'partially_approved', 'partially_settled'].includes(c.status));
  const hasRecordedPayments = payments.some((p) => p.status === 'recorded');
  const canTakePayment =
    canCollectPayment &&
    !['draft', 'cancelled', 'paid'].includes(inv.status) &&
    inv.outstanding_balance > 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between print:hidden">
        <div>
          <div className="flex flex-wrap items-center gap-3 text-xs font-medium text-blue-600 mb-1">
            <Link to="/billing" className="inline-flex items-center gap-1 hover:underline">
              <ArrowLeft className="h-3.5 w-3.5" /> Billing & Cashier Desk
            </Link>
            <span className="text-slate-300">|</span>
            <Link to={`/patients/${inv.patient_id}`} className="hover:underline">
              Patient Profile ({inv.patient_no})
            </Link>
            <span className="text-slate-300">|</span>
            <Link to={`/visits/${inv.visit_id}`} className="hover:underline">
              Visit ({inv.visit_no})
            </Link>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-bold text-slate-900">Invoice {inv.invoice_no}</h1>
            <StatusBadge label={badge.label} tone={badge.tone} />
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Patient: {inv.patient_name} · {PAYER_TYPE_LABELS[inv.payer_type] || inv.payer_type}
            {inv.insurer_name ? ` (${inv.insurer_name})` : ''} · Created {formatDateTime(inv.created_at)}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {inv.status === 'draft' && canIssue && (
            <button
              type="button"
              disabled={busyAction === 'issue'}
              onClick={handleIssue}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
            >
              <FileCheck2 className="h-4 w-4" /> Issue Invoice
            </button>
          )}
          {!['draft', 'cancelled'].includes(inv.status) && canApproveFinance && (
            <button
              type="button"
              onClick={() => { setAdjError(null); setAdjOpen(true); }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
            >
              Credit / Adjustment
            </button>
          )}
          {canSubmitClaim && !['draft', 'cancelled'].includes(inv.status) && inv.insurance_amount > 0 && (
            <button
              type="button"
              onClick={() => {
                setClaimError(null);
                setClaimForm({ claimed_amount: String(inv.insurance_amount), claim_reference: '', submission_notes: '' });
                setClaimOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-100"
            >
              <ShieldCheck className="h-4 w-4" /> Submit Claim
            </button>
          )}
          {canApproveFinance && !hasRecordedPayments && inv.status !== 'cancelled' && (
            <button
              type="button"
              onClick={() => { setCancelError(null); setCancelOpen(true); }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-100"
            >
              <XCircle className="h-4 w-4" /> Cancel Invoice
            </button>
          )}
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <Printer className="h-4 w-4" /> Print Invoice / Receipt
          </button>
          <button
            type="button"
            onClick={loadDetail}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
      </div>

      {feedback && (
        <div role="status" className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800 print:hidden">
          <span className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4 text-emerald-600" /> {feedback}</span>
          <button type="button" onClick={() => setFeedback(null)}><X className="h-4 w-4" /></button>
        </div>
      )}
      {actionError && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800 print:hidden">{actionError}</div>
      )}
      {inv.status === 'cancelled' && inv.cancellation_reason && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-900">
          <strong>Cancelled Invoice:</strong> {inv.cancellation_reason}
          {inv.cancelled_by_name && ` — by ${inv.cancelled_by_name}`}
        </div>
      )}

      {/* Totals Summary Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-[11px] font-medium text-slate-500">Net Total Billed</p>
          <p className="mt-1 text-base font-bold text-slate-900">{formatRwf(inv.total_amount)}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-[11px] font-medium text-slate-500">Patient Share</p>
          <p className="mt-1 text-base font-bold text-slate-900">{formatRwf(inv.patient_amount)}</p>
          <p className="text-[11px] text-slate-500">Paid: {formatRwf(inv.paid_patient)}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-[11px] font-medium text-slate-500">Insurance Share</p>
          <p className="mt-1 text-base font-bold text-blue-700">{formatRwf(inv.insurance_amount)}</p>
          <p className="text-[11px] text-slate-500">Settled: {formatRwf(inv.paid_insurance)}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-[11px] font-medium text-slate-500">Collected To Date</p>
          <p className="mt-1 text-base font-bold text-emerald-700">{formatRwf(inv.paid_total)}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <p className="text-[11px] font-medium text-slate-500">Outstanding Balance</p>
          <p className="mt-1 text-base font-bold text-amber-700">{formatRwf(inv.outstanding_balance)}</p>
        </div>
      </div>

      {/* Line Items Table */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        <div className="border-b border-slate-200 bg-slate-50 px-5 py-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">Itemized Charges ({items.length})</h2>
          {inv.discount_amount > 0 && (
            <span className="text-xs text-slate-600">Discount Applied: -{formatRwf(inv.discount_amount)}</span>
          )}
        </div>
        <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
          <thead className="bg-slate-50 font-semibold uppercase text-slate-500">
            <tr>
              <th className="px-4 py-3">Category / Traceability</th>
              <th className="px-4 py-3">Description</th>
              <th className="px-4 py-3 text-right">Qty</th>
              <th className="px-4 py-3 text-right">Unit Price</th>
              <th className="px-4 py-3 text-right">Insurer Share</th>
              <th className="px-4 py-3 text-right">Patient Share</th>
              <th className="px-4 py-3 text-right">Line Total</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {items.map((it) => (
              <tr key={it.id}>
                <td className="px-4 py-2.5 text-slate-600">
                  <span className="uppercase font-semibold">{it.item_type}</span>
                  {it.dispensation_id && <span className="ml-1.5 font-mono text-[11px]">[Disp #{it.dispensation_id}]</span>}
                  {it.service_order_id && <span className="ml-1.5 font-mono text-[11px]">[Order #{it.service_order_id}]</span>}
                  {it.consultation_id && <span className="ml-1.5 font-mono text-[11px]">[Consult #{it.consultation_id}]</span>}
                </td>
                <td className="px-4 py-2.5 font-medium text-slate-900">{it.description}</td>
                <td className="px-4 py-2.5 text-right">{formatNumber(it.quantity)}</td>
                <td className="px-4 py-2.5 text-right">{formatRwf(it.unit_price)}</td>
                <td className="px-4 py-2.5 text-right text-blue-700">{formatRwf(it.insurance_share || 0)}</td>
                <td className="px-4 py-2.5 text-right text-slate-700">{formatRwf(it.patient_share ?? it.line_total)}</td>
                <td className="px-4 py-2.5 text-right font-semibold text-slate-900">{formatRwf(it.line_total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Allocate Patient Deposit if active balance available */}
      {canCollectPayment && activeDeposits.length > 0 && (inv.patient_balance > 0 || inv.outstanding_balance > 0) && !['draft', 'cancelled', 'paid'].includes(inv.status) && (
        <form onSubmit={handleAllocateDeposit} className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 flex flex-wrap items-end gap-3 text-xs print:hidden">
          <div className="flex-1 min-w-52">
            <label className="block font-semibold text-emerald-900 mb-1">Allocate Available Patient Advance Deposit</label>
            <select value={selectedDepositId} onChange={(e) => setSelectedDepositId(e.target.value)} className="w-full rounded-lg border border-emerald-300 bg-white px-3 py-2">
              {activeDeposits.map((d) => (
                <option key={d.id} value={d.id}>{d.deposit_no} — Available: {formatRwf(d.available_balance)} ({d.method})</option>
              ))}
            </select>
          </div>
          <div className="w-40">
            <label className="block font-medium text-emerald-900 mb-1">Amount (RWF)</label>
            <input type="number" min="1" step="0.01" value={depositAllocAmt} onChange={(e) => setDepositAllocAmt(e.target.value)} className="w-full rounded-lg border border-emerald-300 bg-white px-3 py-2" />
          </div>
          <button type="submit" disabled={busyAction === 'allocate-dep'} className="rounded-lg bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-700">
            {busyAction === 'allocate-dep' ? 'Allocating...' : 'Apply Advance'}
          </button>
        </form>
      )}

      {/* Collect Payment Form */}
      {canTakePayment && (
        <form onSubmit={handleRecordPayment} className="rounded-xl border border-blue-200 bg-blue-50/40 p-5 space-y-4 print:hidden">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <CreditCard className="h-4 w-4 text-blue-600" />
            Record Payment & Issue Receipt
          </h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4 text-xs">
            <div>
              <label htmlFor="pay-type" className="block font-medium text-slate-700 mb-1">Payer Type</label>
              <select
                id="pay-type"
                value={payType}
                onChange={(e) => {
                  const nextType = e.target.value;
                  setPayType(nextType);
                  if (nextType === 'insurance') {
                    setMethod('insurance');
                    setAmountInput(inv.insurance_balance > 0 ? String(inv.insurance_balance) : '');
                  } else {
                    setMethod('cash');
                    setAmountInput(inv.patient_balance > 0 ? String(inv.patient_balance) : String(inv.outstanding_balance));
                  }
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
              >
                <option value="patient">Patient Payment</option>
                {inv.insurance_amount > 0 && <option value="insurance">Insurance Claim Settlement</option>}
                <option value="sponsor">Institutional Sponsor</option>
              </select>
            </div>

            {payType === 'insurance' && (
              <div>
                <label htmlFor="pay-claim" className="block font-medium text-slate-700 mb-1">Approved Claim *</label>
                <select
                  id="pay-claim"
                  value={claimIdInput}
                  onChange={(e) => setClaimIdInput(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
                >
                  <option value="">— Select approved claim —</option>
                  {payableClaims.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.claim_no} ({formatRwf(Math.max(0, c.approved_amount - c.paid_amount))} due)
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label htmlFor="pay-method" className="block font-medium text-slate-700 mb-1">Payment Method *</label>
              <select
                id="pay-method"
                value={method}
                onChange={(e) => setMethod(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
              >
                {PAYMENT_METHOD_OPTIONS.map((m) => (
                  <option key={m.value} value={m.value}>{m.label}</option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="pay-amount" className="block font-medium text-slate-700 mb-1">Amount (RWF) *</label>
              <input
                id="pay-amount"
                type="number"
                min="1"
                step="0.01"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-semibold"
              />
            </div>

            <div>
              <label htmlFor="pay-ref" className="block font-medium text-slate-700 mb-1">Payment Reference</label>
              <input
                id="pay-ref"
                type="text"
                value={payRef}
                onChange={(e) => setPayRef(e.target.value)}
                placeholder="POS / Transfer / MoMo Ref"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
              />
            </div>

            <div className="sm:col-span-3">
              <label htmlFor="pay-notes" className="block font-medium text-slate-700 mb-1">Cashier Notes</label>
              <input
                id="pay-notes"
                type="text"
                value={payNotes}
                onChange={(e) => setPayNotes(e.target.value)}
                placeholder="Optional counter receipt notes..."
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
              />
            </div>
          </div>

          {payType !== 'insurance' && (detail?.items || []).length > 1 && (
            <div className="rounded-lg border border-blue-200 bg-white p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-800">
                  Explicit Line Allocation (for partial grouped-invoice payments — no auto-FIFO)
                </span>
                <span className="text-slate-600">
                  Allocated: <strong>{formatRwf(Object.values(itemAllocations).reduce((s, v) => s + (Number(v) || 0), 0))}</strong>
                </span>
              </div>
              <div className="space-y-1.5">
                {(detail?.items || []).map((it) => {
                  const patShare = Number(it.patient_share ?? it.line_total ?? 0);
                  const insShare = Number(it.insurance_share || 0);
                  const prevPaid = Number(it.allocated_patient_paid || 0);
                  const remDue = it.patient_balance_due !== undefined ? Number(it.patient_balance_due) : Math.max(0, patShare - prevPaid);
                  return (
                    <div key={it.id} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center rounded border border-slate-100 bg-slate-50 px-2.5 py-1.5 text-[11px]">
                      <div className="sm:col-span-5 font-medium text-slate-800">{it.description}</div>
                      <div className="sm:col-span-4 text-slate-600">
                        Pat: {formatRwf(patShare)} · Ins: {formatRwf(insShare)} · Due: <strong>{formatRwf(remDue)}</strong>
                      </div>
                      <div className="sm:col-span-3">
                        <input
                          type="number"
                          min="0"
                          max={remDue}
                          step="0.01"
                          disabled={remDue <= 0}
                          placeholder={`Max ${remDue}`}
                          value={itemAllocations[it.id] ?? ''}
                          onChange={(e) => setItemAllocations({ ...itemAllocations, [it.id]: e.target.value })}
                          className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={busyAction === 'pay'}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
            >
              <CreditCard className="h-4 w-4" />
              {busyAction === 'pay' ? 'Recording Receipt...' : 'Record Payment'}
            </button>
          </div>
        </form>
      )}

      {/* Payments & Receipts History */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        <div className="border-b border-slate-200 bg-slate-50 px-5 py-3">
          <h2 className="text-sm font-semibold text-slate-900">Payments & Receipts ({payments.length})</h2>
        </div>
        {payments.length === 0 ? (
          <p className="p-5 text-xs text-slate-500">No payments recorded for this invoice yet.</p>
        ) : (
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 font-semibold uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Receipt #</th>
                <th className="px-4 py-3">Method / Reference</th>
                <th className="px-4 py-3 text-right">Amount</th>
                <th className="px-4 py-3">Received By</th>
                <th className="px-4 py-3">Status</th>
                {(canApproveFinance || canRefund) && <th className="px-4 py-3 text-right print:hidden">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {payments.map((p) => {
                const isRefundOut = p.payment_direction === 'outflow' || p.transaction_kind === 'refund';
                return (
                <tr key={p.id}>
                  <td className="px-4 py-2.5 font-mono font-semibold text-slate-900">
                    {p.receipt_no || `#${p.id}`}
                    <p className="font-sans font-normal text-[11px] text-slate-500">{formatDateTime(p.paid_at)}</p>
                  </td>
                  <td className="px-4 py-2.5">
                    <span className="uppercase font-semibold">{p.method}</span> ({p.transaction_kind === 'advance_allocation' ? 'advance allocation' : isRefundOut ? 'refund outflow' : p.payment_type})
                    {p.payment_reference && <p className="font-mono text-[11px] text-slate-500">Ref: {p.payment_reference}</p>}
                    {p.reversal_reason && (
                      <p className="text-red-600">{isRefundOut ? 'Refund reason:' : `Reversed by ${p.reversed_by_name}:`} {p.reversal_reason}</p>
                    )}
                  </td>
                  <td className={`px-4 py-2.5 text-right font-semibold ${isRefundOut ? 'text-red-700' : ''}`}>
                    {isRefundOut ? '-' : ''}{formatRwf(p.amount)}
                  </td>
                  <td className="px-4 py-2.5">{p.received_by_name || 'Cashier'}</td>
                  <td className="px-4 py-2.5">
                    <StatusBadge label={p.status === 'reversed' ? 'Reversed' : isRefundOut ? 'Refund Outflow' : 'Recorded'} tone={p.status === 'reversed' ? 'red' : isRefundOut ? 'amber' : 'emerald'} />
                  </td>
                  {(canApproveFinance || canRefund) && (
                    <td className="px-4 py-2.5 text-right print:hidden space-x-1 whitespace-nowrap">
                      {p.status === 'recorded' && canRefund && !isRefundOut && p.payment_type !== 'insurance' && p.transaction_kind !== 'advance_allocation' && (
                        <button
                          type="button"
                          onClick={() => {
                            setRefundError(null);
                            setRefundTarget(p);
                            setRefundForm({
                              amount: String(p.amount),
                              method: p.method || 'cash',
                              reason: '',
                              supporting_info: '',
                              is_exceptional: false,
                            });
                          }}
                          className="inline-flex items-center gap-1 rounded border border-amber-200 bg-amber-50 px-2 py-1 font-semibold text-amber-800 hover:bg-amber-100"
                        >
                          Request Refund
                        </button>
                      )}
                      {p.status === 'recorded' && canApproveFinance ? (
                        <button
                          type="button"
                          onClick={() => { setReverseError(null); setReverseTarget(p); }}
                          className="inline-flex items-center gap-1 rounded border border-red-200 bg-red-50 px-2 py-1 font-semibold text-red-700 hover:bg-red-100"
                        >
                          <RotateCcw className="h-3 w-3" /> Reverse
                        </button>
                      ) : (!canRefund || isRefundOut || p.status !== 'recorded') ? '—' : null}
                    </td>
                  )}
                </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Two-stage Refund Requests */}
      <RefundRequestsPanel
        key={refundRefreshKey}
        invoiceId={Number(id)}
        onChanged={loadDetail}
      />

      {/* Claims & Adjustments */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
          <div className="border-b border-slate-200 bg-slate-50 px-5 py-3">
            <h2 className="text-sm font-semibold text-slate-900">Linked Insurance Claims ({claims.length})</h2>
          </div>
          {claims.length === 0 ? (
            <p className="p-5 text-xs text-slate-500">No insurance claims filed against this invoice.</p>
          ) : (
            <div className="divide-y divide-slate-100 text-xs">
              {claims.map((c) => {
                const cBadge = getClaimStatusBadgeProps(c.status);
                return (
                  <div key={c.id} className="p-4 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-mono font-semibold text-slate-900">{c.claim_no} · {c.insurer_name}</p>
                      <p className="text-slate-600">
                        Claimed: {formatRwf(c.claimed_amount)} · Approved: {formatRwf(c.approved_amount)} · Settled: {formatRwf(c.paid_amount)}
                      </p>
                      {c.decision_reason && <p className="text-[11px] text-slate-500">{c.decision_reason}</p>}
                    </div>
                    <StatusBadge label={cBadge.label} tone={cBadge.tone} />
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
          <div className="border-b border-slate-200 bg-slate-50 px-5 py-3">
            <h2 className="text-sm font-semibold text-slate-900">Credit Notes & Adjustments ({adjustments.length})</h2>
          </div>
          {adjustments.length === 0 ? (
            <p className="p-5 text-xs text-slate-500">No post-issue adjustments recorded.</p>
          ) : (
            <div className="divide-y divide-slate-100 text-xs">
              {adjustments.map((a) => (
                <div key={a.id} className="p-4 flex items-center justify-between gap-2">
                  <div>
                    <p className="font-mono font-semibold text-slate-900">{a.adjustment_no} · {a.adjustment_type.replace('_', ' ')}</p>
                    <p className="text-slate-600">{a.reason} — {a.created_by_name}</p>
                  </div>
                  <span className="font-bold text-slate-900">{formatRwf(a.amount)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Audit Trail */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden print:hidden">
        <div className="border-b border-slate-200 bg-slate-50 px-5 py-3">
          <h2 className="text-sm font-semibold text-slate-900">Invoice & Financial Audit Trail ({auditHistory.length})</h2>
        </div>
        {auditHistory.length === 0 ? (
          <p className="p-5 text-xs text-slate-500">No audit entries recorded yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100 text-xs">
            {auditHistory.map((ev) => (
              <li key={ev.id} className="px-5 py-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-semibold text-slate-900">{ev.actor_name || 'System'}</span>{' '}
                  <span className="uppercase font-mono text-[11px] text-blue-700">[{ev.action}]</span>{' '}
                  <span className="text-slate-700">{ev.reason || ev.table_name}</span>
                </div>
                <span className="text-slate-400">{formatDateTime(ev.created_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Modals */}
      <ConfirmationModal
        open={Boolean(reverseTarget)}
        title={`Reverse Payment ${reverseTarget?.receipt_no || `#${reverseTarget?.id}`}?`}
        message={reverseTarget ? `Reversing ${formatRwf(reverseTarget.amount)} recalculates invoice outstanding balance while preserving this receipt in audit history.` : ''}
        confirmLabel="Confirm Payment Reversal"
        variant="danger"
        showReasonInput={true}
        reasonLabel="Mandatory reversal reason (3–255 chars)"
        loading={busyAction === 'reverse'}
        errorMessage={reverseError}
        onConfirm={handleConfirmReversePayment}
        onCancel={() => busyAction !== 'reverse' && setReverseTarget(null)}
      />

      <ConfirmationModal
        open={cancelOpen}
        title={`Cancel Invoice ${inv.invoice_no}?`}
        message="Cancelling releases unbilled source lock keys so items can be re-invoiced accurately if needed. Only unpaid invoices with no active claims can be cancelled."
        confirmLabel="Cancel Invoice"
        variant="danger"
        showReasonInput={true}
        reasonLabel="Mandatory cancellation reason (3–255 chars)"
        loading={busyAction === 'cancel-inv'}
        errorMessage={cancelError}
        onConfirm={handleConfirmCancelInvoice}
        onCancel={() => busyAction !== 'cancel-inv' && setCancelOpen(false)}
      />

      {adjOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl space-y-4">
            <h3 className="text-base font-bold text-slate-900">Record Credit Note / Adjustment</h3>
            <form onSubmit={handleSubmitAdjustment} className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Adjustment Type</label>
                <select
                  value={adjForm.adjustment_type}
                  onChange={(e) => setAdjForm((p) => ({ ...p, adjustment_type: e.target.value }))}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
                >
                  <option value="credit_note">Credit Note (Reduces Balance)</option>
                  <option value="discount">Authorized Post-Issue Discount</option>
                  <option value="debit_adjustment">Debit Adjustment (Adds Charge)</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Amount (RWF) *</label>
                <input
                  type="number"
                  min="1"
                  step="0.01"
                  required
                  value={adjForm.amount}
                  onChange={(e) => setAdjForm((p) => ({ ...p, amount: e.target.value }))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Reason *</label>
                <input
                  type="text"
                  required
                  minLength={3}
                  value={adjForm.reason}
                  onChange={(e) => setAdjForm((p) => ({ ...p, reason: e.target.value }))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              {adjError && <p className="text-red-600">{adjError}</p>}
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setAdjOpen(false)} className="rounded-lg border border-slate-300 px-3 py-1.5">Back</button>
                <button type="submit" disabled={busyAction === 'adjust'} className="rounded-lg bg-indigo-600 px-4 py-1.5 font-semibold text-white">Submit Adjustment</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {claimOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl space-y-4">
            <h3 className="text-base font-bold text-slate-900">Submit Insurance Claim — {inv.insurer_name}</h3>
            <form onSubmit={handleSubmitClaim} className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Claimed Amount (RWF)</label>
                <input
                  type="number"
                  min="1"
                  step="0.01"
                  value={claimForm.claimed_amount}
                  onChange={(e) => setClaimForm((p) => ({ ...p, claimed_amount: e.target.value }))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Claim Reference</label>
                <input
                  type="text"
                  value={claimForm.claim_reference}
                  onChange={(e) => setClaimForm((p) => ({ ...p, claim_reference: e.target.value }))}
                  placeholder="Insurer submission reference"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Submission Notes</label>
                <input
                  type="text"
                  value={claimForm.submission_notes}
                  onChange={(e) => setClaimForm((p) => ({ ...p, submission_notes: e.target.value }))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              {claimError && <p className="text-red-600">{claimError}</p>}
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setClaimOpen(false)} className="rounded-lg border border-slate-300 px-3 py-1.5">Back</button>
                <button type="submit" disabled={busyAction === 'claim'} className="rounded-lg bg-blue-600 px-4 py-1.5 font-semibold text-white">Submit Claim</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {refundTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl space-y-4 text-xs">
            <h3 className="text-base font-bold text-slate-900">Submit Refund Request — {refundTarget.receipt_no}</h3>
            <p className="text-slate-600">Submits a refund request for independent Director of Finance approval before any outflow is executed.</p>
            <form onSubmit={handleSubmitRefund} className="space-y-3">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Requested Amount (max {formatRwf(refundTarget.amount)})</label>
                <input required type="number" min="1" max={refundTarget.amount} step="0.01" value={refundForm.amount} onChange={(e) => setRefundForm((p) => ({ ...p, amount: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Refund Method</label>
                <select value={refundForm.method} onChange={(e) => setRefundForm((p) => ({ ...p, method: e.target.value }))} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2">
                  <option value="cash">Cash</option>
                  <option value="momo">MTN MoMo</option>
                  <option value="airtel">Airtel Money</option>
                  <option value="card">Card / POS</option>
                  <option value="bank">Bank Transfer</option>
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Mandatory Refund Reason *</label>
                <input required minLength={3} value={refundForm.reason} onChange={(e) => setRefundForm((p) => ({ ...p, reason: e.target.value }))} placeholder="Reason for refund..." className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Supporting Information (optional)</label>
                <textarea rows={2} value={refundForm.supporting_info} onChange={(e) => setRefundForm((p) => ({ ...p, supporting_info: e.target.value }))} placeholder="Receipt reference, clinical/billing context..." className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </div>
              <label className="flex items-center gap-2 text-slate-700">
                <input type="checkbox" checked={refundForm.is_exceptional} onChange={(e) => setRefundForm((p) => ({ ...p, is_exceptional: e.target.checked }))} />
                Exceptional / disputed refund case
              </label>
              {refundError && <p className="text-red-600">{refundError}</p>}
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setRefundTarget(null)} className="rounded-lg border border-slate-300 px-3 py-1.5">Cancel</button>
                <button type="submit" disabled={busyAction === 'refund'} className="rounded-lg bg-amber-600 px-4 py-1.5 font-semibold text-white">Submit Request</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
