import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import PatientDocumentsPanel from '../components/common/PatientDocumentsPanel';
import {
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  FlaskConical,
  Lock,
  RefreshCw,
  ScanLine,
  Send,
  ShieldCheck,
  TestTube2,
  UserRound,
  X,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasAnyPermission, hasPermission } from '../utils/permissions';
import {
  acknowledgeCriticalResult,
  amendDiagnosticReport,
  cancelImagingOrder,
  cancelLabOrder,
  completeImagingExam,
  getImagingOrderDetail,
  getLabOrderDetail,
  registerLabSpecimen,
  rejectLabSpecimen,
  releaseLabResult,
  saveImagingDraftReport,
  saveLabDraftResult,
  scheduleImagingOrder,
  startImagingExam,
  updateImagingPriority,
  updateLabPriority,
  verifyAndReleaseImagingReport,
  verifyLabResult,
} from '../services/diagnosticsService';
import StatusBadge from '../components/common/StatusBadge';
import PaymentGateBadge from '../components/common/PaymentGateBadge';
import { getVisitPaymentGates } from '../services/financeService';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import ConfirmationModal from '../components/common/ConfirmationModal';
import { formatDateTime, formatRwf } from '../utils/formatters';
import {
  SPECIMEN_TYPE_OPTIONS,
  getAbnormalFlagBadgeProps,
  getPriorityBadgeProps,
  getWorkflowStageBadgeProps,
  validateCancelOrderForm,
  validateImagingReportForm,
  validateLabResultForm,
  validateSpecimenForm,
  validateSpecimenRejectionForm,
} from '../utils/diagnosticsHelpers';

function getApiErrorMessage(err, fallback) {
  return err?.response?.data?.error?.message || err?.message || fallback;
}

