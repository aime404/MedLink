import { useCallback, useEffect, useState } from 'react';
import { BedDouble, CheckCircle2, Clock, PlusCircle, ShieldAlert, Wallet, X } from 'lucide-react';
import {
  admitVisitPatient,
  allocateDeposit,
  approveDischargeBillingException,
  closeCashierShift,
  createBed,
  createCatalogService,
  createWard,
  dischargeAdmission,
  listAdmissions,
  listBillableVisits,
  listCashierShifts,
  listDeposits,
  listInvoices,
  listServiceCatalog,
  listWardsAndBeds,
  openCashierShift,
  postDailyBedCharge,
  recordDeposit,
  reviewCashierShift,
  updateCatalogService,
} from '../../services/billingService';
import StatusBadge from '../common/StatusBadge';
import LoadingSpinner from '../common/LoadingSpinner';
import { formatDateTime, formatRwf } from '../../utils/formatters';
import { BILLING_TRIGGER_LABELS, SHIFT_STATUS_META } from '../../utils/billingHelpers';

function errMsg(err, fb) {
  return err?.response?.data?.error?.message || err?.message || fb;
}

export function ServiceCatalogPanel({ canManageTariffs, onFeedback }) {
  const [data, setData] = useState({ tariff_groups: [], services: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [formOpen, setFormOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    rhic_code: '',
    name: '',
    service_type: 'procedure',
    billing_trigger: 'on_completion',
    unit: 'service',
    description: '',
  });

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listServiceCatalog();
      setData(res || { tariff_groups: [], services: [] });
    } catch (e) {
      setError(errMsg(e, 'Failed to load service catalogue.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleCreate = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await createCatalogService(form);
      setFormOpen(false);
      setForm({ rhic_code: '', name: '', service_type: 'procedure', billing_trigger: 'on_completion', unit: 'service', description: '' });
      onFeedback('Catalog service created cleanly.');
      await load();
    } catch (err) {
      setError(errMsg(err, 'Failed to create catalog service.'));
    } finally {
      setBusy(false);
    }
  };

  const handleTriggerChange = async (srv, nextTrigger) => {
    setError(null);
    try {
      await updateCatalogService(srv.id, { billing_trigger: nextTrigger });
      onFeedback(`Updated billing trigger for ${srv.name} to ${BILLING_TRIGGER_LABELS[nextTrigger] || nextTrigger}.`);
      await load();
    } catch (err) {
      setError(errMsg(err, 'Failed to update billing trigger.'));
    }
  };

  if (loading) return <LoadingSpinner label="Loading service catalogue & billing triggers..." />;

  return (
    <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-slate-900">Hospital Service Catalogue & Automatic Billing Triggers</h2>
          <p className="text-xs text-slate-500">
            Configure when each service auto-emits billable events (booking, commencement, completion, dispensing, daily inpatient, or manual procedure).
          </p>
        </div>
        {canManageTariffs && (
          <button
            type="button"
            onClick={() => setFormOpen((p) => !p)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
          >
            <PlusCircle className="h-3.5 w-3.5" /> Add Catalogue Service
          </button>
        )}
      </div>

      {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{error}</p>}

      {formOpen && canManageTariffs && (
        <form onSubmit={handleCreate} className="grid grid-cols-1 gap-3 sm:grid-cols-6 rounded-xl border border-blue-200 bg-blue-50/40 p-4 text-xs items-end">
          <div>
            <label className="block font-medium text-slate-700 mb-1">Code *</label>
            <input required value={form.rhic_code} onChange={(e) => setForm((p) => ({ ...p, rhic_code: e.target.value }))} placeholder="DEMO-SRV-01" className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5" />
          </div>
          <div className="sm:col-span-2">
            <label className="block font-medium text-slate-700 mb-1">Service Name *</label>
            <input required value={form.name} onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))} placeholder="e.g. Wound Dressing [DEMO]" className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5" />
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">Category</label>
            <select value={form.service_type} onChange={(e) => setForm((p) => ({ ...p, service_type: e.target.value }))} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
              {['consultation', 'lab', 'imaging', 'procedure', 'nursing', 'hospitalization', 'other'].map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="block font-medium text-slate-700 mb-1">Billing Trigger</label>
            <select value={form.billing_trigger} onChange={(e) => setForm((p) => ({ ...p, billing_trigger: e.target.value }))} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
              {Object.entries(BILLING_TRIGGER_LABELS).map(([k, lbl]) => (
                <option key={k} value={k}>{lbl}</option>
              ))}
            </select>
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className="rounded-lg bg-blue-600 px-3 py-1.5 font-semibold text-white">Save</button>
            <button type="button" onClick={() => setFormOpen(false)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">Cancel</button>
          </div>
        </form>
      )}

      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
          <thead className="bg-slate-50 font-semibold uppercase text-slate-500">
            <tr>
              <th className="px-4 py-2.5">Code / Name</th>
              <th className="px-4 py-2.5">Type</th>
              <th className="px-4 py-2.5">Billing Trigger</th>
              <th className="px-4 py-2.5">Configured Tariffs</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {(data.services || []).map((srv) => (
              <tr key={srv.id}>
                <td className="px-4 py-2.5">
                  <p className="font-semibold text-slate-900">{srv.name}</p>
                  <p className="font-mono text-[11px] text-slate-500">{srv.rhic_code} · Unit: {srv.unit || 'service'}</p>
                </td>
                <td className="px-4 py-2.5 uppercase font-semibold text-slate-700">{srv.service_type}</td>
                <td className="px-4 py-2.5">
                  {canManageTariffs ? (
                    <select
                      aria-label={`Trigger for ${srv.name}`}
                      value={srv.billing_trigger || 'on_completion'}
                      onChange={(e) => handleTriggerChange(srv, e.target.value)}
                      className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                    >
                      {Object.entries(BILLING_TRIGGER_LABELS).map(([k, lbl]) => (
                        <option key={k} value={k}>{lbl}</option>
                      ))}
                    </select>
                  ) : (
                    <span>{BILLING_TRIGGER_LABELS[srv.billing_trigger] || srv.billing_trigger}</span>
                  )}
                </td>
                <td className="px-4 py-2.5">
                  {(srv.prices || []).length === 0 ? (
                    <span className="text-amber-700">Tariff unconfigured (0 RWF)</span>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {srv.prices.map((pr) => (
                        <span key={pr.tariff_group_id} className="inline-block rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-700">
                          {pr.tariff_group_code}: <strong>{formatRwf(pr.price_level1)}</strong>
                        </span>
                      ))}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ShiftsAndAdvancesPanel({ user, canManageShifts, canCollectPayment, canReviewShifts, onFeedback }) {
  const [shifts, setShifts] = useState([]);
  const [deposits, setDeposits] = useState([]);
  const [patients, setPatients] = useState([]);
  const [openInvoices, setOpenInvoices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [openBalance, setOpenBalance] = useState('0');
  const [closeModal, setCloseModal] = useState(null);
  const [actualCash, setActualCash] = useState('');
  const [closeNotes, setCloseNotes] = useState('');
  const [depForm, setDepForm] = useState({ patient_id: '', amount: '', method: 'cash', payment_reference: '', notes: '' });
  const [allocModal, setAllocModal] = useState(null);
  const [allocForm, setAllocForm] = useState({ invoice_id: '', amount: '' });

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [shRes, depRes, vRes, invRes] = await Promise.all([
        listCashierShifts().catch(() => ({ shifts: [] })),
        listDeposits().catch(() => ({ deposits: [] })),
        listBillableVisits({ limit: 100 }).catch(() => ({ visits: [] })),
        listInvoices({ outstanding_only: 'true', limit: 50 }).catch(() => ({ invoices: [] })),
      ]);
      setShifts(shRes?.shifts || []);
      setDeposits(depRes?.deposits || []);
      const openInvList = invRes?.invoices || [];
      setOpenInvoices(openInvList);
      const ptMap = new Map();
      for (const v of vRes?.visits || []) {
        if (v.patient_id && !ptMap.has(Number(v.patient_id))) {
          ptMap.set(Number(v.patient_id), { id: Number(v.patient_id), full_name: v.patient_name, patient_no: v.patient_no });
        }
      }
      for (const inv of openInvList) {
        if (inv.patient_id && !ptMap.has(Number(inv.patient_id))) {
          ptMap.set(Number(inv.patient_id), { id: Number(inv.patient_id), full_name: inv.patient_name, patient_no: inv.patient_no });
        }
      }
      setPatients(Array.from(ptMap.values()));
    } catch (e) {
      setError(errMsg(e, 'Failed to load shifts and advances.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const myOpenShift = shifts.find((s) => s.status === 'open' && Number(s.cashier_id) === Number(user?.id));

  const handleOpenShift = async (e) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await openCashierShift({ opening_balance: Number(openBalance || 0) });
      onFeedback(`Opened cashier shift ${res.shift?.shift_no}.`);
      await load();
    } catch (err) {
      setError(errMsg(err, 'Could not open shift.'));
    }
  };

  const handleCloseShift = async (e) => {
    e.preventDefault();
    if (!closeModal) return;
    setError(null);
    try {
      const res = await closeCashierShift(closeModal.id, {
        actual_cash_closing: Number(actualCash),
        notes: closeNotes.trim() || undefined,
      });
      setCloseModal(null);
      setActualCash('');
      setCloseNotes('');
      onFeedback(`Closed shift ${res.shift?.shift_no} (Variance: ${formatRwf(res.shift?.variance_amount || 0)}).`);
      await load();
    } catch (err) {
      setError(errMsg(err, 'Could not close shift.'));
    }
  };

  const handleReviewShift = async (shiftId) => {
    setError(null);
    try {
      const res = await reviewCashierShift(shiftId, { review_notes: 'Supervisor verified shift closing' });
      onFeedback(`Reviewed & signed off shift ${res.shift?.shift_no}.`);
      await load();
    } catch (err) {
      setError(errMsg(err, 'Could not review shift.'));
    }
  };

  const handleCreateDeposit = async (e) => {
    e.preventDefault();
    setError(null);
    try {
      const res = await recordDeposit({
        patient_id: Number(depForm.patient_id),
        amount: Number(depForm.amount),
        method: depForm.method,
        payment_reference: depForm.payment_reference.trim() || undefined,
        notes: depForm.notes.trim() || undefined,
      });
      setDepForm({ patient_id: '', amount: '', method: 'cash', payment_reference: '', notes: '' });
      onFeedback(`Recorded advance deposit ${res.deposit?.deposit_no}.`);
      await load();
    } catch (err) {
      setError(errMsg(err, 'Could not record advance deposit.'));
    }
  };

  const handleAllocateDeposit = async (e) => {
    e.preventDefault();
    if (!allocModal) return;
    setError(null);
    try {
      await allocateDeposit(allocModal.id, {
        invoice_id: Number(allocForm.invoice_id),
        amount: allocForm.amount ? Number(allocForm.amount) : undefined,
      });
      setAllocModal(null);
      onFeedback(`Allocated deposit ${allocModal.deposit_no} to invoice.`);
      await load();
    } catch (err) {
      setError(errMsg(err, 'Failed to allocate deposit.'));
    }
  };

  if (loading) return <LoadingSpinner label="Loading cashier shifts and patient advances..." />;

  return (
    <div className="space-y-5">
      {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">{error}</p>}

      {/* Cashier Shift Desk */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Clock className="h-4 w-4 text-blue-600" /> Cashier Shifts & End-of-Shift Variance
            </h2>
            <p className="text-xs text-slate-500">All counter inflows and cash refunds automatically link to the cashier&apos;s active open shift.</p>
          </div>
          {(canManageShifts || canCollectPayment) && !myOpenShift && (
            <form onSubmit={handleOpenShift} className="flex items-center gap-2 text-xs">
              <input
                type="number"
                min="0"
                step="0.01"
                value={openBalance}
                onChange={(e) => setOpenBalance(e.target.value)}
                placeholder="Float (RWF)"
                className="w-28 rounded-lg border border-slate-300 px-2.5 py-1.5"
              />
              <button type="submit" className="rounded-lg bg-blue-600 px-3 py-1.5 font-semibold text-white hover:bg-blue-700">
                Open Shift
              </button>
            </form>
          )}
        </div>

        {myOpenShift && (
          <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div>
              <p className="font-bold text-blue-900">Active Shift: {myOpenShift.shift_no}</p>
              <p className="text-blue-800">
                Float: {formatRwf(myOpenShift.opening_balance)} · Cash In: {formatRwf(myOpenShift.total_cash_in)} · MoMo/Card/Bank: {formatRwf(myOpenShift.total_other_in)} · Refunds: {formatRwf(myOpenShift.total_refunds)} · <strong>Expected Cash: {formatRwf(myOpenShift.expected_cash_closing)}</strong>
                {Number(myOpenShift.total_pending_approval || 0) > 0 && (
                  <span className="ml-2 text-amber-700 font-semibold">· Pending Approval: {formatRwf(myOpenShift.total_pending_approval)}</span>
                )}
                {Number(myOpenShift.total_rejected_held || 0) > 0 && (
                  <span className="ml-2 text-red-700 font-semibold">· Rejected Cash Held: {formatRwf(myOpenShift.total_rejected_held)}</span>
                )}
              </p>
            </div>
            <button
              type="button"
              onClick={() => { setCloseModal(myOpenShift); setActualCash(String(myOpenShift.expected_cash_closing)); }}
              className="rounded-lg bg-slate-900 px-3 py-1.5 font-semibold text-white hover:bg-slate-800"
            >
              Close Shift & Reconcile Cash
            </button>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 font-semibold uppercase text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Shift # / Cashier</th>
                <th className="px-4 py-2.5 text-right">Float</th>
                <th className="px-4 py-2.5 text-right">Cash In</th>
                <th className="px-4 py-2.5 text-right">Other In</th>
                <th className="px-4 py-2.5 text-right">Expected Cash</th>
                <th className="px-4 py-2.5 text-right">Pending / Held Cash</th>
                <th className="px-4 py-2.5 text-right">Actual / Variance</th>
                <th className="px-4 py-2.5">Status &amp; Adjustments</th>
                <th className="px-4 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {shifts.map((s) => {
                const badge = SHIFT_STATUS_META[s.status] || { label: s.status, tone: 'slate' };
                const canCloseThis = s.status === 'open' && (Number(s.cashier_id) === Number(user?.id) || canReviewShifts);
                const canSignOff = s.status === 'closed' && canReviewShifts && Number(s.cashier_id) !== Number(user?.id);
                return (
                  <tr key={s.id}>
                    <td className="px-4 py-2.5">
                      <p className="font-mono font-semibold text-slate-900">{s.shift_no}</p>
                      <p className="text-[11px] text-slate-500">{s.cashier_name} · {formatDateTime(s.opened_at)}</p>
                    </td>
                    <td className="px-4 py-2.5 text-right">{formatRwf(s.opening_balance)}</td>
                    <td className="px-4 py-2.5 text-right text-emerald-700 font-medium">{formatRwf(s.total_cash_in)}</td>
                    <td className="px-4 py-2.5 text-right text-blue-700">{formatRwf(s.total_other_in)}</td>
                    <td className="px-4 py-2.5 text-right font-semibold">{formatRwf(s.expected_cash_closing)}</td>
                    <td className="px-4 py-2.5 text-right">
                      <div className="space-y-0.5">
                        <p className={Number(s.total_pending_approval || 0) > 0 ? 'font-semibold text-amber-700' : 'text-slate-500'}>
                          Pend: {formatRwf(s.total_pending_approval || 0)}
                        </p>
                        {Number(s.total_rejected_held || 0) > 0 && (
                          <p className="font-semibold text-red-600">Held: {formatRwf(s.total_rejected_held)}</p>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      {s.actual_cash_closing !== null ? (
                        <div>
                          <span className="font-semibold">{formatRwf(s.actual_cash_closing)}</span>
                          <p className={`text-[11px] font-semibold ${s.variance_amount < 0 ? 'text-red-600' : s.variance_amount > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
                            Var: {formatRwf(s.variance_amount)}
                          </p>
                        </div>
                      ) : '—'}
                    </td>
                    <td className="px-4 py-2.5 space-y-1">
                      <StatusBadge label={badge.label} tone={badge.tone} />
                      {Number(s.post_closure_adjustment_count || 0) > 0 && (
                        <p className="text-[11px] font-medium text-indigo-700">
                          Post-closure adj: {s.post_closure_adjustment_count} ({formatRwf(s.post_closure_adjustment_amount || 0)})
                        </p>
                      )}
                      {Boolean(Number(s.exceptional_signoff) === 1 || s.exceptional_signoff === true) && (
                        <p className="text-[11px] font-medium text-amber-800" title={s.exceptional_signoff_reason || ''}>
                          Exceptional sign-off: {s.exceptional_signoff_reason || 'Documented'}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-1">
                      {canCloseThis && (
                        <button type="button" onClick={() => { setCloseModal(s); setActualCash(String(s.expected_cash_closing)); }} className="rounded border border-slate-300 px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-50">
                          Close
                        </button>
                      )}
                      {canSignOff && (
                        <button type="button" onClick={() => handleReviewShift(s.id)} className="rounded border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-semibold text-emerald-700 hover:bg-emerald-100">
                          Supervisor Sign-Off
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Patient Advance Deposits */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Wallet className="h-4 w-4 text-emerald-600" /> Patient Advance Deposits & Retainers ({deposits.length})
            </h2>
            <p className="text-xs text-slate-500">Deposits count into the cashier shift upon receipt and settle patient invoices later without double-counting cash.</p>
          </div>
        </div>

        {canCollectPayment && (
          <form onSubmit={handleCreateDeposit} className="grid grid-cols-1 gap-2 sm:grid-cols-6 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs items-end">
            <div className="sm:col-span-2">
              <label className="block font-medium text-slate-700 mb-1">Patient *</label>
              <select required value={depForm.patient_id} onChange={(e) => setDepForm((p) => ({ ...p, patient_id: e.target.value }))} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
                <option value="">— Select Patient —</option>
                {patients.map((pt) => <option key={pt.id} value={pt.id}>{pt.full_name} ({pt.patient_no})</option>)}
              </select>
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Amount (RWF) *</label>
              <input required type="number" min="1" step="0.01" value={depForm.amount} onChange={(e) => setDepForm((p) => ({ ...p, amount: e.target.value }))} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5" />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Method</label>
              <select value={depForm.method} onChange={(e) => setDepForm((p) => ({ ...p, method: e.target.value }))} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
                <option value="cash">Cash</option>
                <option value="momo">MTN MoMo</option>
                <option value="airtel">Airtel Money</option>
                <option value="card">Card / POS</option>
                <option value="bank">Bank Transfer</option>
              </select>
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Notes</label>
              <input value={depForm.notes} onChange={(e) => setDepForm((p) => ({ ...p, notes: e.target.value }))} placeholder="Advance retainer" className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5" />
            </div>
            <button type="submit" className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-700">Record Deposit</button>
          </form>
        )}

        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 font-semibold uppercase text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Deposit #</th>
                <th className="px-4 py-2.5">Patient</th>
                <th className="px-4 py-2.5 text-right">Received</th>
                <th className="px-4 py-2.5 text-right">Allocated</th>
                <th className="px-4 py-2.5 text-right">Available</th>
                <th className="px-4 py-2.5">Status</th>
                {canCollectPayment && <th className="px-4 py-2.5 text-right">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {deposits.map((d) => (
                <tr key={d.id}>
                  <td className="px-4 py-2.5 font-mono font-semibold text-slate-900">
                    {d.deposit_no}
                    <p className="font-sans font-normal text-[11px] text-slate-500 uppercase">{d.method}</p>
                  </td>
                  <td className="px-4 py-2.5">{d.patient_name} ({d.patient_no})</td>
                  <td className="px-4 py-2.5 text-right font-semibold">{formatRwf(d.amount)}</td>
                  <td className="px-4 py-2.5 text-right text-slate-600">{formatRwf(d.allocated_amount)}</td>
                  <td className="px-4 py-2.5 text-right font-bold text-emerald-700">{formatRwf(d.available_balance)}</td>
                  <td className="px-4 py-2.5"><StatusBadge label={d.status} tone={d.status === 'active' ? 'emerald' : 'slate'} /></td>
                  {canCollectPayment && (
                    <td className="px-4 py-2.5 text-right">
                      {d.status === 'active' && d.available_balance > 0 ? (
                        <button
                          type="button"
                          onClick={() => {
                            const matchInv = openInvoices.find((i) => Number(i.patient_id) === Number(d.patient_id));
                            setAllocModal(d);
                            setAllocForm({ invoice_id: matchInv ? String(matchInv.id) : '', amount: String(d.available_balance) });
                          }}
                          className="rounded border border-blue-200 bg-blue-50 px-2.5 py-1 font-semibold text-blue-700 hover:bg-blue-100"
                        >
                          Allocate
                        </button>
                      ) : '—'}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Close Shift Modal */}
      {closeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl space-y-4 text-xs">
            <div className="flex justify-between items-center">
              <h3 className="text-base font-bold text-slate-900">Close Shift {closeModal.shift_no}</h3>
              <button type="button" onClick={() => setCloseModal(null)}><X className="h-4 w-4 text-slate-400" /></button>
            </div>
            <p className="text-slate-600">System expected cash closing: <strong>{formatRwf(closeModal.expected_cash_closing)}</strong></p>
            <form onSubmit={handleCloseShift} className="space-y-3">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Actual Physical Cash Count (RWF) *</label>
                <input required type="number" min="0" step="0.01" value={actualCash} onChange={(e) => setActualCash(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Closing / Variance Notes</label>
                <input value={closeNotes} onChange={(e) => setCloseNotes(e.target.value)} placeholder="Explain any overage/shortage..." className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setCloseModal(null)} className="rounded-lg border border-slate-300 px-3 py-1.5">Cancel</button>
                <button type="submit" className="rounded-lg bg-slate-900 px-4 py-1.5 font-semibold text-white">Submit Shift Close</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Allocate Deposit Modal */}
      {allocModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl space-y-4 text-xs">
            <div className="flex justify-between items-center">
              <h3 className="text-base font-bold text-slate-900">Allocate {allocModal.deposit_no}</h3>
              <button type="button" onClick={() => setAllocModal(null)}><X className="h-4 w-4 text-slate-400" /></button>
            </div>
            <form onSubmit={handleAllocateDeposit} className="space-y-3">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Patient Unpaid Invoice *</label>
                <select required value={allocForm.invoice_id} onChange={(e) => setAllocForm((p) => ({ ...p, invoice_id: e.target.value }))} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2">
                  <option value="">— Select Invoice —</option>
                  {openInvoices.filter((i) => Number(i.patient_id) === Number(allocModal.patient_id)).map((inv) => (
                    <option key={inv.id} value={inv.id}>{inv.invoice_no} — Pat Bal: {formatRwf(inv.patient_balance)}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Allocation Amount (RWF)</label>
                <input type="number" min="1" step="0.01" value={allocForm.amount} onChange={(e) => setAllocForm((p) => ({ ...p, amount: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setAllocModal(null)} className="rounded-lg border border-slate-300 px-3 py-1.5">Cancel</button>
                <button type="submit" className="rounded-lg bg-blue-600 px-4 py-1.5 font-semibold text-white">Allocate to Invoice</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export function InpatientBedsPanel({ canManageTariffs, canApproveClearance, onFeedback }) {
  const [wards, setWards] = useState([]);
  const [admissions, setAdmissions] = useState([]);
  const [visits, setVisits] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [wardForm, setWardForm] = useState({ ward_name: '', ward_type: 'Medical' });
  const [bedForm, setBedForm] = useState({ ward_id: '', bed_number: '' });
  const [admitForm, setAdmitForm] = useState({ visit_id: '', bed_id: '', daily_bed_rate: '15000' });
  const [excModal, setExcModal] = useState(null);
  const [excReason, setExcReason] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [wRes, aRes, vRes] = await Promise.all([
        listWardsAndBeds(),
        listAdmissions(),
        listBillableVisits({ limit: 50 }).catch(() => ({ visits: [] })),
      ]);
      setWards(wRes?.wards || []);
      setAdmissions(aRes?.admissions || []);
      setVisits(vRes?.visits || []);
      if (wRes?.wards?.length && !bedForm.ward_id) {
        setBedForm((p) => ({ ...p, ward_id: String(wRes.wards[0].id) }));
      }
    } catch (e) {
      setError(errMsg(e, 'Failed to load inpatient wards and admissions.'));
    } finally {
      setLoading(false);
    }
  }, [bedForm.ward_id]);

  useEffect(() => {
    load();
  }, [load]);

  const availableBeds = wards.flatMap((w) => (w.beds || []).filter((b) => b.status === 'available').map((b) => ({ ...b, ward_name: w.ward_name })));

  const handleCreateWard = async (e) => {
    e.preventDefault();
    setError(null);
    try {
      await createWard(wardForm);
      setWardForm({ ward_name: '', ward_type: 'Medical' });
      onFeedback('Ward created.');
      await load();
    } catch (err) {
      setError(errMsg(err, 'Could not create ward.'));
    }
  };

  const handleCreateBed = async (e) => {
    e.preventDefault();
    setError(null);
    try {
      await createBed({ ward_id: Number(bedForm.ward_id), bed_number: bedForm.bed_number });
      setBedForm((p) => ({ ...p, bed_number: '' }));
      onFeedback('Bed added to ward.');
      await load();
    } catch (err) {
      setError(errMsg(err, 'Could not add bed.'));
    }
  };

  const handleAdmit = async (e) => {
    e.preventDefault();
    setError(null);
    try {
      await admitVisitPatient(Number(admitForm.visit_id), {
        bed_id: Number(admitForm.bed_id),
        daily_bed_rate: Number(admitForm.daily_bed_rate || 0),
      });
      setAdmitForm({ visit_id: '', bed_id: '', daily_bed_rate: '15000' });
      onFeedback('Patient admitted to inpatient bed.');
      await load();
    } catch (err) {
      setError(errMsg(err, 'Could not admit patient.'));
    }
  };

  const handlePostDailyCharge = async (admissionId) => {
    setError(null);
    try {
      const today = new Date().toISOString().slice(0, 10);
      await postDailyBedCharge(admissionId, { charge_date: today });
      onFeedback(`Posted daily bed charge for ${today}.`);
      await load();
    } catch (err) {
      setError(errMsg(err, 'Could not post daily bed charge.'));
    }
  };

  const handleDischarge = async (admissionId) => {
    setError(null);
    try {
      const res = await dischargeAdmission(admissionId, {});
      onFeedback(`Clinical discharge completed (Clearance status: ${res.admission?.discharge_financial_status}).`);
      await load();
    } catch (err) {
      setError(errMsg(err, 'Could not discharge patient.'));
    }
  };

  const handleApproveException = async (e) => {
    e.preventDefault();
    if (!excModal) return;
    setError(null);
    try {
      await approveDischargeBillingException(excModal.id, { reason: excReason });
      setExcModal(null);
      setExcReason('');
      onFeedback('Discharge billing clearance exception approved & logged.');
      await load();
    } catch (err) {
      setError(errMsg(err, 'Failed to approve clearance exception.'));
    }
  };

  if (loading) return <LoadingSpinner label="Loading inpatient beds & admissions..." />;

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-900 flex items-center gap-2">
        <ShieldAlert className="h-4 w-4 text-amber-600 shrink-0" />
        <span><strong>Non-Blocking Clinical Discharge Policy:</strong> Unpaid inpatient balances never delay emergency or clinical discharge. Open balances flag financial clearance for Cashier follow-up or authorized exception approval.</span>
      </div>

      {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">{error}</p>}

      {canManageTariffs && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <form onSubmit={handleCreateWard} className="rounded-xl border border-slate-200 bg-white p-4 text-xs flex flex-wrap gap-2 items-end">
            <div className="flex-1 min-w-36">
              <label className="block font-medium text-slate-700 mb-1">New Ward Name</label>
              <input required value={wardForm.ward_name} onChange={(e) => setWardForm((p) => ({ ...p, ward_name: e.target.value }))} placeholder="e.g. Surgical Ward [DEMO]" className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5" />
            </div>
            <button type="submit" className="rounded-lg bg-slate-800 px-3 py-1.5 font-semibold text-white">Add Ward</button>
          </form>

          <form onSubmit={handleCreateBed} className="rounded-xl border border-slate-200 bg-white p-4 text-xs flex flex-wrap gap-2 items-end">
            <div className="flex-1 min-w-36">
              <label className="block font-medium text-slate-700 mb-1">Ward</label>
              <select required value={bedForm.ward_id} onChange={(e) => setBedForm((p) => ({ ...p, ward_id: e.target.value }))} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
                <option value="">— Select Ward —</option>
                {wards.map((w) => <option key={w.id} value={w.id}>{w.ward_name}</option>)}
              </select>
            </div>
            <div className="w-32">
              <label className="block font-medium text-slate-700 mb-1">Bed #</label>
              <input required value={bedForm.bed_number} onChange={(e) => setBedForm((p) => ({ ...p, bed_number: e.target.value }))} placeholder="BED-101" className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5" />
            </div>
            <button type="submit" className="rounded-lg bg-slate-800 px-3 py-1.5 font-semibold text-white">Add Bed</button>
          </form>
        </div>
      )}

      {/* Admit Visit to Bed */}
      <form onSubmit={handleAdmit} className="rounded-xl border border-slate-200 bg-white p-4 text-xs grid grid-cols-1 gap-3 sm:grid-cols-4 items-end">
        <div>
          <label className="block font-medium text-slate-700 mb-1">Visit *</label>
          <select required value={admitForm.visit_id} onChange={(e) => setAdmitForm((p) => ({ ...p, visit_id: e.target.value }))} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
            <option value="">— Select Visit —</option>
            {visits.map((v) => <option key={v.id} value={v.id}>{v.visit_no} — {v.patient_name}</option>)}
          </select>
        </div>
        <div>
          <label className="block font-medium text-slate-700 mb-1">Available Bed *</label>
          <select required value={admitForm.bed_id} onChange={(e) => setAdmitForm((p) => ({ ...p, bed_id: e.target.value }))} className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
            <option value="">— Select Bed —</option>
            {availableBeds.map((b) => <option key={b.id} value={b.id}>{b.ward_name} · {b.bed_number}</option>)}
          </select>
        </div>
        <div>
          <label className="block font-medium text-slate-700 mb-1">Daily Bed Rate (RWF)</label>
          <input type="number" min="0" step="0.01" value={admitForm.daily_bed_rate} onChange={(e) => setAdmitForm((p) => ({ ...p, daily_bed_rate: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5" />
        </div>
        <button type="submit" className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 font-semibold text-white hover:bg-blue-700">
          <BedDouble className="h-3.5 w-3.5" /> Admit Patient
        </button>
      </form>

      {/* Admissions Table */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        <div className="border-b border-slate-200 bg-slate-50 px-5 py-3">
          <h2 className="text-sm font-bold text-slate-900">Inpatient Admissions & Bed Billing ({admissions.length})</h2>
        </div>
        {admissions.length === 0 ? (
          <p className="p-8 text-center text-xs text-slate-500">No inpatient admissions recorded yet.</p>
        ) : (
          <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
            <thead className="bg-slate-50 font-semibold uppercase text-slate-500">
              <tr>
                <th className="px-4 py-2.5">Patient / Visit</th>
                <th className="px-4 py-2.5">Ward & Bed</th>
                <th className="px-4 py-2.5 text-right">Daily Rate</th>
                <th className="px-4 py-2.5">Clinical Status</th>
                <th className="px-4 py-2.5">Billing Clearance</th>
                <th className="px-4 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {admissions.map((a) => (
                <tr key={a.id}>
                  <td className="px-4 py-2.5">
                    <p className="font-semibold text-slate-900">{a.patient_name}</p>
                    <p className="font-mono text-[11px] text-slate-500">{a.patient_no} · {a.visit_no}</p>
                  </td>
                  <td className="px-4 py-2.5">{a.ward_name || 'Ward'} · <strong>{a.bed_number}</strong></td>
                  <td className="px-4 py-2.5 text-right font-semibold">{formatRwf(a.daily_bed_rate)}</td>
                  <td className="px-4 py-2.5"><StatusBadge label={a.status} tone={a.status === 'admitted' ? 'blue' : 'slate'} /></td>
                  <td className="px-4 py-2.5">
                    <StatusBadge
                      label={a.discharge_financial_status}
                      tone={a.discharge_financial_status === 'cleared' ? 'emerald' : a.discharge_financial_status === 'exception_approved' ? 'indigo' : 'amber'}
                    />
                  </td>
                  <td className="px-4 py-2.5 text-right space-x-1 whitespace-nowrap">
                    {a.status === 'admitted' && (
                      <>
                        <button type="button" onClick={() => handlePostDailyCharge(a.id)} className="rounded border border-blue-200 bg-blue-50 px-2.5 py-1 font-semibold text-blue-700 hover:bg-blue-100">
                          Post Today Bed Charge
                        </button>
                        <button type="button" onClick={() => handleDischarge(a.id)} className="rounded border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-50">
                          Discharge Patient
                        </button>
                      </>
                    )}
                    {canApproveClearance && a.discharge_financial_status === 'pending' && a.status === 'discharged' && (
                      <button type="button" onClick={() => { setExcModal(a); setExcReason(''); }} className="rounded border border-indigo-200 bg-indigo-50 px-2.5 py-1 font-semibold text-indigo-700 hover:bg-indigo-100">
                        <CheckCircle2 className="inline h-3 w-3 mr-1" /> Approve Exception
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {excModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl space-y-4 text-xs">
            <h3 className="text-base font-bold text-slate-900">Approve Discharge Billing Exception</h3>
            <p className="text-slate-600">Authorize non-blocking financial exception for {excModal.patient_name} ({excModal.visit_no}).</p>
            <form onSubmit={handleApproveException} className="space-y-3">
              <input required minLength={5} value={excReason} onChange={(e) => setExcReason(e.target.value)} placeholder="Mandatory justification (5+ characters)..." className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setExcModal(null)} className="rounded-lg border border-slate-300 px-3 py-1.5">Cancel</button>
                <button type="submit" className="rounded-lg bg-indigo-600 px-4 py-1.5 font-semibold text-white">Approve & Audit</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
