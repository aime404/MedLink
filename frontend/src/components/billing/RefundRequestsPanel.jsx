import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, FileCheck2, PlayCircle, XCircle } from 'lucide-react';
import StatusBadge from '../common/StatusBadge';
import EmptyState from '../common/EmptyState';
import { useAuth } from '../../contexts/AuthContext';
import { hasAnyPermission, hasPermission, hasRole } from '../../utils/permissions';
import { formatDateTime, formatRwf } from '../../utils/formatters';
import {
  REFUND_REQUEST_STATUS_BADGES,
  canDirectorApproveRefundRequest,
} from '../../utils/billingHelpers';
import {
  approveRefundRequest,
  cancelRefundRequest,
  executeRefundRequest,
  listRefundRequests,
  rejectRefundRequest,
  requestRefundChallenge,
  reviewRefundRequest,
} from '../../services/billingService';

function getErrMsg(err, fallback) {
  return err?.response?.data?.error?.message || err?.message || fallback;
}

export default function RefundRequestsPanel({ invoiceId = null, onChanged = null }) {
  const { user } = useAuth();
  const [statusFilter, setStatusFilter] = useState('');
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [busyId, setBusyId] = useState(null);

  const [modalState, setModalState] = useState(null); // { mode: 'review'|'approve'|'reject'|'cancel', req, challengeToken }
  const [modalNote, setModalNote] = useState('');
  const [modalExceptional, setModalExceptional] = useState(false);
  const [modalTotpCode, setModalTotpCode] = useState('');
  const [modalRecoveryCode, setModalRecoveryCode] = useState('');
  const [modalUseRecovery, setModalUseRecovery] = useState(false);
  const [modalError, setModalError] = useState(null);

  const isDirectorMissingMfa = hasRole(user, 'director_of_finance') && !user?.mfa_enabled;

  const canReview =
    hasRole(user, 'finance_manager') ||
    hasRole(user, 'director_of_finance') ||
    hasRole(user, 'admin');
  const canExecute = hasAnyPermission(user, [
    'finance.payments.collect',
    'finance.refunds.manage',
    'finance.approve',
  ]);

  const loadRequests = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listRefundRequests({
        status: statusFilter || undefined,
        invoice_id: invoiceId || undefined,
        limit: 50,
      });
      setRows(res?.refund_requests || []);
      setTotal(res?.total || 0);
    } catch (err) {
      setError(getErrMsg(err, 'Failed to load refund requests.'));
    } finally {
      setLoading(false);
    }
  }, [invoiceId, statusFilter]);

  useEffect(() => {
    loadRequests();
  }, [loadRequests]);

  async function openDecisionModal(mode, req) {
    setModalError(null);
    setError(null);
    setModalNote('');
    setModalTotpCode('');
    setModalRecoveryCode('');
    setModalUseRecovery(false);
    setModalExceptional(Boolean(req.is_exceptional));
    setBusyId(req.id);
    try {
      const ch = await requestRefundChallenge(req.id, mode);
      setModalState({ mode, req, challengeToken: ch.challenge_token });
    } catch (err) {
      setError(getErrMsg(err, 'Unable to initialize Director MFA verification challenge.'));
    } finally {
      setBusyId(null);
    }
  }

  async function handleModalSubmit(e) {
    e.preventDefault();
    if (!modalState) return;
    setModalError(null);
    setBusyId(modalState.req.id);
    try {
      const id = modalState.req.id;
      if (modalState.mode === 'review') {
        await reviewRefundRequest(id, { review_notes: modalNote.trim() });
        setFeedback(`Recorded finance review for ${modalState.req.request_no}.`);
      } else if (modalState.mode === 'approve') {
        await approveRefundRequest(id, {
          decision_reason: modalNote.trim() || undefined,
          is_exceptional: modalExceptional,
          challenge_token: modalState.challengeToken,
          totp_code: modalUseRecovery ? undefined : modalTotpCode.trim(),
          recovery_code: modalUseRecovery ? modalRecoveryCode.trim() : undefined,
        });
        setFeedback(`Director of Finance approved ${modalState.req.request_no} (MFA verified).`);
      } else if (modalState.mode === 'reject') {
        await rejectRefundRequest(id, {
          decision_reason: modalNote.trim(),
          challenge_token: modalState.challengeToken,
          totp_code: modalUseRecovery ? undefined : modalTotpCode.trim(),
          recovery_code: modalUseRecovery ? modalRecoveryCode.trim() : undefined,
        });
        setFeedback(`Director of Finance rejected ${modalState.req.request_no} (MFA verified).`);
      } else if (modalState.mode === 'cancel') {
        await cancelRefundRequest(id, { reason: modalNote.trim() });
        setFeedback(`Cancelled refund request ${modalState.req.request_no}.`);
      }
      setModalState(null);
      setModalNote('');
      setModalTotpCode('');
      setModalRecoveryCode('');
      await loadRequests();
      if (onChanged) await onChanged();
    } catch (err) {
      setModalError(getErrMsg(err, 'Failed to update refund request.'));
    } finally {
      setBusyId(null);
    }
  }

  async function handleExecute(req) {
    if (!window.confirm(`Execute approved refund ${req.request_no} for ${formatRwf(req.requested_amount)}?`)) {
      return;
    }
    setError(null);
    setFeedback(null);
    setBusyId(req.id);
    try {
      const res = await executeRefundRequest(req.id);
      setFeedback(
        `Executed refund ${res?.refund_payment?.receipt_no || req.request_no} (${formatRwf(req.requested_amount)}).`
      );
      await loadRequests();
      if (onChanged) await onChanged();
    } catch (err) {
      setError(getErrMsg(err, 'Failed to execute approved refund.'));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-100 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-slate-900">
            Refund Requests &amp; Director-Only Approval ({total})
          </h3>
          <p className="text-[11px] text-slate-500">
            Two-stage workflow: Cashier/staff request → Finance Manager review → Director of Finance approval → Locked execution.
          </p>
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
        >
          <option value="">All Statuses</option>
          <option value="pending_approval">Pending Approval</option>
          <option value="approved">Approved (Ready to Execute)</option>
          <option value="executed">Executed</option>
          <option value="rejected">Rejected</option>
          <option value="cancelled">Cancelled</option>
        </select>
      </div>

      {isDirectorMissingMfa && (
        <div className="mx-4 mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          Director MFA enrollment is required before approving or rejecting refunds.{' '}
          <Link to="/profile" className="font-semibold underline">Complete MFA setup on My Profile</Link>.
        </div>
      )}
      {feedback && (
        <div className="mx-4 mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
          {feedback}
        </div>
      )}
      {error && (
        <div className="mx-4 mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          {error}
        </div>
      )}

      {loading ? (
        <div className="p-6 text-center text-xs text-slate-500">Loading refund requests...</div>
      ) : rows.length === 0 ? (
        <div className="p-4">
          <EmptyState
            title="No refund requests found"
            description="Refund requests submitted against recorded payments will appear here for Finance Manager review and Director of Finance approval."
          />
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 border-b border-slate-100">
              <tr>
                <th className="px-4 py-2.5">Request / Payment</th>
                <th className="px-4 py-2.5">Patient / Invoice</th>
                <th className="px-4 py-2.5 text-right">Amount</th>
                <th className="px-4 py-2.5">Reason &amp; Review</th>
                <th className="px-4 py-2.5">Approval &amp; Execution</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right print:hidden">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r) => {
                const badge = REFUND_REQUEST_STATUS_BADGES[r.status] || { label: r.status, tone: 'slate' };
                const canApprove = canDirectorApproveRefundRequest(user, r);
                const canCancel =
                  r.status === 'pending_approval' &&
                  (Number(r.requested_by) === Number(user?.id) ||
                    hasRole(user, 'director_of_finance') ||
                    hasRole(user, 'admin'));
                return (
                  <tr key={r.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-2.5">
                      <p className="font-mono font-semibold text-slate-900">{r.request_no}</p>
                      <p className="text-[11px] text-slate-500">
                        Orig: {r.payment_receipt_no || `#${r.payment_id}`} ({formatRwf(r.payment_amount)})
                      </p>
                      <p className="text-[11px] text-slate-500">
                        By {r.requester_name} · {formatDateTime(r.requested_at)}
                      </p>
                    </td>
                    <td className="px-4 py-2.5">
                      <p className="font-semibold text-slate-800">{r.patient_name}</p>
                      <p className="text-[11px] text-slate-500">{r.patient_no}</p>
                      <Link to={`/billing/invoices/${r.invoice_id}`} className="font-mono text-[11px] text-sky-700 hover:underline">
                        {r.invoice_no}
                      </Link>
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <p className="font-bold text-slate-900">{formatRwf(r.requested_amount)}</p>
                      <p className="text-[11px] uppercase text-slate-500">{r.refund_method}</p>
                      {r.is_exceptional && (
                        <span className="inline-block mt-0.5 rounded bg-purple-100 px-1.5 py-0.5 text-[10px] font-semibold text-purple-800">
                          Exceptional
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 max-w-xs">
                      <p className="text-slate-800">{r.reason}</p>
                      {r.supporting_info && (
                        <p className="text-[11px] text-slate-500 mt-0.5">Info: {r.supporting_info}</p>
                      )}
                      {r.review_notes && (
                        <p className="text-[11px] text-sky-700 mt-1">
                          Review ({r.reviewer_name}): {r.review_notes}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-2.5 max-w-xs">
                      {r.approver_name && (
                        <p className="text-slate-700">
                          <strong>{r.status === 'rejected' ? 'Rejected' : 'Approved'}</strong> by {r.approver_name}
                          {r.decision_reason ? ` — ${r.decision_reason}` : ''}
                        </p>
                      )}
                      {r.executed_receipt_no && (
                        <p className="text-[11px] text-emerald-700 mt-0.5">
                          Executed: <span className="font-mono font-semibold">{r.executed_receipt_no}</span> by {r.executor_name}
                        </p>
                      )}
                      {r.cancellation_reason && (
                        <p className="text-[11px] text-slate-500 mt-0.5">Cancelled: {r.cancellation_reason}</p>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      <StatusBadge label={badge.label} tone={badge.tone} />
                    </td>
                    <td className="px-4 py-2.5 text-right space-x-1 whitespace-nowrap print:hidden">
                      {r.status === 'pending_approval' && canReview && (
                        <button
                          type="button"
                          disabled={busyId === r.id}
                          onClick={() => {
                            setModalError(null);
                            setModalNote(r.review_notes || '');
                            setModalState({ mode: 'review', req: r });
                          }}
                          className="inline-flex items-center gap-1 rounded border border-sky-200 bg-sky-50 px-2 py-1 font-semibold text-sky-800 hover:bg-sky-100"
                        >
                          <FileCheck2 className="h-3 w-3" /> Review
                        </button>
                      )}
                      {canApprove && !isDirectorMissingMfa && (
                        <>
                          <button
                            type="button"
                            disabled={busyId === r.id}
                            onClick={() => openDecisionModal('approve', r)}
                            className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-1 font-semibold text-emerald-800 hover:bg-emerald-100"
                          >
                            <CheckCircle2 className="h-3 w-3" /> Approve
                          </button>
                          <button
                            type="button"
                            disabled={busyId === r.id}
                            onClick={() => openDecisionModal('reject', r)}
                            className="inline-flex items-center gap-1 rounded border border-red-200 bg-red-50 px-2 py-1 font-semibold text-red-700 hover:bg-red-100"
                          >
                            <XCircle className="h-3 w-3" /> Reject
                          </button>
                        </>
                      )}
                      {r.status === 'approved' && canExecute && (
                        <button
                          type="button"
                          disabled={busyId === r.id}
                          onClick={() => handleExecute(r)}
                          className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 font-semibold text-white hover:bg-emerald-700"
                        >
                          <PlayCircle className="h-3 w-3" /> Execute
                        </button>
                      )}
                      {canCancel && (
                        <button
                          type="button"
                          disabled={busyId === r.id}
                          onClick={() => {
                            setModalError(null);
                            setModalNote('');
                            setModalState({ mode: 'cancel', req: r });
                          }}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-slate-600 hover:bg-slate-100"
                        >
                          Cancel
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {modalState && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl space-y-4 text-xs">
            <h3 className="text-base font-bold text-slate-900">
              {modalState.mode === 'review' && `Finance Review — ${modalState.req.request_no}`}
              {modalState.mode === 'approve' && `Director Approval — ${modalState.req.request_no}`}
              {modalState.mode === 'reject' && `Director Rejection — ${modalState.req.request_no}`}
              {modalState.mode === 'cancel' && `Cancel Request — ${modalState.req.request_no}`}
            </h3>
            <p className="text-slate-600">
              Amount: <strong>{formatRwf(modalState.req.requested_amount)}</strong> · Patient: {modalState.req.patient_name}
            </p>
            <form onSubmit={handleModalSubmit} className="space-y-3">
              {modalState.mode === 'approve' && (
                <label className="flex items-center gap-2 text-slate-700">
                  <input
                    type="checkbox"
                    checked={modalExceptional}
                    onChange={(e) => setModalExceptional(e.target.checked)}
                  />
                  Mark as exceptional / disputed decision (requires documented reason)
                </label>
              )}
              <div>
                <label className="block font-medium text-slate-700 mb-1">
                  {modalState.mode === 'review' && 'Review Notes / Recommendation *'}
                  {modalState.mode === 'approve' && `Decision Reason ${modalExceptional ? '*' : '(optional)'}`}
                  {modalState.mode === 'reject' && 'Rejection Reason *'}
                  {modalState.mode === 'cancel' && 'Cancellation Reason *'}
                </label>
                <textarea
                  rows={3}
                  required={modalState.mode !== 'approve' || modalExceptional}
                  minLength={modalState.mode === 'approve' && !modalExceptional ? undefined : 3}
                  value={modalNote}
                  onChange={(e) => setModalNote(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  placeholder="Enter documented notes..."
                />
              </div>
              {(modalState.mode === 'approve' || modalState.mode === 'reject') && (
                <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="font-semibold text-blue-950">
                      {modalUseRecovery ? 'Single-Use Recovery Code *' : 'Step-Up Authenticator Code (TOTP) *'}
                    </label>
                    <button
                      type="button"
                      onClick={() => setModalUseRecovery((v) => !v)}
                      className="text-[11px] font-medium text-blue-700 hover:underline"
                    >
                      {modalUseRecovery ? 'Use 6-digit TOTP' : 'Use recovery code'}
                    </button>
                  </div>
                  {modalUseRecovery ? (
                    <input
                      required
                      type="text"
                      value={modalRecoveryCode}
                      onChange={(e) => setModalRecoveryCode(e.target.value)}
                      placeholder="XXXXX-XXXXX"
                      className="w-full rounded-lg border border-blue-300 bg-white px-3 py-2 font-mono text-center"
                    />
                  ) : (
                    <input
                      required
                      type="text"
                      inputMode="numeric"
                      value={modalTotpCode}
                      onChange={(e) => setModalTotpCode(e.target.value)}
                      placeholder="000000"
                      className="w-full rounded-lg border border-blue-300 bg-white px-3 py-2 font-mono text-center"
                    />
                  )}
                </div>
              )}
              {modalError && <p className="text-red-600">{modalError}</p>}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalState(null)}
                  className="rounded-lg border border-slate-300 px-3 py-1.5"
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={busyId === modalState.req.id}
                  className="rounded-lg bg-slate-900 px-4 py-1.5 font-semibold text-white"
                >
                  Confirm
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
