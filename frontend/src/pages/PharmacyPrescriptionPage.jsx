import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ClipboardList,
  History,
  Lock,
  Pill,
  RefreshCw,
  RotateCcw,
  Stethoscope,
  UserRound,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasAnyPermission, hasPermission } from '../utils/permissions';
import { getVisitPaymentGates } from '../services/financeService';
import PaymentGateBadge from '../components/common/PaymentGateBadge';
import {
  cancelPharmacyPrescription,
  dispensePrescription,
  getPharmacyPrescriptionDetail,
  listDrugsInventory,
  reverseDispensation,
  substitutePrescriptionDrug,
} from '../services/pharmacyService';
import StatusBadge from '../components/common/StatusBadge';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import ConfirmationModal from '../components/common/ConfirmationModal';
import { formatDateTime, formatNumber, formatRwf } from '../utils/formatters';
import {
  generateDispenseRequestId,
  getDispensationStatusBadgeProps,
  getPharmacyStatusBadgeProps,
  validateCancelPrescriptionReason,
  validateDispenseForm,
  validateReversalReason,
} from '../utils/pharmacyHelpers';

function getApiErrorMessage(err, fallback) {
  return err?.response?.data?.error?.message || err?.message || fallback;
}

export default function PharmacyPrescriptionPage() {
  const { id } = useParams();
  const { user } = useAuth();
  const canDispense = hasPermission(user, 'pharmacy.dispense');

  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [feedback, setFeedback] = useState(null);

  // Dispense form state
  const [qtyInput, setQtyInput] = useState('');
  const [batchNumber, setBatchNumber] = useState('');
  const [notes, setNotes] = useState('');
  const [clientRequestId, setClientRequestId] = useState(() => generateDispenseRequestId());
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState(null);

  // Reversal modal state
  const [reverseTarget, setReverseTarget] = useState(null);
  const [reversing, setReversing] = useState(false);
  const [reverseError, setReverseError] = useState(null);

  // Cancel / reject Rx modal state
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState(null);
  const [itemGate, setItemGate] = useState(null);
  const [catalogDrugs, setCatalogDrugs] = useState([]);
  const [subForm, setSubForm] = useState({ substitute_drug_id: '', reason: '' });
  const [substituting, setSubstituting] = useState(false);
  const canOpenBilling = hasAnyPermission(user, ['finance.invoices.create', 'finance.invoices.view', 'finance.payments.collect', 'billing.manage']);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [data, inv] = await Promise.all([
        getPharmacyPrescriptionDetail(id),
        canDispense ? listDrugsInventory().catch(() => ({ drugs: [] })) : Promise.resolve({ drugs: [] }),
      ]);
      setDetail(data);
      setCatalogDrugs(inv?.drugs || []);
      const rem = data?.prescription?.remaining_quantity ?? 0;
      setQtyInput(rem > 0 ? String(rem) : '');
      if (data?.prescription?.visit_id) {
        const gates = await getVisitPaymentGates(data.prescription.visit_id).catch(() => null);
        const match = (gates?.prescriptions || []).find((g) => Number(g.id) === Number(data.prescription.id)) || null;
        setItemGate(match);
      }
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load prescription details.'));
    } finally {
      setLoading(false);
    }
  }, [id, canDispense]);

  useEffect(() => {
    loadDetail();
  }, [loadDetail]);

  const handleDispenseSubmit = async (e) => {
    e.preventDefault();
    if (!detail?.prescription || submitting) return;

    const rx = detail.prescription;
    const validation = validateDispenseForm({
      quantity_dispensed: qtyInput,
      remaining_quantity: rx.remaining_quantity,
      drug_stock_qty: rx.drug_stock_qty,
      notes,
    });

    if (!validation.valid) {
      setFormError(validation.error);
      return;
    }

    setSubmitting(true);
    setFormError(null);
    setFeedback(null);

    try {
      const result = await dispensePrescription(rx.id, {
        quantity_dispensed: validation.quantity,
        batch_number: batchNumber.trim() || undefined,
        notes: notes.trim() || undefined,
        client_request_id: clientRequestId,
      });

      setDetail({
        prescription: result.prescription,
        dispensing_history: result.dispensing_history || [],
        audit_history: result.audit_history || [],
      });
      const nextRem = result.prescription?.remaining_quantity ?? 0;
      setQtyInput(nextRem > 0 ? String(nextRem) : '');
      setBatchNumber('');
      setNotes('');
      // Generate fresh idempotency key for any subsequent partial dispense
      setClientRequestId(generateDispenseRequestId());

      setFeedback({
        type: 'success',
        message:
          result.dispensation?.dispense_type === 'full'
            ? `Dispensed ${validation.quantity} ${rx.drug_unit || 'unit(s)'}. Prescription is now fully dispensed.`
            : `Recorded partial dispensation of ${validation.quantity} ${rx.drug_unit || 'unit(s)'}. Remaining balance: ${nextRem}.`,
      });
    } catch (err) {
      setFormError(getApiErrorMessage(err, 'Failed to dispense medication.'));
    } finally {
      setSubmitting(false);
    }
  };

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
      const updated = await reverseDispensation(reverseTarget.id, { reason: check.reason });
      setDetail(updated);
      const nextRem = updated?.prescription?.remaining_quantity ?? 0;
      setQtyInput(nextRem > 0 ? String(nextRem) : '');
      setClientRequestId(generateDispenseRequestId());
      setReverseTarget(null);
      setFeedback({
        type: 'success',
        message: `Dispensation #${reverseTarget.id} reversed cleanly and stock restored.`,
      });
    } catch (err) {
      setReverseError(getApiErrorMessage(err, 'Failed to reverse dispensation.'));
    } finally {
      setReversing(false);
    }
  };

  const handleConfirmCancelRx = async (reason) => {
    const check = validateCancelPrescriptionReason(reason);
    if (!check.valid) {
      setCancelError(check.error);
      return;
    }
    setCancelling(true);
    setCancelError(null);
    try {
      const updated = await cancelPharmacyPrescription(id, { reason: check.reason });
      setDetail(updated);
      setQtyInput('');
      setCancelOpen(false);
      setFeedback({
        type: 'success',
        message: `Prescription #${id} marked cancelled with documented clinical/stock reason.`,
      });
    } catch (err) {
      setCancelError(getApiErrorMessage(err, 'Failed to cancel prescription.'));
    } finally {
      setCancelling(false);
    }
  };

  if (loading) {
    return (
      <div className="py-16">
        <LoadingSpinner label="Loading prescription workspace..." />
      </div>
    );
  }

  if (error && !detail?.prescription) {
    return (
      <div className="space-y-4">
        <Link to="/pharmacy" className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-600 hover:underline">
          <ArrowLeft className="h-4 w-4" />
          Back to Pharmacy Queue
        </Link>
        <ErrorState title="Could not load prescription" message={error} onRetry={loadDetail} />
      </div>
    );
  }

  const rx = detail?.prescription;
  const history = detail?.dispensing_history || [];
  const substitutions = detail?.substitutions || [];
  const auditHistory = detail?.audit_history || [];
  if (!rx) return null;

  const handleSubstituteSubmit = async (e) => {
    e.preventDefault();
    if (!subForm.substitute_drug_id || !subForm.reason.trim()) return;
    setSubstituting(true);
    setFormError(null);
    try {
      const updated = await substitutePrescriptionDrug(rx.id, {
        substitute_drug_id: Number(subForm.substitute_drug_id),
        reason: subForm.reason.trim(),
      });
      setDetail(updated);
      setSubForm({ substitute_drug_id: '', reason: '' });
      setFeedback({ type: 'success', message: 'Authorized therapeutic substitution recorded.' });
    } catch (err) {
      setFormError(getApiErrorMessage(err, 'Failed to record therapeutic substitution.'));
    } finally {
      setSubstituting(false);
    }
  };

  const badge = getPharmacyStatusBadgeProps(rx.status);
  const canSubmitDispense =
    canDispense &&
    rx.status !== 'cancelled' &&
    rx.visit_status !== 'cancelled' &&
    rx.remaining_quantity > 0;
  const canCancelRx =
    canDispense &&
    !['cancelled', 'dispensed'].includes(rx.status) &&
    rx.visit_status !== 'cancelled' &&
    Number(rx.dispensed_quantity || 0) === 0;

  const pct = rx.quantity > 0 ? Math.min(100, Math.round((rx.dispensed_quantity / rx.quantity) * 100)) : 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-3 text-xs font-medium text-blue-600 mb-1">
            <Link to="/pharmacy" className="inline-flex items-center gap-1 hover:underline">
              <ArrowLeft className="h-3.5 w-3.5" />
              Pharmacy Queue
            </Link>
            <span className="text-slate-300">|</span>
            <Link to={`/patients/${rx.patient_id}`} className="hover:underline">
              Patient Profile ({rx.patient_no})
            </Link>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-bold text-slate-900">Prescription #{rx.id} — {rx.drug_name}</h1>
            <StatusBadge label={badge.label} tone={badge.tone} />
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Prescribed {formatDateTime(rx.created_at)} by {rx.prescribed_by_name || 'Clinician'} · Visit {rx.visit_no}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canCancelRx && (
            <button
              type="button"
              onClick={() => {
                setCancelError(null);
                setCancelOpen(true);
              }}
              className="inline-flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-sm font-medium text-red-700 hover:bg-red-100"
            >
              <X className="h-4 w-4" />
              Reject / Cancel Rx
            </button>
          )}
          <button
            type="button"
            onClick={loadDetail}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-4 w-4" />
            Refresh
          </button>
        </div>
      </div>

      {rx.status === 'cancelled' && rx.status_reason && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-900">
          <strong>Cancelled / Rejected:</strong> {rx.status_reason}
          {rx.cancelled_by_name && ` — by ${rx.cancelled_by_name}`}
          {rx.cancelled_at && ` (${formatDateTime(rx.cancelled_at)})`}
        </div>
      )}

      {/* Stage 8: Individual Prescription Payment Clearance Banner */}
      {rx.payment_gate_enforced && rx.status !== 'cancelled' && (
        <div
          className={`rounded-xl border p-4 text-xs space-y-1.5 ${
            itemGate ? (itemGate.cleared ? 'border-emerald-200 bg-emerald-50/70 text-emerald-950' : 'border-amber-300 bg-amber-50 text-amber-950') : 'border-slate-200 bg-white'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="font-bold text-sm">Individual Prescription Payment Clearance</span>
              <PaymentGateBadge status={itemGate?.payment_gate_status || rx.payment_gate_status} />
            </div>
            <div className="flex items-center gap-2">
              {canOpenBilling && itemGate && !itemGate.cleared && (
                <Link
                  to={`/billing?visit_id=${rx.visit_id}`}
                  className="rounded-lg bg-blue-600 px-3 py-1.5 font-semibold text-white hover:bg-blue-700"
                >
                  Invoice &amp; Collect Payment
                </Link>
              )}
              <button
                type="button"
                onClick={loadDetail}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-50"
              >
                Refresh Clearance
              </button>
            </div>
          </div>
          {itemGate && (
            <>
              <div className="flex flex-wrap gap-4 text-[11px]">
                <span>Patient Responsibility: <strong>{formatRwf(itemGate.patient_responsibility)}</strong></span>
                <span>Insurer Responsibility: <strong>{formatRwf(itemGate.insurer_responsibility)}</strong></span>
                <span>Paid: <strong>{formatRwf(itemGate.patient_paid)}</strong></span>
                <span>Balance Due: <strong>{formatRwf(itemGate.balance_due)}</strong></span>
              </div>
              {!itemGate.cleared && itemGate.block_reason && (
                <p className="font-medium text-amber-900">
                  <strong>Blocked:</strong> {itemGate.block_reason}
                </p>
              )}
            </>
          )}
        </div>
      )}

      {/* Feedback */}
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

      {/* Safety Alert Banner */}
      {(rx.patient_allergies || rx.patient_chronic_diseases) && (
        <div className="rounded-xl border border-red-200 bg-red-50/90 px-4 py-3 flex flex-wrap items-center gap-4 text-xs text-red-900">
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-4 w-4 text-red-600 shrink-0" />
            Clinical Safety Check:
          </div>
          {rx.patient_allergies && (
            <span>
              <strong>Allergies:</strong> {rx.patient_allergies}
            </span>
          )}
          {rx.patient_chronic_diseases && (
            <span>
              <strong>Chronic Conditions:</strong> {rx.patient_chronic_diseases}
            </span>
          )}
        </div>
      )}

      {/* Summary Cards */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        {/* Patient & Prescriber Info */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <UserRound className="h-4 w-4 text-blue-600" />
            Patient & Prescriber
          </h2>
          <dl className="space-y-2 text-xs">
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Patient Name</dt>
              <dd className="font-semibold text-slate-900 text-right">{rx.patient_name}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Patient ID</dt>
              <dd className="font-mono text-slate-800">{rx.patient_no}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Sex / DOB</dt>
              <dd className="text-slate-800">{rx.patient_sex || '—'} · {rx.patient_dob || '—'}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Phone</dt>
              <dd className="text-slate-800">{rx.patient_phone || '—'}</dd>
            </div>
            <div className="border-t border-slate-100 pt-2 flex justify-between gap-2">
              <dt className="text-slate-500 flex items-center gap-1">
                <ClipboardList className="h-3.5 w-3.5" /> Visit
              </dt>
              <dd className="font-medium text-slate-800">{rx.visit_no} ({rx.visit_type})</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500 flex items-center gap-1">
                <Stethoscope className="h-3.5 w-3.5" /> Prescriber
              </dt>
              <dd className="font-medium text-slate-800">{rx.prescribed_by_name || 'Clinician'}</dd>
            </div>
            {rx.consultation_id && (
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Consultation Ref</dt>
                <dd className="font-mono text-slate-700">#{rx.consultation_id}</dd>
              </div>
            )}
            {rx.prescription_no && (
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">e-Rx Number</dt>
                <dd className="font-mono font-semibold text-slate-800">{rx.prescription_no}</dd>
              </div>
            )}
            {rx.digital_signature_hash && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-2 text-[11px] text-emerald-900 space-y-0.5">
                <div className="font-semibold">Digitally Signed e-Rx</div>
                <div>Signer: {rx.prescriber_name_snapshot || rx.prescribed_by_name || 'Clinician'}</div>
                <div className="font-mono truncate">QR Token: {rx.qr_verification_token?.slice(0, 18)}...</div>
                <div className="font-mono truncate">Sig: {rx.digital_signature_hash.slice(0, 18)}...</div>
              </div>
            )}
          </dl>
        </div>

        {/* Regimen & Dispense Progress */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4 lg:col-span-2">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <Pill className="h-4 w-4 text-blue-600" />
            Prescribed Regimen & Fulfillment
          </h2>

          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 text-xs">
            <div className="rounded-lg bg-slate-50 p-3 border border-slate-200">
              <p className="text-slate-500">Dose</p>
              <p className="mt-1 text-sm font-semibold text-slate-900">{rx.dose || '—'}</p>
            </div>
            <div className="rounded-lg bg-slate-50 p-3 border border-slate-200">
              <p className="text-slate-500">Frequency</p>
              <p className="mt-1 text-sm font-semibold text-slate-900">{rx.frequency || '—'}</p>
            </div>
            <div className="rounded-lg bg-slate-50 p-3 border border-slate-200">
              <p className="text-slate-500">Duration</p>
              <p className="mt-1 text-sm font-semibold text-slate-900">
                {rx.duration_days ? `${rx.duration_days} day(s)` : '—'}
              </p>
            </div>
            <div className="rounded-lg bg-slate-50 p-3 border border-slate-200">
              <p className="text-slate-500">Live Stock</p>
              <p className={`mt-1 text-sm font-semibold ${rx.drug_stock_qty < rx.remaining_quantity ? 'text-red-600' : 'text-emerald-700'}`}>
                {formatNumber(rx.drug_stock_qty)} {rx.drug_unit || 'units'}
              </p>
            </div>
          </div>

          {rx.instructions && (
            <div className="rounded-lg border border-blue-100 bg-blue-50/60 px-3.5 py-2.5 text-xs text-slate-700">
              <span className="font-semibold text-blue-900">Prescriber Instructions: </span>
              {rx.instructions}
            </div>
          )}

          <div className="rounded-lg border border-slate-200 p-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold">
              <span className="text-slate-700">
                Prescribed: {formatNumber(rx.quantity)} {rx.drug_unit || 'units'}
              </span>
              <span className="text-blue-700">
                Dispensed: {formatNumber(rx.dispensed_quantity)}
              </span>
              <span className="text-slate-900">
                Remaining Balance: {formatNumber(rx.remaining_quantity)}
              </span>
            </div>
            <div className="h-2.5 w-full rounded-full bg-slate-100 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${
                  pct >= 100 ? 'bg-emerald-500' : pct > 0 ? 'bg-indigo-500' : 'bg-amber-400'
                }`}
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Dispensing Form */}
      {canDispense && rx.status !== 'cancelled' && Number(rx.dispensed_quantity || 0) === 0 && catalogDrugs.length > 0 && (
        <form onSubmit={handleSubstituteSubmit} className="rounded-xl border border-indigo-200 bg-indigo-50/30 p-4 space-y-3 text-xs">
          <div className="font-semibold text-slate-900">Authorized Therapeutic / Generic Substitution (Prior to Dispensing)</div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <select
              required
              value={subForm.substitute_drug_id}
              onChange={(e) => setSubForm((p) => ({ ...p, substitute_drug_id: e.target.value }))}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2"
            >
              <option value="">Select active non-expired substitute...</option>
              {catalogDrugs
                .filter((d) => Number(d.id) !== Number(rx.drug_id) && d.is_active !== false && !d.is_expired && d.stock_qty > 0)
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} (Stock: {d.stock_qty} · {formatRwf(d.unit_price)})
                  </option>
                ))}
            </select>
            <input
              type="text"
              required
              minLength={5}
              value={subForm.reason}
              onChange={(e) => setSubForm((p) => ({ ...p, reason: e.target.value }))}
              placeholder="Documented clinical/stock substitution reason..."
              className="rounded-lg border border-slate-300 bg-white px-3 py-2"
            />
            <button
              type="submit"
              disabled={substituting}
              className="rounded-lg bg-indigo-600 px-4 py-2 font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
            >
              {substituting ? 'Substituting...' : 'Substitute Medication'}
            </button>
          </div>
        </form>
      )}

      {substitutions.length > 0 && (
        <div className="rounded-xl border border-indigo-200 bg-white p-4 space-y-2 text-xs">
          <div className="font-semibold text-indigo-900">Recorded Medication Substitutions ({substitutions.length})</div>
          {substitutions.map((s) => (
            <div key={s.id} className="rounded bg-indigo-50/50 p-2 text-slate-700">
              <strong>{s.original_drug_name}</strong> → <strong>{s.substitute_drug_name}</strong> · Reason: {s.reason} ({s.substituted_by_name || s.authorized_by_name || 'Pharmacist'})
            </div>
          ))}
        </div>
      )}

      {canSubmitDispense ? (
        <form
          onSubmit={handleDispenseSubmit}
          className="rounded-xl border border-blue-200 bg-white p-5 shadow-xs space-y-4"
        >
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Record Medication Dispensing</h2>
              <p className="text-xs text-slate-500">
                Enter full remaining quantity ({formatNumber(rx.remaining_quantity)}) or a partial quantity if issuing a split supply.
              </p>
            </div>
            {rx.remaining_quantity > 1 && (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setQtyInput(String(Math.max(1, Math.floor(rx.remaining_quantity / 2))))}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Partial ({Math.max(1, Math.floor(rx.remaining_quantity / 2))})
                </button>
                <button
                  type="button"
                  onClick={() => setQtyInput(String(rx.remaining_quantity))}
                  className="rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-100"
                >
                  Full Remaining ({formatNumber(rx.remaining_quantity)})
                </button>
              </div>
            )}
          </div>

          {formError && (
            <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
              {formError}
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label htmlFor="disp-qty" className="block text-xs font-medium text-slate-700">
                Quantity to Dispense * (max {formatNumber(rx.remaining_quantity)})
              </label>
              <input
                id="disp-qty"
                type="number"
                min={1}
                max={rx.remaining_quantity}
                step={1}
                required
                value={qtyInput}
                onChange={(e) => setQtyInput(e.target.value)}
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label htmlFor="disp-batch" className="block text-xs font-medium text-slate-700">
                Batch / Lot Number (optional)
              </label>
              <input
                id="disp-batch"
                type="text"
                maxLength={64}
                value={batchNumber}
                onChange={(e) => setBatchNumber(e.target.value)}
                placeholder="e.g. LOT-2026-A1"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div>
              <label htmlFor="disp-notes" className="block text-xs font-medium text-slate-700">
                Pharmacist Counseling / Notes (optional)
              </label>
              <input
                id="disp-notes"
                type="text"
                maxLength={255}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g. Take after meals; return for balance"
                className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span className="text-xs text-slate-500">
              {Number(qtyInput) > 0 && Number(qtyInput) < rx.remaining_quantity
                ? `Action will set status to Partially Dispensed (${rx.remaining_quantity - Number(qtyInput)} remaining).`
                : Number(qtyInput) === rx.remaining_quantity
                  ? 'Action will mark prescription as Fully Dispensed.'
                  : 'Enter a valid quantity to dispense.'}
            </span>
            <button
              type="submit"
              disabled={submitting || Boolean(rx.payment_gate_enforced && itemGate && !itemGate.cleared)}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Pill className="h-4 w-4" />
              {submitting
                ? 'Recording...'
                : rx.payment_gate_enforced && itemGate && !itemGate.cleared
                  ? 'Blocked — Awaiting Payment Clearance'
                  : 'Confirm Dispense'}
            </button>
          </div>
        </form>
      ) : (
        <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600 flex items-center gap-2">
          <Lock className="h-4 w-4 text-slate-400 shrink-0" />
          {rx.status === 'dispensed'
            ? `Prescription fully dispensed (${formatNumber(rx.dispensed_quantity)} / ${formatNumber(rx.quantity)}).`
            : rx.status === 'cancelled' || rx.visit_status === 'cancelled'
              ? 'Dispensing is locked because the prescription or visit was cancelled.'
              : 'Read-only view: dispensing requires the pharmacy.dispense permission.'}
        </div>
      )}

      {/* Dispensing History for this Prescription */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        <div className="border-b border-slate-200 bg-slate-50 px-5 py-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <History className="h-4 w-4 text-blue-600" />
            Dispensing History ({formatNumber(history.length)})
          </h2>
        </div>
        {history.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            No dispensing transactions recorded for this prescription yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-white font-semibold uppercase tracking-wide text-slate-400">
                <tr>
                  <th className="px-4 py-2.5">Timestamp</th>
                  <th className="px-4 py-2.5">Qty Dispensed</th>
                  <th className="px-4 py-2.5">Type</th>
                  <th className="px-4 py-2.5">Batch / Notes</th>
                  <th className="px-4 py-2.5">Pharmacist</th>
                  <th className="px-4 py-2.5">Status</th>
                  {canDispense && <th className="px-4 py-2.5 text-right">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {history.map((d) => {
                  const sBadge = getDispensationStatusBadgeProps(d.status);
                  return (
                    <tr key={d.id}>
                      <td className="px-4 py-3 text-slate-600 whitespace-nowrap">
                        {formatDateTime(d.dispensed_at)}
                      </td>
                      <td className="px-4 py-3 font-semibold text-slate-900">
                        {formatNumber(d.quantity_dispensed)} {rx.drug_unit || 'units'}
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge
                          label={d.dispense_type === 'full' ? 'Full' : 'Partial'}
                          tone={d.dispense_type === 'full' ? 'blue' : 'indigo'}
                        />
                      </td>
                      <td className="px-4 py-3 text-slate-600">
                        {d.batch_number && <span className="font-mono mr-2">[{d.batch_number}]</span>}
                        {d.notes || '—'}
                        {d.reversal_reason && (
                          <p className="mt-0.5 text-red-600">
                            Reversed by {d.reversed_by_name || 'Pharmacist'}: {d.reversal_reason}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3 text-slate-700">{d.dispensed_by_name || 'Pharmacist'}</td>
                      <td className="px-4 py-3">
                        <StatusBadge label={sBadge.label} tone={sBadge.tone} />
                      </td>
                      {canDispense && (
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          {d.status === 'recorded' ? (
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
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Reversal Modal */}
      <ConfirmationModal
        open={Boolean(reverseTarget)}
        title={`Reverse Dispensation #${reverseTarget?.id || ''}?`}
        message={
          reverseTarget
            ? `This will return ${reverseTarget.quantity_dispensed} ${rx.drug_unit || 'unit(s)'} back to drug stock and reopen remaining balance on Prescription #${rx.id}.`
            : ''
        }
        confirmLabel="Confirm Reversal"
        variant="danger"
        showReasonInput={true}
        reasonLabel="Reversal reason (required, 3–255 chars)"
        reasonPlaceholder="e.g. Wrong quantity issued or patient declined partial supply"
        loading={reversing}
        errorMessage={reverseError}
        onConfirm={handleConfirmReverse}
        onCancel={() => !reversing && setReverseTarget(null)}
      />

      {/* Cancel / Reject Rx Modal */}
      <ConfirmationModal
        open={cancelOpen}
        title={`Reject / Cancel Prescription #${rx.id}?`}
        message={`Cancelling ${rx.drug_name} (${rx.quantity} ${rx.drug_unit || 'units'}) prevents future dispensing and logs the reason back to the ordering clinician.`}
        confirmLabel="Confirm Cancel Rx"
        variant="danger"
        showReasonInput={true}
        reasonLabel="Rejection / cancellation reason (required, 3–255 chars)"
        reasonPlaceholder="e.g. Patient allergy alert or formulation unavailable"
        loading={cancelling}
        errorMessage={cancelError}
        onConfirm={handleConfirmCancelRx}
        onCancel={() => !cancelling && setCancelOpen(false)}
      />

      {/* Audit History Card */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        <div className="border-b border-slate-200 bg-slate-50 px-5 py-3">
          <h2 className="text-sm font-semibold text-slate-900">
            Pharmacy Audit Trail ({formatNumber(auditHistory.length)})
          </h2>
        </div>
        {auditHistory.length === 0 ? (
          <p className="p-5 text-xs text-slate-500">No audit events recorded for this prescription yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100 text-xs">
            {auditHistory.map((ev) => (
              <li key={ev.id} className="px-5 py-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-semibold text-slate-900">{ev.actor_name || 'System'}</span>{' '}
                  <span className="uppercase text-[11px] font-mono text-blue-700">[{ev.action}]</span>{' '}
                  <span className="text-slate-700">{ev.reason || ev.table_name}</span>
                </div>
                <span className="text-slate-400">{formatDateTime(ev.created_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
