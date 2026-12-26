import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, XCircle, ShieldAlert, RefreshCw, Banknote } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { hasPermission } from '../../utils/permissions';
import {
  listPendingPayments,
  approvePayment,
  rejectPayment,
  resolveRejectedPaymentCash,
  listPaymentArrangements,
  approvePaymentArrangement,
  rejectPaymentArrangement,
} from '../../services/financeService';
import {
  canApprovePayment,
  getPaymentApprovalBadgeProps,
  CASH_RESOLUTION_META,
} from '../../utils/billingHelpers';

const TONE_CLASSES = {
  amber: 'bg-amber-50 text-amber-800 border-amber-200',
  emerald: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  red: 'bg-red-50 text-red-800 border-red-200',
  slate: 'bg-slate-100 text-slate-700 border-slate-200',
};

export default function PaymentAuthorizationQueuePanel({ onChanged }) {
  const { user } = useAuth();
  const canApprove = hasPermission(user, 'finance.payments.approve');
  const canManageArrangements =
    hasPermission(user, 'finance.payments.approve') || hasPermission(user, 'finance.approve');

  const [statusFilter, setStatusFilter] = useState('pending_approval');
  const [payments, setPayments] = useState([]);
  const [arrangements, setArrangements] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [reasonById, setReasonById] = useState({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [payRes, arrRes] = await Promise.all([
        listPendingPayments({ approval_status: statusFilter, limit: 50 }),
        listPaymentArrangements({}),
      ]);
      setPayments(payRes?.payments || []);
      setArrangements(arrRes?.arrangements || []);
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Failed to load payment authorization queue.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleApprovePayment(pay) {
    setBusyId(`pay-${pay.id}`);
    setError(null);
    setFeedback(null);
    try {
      await approvePayment(pay.id, { notes: reasonById[`pay-${pay.id}`] || undefined });
      setFeedback(`Payment ${pay.receipt_no || pay.id} approved and posted to GL.`);
      await load();
      if (onChanged) onChanged();
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Approval failed.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleRejectPayment(pay) {
    const reason = (reasonById[`pay-${pay.id}`] || '').trim();
    if (reason.length < 5) {
      setError('Enter a rejection reason (at least 5 characters) in the notes box before rejecting.');
      return;
    }
    setBusyId(`pay-${pay.id}`);
    setError(null);
    setFeedback(null);
    try {
      await rejectPayment(pay.id, { reason });
      setFeedback(`Payment ${pay.receipt_no || pay.id} rejected.`);
      await load();
      if (onChanged) onChanged();
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Rejection failed.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleResolveRejectedCash(pay, resolution) {
    const notes = (reasonById[`res-${pay.id}`] || '').trim();
    if (notes.length < 5) {
      setError('Enter resolution notes (at least 5 characters) before resolving.');
      return;
    }
    setBusyId(`res-${pay.id}`);
    setError(null);
    setFeedback(null);
    try {
      await resolveRejectedPaymentCash(pay.id, { resolution, notes });
      setFeedback(`Rejected payment ${pay.receipt_no || pay.id} marked "${resolution}".`);
      await load();
      if (onChanged) onChanged();
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Resolution failed.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleApproveArrangement(arr) {
    setBusyId(`arr-${arr.id}`);
    setError(null);
    try {
      await approvePaymentArrangement(arr.id, {});
      setFeedback(`Payment arrangement ${arr.arrangement_no} approved.`);
      await load();
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Arrangement approval failed.');
    } finally {
      setBusyId(null);
    }
  }

  async function handleRejectArrangement(arr) {
    const reason = (reasonById[`arr-${arr.id}`] || '').trim();
    if (reason.length < 5) {
      setError('Enter a rejection reason (at least 5 characters) for the arrangement.');
      return;
    }
    setBusyId(`arr-${arr.id}`);
    setError(null);
    try {
      await rejectPaymentArrangement(arr.id, { reason });
      setFeedback(`Payment arrangement ${arr.arrangement_no} rejected.`);
      await load();
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Arrangement rejection failed.');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">Finance Payment Authorization Queue</h3>
          <p className="text-xs text-slate-500">
            Verify cashier-collected payments before unlocking billable services and posting to the General Ledger. Cashiers cannot approve their own collections.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700"
          >
            <option value="pending_approval">Pending Approval</option>
            <option value="rejected">Rejected / Cash Resolution</option>
            <option value="approved">Approved</option>
            <option value="all">All Statuses</option>
          </select>
          <button
            type="button"
            onClick={load}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-700">{error}</div>
      )}
      {feedback && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-700">{feedback}</div>
      )}

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="min-w-full divide-y divide-slate-200 text-xs">
          <thead className="bg-slate-50 text-left font-semibold text-slate-600">
            <tr>
              <th className="px-4 py-3">Receipt / Ref</th>
              <th className="px-4 py-3">Patient / Invoice</th>
              <th className="px-4 py-3">Cashier &amp; Shift</th>
              <th className="px-4 py-3">Amount &amp; Method</th>
              <th className="px-4 py-3">Approval Status</th>
              <th className="px-4 py-3">Decision / Resolution</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-slate-500">Loading payment authorization queue...</td>
              </tr>
            ) : payments.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-slate-500">No payments match this filter.</td>
              </tr>
            ) : (
              payments.map((pay) => {
                const badge = getPaymentApprovalBadgeProps(pay.approval_status);
                const cashMeta = CASH_RESOLUTION_META[pay.cash_resolution_status] || CASH_RESOLUTION_META.not_applicable;
                const isSelf = Number(pay.received_by) === Number(user?.id);
                const allowedToApprove = canApprove && canApprovePayment(pay, user);
                return (
                  <tr key={pay.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">{pay.receipt_no || `PAY-${pay.id}`}</div>
                      {pay.payment_reference && <div className="text-[11px] text-slate-500">Ref: {pay.payment_reference}</div>}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">{pay.patient_name}</div>
                      <div className="text-[11px] text-slate-500">
                        {pay.invoice_no} · {pay.payer_type}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="text-slate-800">{pay.received_by_name || `User #${pay.received_by}`}</div>
                      <div className="text-[11px] text-slate-500">
                        {pay.shift_no ? `${pay.shift_no} (${pay.shift_status})` : 'No shift'}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">{Number(pay.amount || 0).toLocaleString()} RWF</div>
                      <div className="text-[11px] uppercase text-slate-500">{pay.method}</div>
                    </td>
                    <td className="px-4 py-3 space-y-1">
                      <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold ${TONE_CLASSES[badge.tone] || TONE_CLASSES.slate}`}>
                        {badge.label}
                      </span>
                      {pay.cash_resolution_status && pay.cash_resolution_status !== 'not_applicable' && (
                        <div>
                          <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${TONE_CLASSES[cashMeta.tone] || TONE_CLASSES.slate}`}>
                            {cashMeta.label}
                          </span>
                        </div>
                      )}
                      {pay.rejection_reason && (
                        <div className="text-[11px] text-red-600">Reason: {pay.rejection_reason}</div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {pay.approval_status === 'pending_approval' ? (
                        <div className="space-y-1.5">
                          {isSelf && (
                            <div className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700">
                              <ShieldAlert className="h-3.5 w-3.5" />
                              SoD: Self-approval blocked
                            </div>
                          )}
                          {canApprove && !isSelf && (
                            <>
                              <input
                                type="text"
                                placeholder="Approval notes or rejection reason (min 5 chars)"
                                value={reasonById[`pay-${pay.id}`] || ''}
                                onChange={(e) => setReasonById((prev) => ({ ...prev, [`pay-${pay.id}`]: e.target.value }))}
                                className="w-full rounded border border-slate-200 px-2 py-1 text-[11px]"
                              />
                              <div className="flex gap-1.5">
                                <button
                                  type="button"
                                  disabled={!allowedToApprove || busyId === `pay-${pay.id}`}
                                  onClick={() => handleApprovePayment(pay)}
                                  className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                                >
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  Approve
                                </button>
                                <button
                                  type="button"
                                  disabled={busyId === `pay-${pay.id}`}
                                  onClick={() => handleRejectPayment(pay)}
                                  className="inline-flex items-center gap-1 rounded bg-red-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                                >
                                  <XCircle className="h-3.5 w-3.5" />
                                  Reject
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      ) : pay.approval_status === 'rejected' &&
                        ['held_in_drawer', 'under_investigation'].includes(pay.cash_resolution_status) ? (
                        <div className="space-y-1.5">
                          <input
                            type="text"
                            placeholder="Resolution notes (min 5 chars)"
                            value={reasonById[`res-${pay.id}`] || ''}
                            onChange={(e) => setReasonById((prev) => ({ ...prev, [`res-${pay.id}`]: e.target.value }))}
                            className="w-full rounded border border-slate-200 px-2 py-1 text-[11px]"
                          />
                          <div className="flex gap-1.5">
                            {pay.method === 'cash' && (
                              <button
                                type="button"
                                disabled={busyId === `res-${pay.id}`}
                                onClick={() => handleResolveRejectedCash(pay, 'returned_to_patient')}
                                className="inline-flex items-center gap-1 rounded bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-700"
                              >
                                <Banknote className="h-3.5 w-3.5" />
                                Return Cash
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={busyId === `res-${pay.id}`}
                              onClick={() => handleResolveRejectedCash(pay, 'resolved')}
                              className="inline-flex items-center gap-1 rounded bg-slate-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-slate-800"
                            >
                              Mark Resolved
                            </button>
                          </div>
                        </div>
                      ) : (
                        <span className="text-[11px] text-slate-500">
                          {pay.approved_by_name ? `Approved by ${pay.approved_by_name}` : pay.rejected_by_name ? `Rejected by ${pay.rejected_by_name}` : '—'}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Hospital Payment Arrangements */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <h4 className="text-sm font-semibold text-slate-900">Hospital Payment Arrangements (Partial / Credit Authorizations)</h4>
        {arrangements.length === 0 ? (
          <p className="text-xs text-slate-500">No hospital payment arrangements recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-xs">
              <thead className="bg-slate-50 text-left font-semibold text-slate-600">
                <tr>
                  <th className="px-3 py-2">Arrangement #</th>
                  <th className="px-3 py-2">Patient</th>
                  <th className="px-3 py-2">Type &amp; Limit</th>
                  <th className="px-3 py-2">Min Upfront</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {arrangements.map((arr) => (
                  <tr key={arr.id}>
                    <td className="px-3 py-2 font-semibold">{arr.arrangement_no}</td>
                    <td className="px-3 py-2">{arr.patient_name}</td>
                    <td className="px-3 py-2">
                      <div>{arr.arrangement_type}</div>
                      <div className="text-[11px] text-slate-500">Max: {Number(arr.max_arrangement_amount).toLocaleString()} RWF</div>
                    </td>
                    <td className="px-3 py-2">
                      {arr.minimum_upfront_percent}% / {Number(arr.minimum_upfront_amount).toLocaleString()} RWF
                    </td>
                    <td className="px-3 py-2 font-semibold uppercase">{arr.status}</td>
                    <td className="px-3 py-2">
                      {arr.status === 'pending' && canManageArrangements && Number(arr.requested_by) !== Number(user?.id) ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            placeholder="Reason if rejecting"
                            value={reasonById[`arr-${arr.id}`] || ''}
                            onChange={(e) => setReasonById((prev) => ({ ...prev, [`arr-${arr.id}`]: e.target.value }))}
                            className="rounded border border-slate-200 px-2 py-1 text-[11px]"
                          />
                          <button
                            type="button"
                            disabled={busyId === `arr-${arr.id}`}
                            onClick={() => handleApproveArrangement(arr)}
                            className="rounded bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            disabled={busyId === `arr-${arr.id}`}
                            onClick={() => handleRejectArrangement(arr)}
                            className="rounded bg-red-600 px-2 py-1 text-[11px] font-semibold text-white"
                          >
                            Reject
                          </button>
                        </div>
                      ) : (
                        <span className="text-[11px] text-slate-500">{arr.approved_by_name || arr.reason}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