export default function DiagnosticOrderPage({ modality = 'lab' }) {
  const { id } = useParams();
  const { user } = useAuth();
  const isImaging = modality === 'imaging';

  const canManageSpecimen = !isImaging && hasPermission(user, 'lab.specimen');
  const canEnterLabResult = !isImaging && hasPermission(user, 'lab.result');
  const canVerifyLab = !isImaging && hasPermission(user, 'lab.verify');
  const canReleaseLab = !isImaging && hasPermission(user, 'lab.release');
  const canReportImaging = isImaging && hasPermission(user, 'imaging.report');
  const canVerifyImaging = isImaging && hasPermission(user, 'imaging.verify');
  const canCancelOrder = isImaging
    ? hasAnyPermission(user, ['imaging.report', 'imaging.verify'])
    : hasAnyPermission(user, ['lab.cancel', 'lab.verify']);
  const canChangePriority = isImaging
    ? hasAnyPermission(user, ['imaging.report', 'imaging.verify'])
    : hasAnyPermission(user, ['lab.specimen', 'lab.result', 'lab.verify']);

  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [busyAction, setBusyAction] = useState('');

  // Specimen collection form
  const [specType, setSpecType] = useState(SPECIMEN_TYPE_OPTIONS[0]);
  const [containerCode, setContainerCode] = useState('');
  const [specNotes, setSpecNotes] = useState('');

  // Specimen rejection modal
  const [rejectTarget, setRejectTarget] = useState(null);
  const [rejectError, setRejectError] = useState(null);

  // Order cancellation / not-performed modal
  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [cancelMode, setCancelMode] = useState('cancelled');
  const [cancelError, setCancelError] = useState(null);

  // Lab result draft form
  const [labForm, setLabForm] = useState({
    numeric_value: '',
    unit: '',
    reference_range: '',
    abnormal_flag: 'normal',
    result_text: '',
    result_notes: '',
  });

  // Verification notes
  const [verifyNotes, setVerifyNotes] = useState('');
  const [itemGate, setItemGate] = useState(null);
  const canOpenBilling = hasAnyPermission(user, ['finance.invoices.create', 'finance.invoices.view', 'finance.payments.collect', 'billing.manage']);

  // Imaging scheduling + safety prep + report form
  const [scheduleDt, setScheduleDt] = useState('');
  const [scheduleNotes, setScheduleNotes] = useState('');
  const [patientIdentityVerified, setPatientIdentityVerified] = useState(false);
  const [prepSafetyChecklist, setPrepSafetyChecklist] = useState('');
  const [imgForm, setImgForm] = useState({
    findings: '',
    impression: '',
    abnormal_flag: 'normal',
    result_notes: '',
  });
  const [criticalNotes, setCriticalNotes] = useState('');
  const [amendOpen, setAmendOpen] = useState(false);
  const [amendForm, setAmendForm] = useState({
    numeric_value: '',
    abnormal_flag: 'normal',
    result_text: '',
    impression: '',
    amendment_reason: '',
  });

  const canAcknowledgeCritical = hasAnyPermission(user, ['consultations.create', 'consultations.update', 'lab.release', 'imaging.verify']);
  const canAmendReport = isImaging ? canVerifyImaging : (canVerifyLab || canReleaseLab);

  const IMAGING_PLACEHOLDERS = [
    'Imaging exam scheduled — findings pending',
    'Imaging examination in progress — findings pending',
    'Imaging examination completed — findings pending',
  ];

  const hydrateForms = (data) => {
    const rep = data?.report;
    if (!rep) return;
    if (isImaging) {
      setScheduleDt(rep.scheduled_for ? String(rep.scheduled_for).slice(0, 16).replace(' ', 'T') : '');
      setPatientIdentityVerified(Boolean(rep.patient_identity_verified));
      setPrepSafetyChecklist(rep.prep_safety_checklist || '');
      setImgForm({
        findings:
          rep.result_text && !IMAGING_PLACEHOLDERS.includes(rep.result_text)
            ? rep.result_text
            : '',
        impression: rep.impression || '',
        abnormal_flag: rep.abnormal_flag || 'normal',
        result_notes: rep.result_notes || '',
      });
    } else {
      setLabForm({
        numeric_value:
          rep.numeric_value !== null && rep.numeric_value !== undefined ? String(rep.numeric_value) : '',
        unit: rep.unit || '',
        reference_range: rep.reference_range || '',
        abnormal_flag: rep.abnormal_flag || 'normal',
        result_text: rep.result_text || '',
        result_notes: rep.result_notes || '',
      });
    }
    setAmendForm({
      numeric_value: rep.numeric_value !== null && rep.numeric_value !== undefined ? String(rep.numeric_value) : '',
      abnormal_flag: rep.abnormal_flag || 'normal',
      result_text: rep.result_text && !IMAGING_PLACEHOLDERS.includes(rep.result_text) ? rep.result_text : '',
      impression: rep.impression || '',
      amendment_reason: '',
    });
  };

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const fetchDetail = isImaging ? getImagingOrderDetail : getLabOrderDetail;
      const data = await fetchDetail(id);
      setDetail(data);
      hydrateForms(data);
      if (data?.order?.visit_id) {
        const gates = await getVisitPaymentGates(data.order.visit_id).catch(() => null);
        const match = (gates?.service_orders || []).find((g) => Number(g.id) === Number(data.order.id)) || null;
        setItemGate(match);
      }
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load diagnostic order details.'));
    } finally {
      setLoading(false);
    }
  }, [id, isImaging]);

  useEffect(() => {
    loadDetail();
  }, [loadDetail]);

  const applyUpdated = (data, msg) => {
    setDetail(data);
    hydrateForms(data);
    setActionError(null);
    setFeedback({ type: 'success', message: msg });
  };

  const handlePriorityChange = async (nextPriority) => {
    setBusyAction('priority');
    setActionError(null);
    try {
      const fn = isImaging ? updateImagingPriority : updateLabPriority;
      const data = await fn(id, nextPriority);
      applyUpdated(data, `Order priority updated to ${nextPriority.toUpperCase()}.`);
    } catch (err) {
      setActionError(getApiErrorMessage(err, 'Failed to update priority.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleCollectSpecimen = async (e) => {
    e.preventDefault();
    const check = validateSpecimenForm({
      specimen_type: specType,
      container_code: containerCode,
      notes: specNotes,
    });
    if (!check.valid) {
      setActionError(check.error);
      return;
    }
    setBusyAction('specimen');
    setActionError(null);
    try {
      const data = await registerLabSpecimen(id, {
        specimen_type: specType,
        container_code: containerCode.trim() || undefined,
        notes: specNotes.trim() || undefined,
      });
      setContainerCode('');
      setSpecNotes('');
      applyUpdated(data, 'Specimen registered and collected cleanly.');
    } catch (err) {
      setActionError(getApiErrorMessage(err, 'Failed to register specimen.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleConfirmRejectSpecimen = async (reason) => {
    if (!rejectTarget) return;
    const check = validateSpecimenRejectionForm({ rejection_reason: reason });
    if (!check.valid) {
      setRejectError(check.error);
      return;
    }
    setBusyAction('reject');
    setRejectError(null);
    try {
      const data = await rejectLabSpecimen(rejectTarget.id, { rejection_reason: check.reason });
      setRejectTarget(null);
      applyUpdated(data, `Specimen ${rejectTarget.accession_no} marked as rejected.`);
    } catch (err) {
      setRejectError(getApiErrorMessage(err, 'Failed to reject specimen.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleSaveLabDraft = async (e) => {
    e.preventDefault();
    const check = validateLabResultForm(labForm);
    if (!check.valid) {
      setActionError(check.error);
      return;
    }
    setBusyAction('save-lab');
    setActionError(null);
    try {
      const data = await saveLabDraftResult(id, {
        numeric_value: labForm.numeric_value !== '' ? Number(labForm.numeric_value) : null,
        unit: labForm.unit.trim() || null,
        reference_range: labForm.reference_range.trim() || null,
        abnormal_flag: labForm.abnormal_flag,
        result_text: labForm.result_text.trim() || null,
        result_notes: labForm.result_notes.trim() || null,
      });
      applyUpdated(data, 'Draft laboratory result saved cleanly.');
    } catch (err) {
      setActionError(getApiErrorMessage(err, 'Failed to save draft laboratory result.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleVerifyLab = async () => {
    setBusyAction('verify-lab');
    setActionError(null);
    try {
      const data = await verifyLabResult(id, {
        verification_notes: verifyNotes.trim() || undefined,
      });
      setVerifyNotes('');
      applyUpdated(data, 'Laboratory result verified and locked against draft edits.');
    } catch (err) {
      setActionError(getApiErrorMessage(err, 'Failed to verify laboratory result.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleReleaseLab = async () => {
    setBusyAction('release-lab');
    setActionError(null);
    try {
      const data = await releaseLabResult(id);
      applyUpdated(data, 'Laboratory result released to doctor consultation and patient clinical history.');
    } catch (err) {
      setActionError(getApiErrorMessage(err, 'Failed to release laboratory result.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleScheduleImaging = async (e) => {
    e.preventDefault();
    if (!scheduleDt) {
      setActionError('Select a date and time to schedule the imaging exam.');
      return;
    }
    setBusyAction('schedule');
    setActionError(null);
    try {
      const data = await scheduleImagingOrder(id, {
        scheduled_for: scheduleDt,
        notes: scheduleNotes.trim() || undefined,
      });
      applyUpdated(data, 'Imaging exam scheduled cleanly.');
    } catch (err) {
      setActionError(getApiErrorMessage(err, 'Failed to schedule imaging exam.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleSaveImagingDraft = async (e) => {
    e.preventDefault();
    const check = validateImagingReportForm({ findings: imgForm.findings });
    if (!check.valid) {
      setActionError(check.error);
      return;
    }
    setBusyAction('save-img');
    setActionError(null);
    try {
      const data = await saveImagingDraftReport(id, {
        scheduled_for: scheduleDt || undefined,
        findings: imgForm.findings.trim(),
        impression: imgForm.impression.trim() || null,
        abnormal_flag: imgForm.abnormal_flag,
        result_notes: imgForm.result_notes.trim() || null,
      });
      applyUpdated(data, 'Draft imaging findings saved cleanly.');
    } catch (err) {
      setActionError(getApiErrorMessage(err, 'Failed to save imaging report.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleVerifyReleaseImaging = async (releaseNow) => {
    setBusyAction('verify-img');
    setActionError(null);
    try {
      const data = await verifyAndReleaseImagingReport(id, {
        verification_notes: verifyNotes.trim() || undefined,
        release_now: releaseNow,
      });
      setVerifyNotes('');
      applyUpdated(
        data,
        releaseNow
          ? 'Imaging report verified and released to clinical care.'
          : 'Imaging report verified.'
      );
    } catch (err) {
      setActionError(getApiErrorMessage(err, 'Failed to verify/release imaging report.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleStartImagingExam = async () => {
    setBusyAction('start-img');
    setActionError(null);
    try {
      const data = await startImagingExam(id, {
        patient_identity_verified: patientIdentityVerified,
        prep_safety_checklist: prepSafetyChecklist.trim() || undefined,
        notes: scheduleNotes.trim() || undefined,
      });
      applyUpdated(data, 'Imaging examination marked In Progress with patient verification recorded.');
    } catch (err) {
      setActionError(getApiErrorMessage(err, 'Failed to start imaging examination.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleCompleteImagingExam = async () => {
    setBusyAction('complete-img');
    setActionError(null);
    try {
      const data = await completeImagingExam(id, {
        notes: scheduleNotes.trim() || undefined,
      });
      applyUpdated(data, 'Imaging examination marked Exam Completed — ready for radiological reporting.');
    } catch (err) {
      setActionError(getApiErrorMessage(err, 'Failed to complete imaging examination.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleAcknowledgeCritical = async (e) => {
    e.preventDefault();
    if (!detail?.report?.id) return;
    setBusyAction('ack-critical');
    setActionError(null);
    try {
      await acknowledgeCriticalResult(detail.report.id, {
        escalation_notes: criticalNotes.trim() || 'Critical result reviewed and clinician notified',
      });
      setCriticalNotes('');
      await loadDetail();
      setFeedback({ type: 'success', message: 'Critical diagnostic finding acknowledged and logged.' });
    } catch (err) {
      setActionError(getApiErrorMessage(err, 'Failed to acknowledge critical finding.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleAmendReport = async (e) => {
    e.preventDefault();
    if (!detail?.report?.id) return;
    if (!amendForm.amendment_reason || amendForm.amendment_reason.trim().length < 5) {
      setActionError('Amendment reason is required (minimum 5 characters).');
      return;
    }
    setBusyAction('amend-report');
    setActionError(null);
    try {
      const payload = {
        amendment_reason: amendForm.amendment_reason.trim(),
        abnormal_flag: amendForm.abnormal_flag,
        result_text: amendForm.result_text.trim(),
      };
      if (isImaging) {
        payload.findings = amendForm.result_text.trim();
        payload.impression = amendForm.impression.trim() || null;
      } else if (amendForm.numeric_value !== '') {
        payload.numeric_value = Number(amendForm.numeric_value);
      }
      const data = await amendDiagnosticReport(detail.report.id, payload);
      setAmendOpen(false);
      applyUpdated(data, 'Released diagnostic report formally amended while preserving original findings.');
    } catch (err) {
      setActionError(getApiErrorMessage(err, 'Failed to amend released report.'));
    } finally {
      setBusyAction('');
    }
  };

  const handleConfirmCancelOrder = async (reason) => {
    const check = validateCancelOrderForm({ mode: cancelMode, reason });
    if (!check.valid) {
      setCancelError(check.error);
      return;
    }
    setBusyAction('cancel-order');
    setCancelError(null);
    try {
      const fn = isImaging ? cancelImagingOrder : cancelLabOrder;
      const data = await fn(id, { mode: check.mode, reason: check.reason });
      setCancelModalOpen(false);
      applyUpdated(data, `Diagnostic order marked ${check.mode.replace('_', ' ')}.`);
    } catch (err) {
      setCancelError(getApiErrorMessage(err, 'Failed to cancel diagnostic order.'));
    } finally {
      setBusyAction('');
    }
  };

  if (loading) {
    return (
      <div className="py-16">
        <LoadingSpinner label="Loading diagnostic order workspace..." />
      </div>
    );
  }

  if (error && !detail?.order) {
    return (
      <div className="space-y-4">
        <Link
          to={isImaging ? '/imaging' : '/laboratory'}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-600 hover:underline"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to {isImaging ? 'Imaging Queue' : 'Laboratory Queue'}
        </Link>
        <ErrorState title="Could not load order" message={error} onRetry={loadDetail} />
      </div>
    );
  }

  const order = detail?.order;
  const specimens = detail?.specimens || [];
  const report = detail?.report;
  const amendments = detail?.amendments || [];
  const auditHistory = detail?.audit_history || [];
  if (!order) return null;

  const pBadge = getPriorityBadgeProps(order.priority);
  const wBadge = getWorkflowStageBadgeProps(order.workflow_stage);
  const activeCollectedSpecimen = specimens.find((s) => s.collection_status === 'collected');
  const isTerminalCancelled = ['cancelled', 'not_performed'].includes(order.status) || ['cancelled', 'not_performed'].includes(order.workflow_stage);
  const isLocked =
    isTerminalCancelled ||
    order.visit_status === 'cancelled' ||
    ['verified', 'released'].includes(report?.result_status);
  const isReleased = report?.result_status === 'released' || order.workflow_stage === 'released';

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-3 text-xs font-medium text-blue-600 mb-1">
            <Link
              to={isImaging ? '/imaging' : '/laboratory'}
              className="inline-flex items-center gap-1 hover:underline"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              {isImaging ? 'Imaging & Radiology Queue' : 'Laboratory Queue'}
            </Link>
            <span className="text-slate-300">|</span>
            <Link to={`/patients/${order.patient_id}`} className="hover:underline">
              Patient Profile ({order.patient_no})
            </Link>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
              {isImaging ? (
                <ScanLine className="h-5 w-5 text-indigo-600" />
              ) : (
                <FlaskConical className="h-5 w-5 text-blue-600" />
              )}
              Order #{order.id} — {order.service_name}
            </h1>
            <StatusBadge label={pBadge.label} tone={pBadge.tone} />
            <StatusBadge label={wBadge.label} tone={wBadge.tone} />
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Code: {order.rhic_code} · Ordered {formatDateTime(order.created_at)} by{' '}
            {order.ordered_by_name || 'Clinician'} · Visit {order.visit_no}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canCancelOrder && !isLocked && !isReleased && (
            <button
              type="button"
              onClick={() => {
                setCancelMode('cancelled');
                setCancelError(null);
                setCancelModalOpen(true);
              }}
              className="inline-flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-sm font-medium text-red-700 hover:bg-red-100"
            >
              <XCircle className="h-4 w-4" />
              Cancel / Not Performed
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

      {isTerminalCancelled && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-900">
          <strong>Order {order.workflow_stage?.replace('_', ' ')}:</strong>{' '}
          {order.not_performed_reason || 'No reason provided'}
          {order.cancelled_by_name && ` — by ${order.cancelled_by_name}`}
          {order.cancelled_at && ` (${formatDateTime(order.cancelled_at)})`}
        </div>
      )}

      {/* Stage 8: Individual Order Payment Clearance Banner */}
      {order.payment_gate_enforced && !isTerminalCancelled && (
        <div
          className={`rounded-xl border p-4 text-xs space-y-1.5 ${
            itemGate ? (itemGate.cleared ? 'border-emerald-200 bg-emerald-50/70 text-emerald-950' : 'border-amber-300 bg-amber-50 text-amber-950') : 'border-slate-200 bg-white'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="font-bold text-sm">Individual Service Payment Clearance</span>
              <PaymentGateBadge status={itemGate?.payment_gate_status || order.payment_gate_status} />
            </div>
            <div className="flex items-center gap-2">
              {canOpenBilling && itemGate && !itemGate.cleared && (
                <Link
                  to={`/billing?visit_id=${order.visit_id}`}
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

      {/* Feedback & Errors */}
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

      {actionError && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
          {actionError}
        </div>
      )}

      {order.patient_allergies && (
        <div className="rounded-xl border border-red-200 bg-red-50/90 px-4 py-3 flex items-center gap-2 text-xs text-red-900">
          <AlertTriangle className="h-4 w-4 text-red-600 shrink-0" />
          <span>
            <strong>Patient Allergies Alert:</strong> {order.patient_allergies}
          </span>
        </div>
      )}

      {/* Patient & Order Context */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <UserRound className="h-4 w-4 text-blue-600" />
            Patient & Ordering Details
          </h2>
          <dl className="space-y-2 text-xs">
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Patient</dt>
              <dd className="font-semibold text-slate-900 text-right">{order.patient_name}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Patient ID</dt>
              <dd className="font-mono text-slate-800">{order.patient_no}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Sex / DOB</dt>
              <dd className="text-slate-800">{order.patient_sex || '—'} · {order.patient_dob || '—'}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Visit</dt>
              <dd className="text-slate-800">{order.visit_no} ({order.visit_type})</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Department</dt>
              <dd className="text-slate-800">{order.department_name || '—'}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">Ordering Doctor</dt>
              <dd className="font-medium text-slate-900">{order.ordered_by_name || 'Clinician'}</dd>
            </div>
            {order.consultation_id && (
              <div className="flex justify-between gap-2">
                <dt className="text-slate-500">Consultation Ref</dt>
                <dd className="font-mono text-slate-700">#{order.consultation_id}</dd>
              </div>
            )}
            {order.clinical_notes && (
              <div className="pt-2 border-t border-slate-100">
                <dt className="text-slate-500 mb-1">Clinical Indication / Notes</dt>
                <dd className="rounded-lg bg-slate-50 border border-slate-200 p-2.5 text-slate-800">
                  {order.clinical_notes}
                </dd>
              </div>
            )}
          </dl>

          {canManageSpecimen || canChangePriority ? (
            canChangePriority && !isReleased && order.status !== 'cancelled' && (
              <div className="border-t border-slate-100 pt-3">
                <label htmlFor="ord-prio-select" className="block text-xs font-medium text-slate-700 mb-1">
                  Triage Priority
                </label>
                <div className="flex gap-2">
                  {['routine', 'urgent', 'stat'].map((pKey) => (
                    <button
                      key={pKey}
                      type="button"
                      disabled={busyAction === 'priority' || order.priority === pKey}
                      onClick={() => handlePriorityChange(pKey)}
                      className={`flex-1 rounded-lg border px-2 py-1.5 text-xs font-semibold uppercase ${
                        order.priority === pKey
                          ? 'border-blue-600 bg-blue-50 text-blue-700'
                          : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      {pKey}
                    </button>
                  ))}
                </div>
              </div>
            )
          ) : null}
        </div>

        {/* Modality Right Column */}
        <div className="lg:col-span-2 space-y-5">
          {!isImaging ? (
            <>
              {/* LAB STEP 1: SPECIMEN MANAGEMENT */}
              <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                    <TestTube2 className="h-4 w-4 text-blue-600" />
                    Specimen Management ({specimens.length})
                  </h2>
                  {activeCollectedSpecimen && (
                    <StatusBadge
                      label={`Active: ${activeCollectedSpecimen.accession_no}`}
                      tone="blue"
                    />
                  )}
                </div>

                {specimens.length > 0 && (
                  <div className="overflow-x-auto rounded-lg border border-slate-200">
                    <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                      <thead className="bg-slate-50 font-semibold uppercase text-slate-500">
                        <tr>
                          <th className="px-3 py-2">Accession #</th>
                          <th className="px-3 py-2">Specimen Type</th>
                          <th className="px-3 py-2">Collected By / Time</th>
                          <th className="px-3 py-2">Status</th>
                          {canManageSpecimen && <th className="px-3 py-2 text-right">Action</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {specimens.map((sp) => (
                          <tr key={sp.id}>
                            <td className="px-3 py-2.5 font-mono font-semibold text-slate-900">
                              {sp.accession_no}
                              {sp.container_code && (
                                <p className="font-sans text-[11px] font-normal text-slate-500">
                                  Tube: {sp.container_code}
                                </p>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-slate-800">
                              {sp.specimen_type}
                              {sp.notes && <p className="text-[11px] text-slate-500 italic">{sp.notes}</p>}
                              {sp.rejection_reason && (
                                <p className="text-[11px] text-red-600">Rejected: {sp.rejection_reason}</p>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-slate-600">
                              <p>{sp.collected_by_name}</p>
                              <p className="text-[11px] text-slate-400">{formatDateTime(sp.collected_at)}</p>
                            </td>
                            <td className="px-3 py-2.5">
                              <StatusBadge
                                label={sp.collection_status === 'collected' ? 'Collected' : 'Rejected'}
                                tone={sp.collection_status === 'collected' ? 'emerald' : 'red'}
                              />
                            </td>
                            {canManageSpecimen && (
                              <td className="px-3 py-2.5 text-right">
                                {sp.collection_status === 'collected' && !isLocked ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setRejectError(null);
                                      setRejectTarget(sp);
                                    }}
                                    className="inline-flex items-center gap-1 rounded border border-red-200 bg-red-50 px-2 py-1 text-red-700 hover:bg-red-100"
                                  >
                                    <XCircle className="h-3 w-3" />
                                    Reject
                                  </button>
                                ) : (
                                  <span className="text-slate-400">—</span>
                                )}
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {canManageSpecimen && !activeCollectedSpecimen && !isLocked && (
                  <form onSubmit={handleCollectSpecimen} className="space-y-3 border-t border-slate-100 pt-4">
                    <p className="text-xs font-semibold text-slate-800">
                      Register & Collect Specimen
                    </p>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div>
                        <label htmlFor="spec-type" className="block text-xs font-medium text-slate-700">
                          Specimen Type *
                        </label>
                        <select
                          id="spec-type"
                          value={specType}
                          onChange={(e) => setSpecType(e.target.value)}
                          className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800"
                        >
                          {SPECIMEN_TYPE_OPTIONS.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor="spec-container" className="block text-xs font-medium text-slate-700">
                          Container / Tube Code
                        </label>
                        <input
                          id="spec-container"
                          type="text"
                          value={containerCode}
                          onChange={(e) => setContainerCode(e.target.value)}
                          placeholder="e.g. EDTA-LAV-01"
                          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                        />
                      </div>
                      <div>
                        <label htmlFor="spec-notes" className="block text-xs font-medium text-slate-700">
                          Collection Notes
                        </label>
                        <input
                          id="spec-notes"
                          type="text"
                          value={specNotes}
                          onChange={(e) => setSpecNotes(e.target.value)}
                          placeholder="e.g. Fasting morning draw"
                          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                        />
                      </div>
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={busyAction === 'specimen' || Boolean(order.payment_gate_enforced && itemGate && !itemGate.cleared)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <TestTube2 className="h-3.5 w-3.5" />
                        {busyAction === 'specimen'
                          ? 'Registering...'
                          : order.payment_gate_enforced && itemGate && !itemGate.cleared
                            ? 'Blocked — Awaiting Payment Clearance'
                            : 'Collect Specimen'}
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* LAB STEP 2: RESULT ENTRY, VERIFICATION & RELEASE */}
              <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                    <FlaskConical className="h-4 w-4 text-blue-600" />
                    Laboratory Result & Verification
                  </h2>
                  {report && (
                    <div className="flex items-center gap-2">
                      <StatusBadge
                        label={`Report: ${report.result_status}`}
                        tone={
                          report.result_status === 'released'
                            ? 'emerald'
                            : report.result_status === 'verified'
                              ? 'blue'
                              : 'indigo'
                        }
                      />
                      <StatusBadge
                        label={getAbnormalFlagBadgeProps(report.abnormal_flag).label}
                        tone={getAbnormalFlagBadgeProps(report.abnormal_flag).tone}
                      />
                    </div>
                  )}
                </div>

                {!activeCollectedSpecimen && !report && (
                  <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-600">
                    Collect an active laboratory specimen before entering test results.
                  </p>
                )}

                {canEnterLabResult && activeCollectedSpecimen && !isLocked && (
                  <form onSubmit={handleSaveLabDraft} className="space-y-4">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                      <div>
                        <label htmlFor="lab-num" className="block text-xs font-medium text-slate-700">
                          Numeric Value
                        </label>
                        <input
                          id="lab-num"
                          type="number"
                          step="any"
                          value={labForm.numeric_value}
                          onChange={(e) => setLabForm((p) => ({ ...p, numeric_value: e.target.value }))}
                          placeholder="e.g. 13.4"
                          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                        />
                      </div>
                      <div>
                        <label htmlFor="lab-unit" className="block text-xs font-medium text-slate-700">
                          Unit
                        </label>
                        <input
                          id="lab-unit"
                          type="text"
                          value={labForm.unit}
                          onChange={(e) => setLabForm((p) => ({ ...p, unit: e.target.value }))}
                          placeholder="e.g. g/dL"
                          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                        />
                      </div>
                      <div>
                        <label htmlFor="lab-ref" className="block text-xs font-medium text-slate-700">
                          Reference Range
                        </label>
                        <input
                          id="lab-ref"
                          type="text"
                          value={labForm.reference_range}
                          onChange={(e) => setLabForm((p) => ({ ...p, reference_range: e.target.value }))}
                          placeholder="e.g. 12.0 - 16.0 g/dL"
                          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                        />
                      </div>
                      <div>
                        <label htmlFor="lab-flag" className="block text-xs font-medium text-slate-700">
                          Abnormal Indicator
                        </label>
                        <select
                          id="lab-flag"
                          value={labForm.abnormal_flag}
                          onChange={(e) => setLabForm((p) => ({ ...p, abnormal_flag: e.target.value }))}
                          className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                        >
                          <option value="normal">Normal</option>
                          <option value="low">Low</option>
                          <option value="high">High</option>
                          <option value="critical">Critical</option>
                          <option value="abnormal">Abnormal (Qualitative)</option>
                        </select>
                      </div>
                    </div>

                    <div>
                      <label htmlFor="lab-text" className="block text-xs font-medium text-slate-700">
                        Result Text / Interpretation *
                      </label>
                      <textarea
                        id="lab-text"
                        rows={3}
                        value={labForm.result_text}
                        onChange={(e) => setLabForm((p) => ({ ...p, result_text: e.target.value }))}
                        placeholder="Enter quantitative summary or qualitative assay findings..."
                        className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                      />
                    </div>

                    <div>
                      <label htmlFor="lab-notes" className="block text-xs font-medium text-slate-700">
                        Laboratory Technician Notes
                      </label>
                      <input
                        id="lab-notes"
                        type="text"
                        value={labForm.result_notes}
                        onChange={(e) => setLabForm((p) => ({ ...p, result_notes: e.target.value }))}
                        placeholder="Analyzer run / QC comments..."
                        className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                      />
                    </div>

                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={busyAction === 'save-lab'}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                      >
                        {busyAction === 'save-lab' ? 'Saving...' : 'Save Draft Result'}
                      </button>
                    </div>
                  </form>
                )}

                {report && (isLocked || !canEnterLabResult) && (
                  <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-2 text-xs">
                    {isLocked && (
                      <div className="flex items-center gap-1.5 text-slate-600 font-medium pb-1 border-b border-slate-200">
                        <Lock className="h-3.5 w-3.5 text-slate-500" />
                        Result is {report.result_status} and locked from further draft modification.
                      </div>
                    )}
                    {report.numeric_value !== null && (
                      <p>
                        <strong>Measurement:</strong> {report.numeric_value} {report.unit || ''}{' '}
                        {report.reference_range ? `(Ref: ${report.reference_range})` : ''}
                      </p>
                    )}
                    <p>
                      <strong>Findings:</strong> {report.result_text}
                    </p>
                    {report.result_notes && (
                      <p className="text-slate-600">
                        <strong>Notes:</strong> {report.result_notes}
                      </p>
                    )}
                    <div className="grid grid-cols-1 gap-1 pt-2 border-t border-slate-200 text-[11px] text-slate-500 sm:grid-cols-3">
                      <span>Entered by: {report.entered_by_name}</span>
                      <span>
                        Verified by: {report.verified_by_name ? `${report.verified_by_name} (${formatDateTime(report.verified_at)})` : 'Pending'}
                      </span>
                      <span>
                        Released by: {report.released_by_name ? `${report.released_by_name} (${formatDateTime(report.released_at)})` : 'Pending'}
                      </span>
                    </div>
                  </div>
                )}

                {/* Authorization Controls: Verify (lab.verify) and Release (lab.release) */}
                {report?.result_status === 'draft' && canVerifyLab && (
                  <div className="border-t border-slate-200 pt-4 space-y-3">
                    <p className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                      <ShieldCheck className="h-4 w-4 text-blue-600" />
                      Result Verification Gate (Authorized Reviewer)
                    </p>
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                      <input
                        type="text"
                        value={verifyNotes}
                        onChange={(e) => setVerifyNotes(e.target.value)}
                        placeholder="Optional verification / QC sign-off comment..."
                        className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs"
                      />
                      <button
                        type="button"
                        disabled={busyAction === 'verify-lab'}
                        onClick={handleVerifyLab}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
                      >
                        <ClipboardCheck className="h-4 w-4" />
                        {busyAction === 'verify-lab' ? 'Verifying...' : 'Verify Draft Result'}
                      </button>
                    </div>
                  </div>
                )}

                {report?.result_status === 'verified' && canReleaseLab && (
                  <div className="border-t border-slate-200 pt-4 flex flex-wrap items-center justify-between gap-3">
                    <p className="text-xs text-slate-600">
                      Verified result is ready for clinical release to ordering doctors and patient history.
                    </p>
                    <button
                      type="button"
                      disabled={busyAction === 'release-lab'}
                      onClick={handleReleaseLab}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                    >
                      <Send className="h-4 w-4" />
                      {busyAction === 'release-lab' ? 'Releasing...' : 'Release Result to Doctor'}
                    </button>
                  </div>
                )}
              </div>
            </>
          ) : (
            /* IMAGING WORKFLOW */
            <>
              {canReportImaging && !isLocked && (
                <form
                  onSubmit={handleScheduleImaging}
                  className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                      <CalendarClock className="h-4 w-4 text-indigo-600" />
                      Imaging Scheduling, Safety Prep &amp; Exam Tracking
                    </h2>
                    <div className="flex flex-wrap items-center gap-2">
                      {['pending', 'scheduled'].includes(order.workflow_stage) && (
                        <button
                          type="button"
                          disabled={busyAction === 'start-img' || Boolean(order.payment_gate_enforced && itemGate && !itemGate.cleared)}
                          onClick={handleStartImagingExam}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          <ScanLine className="h-3.5 w-3.5" />
                          {busyAction === 'start-img'
                            ? 'Starting...'
                            : order.payment_gate_enforced && itemGate && !itemGate.cleared
                              ? 'Blocked — Awaiting Payment'
                              : 'Start Examination'}
                        </button>
                      )}
                      {order.workflow_stage === 'in_progress' && (
                        <button
                          type="button"
                          disabled={busyAction === 'complete-img' || Boolean(order.payment_gate_enforced && itemGate && !itemGate.cleared)}
                          onClick={handleCompleteImagingExam}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {busyAction === 'complete-img' ? 'Completing...' : 'Complete Examination'}
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 border-t border-slate-100 pt-3">
                    <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
                      <input
                        type="checkbox"
                        checked={patientIdentityVerified}
                        onChange={(e) => setPatientIdentityVerified(e.target.checked)}
                        className="rounded border-slate-300 text-indigo-600"
                      />
                      Patient Identity &amp; Order Modality Verified
                    </label>
                    <input
                      type="text"
                      value={prepSafetyChecklist}
                      onChange={(e) => setPrepSafetyChecklist(e.target.value)}
                      placeholder="Preparation & safety checklist (pregnancy/metal/contrast screen)..."
                      className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                    />
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 items-end">
                    <div>
                      <label htmlFor="img-sched" className="block text-xs font-medium text-slate-700">
                        Scheduled Date & Time *
                      </label>
                      <input
                        id="img-sched"
                        type="datetime-local"
                        value={scheduleDt}
                        onChange={(e) => setScheduleDt(e.target.value)}
                        className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label htmlFor="img-sched-notes" className="block text-xs font-medium text-slate-700">
                        Prep / Modality Notes
                      </label>
                      <input
                        id="img-sched-notes"
                        type="text"
                        value={scheduleNotes}
                        onChange={(e) => setScheduleNotes(e.target.value)}
                        placeholder="e.g. Fasting 6 hours prior"
                        className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={busyAction === 'schedule' || Boolean(order.payment_gate_enforced && itemGate && !itemGate.cleared)}
                      className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {busyAction === 'schedule'
                        ? 'Saving...'
                        : order.payment_gate_enforced && itemGate && !itemGate.cleared
                          ? 'Blocked — Awaiting Payment'
                          : 'Save Schedule'}
                    </button>
                  </div>
                </form>
              )}

              <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                    <ScanLine className="h-4 w-4 text-indigo-600" />
                    Radiology Findings & Report
                  </h2>
                  {report && (
                    <StatusBadge
                      label={`Report: ${report.result_status}`}
                      tone={report.result_status === 'released' ? 'emerald' : 'indigo'}
                    />
                  )}
                </div>

                {canReportImaging && !isLocked && (
                  <form onSubmit={handleSaveImagingDraft} className="space-y-3">
                    <div>
                      <label htmlFor="img-findings" className="block text-xs font-medium text-slate-700">
                        Imaging Findings *
                      </label>
                      <textarea
                        id="img-findings"
                        rows={4}
                        value={imgForm.findings}
                        onChange={(e) => setImgForm((p) => ({ ...p, findings: e.target.value }))}
                        placeholder="Describe anatomical observations cleanly..."
                        className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                      />
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div className="sm:col-span-2">
                        <label htmlFor="img-imp" className="block text-xs font-medium text-slate-700">
                          Clinical Impression / Conclusion
                        </label>
                        <input
                          id="img-imp"
                          type="text"
                          value={imgForm.impression}
                          onChange={(e) => setImgForm((p) => ({ ...p, impression: e.target.value }))}
                          placeholder="Summary radiological impression..."
                          className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                        />
                      </div>
                      <div>
                        <label htmlFor="img-flag" className="block text-xs font-medium text-slate-700">
                          Alert Level
                        </label>
                        <select
                          id="img-flag"
                          value={imgForm.abnormal_flag}
                          onChange={(e) => setImgForm((p) => ({ ...p, abnormal_flag: e.target.value }))}
                          className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                        >
                          <option value="normal">Normal</option>
                          <option value="abnormal">Abnormal</option>
                          <option value="critical">Critical Finding</option>
                        </select>
                      </div>
                    </div>

                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={busyAction === 'save-img'}
                        className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                      >
                        {busyAction === 'save-img' ? 'Saving...' : 'Save Draft Report'}
                      </button>
                    </div>
                  </form>
                )}

                {report && (isLocked || !canReportImaging) && (
                  <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-2 text-xs">
                    {isLocked && (
                      <div className="flex items-center gap-1.5 text-slate-600 font-medium pb-1 border-b border-slate-200">
                        <Lock className="h-3.5 w-3.5" />
                        Imaging report is {report.result_status} and locked.
                      </div>
                    )}
                    <p>
                      <strong>Findings:</strong> {report.result_text}
                    </p>
                    {report.impression && (
                      <p>
                        <strong>Impression:</strong> {report.impression}
                      </p>
                    )}
                    <div className="pt-2 border-t border-slate-200 text-[11px] text-slate-500">
                      Entered by {report.entered_by_name} ·{' '}
                      {report.released_by_name
                        ? `Verified & Released by ${report.released_by_name} (${formatDateTime(report.released_at)})`
                        : 'Pending verification/release'}
                    </div>
                  </div>
                )}

                {report &&
                  !IMAGING_PLACEHOLDERS.includes(report.result_text) &&
                  report.result_status !== 'released' &&
                  canVerifyImaging && (
                    <div className="border-t border-slate-200 pt-4 flex flex-col gap-3 sm:flex-row sm:items-center">
                      <input
                        type="text"
                        value={verifyNotes}
                        onChange={(e) => setVerifyNotes(e.target.value)}
                        placeholder="Optional radiologist sign-off note..."
                        className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs"
                      />
                      <button
                        type="button"
                        disabled={busyAction === 'verify-img'}
                        onClick={() => handleVerifyReleaseImaging(true)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                      >
                        <Send className="h-4 w-4" />
                        {busyAction === 'verify-img' ? 'Releasing...' : 'Verify & Release Report'}
                      </button>
                    </div>
                  )}
              </div>
            </>
          )}

          {/* Stage 9: Critical Result Escalation & Formal Post-Release Amendments */}
          {report?.result_status === 'released' && (
            <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4 text-xs">
              {report.abnormal_flag === 'critical' && (
                <div className={`rounded-lg border p-3.5 space-y-2 ${report.critical_acknowledged_at ? 'border-emerald-200 bg-emerald-50/70 text-emerald-950' : 'border-red-300 bg-red-50 text-red-950'}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold flex items-center gap-1.5">
                      <AlertTriangle className="h-4 w-4 text-red-600" />
                      Critical Finding Notification &amp; Clinician Acknowledgement
                    </span>
                    <StatusBadge
                      label={report.critical_acknowledged_at ? 'Clinician Acknowledged' : 'Awaiting Clinician Acknowledgement'}
                      tone={report.critical_acknowledged_at ? 'emerald' : 'red'}
                    />
                  </div>
                  {report.critical_acknowledged_at ? (
                    <p>
                      Acknowledged by <strong>{report.critical_acknowledged_by_name || `User #${report.critical_acknowledged_by}`}</strong> on {formatDateTime(report.critical_acknowledged_at)}
                      {report.critical_escalation_notes ? ` — "${report.critical_escalation_notes}"` : ''}
                    </p>
                  ) : canAcknowledgeCritical ? (
                    <form onSubmit={handleAcknowledgeCritical} className="flex flex-wrap items-center gap-2 pt-1">
                      <input
                        type="text"
                        value={criticalNotes}
                        onChange={(e) => setCriticalNotes(e.target.value)}
                        placeholder="Escalation / clinical action note..."
                        className="flex-1 min-w-[220px] rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs"
                      />
                      <button
                        type="submit"
                        disabled={busyAction === 'ack-critical'}
                        className="rounded-lg bg-red-600 px-3 py-1.5 font-semibold text-white hover:bg-red-700"
                      >
                        {busyAction === 'ack-critical' ? 'Recording...' : 'Acknowledge Critical Finding'}
                      </button>
                    </form>
                  ) : (
                    <p>Critical finding notified at {formatDateTime(report.critical_notified_at)}. Ordering clinician must acknowledge.</p>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    Post-Release Report Amendments ({amendments.length})
                  </h3>
                  <p className="text-slate-500">
                    Released diagnostic reports are locked against silent edits. Formal amendments preserve the original released findings, author, timestamp, and reason.
                  </p>
                </div>
                {canAmendReport && (
                  <button
                    type="button"
                    onClick={() => setAmendOpen((v) => !v)}
                    className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 font-semibold text-indigo-700 hover:bg-indigo-100"
                  >
                    {amendOpen ? 'Cancel Amendment' : 'Record Formal Amendment'}
                  </button>
                )}
              </div>

              {amendOpen && canAmendReport && (
                <form onSubmit={handleAmendReport} className="rounded-lg border border-indigo-200 bg-indigo-50/30 p-4 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {!isImaging && (
                      <div>
                        <label className="block font-medium text-slate-700 mb-1">Amended Numeric Value</label>
                        <input
                          type="number"
                          step="any"
                          value={amendForm.numeric_value}
                          onChange={(e) => setAmendForm((p) => ({ ...p, numeric_value: e.target.value }))}
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5"
                        />
                      </div>
                    )}
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Amended Alert Level</label>
                      <select
                        value={amendForm.abnormal_flag}
                        onChange={(e) => setAmendForm((p) => ({ ...p, abnormal_flag: e.target.value }))}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5"
                      >
                        <option value="normal">Normal</option>
                        {!isImaging && <option value="low">Low</option>}
                        {!isImaging && <option value="high">High</option>}
                        <option value="abnormal">Abnormal</option>
                        <option value="critical">Critical</option>
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Amended Findings / Result Text *</label>
                    <textarea
                      required
                      rows={2}
                      value={amendForm.result_text}
                      onChange={(e) => setAmendForm((p) => ({ ...p, result_text: e.target.value }))}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5"
                    />
                  </div>
                  {isImaging && (
                    <div>
                      <label className="block font-medium text-slate-700 mb-1">Amended Impression</label>
                      <input
                        type="text"
                        value={amendForm.impression}
                        onChange={(e) => setAmendForm((p) => ({ ...p, impression: e.target.value }))}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5"
                      />
                    </div>
                  )}
                  <div>
                    <label className="block font-medium text-slate-700 mb-1">Mandatory Amendment Reason (min 5 chars) *</label>
                    <input
                      type="text"
                      required
                      minLength={5}
                      value={amendForm.amendment_reason}
                      onChange={(e) => setAmendForm((p) => ({ ...p, amendment_reason: e.target.value }))}
                      placeholder="e.g. Recalibrated analyzer dilution factor / addendum from senior review"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5"
                    />
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={busyAction === 'amend-report'}
                      className="rounded-lg bg-indigo-600 px-4 py-1.5 font-semibold text-white hover:bg-indigo-700"
                    >
                      {busyAction === 'amend-report' ? 'Saving Amendment...' : 'Submit Formal Amendment'}
                    </button>
                  </div>
                </form>
              )}

              {amendments.length > 0 && (
                <div className="space-y-2">
                  {amendments.map((amd) => (
                    <div key={amd.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-indigo-900">
                          Amendment #{amd.id} by {amd.amended_by_name || `User #${amd.amended_by}`}
                        </span>
                        <span className="text-slate-400">{formatDateTime(amd.amended_at)}</span>
                      </div>
                      <p className="text-slate-800"><strong>Reason:</strong> {amd.amendment_reason}</p>
                      <p className="text-slate-500"><strong>Original Preserved:</strong> {amd.previous_result_text || '—'} ({amd.previous_abnormal_flag || 'normal'})</p>
                      <p className="text-slate-900"><strong>Amended To:</strong> {amd.amended_result_text || '—'} ({amd.amended_abnormal_flag || 'normal'})</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Reject Specimen Modal */}
      <ConfirmationModal
        open={Boolean(rejectTarget)}
        title={`Reject Specimen ${rejectTarget?.accession_no || ''}?`}
        message={
          rejectTarget
            ? `Rejecting "${rejectTarget.specimen_type}" will update the order stage to Specimen Rejected so a replacement specimen can be collected.`
            : ''
        }
        confirmLabel="Reject Specimen"
        variant="danger"
        showReasonInput={true}
        reasonLabel="Rejection reason (required, 3–255 chars)"
        reasonPlaceholder="e.g. Hemolyzed sample or insufficient volume"
        loading={busyAction === 'reject'}
        errorMessage={rejectError}
        onConfirm={handleConfirmRejectSpecimen}
        onCancel={() => busyAction !== 'reject' && setRejectTarget(null)}
      />

      {/* Cancel / Not Performed Modal */}
      {cancelModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl space-y-4">
            <div className="flex items-start justify-between">
              <h3 className="text-base font-bold text-slate-900">
                Cancel / Mark Not Performed — Order #{order.id}
              </h3>
              <button
                type="button"
                onClick={() => busyAction !== 'cancel-order' && setCancelModalOpen(false)}
                className="rounded p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <label htmlFor="cancel-mode" className="block font-medium text-slate-700 mb-1">
                  Closure Outcome
                </label>
                <select
                  id="cancel-mode"
                  value={cancelMode}
                  onChange={(e) => setCancelMode(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                >
                  <option value="cancelled">Cancelled</option>
                  <option value="not_performed">Not Performed (e.g. Declined / Equipment Issue)</option>
                </select>
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const reasonVal = e.currentTarget.elements.reason.value;
                  handleConfirmCancelOrder(reasonVal);
                }}
                className="space-y-3"
              >
                <div>
                  <label htmlFor="cancel-order-reason" className="block font-medium text-slate-700 mb-1">
                    Documented Reason (required, 3–255 chars)
                  </label>
                  <input
                    id="cancel-order-reason"
                    name="reason"
                    type="text"
                    required
                    minLength={3}
                    maxLength={255}
                    placeholder="e.g. Patient did not present / clinical hold"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
                {cancelError && (
                  <p role="alert" className="text-xs text-red-600">{cancelError}</p>
                )}
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    disabled={busyAction === 'cancel-order'}
                    onClick={() => setCancelModalOpen(false)}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700"
                  >
                    Back
                  </button>
                  <button
                    type="submit"
                    disabled={busyAction === 'cancel-order'}
                    className="rounded-lg bg-red-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-60"
                  >
                    {busyAction === 'cancel-order' ? 'Saving...' : 'Confirm Outcome'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {order?.patient_id && (
        <PatientDocumentsPanel
          patientId={order.patient_id}
          visitId={order.visit_id}
          serviceOrderId={order.id}
          defaultDocType={order.service_type === 'imaging' ? 'radiology_image' : 'lab_report'}
          heading="Order Radiology / Diagnostic Attachments"
        />
      )}

      {/* Audit History Card */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        <div className="border-b border-slate-200 bg-slate-50 px-5 py-3">
          <h2 className="text-sm font-semibold text-slate-900">
            Diagnostic Order Audit Trail ({auditHistory.length})
          </h2>
        </div>
        {auditHistory.length === 0 ? (
          <p className="p-5 text-xs text-slate-500">No audit entries recorded yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100 text-xs">
            {auditHistory.map((ev) => (
              <li key={ev.id} className="px-5 py-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-semibold text-slate-900">{ev.actor_name || 'System'}</span>{' '}
                  <span className="uppercase text-[11px] font-mono text-indigo-700">[{ev.action}]</span>{' '}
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
