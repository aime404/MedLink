import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ClipboardCheck,
  FileCheck2,
  FilePlus2,
  FlaskConical,
  HeartPulse,
  History,
  Lock,
  Pencil,
  Pill,
  Plus,
  Search,
  ShieldAlert,
  Stethoscope,
  Trash2,
  UserRound,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasPermission, hasRole } from '../utils/permissions';
import RepeatedDiagnosisAlertBanner from '../components/clinical/RepeatedDiagnosisAlertBanner';
import {
  addDiagnosis,
  amendConsultation,
  cancelPrescription,
  cancelServiceOrder,
  completeConsultationVisit,
  completeServiceOrderProcedure,
  createConsultation,
  createPrescription,
  createServiceOrder,
  finalizeConsultation,
  getClinicalCatalogs,
  getReleasedServiceOrderReport,
  getVisitClinicalWorkspace,
  removeDiagnosis,
  reopenConsultation,
  updateConsultation,
  updateDiagnosis,
} from '../services/consultationsService';
import {
  authorizeEmergencyException,
  getVisitPaymentGates,
} from '../services/financeService';
import { createAdmissionRequest, getWardsAndBeds, listAdmissionRequests } from '../services/operationsService';
import { acknowledgeCriticalResult } from '../services/diagnosticsService';
import StatusBadge from '../components/common/StatusBadge';
import ClinicalClearanceBadge, { deriveClinicalClearance } from '../components/common/ClinicalClearanceBadge';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import ConfirmationModal from '../components/common/ConfirmationModal';
import { formatDateTime, formatNumber, formatRwf } from '../utils/formatters';
import {
  formatBloodPressure,
  getQueueBadgeProps,
  getUrgencyBadgeProps,
  getVisitBadgeProps,
} from '../utils/visitsHelpers';
import {
  DIAGNOSIS_TYPES,
  DIAGNOSIS_TYPE_META,
  DISCHARGE_STATUS_OPTIONS,
  canReopenConsultation,
  filterServicesByType,
  formatPhysicalExamText,
  getConsultationBadgeProps,
  getDiagnosisTypeBadgeProps,
  validateAmendmentInput,
  validateConsultationInput,
  validatePrescriptionInput,
  validateReopenReason,
  validateServiceOrderInput,
} from '../utils/consultationsHelpers';

const EMPTY_CONSULT_FORM = {
  complaints: '',
  history_of_present_illness: '',
  medical_history: '',
  surgical_history: '',
  family_history: '',
  current_medications: '',
  physical_exam: '',
  clinical_findings: '',
  clinical_notes: '',
  assessment: '',
  treatment_plan: '',
  followup_instructions: '',
  initial_diagnosis_id: '',
  initial_diagnosis_type: 'provisional',
  initial_diagnosis_primary: true,
  initial_diagnosis_notes: '',
};

function getApiErrorMessage(err, fallback) {
  return err?.response?.data?.error?.message || err?.message || fallback;
}

export default function DoctorConsultationPage() {
  const { visitId } = useParams();
  const { user } = useAuth();
  const canCreateConsultation = hasPermission(user, 'consultations.create');
  const canUpdateConsultation = hasPermission(user, 'consultations.update');
  const canPrescribe = hasPermission(user, 'prescriptions.create');
  const canOrderServices = hasPermission(user, 'orders.create');
  const canViewClinicalAlerts = hasPermission(user, 'clinical_alerts.view');
  const canAckClinicalAlerts = hasPermission(user, 'clinical_alerts.acknowledge');

  const [workspace, setWorkspace] = useState(null);
  const [gateSummary, setGateSummary] = useState(null);
  const [emergReason, setEmergReason] = useState('');
  const [authorizingEmergency, setAuthorizingEmergency] = useState(false);
  const [completingOrderId, setCompletingOrderId] = useState(null);
  const [catalogs, setCatalogs] = useState({ diagnoses: [], drugs: [], services: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [activeTab, setActiveTab] = useState('consultation'); // 'consultation' | 'prescriptions' | 'orders' | 'history'

  // Search filter for ICD-11 ready diagnosis catalog
  const [diagSearch, setDiagSearch] = useState('');

  // New / Edit draft consultation form state
  const [editingConsultationId, setEditingConsultationId] = useState(null);
  const [consultForm, setConsultForm] = useState(EMPTY_CONSULT_FORM);
  const [savingConsult, setSavingConsult] = useState(false);

  // Add / update diagnosis per draft consultation
  const [diagAttach, setDiagAttach] = useState({
    consultationId: '',
    diagnosisId: '',
    diagnosisType: 'provisional',
    isPrimary: true,
    notes: '',
  });
  const [attachingDiag, setAttachingDiag] = useState(false);

  // Finalize confirmation modal & Formal Amendment modal
  const [finalizeTargetId, setFinalizeTargetId] = useState(null);
  const [finalizing, setFinalizing] = useState(false);

  const [amendModal, setAmendModal] = useState({ open: false, consultation: null });
  const [amendForm, setAmendForm] = useState({
    reason: '',
    complaints: '',
    history_of_present_illness: '',
    medical_history: '',
    surgical_history: '',
    family_history: '',
    current_medications: '',
    physical_exam: '',
    clinical_findings: '',
    clinical_notes: '',
    assessment: '',
    treatment_plan: '',
    followup_instructions: '',
  });
  const [amending, setAmending] = useState(false);
  const [amendError, setAmendError] = useState(null);

  // Reopen expired consultation modal
  const [reopenModal, setReopenModal] = useState({ open: false, consultation: null });
  const [reopenReason, setReopenReason] = useState('');
  const [reopening, setReopening] = useState(false);
  const [reopenError, setReopenError] = useState(null);

  // Prescription form state (no pharmacy stock deduction here)
  const [rxForm, setRxForm] = useState({
    consultation_id: '',
    drug_id: '',
    dose: '',
    frequency: '',
    duration_days: '',
    instructions: '',
    quantity: '1',
  });
  const [savingRx, setSavingRx] = useState(false);

  // Service Order form state
  const [serviceTypeFilter, setServiceTypeFilter] = useState('all');
  const [orderForm, setOrderForm] = useState({
    consultation_id: '',
    service_id: '',
    quantity: '1',
    priority: 'routine',
    clinical_notes: '',
  });
  const [savingOrder, setSavingOrder] = useState(false);

  // Complete visit control
  const [dischargeStatus, setDischargeStatus] = useState('recovered');
  const [completingVisit, setCompletingVisit] = useState(false);

  // Stage 9: Doctor Inpatient Admission Request
  const [wardsList, setWardsList] = useState([]);
  const [visitAdmissionRequests, setVisitAdmissionRequests] = useState([]);
  const [admReqForm, setAdmReqForm] = useState({
    requested_ward_id: '',
    priority: 'routine',
    admission_reason: '',
    provisional_diagnosis: '',
    clinical_notes: '',
  });
  const [requestingAdmission, setRequestingAdmission] = useState(false);
  const [ackingReportId, setAckingReportId] = useState(null);

  // Released diagnostic report modal
  const [reportModal, setReportModal] = useState({
    open: false,
    loading: false,
    error: null,
    data: null,
  });

  const handleOpenReleasedReport = async (orderId, patientId) => {
    setReportModal({ open: true, loading: true, error: null, data: null });
    try {
      const data = await getReleasedServiceOrderReport(visitId, orderId, {
        patient_id: patientId,
      });
      setReportModal({ open: true, loading: false, error: null, data });
    } catch (err) {
      setReportModal({
        open: true,
        loading: false,
        error: getApiErrorMessage(err, 'Could not load released diagnostic report.'),
        data: null,
      });
    }
  };

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ws, cat, gates, wb, admReqs] = await Promise.all([
        getVisitClinicalWorkspace(visitId),
        getClinicalCatalogs().catch(() => ({ diagnoses: [], drugs: [], services: [] })),
        getVisitPaymentGates(visitId).catch(() => null),
        getWardsAndBeds().catch(() => ({ wards: [] })),
        listAdmissionRequests({ visit_id: visitId }).catch(() => []),
      ]);
      setWorkspace(ws);
      setCatalogs(cat || { diagnoses: [], drugs: [], services: [] });
      setGateSummary(gates);
      setWardsList(wb?.wards || []);
      setVisitAdmissionRequests(admReqs || []);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Could not load consultation workspace.'));
    } finally {
      setLoading(false);
    }
  }, [visitId]);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  const handleSaveConsultation = async (e, saveAsStatus = 'draft') => {
    if (e) e.preventDefault();
    const err = validateConsultationInput(consultForm);
    if (err) {
      setError(err);
      return;
    }

    setSavingConsult(true);
    setError(null);
    const structuredPayload = {
      complaints: consultForm.complaints.trim() || null,
      history_of_present_illness: consultForm.history_of_present_illness.trim() || null,
      medical_history: consultForm.medical_history.trim() || null,
      surgical_history: consultForm.surgical_history.trim() || null,
      family_history: consultForm.family_history.trim() || null,
      current_medications: consultForm.current_medications.trim() || null,
      physical_exam: consultForm.physical_exam.trim() || null,
      clinical_findings: consultForm.clinical_findings.trim() || null,
      clinical_notes: consultForm.clinical_notes.trim() || null,
      assessment: consultForm.assessment.trim() || null,
      treatment_plan: consultForm.treatment_plan.trim() || null,
      followup_instructions: consultForm.followup_instructions.trim() || null,
    };

    try {
      if (editingConsultationId) {
        await updateConsultation(editingConsultationId, structuredPayload);
        setEditingConsultationId(null);
        setFeedback('Draft consultation documentation updated.');
      } else {
        const diagnoses = consultForm.initial_diagnosis_id
          ? [
              {
                diagnosis_id: Number(consultForm.initial_diagnosis_id),
                diagnosis_type: consultForm.initial_diagnosis_type || 'provisional',
                is_primary: Boolean(consultForm.initial_diagnosis_primary),
                notes: consultForm.initial_diagnosis_notes.trim() || null,
              },
            ]
          : [];

        await createConsultation(visitId, {
          ...structuredPayload,
          status: saveAsStatus === 'finalized' ? 'finalized' : 'draft',
          diagnoses,
        });
        setFeedback(
          saveAsStatus === 'finalized'
            ? 'Consultation finalized and locked with immutable audit record.'
            : 'Draft consultation saved cleanly.'
        );
      }
      setConsultForm(EMPTY_CONSULT_FORM);
      await loadWorkspace();
    } catch (errObj) {
      setError(getApiErrorMessage(errObj, 'Failed to save consultation.'));
    } finally {
      setSavingConsult(false);
    }
  };

  const handleStartEditConsultation = (c) => {
    setEditingConsultationId(c.id);
    setConsultForm({
      ...EMPTY_CONSULT_FORM,
      complaints: c.complaints || '',
      history_of_present_illness: c.history_of_present_illness || '',
      medical_history: c.medical_history || '',
      surgical_history: c.surgical_history || '',
      family_history: c.family_history || '',
      current_medications: c.current_medications || '',
      physical_exam: formatPhysicalExamText(c.physical_exam),
      clinical_findings: c.clinical_findings || '',
      clinical_notes: c.clinical_notes || '',
      assessment: c.assessment || '',
      treatment_plan: c.treatment_plan || '',
      followup_instructions: c.followup_instructions || '',
    });
    setActiveTab('consultation');
  };

  const handleFinalizeConfirmed = async () => {
    if (!finalizeTargetId) return;
    setFinalizing(true);
    setError(null);
    try {
      await finalizeConsultation(finalizeTargetId);
      setFinalizeTargetId(null);
      setFeedback('Consultation finalized. Record is now locked; any future correction requires a logged Amendment.');
      await loadWorkspace();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to finalize consultation.'));
    } finally {
      setFinalizing(false);
    }
  };

  const handleOpenAmendModal = (c) => {
    setAmendError(null);
    setAmendForm({
      reason: '',
      complaints: c.complaints || '',
      history_of_present_illness: c.history_of_present_illness || '',
      medical_history: c.medical_history || '',
      surgical_history: c.surgical_history || '',
      family_history: c.family_history || '',
      current_medications: c.current_medications || '',
      physical_exam: formatPhysicalExamText(c.physical_exam),
      clinical_findings: c.clinical_findings || '',
      clinical_notes: c.clinical_notes || '',
      assessment: c.assessment || '',
      treatment_plan: c.treatment_plan || '',
      followup_instructions: c.followup_instructions || '',
    });
    setAmendModal({ open: true, consultation: c });
  };

  const handleSubmitAmendment = async (e) => {
    e.preventDefault();
    const c = amendModal.consultation;
    if (!c) return;
    const err = validateAmendmentInput(amendForm);
    if (err) {
      setAmendError(err);
      return;
    }

    setAmending(true);
    setAmendError(null);
    try {
      await amendConsultation(c.id, {
        reason: amendForm.reason.trim(),
        complaints: amendForm.complaints.trim() || null,
        history_of_present_illness: amendForm.history_of_present_illness.trim() || null,
        medical_history: amendForm.medical_history.trim() || null,
        surgical_history: amendForm.surgical_history.trim() || null,
        family_history: amendForm.family_history.trim() || null,
        current_medications: amendForm.current_medications.trim() || null,
        physical_exam: amendForm.physical_exam.trim() || null,
        clinical_findings: amendForm.clinical_findings.trim() || null,
        clinical_notes: amendForm.clinical_notes.trim() || null,
        assessment: amendForm.assessment.trim() || null,
        treatment_plan: amendForm.treatment_plan.trim() || null,
        followup_instructions: amendForm.followup_instructions.trim() || null,
      });
      setAmendModal({ open: false, consultation: null });
      setFeedback('Formal amendment recorded. Original note snapshot preserved cleanly.');
      await loadWorkspace();
    } catch (errObj) {
      setAmendError(getApiErrorMessage(errObj, 'Failed to record consultation amendment.'));
    } finally {
      setAmending(false);
    }
  };

  const handleAttachDiagnosis = async (consultationId) => {
    if (!diagAttach.diagnosisId) {
      setError('Select a diagnosis to attach.');
      return;
    }
    setAttachingDiag(true);
    setError(null);
    try {
      await addDiagnosis(consultationId, {
        diagnosis_id: Number(diagAttach.diagnosisId),
        diagnosis_type: diagAttach.diagnosisType || 'provisional',
        is_primary: Boolean(diagAttach.isPrimary),
        notes: diagAttach.notes.trim() || null,
      });
      setDiagAttach({
        consultationId: '',
        diagnosisId: '',
        diagnosisType: 'provisional',
        isPrimary: false,
        notes: '',
      });
      setFeedback('Diagnosis attached to consultation.');
      await loadWorkspace();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to link diagnosis.'));
    } finally {
      setAttachingDiag(false);
    }
  };

  const handlePromoteDiagnosis = async (consultationId, diag, nextType) => {
    setError(null);
    try {
      await updateDiagnosis(consultationId, diag.diagnosis_id, {
        diagnosis_type: nextType,
      });
      setFeedback(`Diagnosis "${diag.name}" updated to ${nextType}.`);
      await loadWorkspace();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to update diagnosis classification.'));
    }
  };

  const handleRemoveDiagnosis = async (consultationId, diagnosisId) => {
    setError(null);
    try {
      await removeDiagnosis(consultationId, diagnosisId);
      setFeedback('Diagnosis removed from draft consultation.');
      await loadWorkspace();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to remove diagnosis.'));
    }
  };

  const handleCreateRx = async (e) => {
    e.preventDefault();
    const err = validatePrescriptionInput(rxForm);
    if (err) {
      setError(err);
      return;
    }
    setSavingRx(true);
    setError(null);
    try {
      await createPrescription(visitId, {
        consultation_id: rxForm.consultation_id ? Number(rxForm.consultation_id) : null,
        drug_id: Number(rxForm.drug_id),
        dose: rxForm.dose.trim(),
        frequency: rxForm.frequency.trim(),
        duration_days: rxForm.duration_days ? Number(rxForm.duration_days) : null,
        instructions: rxForm.instructions.trim() || null,
        quantity: Number(rxForm.quantity),
      });
      setRxForm({
        consultation_id: '',
        drug_id: '',
        dose: '',
        frequency: '',
        duration_days: '',
        instructions: '',
        quantity: '1',
      });
      setFeedback('Prescription created with status "Prescribed" (awaiting Pharmacy dispensing).');
      await loadWorkspace();
    } catch (errObj) {
      setError(getApiErrorMessage(errObj, 'Failed to create prescription.'));
    } finally {
      setSavingRx(false);
    }
  };

  const handleCancelRx = async (rxId) => {
    setError(null);
    try {
      await cancelPrescription(rxId);
      setFeedback('Prescription cancelled.');
      await loadWorkspace();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to cancel prescription.'));
    }
  };

  const handleCreateOrder = async (e) => {
    e.preventDefault();
    const err = validateServiceOrderInput(orderForm);
    if (err) {
      setError(err);
      return;
    }
    setSavingOrder(true);
    setError(null);
    try {
      await createServiceOrder(visitId, {
        consultation_id: orderForm.consultation_id ? Number(orderForm.consultation_id) : null,
        service_id: Number(orderForm.service_id),
        quantity: Number(orderForm.quantity || 1),
        priority: orderForm.priority || 'routine',
        clinical_notes: orderForm.clinical_notes.trim() || null,
      });
      setOrderForm({
        consultation_id: '',
        service_id: '',
        quantity: '1',
        priority: 'routine',
        clinical_notes: '',
      });
      setFeedback('Laboratory / imaging request placed with status "Ordered / Pending".');
      await loadWorkspace();
    } catch (errObj) {
      setError(getApiErrorMessage(errObj, 'Failed to create service order.'));
    } finally {
      setSavingOrder(false);
    }
  };

  const handleCancelOrder = async (orderId) => {
    setError(null);
    try {
      await cancelServiceOrder(orderId, { reason: 'Cancelled by clinician' });
      setFeedback('Service order cancelled.');
      await loadWorkspace();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to cancel service order.'));
    }
  };

  const handleCompleteProcedureOrder = async (orderId) => {
    setCompletingOrderId(orderId);
    setError(null);
    try {
      await completeServiceOrderProcedure(orderId, {});
      setFeedback(`Service order #${orderId} delivered and marked completed.`);
      await loadWorkspace();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Could not complete procedure order (verify payment clearance).'));
    } finally {
      setCompletingOrderId(null);
    }
  };

  const handleOpenReopenModal = (consultation) => {
    setReopenReason('');
    setReopenError(null);
    setReopenModal({ open: true, consultation });
  };

  const handleSubmitReopen = async (e) => {
    e.preventDefault();
    if (!reopenModal.consultation) return;
    const validationErr = validateReopenReason(reopenReason);
    if (validationErr) {
      setReopenError(validationErr);
      return;
    }
    setReopening(true);
    setReopenError(null);
    setError(null);
    try {
      await reopenConsultation(reopenModal.consultation.id, {
        reason: reopenReason.trim(),
      });
      setReopenModal({ open: false, consultation: null });
      setReopenReason('');
      setFeedback(`Consultation #${reopenModal.consultation.id} reopened with a new 24-hour draft window.`);
      await loadWorkspace();
    } catch (err) {
      setReopenError(getApiErrorMessage(err, 'Failed to reopen expired consultation.'));
    } finally {
      setReopening(false);
    }
  };

  const handleAuthorizeEmergency = async (e) => {
    e.preventDefault();
    if (!emergReason || emergReason.trim().length < 5) {
      setError('Emergency clinical justification must be at least 5 characters.');
      return;
    }
    setAuthorizingEmergency(true);
    setError(null);
    try {
      await authorizeEmergencyException(visitId, { reason: emergReason.trim() });
      setEmergReason('');
      setFeedback('Emergency clinical exception authorized and logged for finance follow-up.');
      await loadWorkspace();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to authorize emergency clinical exception.'));
    } finally {
      setAuthorizingEmergency(false);
    }
  };

  const handleCompleteVisit = async () => {
    setCompletingVisit(true);
    setError(null);
    try {
      const updated = await completeConsultationVisit(visitId, {
        discharge_status: dischargeStatus,
      });
      setWorkspace(updated);
      setFeedback('Consultation completed and visit marked closed.');
    } catch (err) {
      setError(getApiErrorMessage(err, 'Could not complete consultation.'));
    } finally {
      setCompletingVisit(false);
    }
  };

  if (loading && !workspace) {
    return <LoadingSpinner label="Loading clinical consultation workspace..." />;
  }

  if (error && !workspace) {
    return <ErrorState message={error} onRetry={loadWorkspace} />;
  }

  if (!workspace?.visit) return null;

  const {
    visit,
    consultations = [],
    prescriptions = [],
    service_orders = [],
    previous_visits = [],
    previous_consultations = [],
    consultation_clinical_status = null,
  } = workspace;
  const qBadge = getQueueBadgeProps(visit.queue_status);
  const vBadge = getVisitBadgeProps(visit.status);
  const isClosed = ['completed', 'cancelled'].includes(visit.status);
  const latestTriage = visit.triage_history?.[0] || null;
  const consultationGate = gateSummary?.consultation_gate || null;
  const clinicalClearance = deriveClinicalClearance(consultationGate || consultation_clinical_status);
  const isConsultationBlocked = Boolean(
    (gateSummary?.visit?.payment_gate_enforced ?? visit.payment_gate_enforced) &&
    !clinicalClearance.cleared
  );
  const gateOrderMap = new Map((gateSummary?.service_orders || []).map((g) => [Number(g.id), g]));
  const gateRxMap = new Map((gateSummary?.prescriptions || []).map((g) => [Number(g.id), g]));
  const filteredServices = filterServicesByType(catalogs.services || [], serviceTypeFilter);
  const diagTerm = diagSearch.trim().toLowerCase();
  const filteredDiagnoses = (catalogs.diagnoses || []).filter(
    (d) =>
      !diagTerm ||
      d.name.toLowerCase().includes(diagTerm) ||
      (d.category || '').toLowerCase().includes(diagTerm) ||
      (d.icd11_code || '').toLowerCase().includes(diagTerm) ||
      (d.hmis_group || '').toLowerCase().includes(diagTerm)
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-3 text-xs font-medium text-blue-600 mb-1">
            <Link to="/doctor" className="inline-flex items-center gap-1 hover:underline">
              <ArrowLeft className="h-3.5 w-3.5" />
              Doctor Queue
            </Link>
            <span className="text-slate-300">|</span>
            <Link to={`/visits/${visit.id}`} className="hover:underline">
              Visit & Queue Details
            </Link>
            <span className="text-slate-300">|</span>
            <Link to={`/patients/${visit.patient_id}`} className="hover:underline">
              Patient Profile ({visit.patient_no})
            </Link>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-bold text-slate-900">
              Clinical Consultation — {visit.patient_name}
            </h1>
            <StatusBadge label={visit.visit_no} tone="blue" />
            {visit.queue_status && <StatusBadge label={qBadge.label} tone={qBadge.tone} />}
            <StatusBadge label={vBadge.label} tone={vBadge.tone} />
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {visit.department_name || 'Clinical'} ·{' '}
            {visit.assigned_doctor_name
              ? `Assigned: Dr. ${visit.assigned_doctor_name}`
              : 'Assigned Doctor: Pending'}
            {' · '}Registered {formatDateTime(visit.created_at)}
          </p>
        </div>

        {/* Complete Consultation Control */}
        {canUpdateConsultation && !isClosed && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50/70 px-3 py-2">
            <select
              aria-label="Discharge status"
              value={dischargeStatus}
              onChange={(e) => setDischargeStatus(e.target.value)}
              disabled={completingVisit}
              className="rounded-lg border border-emerald-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
            >
              {DISCHARGE_STATUS_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={completingVisit || consultations.length === 0 || isConsultationBlocked}
              onClick={handleCompleteVisit}
              title={
                isConsultationBlocked
                  ? clinicalClearance.message
                  : consultations.length === 0
                    ? 'Save a consultation note before completing visit'
                    : 'Complete consultation and close visit'
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              <ClipboardCheck className="h-3.5 w-3.5" />
              {completingVisit ? 'Completing...' : 'Complete Consultation'}
            </button>
          </div>
        )}
      </div>

      {/* Banners */}
      {feedback && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            <span>{feedback}</span>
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

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
          {error}
        </div>
      )}

      {/* Top Clinical Context Grid: Patient Alerts + Triage + Prior History Snapshot */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs space-y-2.5 text-xs">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
              <UserRound className="h-4 w-4 text-blue-600" />
              Patient Demographics, Alerts & Medications
            </h2>
            <span className="font-mono text-slate-500">{visit.patient_no}</span>
          </div>
          <p className="text-slate-700">
            Sex: <strong>{visit.patient_sex}</strong> · DOB: <strong>{visit.patient_dob}</strong> · Blood:{' '}
            <strong>{visit.patient_blood_group || 'Unknown'}</strong>
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div
              className={`rounded-lg border px-3 py-2 ${
                visit.patient_allergies
                  ? 'border-amber-200 bg-amber-50 text-amber-900'
                  : 'border-slate-200 bg-slate-50 text-slate-600'
              }`}
            >
              <p className="font-semibold flex items-center gap-1">
                <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                Allergies
              </p>
              <p className="mt-0.5">{visit.patient_allergies || 'None documented'}</p>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-slate-700">
              <p className="font-semibold">Chronic Medical History</p>
              <p className="mt-0.5">{visit.patient_chronic_diseases || 'None documented'}</p>
            </div>
          </div>
          {previous_consultations.length > 0 && (
            <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2">
              <p className="font-semibold text-slate-700">
                Prior Consultations & Diagnoses ({previous_consultations.length})
              </p>
              <div className="mt-1 space-y-1 text-[11px] text-slate-600">
                {previous_consultations.slice(0, 2).map((pc) => (
                  <p key={pc.id}>
                    <code className="font-semibold text-slate-800">{pc.visit_no}</code> · Dr.{' '}
                    {pc.doctor_name || pc.doctor_id} —{' '}
                    {pc.diagnoses?.length > 0
                      ? pc.diagnoses.map((d) => d.name).join(', ')
                      : pc.assessment || pc.complaints || 'No summary'}
                  </p>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs space-y-2.5 text-xs">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
              <HeartPulse className="h-4 w-4 text-red-500" />
              Latest Nursing Triage Observations
            </h2>
            {latestTriage && (
              <StatusBadge
                label={
                  getUrgencyBadgeProps(latestTriage.urgency_category, latestTriage.urgent).label
                }
                tone={
                  getUrgencyBadgeProps(latestTriage.urgency_category, latestTriage.urgent).tone
                }
              />
            )}
          </div>
          {visit.triage_restricted ? (
            <div className="flex items-center gap-2 rounded-lg bg-slate-50 p-3 text-slate-600">
              <Lock className="h-4 w-4 text-slate-400" />
              Triage readings require <code>triage.view</code>.
            </div>
          ) : !latestTriage ? (
            <p className="rounded-lg border border-dashed border-slate-200 bg-slate-50 p-3 text-slate-500">
              No nursing triage vitals recorded on this visit yet.
            </p>
          ) : (
            <div className="space-y-2">
              <p className="text-slate-500">
                By {latestTriage.nurse_name || 'Nurse'} at {formatDateTime(latestTriage.created_at)}
              </p>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                <div className="rounded bg-slate-50 px-2 py-1.5">
                  <span className="block text-[10px] text-slate-500">BP</span>
                  <span className="font-semibold">
                    {formatBloodPressure(latestTriage.bp_systolic, latestTriage.bp_diastolic)}
                  </span>
                </div>
                <div className="rounded bg-slate-50 px-2 py-1.5">
                  <span className="block text-[10px] text-slate-500">HR</span>
                  <span className="font-semibold">{latestTriage.heart_rate ?? '—'} bpm</span>
                </div>
                <div className="rounded bg-slate-50 px-2 py-1.5">
                  <span className="block text-[10px] text-slate-500">Temp</span>
                  <span className="font-semibold">{latestTriage.temperature ?? '—'} °C</span>
                </div>
                <div className="rounded bg-slate-50 px-2 py-1.5">
                  <span className="block text-[10px] text-slate-500">SpO2</span>
                  <span className="font-semibold">{latestTriage.spo2 ?? '—'}%</span>
                </div>
                <div className="rounded bg-slate-50 px-2 py-1.5">
                  <span className="block text-[10px] text-slate-500">Weight</span>
                  <span className="font-semibold">{latestTriage.weight_kg ?? '—'} kg</span>
                </div>
                <div className="rounded bg-slate-50 px-2 py-1.5">
                  <span className="block text-[10px] text-slate-500">Pain</span>
                  <span className="font-semibold">
                    {latestTriage.pain_score !== null && latestTriage.pain_score !== undefined
                      ? `${latestTriage.pain_score}/10`
                      : '—'}
                  </span>
                </div>
              </div>
              {latestTriage.presenting_symptoms && (
                <p className="text-slate-700">
                  <strong>Symptoms:</strong> {latestTriage.presenting_symptoms}
                </p>
              )}
              {latestTriage.notes && (
                <p className="text-slate-700 italic">Observation: {latestTriage.notes}</p>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="border-b border-slate-200 flex flex-wrap items-center gap-6">
        <button
          type="button"
          onClick={() => setActiveTab('consultation')}
          className={`pb-3 text-sm font-semibold border-b-2 transition-colors ${
            activeTab === 'consultation'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-slate-500 hover:text-slate-700'
          }`}
        >
          Consultation & Diagnoses ({formatNumber(consultations.length)})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('prescriptions')}
          className={`pb-3 text-sm font-semibold border-b-2 transition-colors ${
            activeTab === 'prescriptions'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-slate-500 hover:text-slate-700'
          }`}
        >
          Treatment & Prescriptions ({formatNumber(prescriptions.length)})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('orders')}
          className={`pb-3 text-sm font-semibold border-b-2 transition-colors ${
            activeTab === 'orders'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-slate-500 hover:text-slate-700'
          }`}
        >
          Lab & Imaging Requests ({formatNumber(service_orders.length)})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('history')}
          className={`pb-3 text-sm font-semibold border-b-2 transition-colors ${
            activeTab === 'history'
              ? 'border-blue-600 text-blue-600'
              : 'border-transparent text-slate-500 hover:text-slate-700'
          }`}
        >
          Clinical & Visit History ({formatNumber(previous_consultations.length + previous_visits.length)})
        </button>
      </div>

      {/* TAB 1: CONSULTATIONS & DIAGNOSES */}
      {activeTab === 'consultation' && (
        <div className="space-y-6">
          {(consultationGate || consultation_clinical_status) && (
            <div className={`rounded-xl border p-4 space-y-2.5 text-xs ${clinicalClearance.bannerClass}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Lock className="h-4 w-4" />
                  <span className="font-semibold">
                    Consultation Clinical Clearance
                  </span>
                  <ClinicalClearanceBadge gate={consultationGate || consultation_clinical_status} />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={loadWorkspace}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Refresh Clearance
                  </button>
                </div>
              </div>
              <p className="font-medium">{clinicalClearance.message}</p>
              {isConsultationBlocked && (canCreateConsultation || canUpdateConsultation) && !isClosed && (
                <form onSubmit={handleAuthorizeEmergency} className="flex flex-wrap items-center gap-2 pt-2 border-t border-amber-200">
                  <input
                    type="text"
                    required
                    minLength={5}
                    value={emergReason}
                    onChange={(e) => setEmergReason(e.target.value)}
                    placeholder="Document emergency clinical justification (min 5 chars)..."
                    className="flex-1 min-w-[240px] rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs text-slate-900"
                  />
                  <button
                    type="submit"
                    disabled={authorizingEmergency}
                    className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                  >
                    {authorizingEmergency ? 'Authorizing...' : 'Authorize Emergency Exception'}
                  </button>
                </form>
              )}
            </div>
          )}

          {(canCreateConsultation || (editingConsultationId && canUpdateConsultation)) && !isClosed && (
            <form
              onSubmit={(e) => handleSaveConsultation(e, 'draft')}
              className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <Stethoscope className="h-4 w-4 text-blue-600" />
                  {editingConsultationId
                    ? `Edit Draft Consultation #${editingConsultationId}`
                    : 'Structured Doctor Consultation Documentation'}
                </h2>
                {editingConsultationId && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingConsultationId(null);
                      setConsultForm(EMPTY_CONSULT_FORM);
                    }}
                    className="text-xs text-slate-500 hover:text-slate-700"
                  >
                    Cancel Draft Edit
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="con-complaints" className="block text-xs font-medium text-slate-700">
                    Presenting Complaint
                  </label>
                  <textarea
                    id="con-complaints"
                    rows={2}
                    value={consultForm.complaints}
                    onChange={(e) => setConsultForm((p) => ({ ...p, complaints: e.target.value }))}
                    placeholder="Chief complaints & duration..."
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label htmlFor="con-hpi" className="block text-xs font-medium text-slate-700">
                    History of Present Illness (HPI)
                  </label>
                  <textarea
                    id="con-hpi"
                    rows={2}
                    value={consultForm.history_of_present_illness}
                    onChange={(e) =>
                      setConsultForm((p) => ({ ...p, history_of_present_illness: e.target.value }))
                    }
                    placeholder="Onset, progression, aggravating/relieving factors..."
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div>
                  <label htmlFor="con-med-hx" className="block text-xs font-medium text-slate-700">
                    Past Medical History
                  </label>
                  <textarea
                    id="con-med-hx"
                    rows={2}
                    value={consultForm.medical_history}
                    onChange={(e) => setConsultForm((p) => ({ ...p, medical_history: e.target.value }))}
                    placeholder="Chronic illnesses, prior hospitalizations..."
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="con-surg-hx" className="block text-xs font-medium text-slate-700">
                    Surgical History
                  </label>
                  <textarea
                    id="con-surg-hx"
                    rows={2}
                    value={consultForm.surgical_history}
                    onChange={(e) => setConsultForm((p) => ({ ...p, surgical_history: e.target.value }))}
                    placeholder="Prior surgeries or procedures..."
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="con-fam-hx" className="block text-xs font-medium text-slate-700">
                    Family History
                  </label>
                  <textarea
                    id="con-fam-hx"
                    rows={2}
                    value={consultForm.family_history}
                    onChange={(e) => setConsultForm((p) => ({ ...p, family_history: e.target.value }))}
                    placeholder="Relevant hereditary / family conditions..."
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="con-cur-meds" className="block text-xs font-medium text-slate-700">
                    Current Medications
                  </label>
                  <textarea
                    id="con-cur-meds"
                    rows={2}
                    value={consultForm.current_medications}
                    onChange={(e) =>
                      setConsultForm((p) => ({ ...p, current_medications: e.target.value }))
                    }
                    placeholder="Ongoing outpatient or self-administered medications..."
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="con-exam" className="block text-xs font-medium text-slate-700">
                    Physical Examination
                  </label>
                  <textarea
                    id="con-exam"
                    rows={2}
                    value={consultForm.physical_exam}
                    onChange={(e) => setConsultForm((p) => ({ ...p, physical_exam: e.target.value }))}
                    placeholder="Systemic exam (validated structured JSON)..."
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="con-findings" className="block text-xs font-medium text-slate-700">
                    Clinical Findings
                  </label>
                  <textarea
                    id="con-findings"
                    rows={2}
                    value={consultForm.clinical_findings}
                    onChange={(e) => setConsultForm((p) => ({ ...p, clinical_findings: e.target.value }))}
                    placeholder="Key positive/negative objective clinical findings..."
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="con-assessment" className="block text-xs font-medium text-slate-700">
                    Clinical Assessment
                  </label>
                  <textarea
                    id="con-assessment"
                    rows={2}
                    value={consultForm.assessment}
                    onChange={(e) => setConsultForm((p) => ({ ...p, assessment: e.target.value }))}
                    placeholder="Clinical impression & working diagnosis reasoning..."
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="con-notes" className="block text-xs font-medium text-slate-700">
                    Additional Clinical Notes
                  </label>
                  <textarea
                    id="con-notes"
                    rows={2}
                    value={consultForm.clinical_notes}
                    onChange={(e) => setConsultForm((p) => ({ ...p, clinical_notes: e.target.value }))}
                    placeholder="Differential reasoning, precautions, counseling..."
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="con-plan" className="block text-xs font-medium text-slate-700">
                    Treatment Plan
                  </label>
                  <textarea
                    id="con-plan"
                    rows={2}
                    value={consultForm.treatment_plan}
                    onChange={(e) => setConsultForm((p) => ({ ...p, treatment_plan: e.target.value }))}
                    placeholder="Planned medications, investigations, or referrals..."
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                  />
                </div>
                <div>
                  <label htmlFor="con-followup" className="block text-xs font-medium text-slate-700">
                    Follow-Up Instructions
                  </label>
                  <textarea
                    id="con-followup"
                    rows={2}
                    value={consultForm.followup_instructions}
                    onChange={(e) =>
                      setConsultForm((p) => ({ ...p, followup_instructions: e.target.value }))
                    }
                    placeholder="Return timeline, danger signs, outpatient guidance..."
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                  />
                </div>
              </div>

              {!editingConsultationId && (
                <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-800">
                      Diagnosis Catalogue & ICD-11 Readiness (Optional on Save)
                    </span>
                    <div className="relative w-64">
                      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                      <input
                        type="search"
                        value={diagSearch}
                        onChange={(e) => setDiagSearch(e.target.value)}
                        placeholder="Search diagnoses or ICD-11..."
                        className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-2.5 text-xs"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-4 items-end">
                    <div className="sm:col-span-2">
                      <label htmlFor="con-init-diag" className="block text-xs font-medium text-slate-700">
                        Diagnosis ({filteredDiagnoses.length} available)
                      </label>
                      <select
                        id="con-init-diag"
                        value={consultForm.initial_diagnosis_id}
                        onChange={(e) =>
                          setConsultForm((p) => ({ ...p, initial_diagnosis_id: e.target.value }))
                        }
                        className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-700"
                      >
                        <option value="">-- Select Diagnosis (Optional) --</option>
                        {filteredDiagnoses.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name} · {d.icd11_code ? `ICD-11: ${d.icd11_code}` : 'ICD-11 Ready'} ({d.category || 'General'})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="con-init-diag-type" className="block text-xs font-medium text-slate-700">
                        Classification
                      </label>
                      <select
                        id="con-init-diag-type"
                        value={consultForm.initial_diagnosis_type}
                        onChange={(e) =>
                          setConsultForm((p) => ({ ...p, initial_diagnosis_type: e.target.value }))
                        }
                        className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-700"
                      >
                        {DIAGNOSIS_TYPES.map((t) => (
                          <option key={t} value={t}>
                            {DIAGNOSIS_TYPE_META[t].label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <label className="flex items-center gap-2 text-xs font-medium text-slate-700 pb-2">
                      <input
                        type="checkbox"
                        checked={consultForm.initial_diagnosis_primary}
                        onChange={(e) =>
                          setConsultForm((p) => ({ ...p, initial_diagnosis_primary: e.target.checked }))
                        }
                        className="h-4 w-4 rounded border-slate-300 text-blue-600"
                      />
                      Primary Diagnosis
                    </label>
                  </div>
                  {consultForm.initial_diagnosis_id && (
                    <input
                      type="text"
                      maxLength={500}
                      value={consultForm.initial_diagnosis_notes}
                      onChange={(e) =>
                        setConsultForm((p) => ({ ...p, initial_diagnosis_notes: e.target.value }))
                      }
                      placeholder="Optional diagnosis justification or differential notes..."
                      className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                    />
                  )}
                </div>
              )}

              <div className="flex flex-wrap justify-end gap-2.5">
                <button
                  type="submit"
                  disabled={savingConsult || isConsultationBlocked}
                  title={isConsultationBlocked ? clinicalClearance.message : undefined}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-60"
                >
                  <FilePlus2 className="h-4 w-4" />
                  {savingConsult
                    ? 'Saving...'
                    : editingConsultationId
                    ? 'Update Draft Consultation'
                    : 'Save as Draft'}
                </button>
                {!editingConsultationId && canUpdateConsultation && (
                  <button
                    type="button"
                    disabled={savingConsult || isConsultationBlocked}
                    title={isConsultationBlocked ? clinicalClearance.message : undefined}
                    onClick={() => handleSaveConsultation(null, 'finalized')}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-blue-700 disabled:opacity-60"
                  >
                    <FileCheck2 className="h-4 w-4" />
                    Save & Finalize Consultation
                  </button>
                )}
              </div>
            </form>
          )}

          {/* Existing Consultation History for this Visit */}
          <div className="space-y-4">
            {consultations.length === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-6 text-center text-xs text-slate-500">
                No doctor consultations recorded for this visit yet.
              </p>
            ) : (
              consultations.map((c) => {
                const isOwn = Number(c.doctor_id) === Number(user?.id);
                const canMutateThis =
                  isOwn || hasRole(user, 'admin') || hasRole(user, 'clinical_director');
                const isDraft = (c.status || 'draft') === 'draft';
                const statusBadge = getConsultationBadgeProps(c.status || 'draft');

                return (
                  <div
                    key={c.id}
                    className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-slate-900">
                          Dr. {c.doctor_name || `Clinician #${c.doctor_id}`}
                        </span>
                        <span className="text-slate-500">
                          Consultation #{c.id} · Recorded {formatDateTime(c.created_at)}
                        </span>
                        <StatusBadge label={statusBadge.label} tone={statusBadge.tone} />
                        {isDraft && c.expires_at && (
                          <span className="text-[11px] text-amber-700">
                            Expires {formatDateTime(c.expires_at)}
                          </span>
                        )}
                        {c.status === 'expired' && c.expired_at && (
                          <span className="text-[11px] text-red-700">
                            Expired {formatDateTime(c.expired_at)}
                          </span>
                        )}
                        {c.finalized_at && (
                          <span className="text-[11px] text-emerald-700">
                            Finalized {formatDateTime(c.finalized_at)}
                            {c.finalized_by_name ? ` by ${c.finalized_by_name}` : ''}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {canUpdateConsultation && !isClosed && isDraft && canMutateThis && (
                          <>
                            <button
                              type="button"
                              onClick={() => handleStartEditConsultation(c)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              Edit Draft
                            </button>
                            <button
                              type="button"
                              onClick={() => setFinalizeTargetId(c.id)}
                              className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
                            >
                              <FileCheck2 className="h-3.5 w-3.5" />
                              Finalize Note
                            </button>
                          </>
                        )}
                        {canUpdateConsultation &&
                          ['finalized', 'amended'].includes(c.status) &&
                          canMutateThis &&
                          visit.status !== 'cancelled' && (
                            <button
                              type="button"
                              onClick={() => handleOpenAmendModal(c)}
                              className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                            >
                              <History className="h-3.5 w-3.5" />
                              Formal Amendment
                            </button>
                          )}
                        {c.status === 'expired' && canReopenConsultation(c, user) && !isClosed && (
                          <button
                            type="button"
                            onClick={() => handleOpenReopenModal(c)}
                            className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800 hover:bg-amber-100"
                          >
                            <History className="h-3.5 w-3.5" />
                            Reopen Consultation
                          </button>
                        )}
                        {['finalized', 'amended'].includes(c.status) && !canMutateThis && (
                          <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                            <Lock className="h-3 w-3" />
                            Author-Locked
                          </span>
                        )}
                      </div>
                    </div>

                    {c.status === 'expired' && (
                      <div className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                        <strong>Expired (Read-Only):</strong>{' '}
                        {c.expiration_reason ||
                          'Draft exceeded the 24-hour window from creation. Clinical records, orders, and payments remain intact.'}
                      </div>
                    )}

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      {c.complaints && (
                        <div className="rounded-lg bg-slate-50 p-3">
                          <p className="font-semibold text-slate-700">Presenting Complaint</p>
                          <p className="mt-1 text-slate-800 whitespace-pre-wrap">{c.complaints}</p>
                        </div>
                      )}
                      {c.history_of_present_illness && (
                        <div className="rounded-lg bg-slate-50 p-3">
                          <p className="font-semibold text-slate-700">History of Present Illness</p>
                          <p className="mt-1 text-slate-800 whitespace-pre-wrap">{c.history_of_present_illness}</p>
                        </div>
                      )}
                      {c.medical_history && (
                        <div className="rounded-lg bg-slate-50 p-3">
                          <p className="font-semibold text-slate-700">Medical History</p>
                          <p className="mt-1 text-slate-800 whitespace-pre-wrap">{c.medical_history}</p>
                        </div>
                      )}
                      {c.surgical_history && (
                        <div className="rounded-lg bg-slate-50 p-3">
                          <p className="font-semibold text-slate-700">Surgical History</p>
                          <p className="mt-1 text-slate-800 whitespace-pre-wrap">{c.surgical_history}</p>
                        </div>
                      )}
                      {c.family_history && (
                        <div className="rounded-lg bg-slate-50 p-3">
                          <p className="font-semibold text-slate-700">Family History</p>
                          <p className="mt-1 text-slate-800 whitespace-pre-wrap">{c.family_history}</p>
                        </div>
                      )}
                      {c.current_medications && (
                        <div className="rounded-lg bg-slate-50 p-3">
                          <p className="font-semibold text-slate-700">Current Medications</p>
                          <p className="mt-1 text-slate-800 whitespace-pre-wrap">{c.current_medications}</p>
                        </div>
                      )}
                      {c.physical_exam && (
                        <div className="rounded-lg bg-slate-50 p-3">
                          <p className="font-semibold text-slate-700">Physical Examination</p>
                          <p className="mt-1 text-slate-800 whitespace-pre-wrap">
                            {formatPhysicalExamText(c.physical_exam)}
                          </p>
                        </div>
                      )}
                      {c.clinical_findings && (
                        <div className="rounded-lg bg-slate-50 p-3">
                          <p className="font-semibold text-slate-700">Clinical Findings</p>
                          <p className="mt-1 text-slate-800 whitespace-pre-wrap">{c.clinical_findings}</p>
                        </div>
                      )}
                      {c.assessment && (
                        <div className="rounded-lg bg-slate-50 p-3">
                          <p className="font-semibold text-slate-700">Assessment</p>
                          <p className="mt-1 text-slate-800 whitespace-pre-wrap">{c.assessment}</p>
                        </div>
                      )}
                      {c.clinical_notes && (
                        <div className="rounded-lg bg-slate-50 p-3">
                          <p className="font-semibold text-slate-700">Clinical Notes</p>
                          <p className="mt-1 text-slate-800 whitespace-pre-wrap">{c.clinical_notes}</p>
                        </div>
                      )}
                      {c.treatment_plan && (
                        <div className="rounded-lg bg-slate-50 p-3">
                          <p className="font-semibold text-slate-700">Treatment Plan</p>
                          <p className="mt-1 text-slate-800 whitespace-pre-wrap">{c.treatment_plan}</p>
                        </div>
                      )}
                      {c.followup_instructions && (
                        <div className="rounded-lg bg-slate-50 p-3">
                          <p className="font-semibold text-slate-700">Follow-Up Instructions</p>
                          <p className="mt-1 text-slate-800 whitespace-pre-wrap">{c.followup_instructions}</p>
                        </div>
                      )}
                    </div>

                    {/* Linked Diagnoses */}
                    <div className="space-y-2 border-t border-slate-100 pt-3">
                      <p className="font-semibold text-slate-800">
                        Diagnoses ({c.diagnoses?.length || 0})
                      </p>
                      {canViewClinicalAlerts && (
                        <RepeatedDiagnosisAlertBanner
                          consultationId={c.id}
                          canAcknowledge={canAckClinicalAlerts}
                          refreshTrigger={c.diagnoses?.length || 0}
                        />
                      )}
                      <div className="space-y-1.5">
                        {(c.diagnoses || []).map((d) => {
                          const dBadge = getDiagnosisTypeBadgeProps(d.diagnosis_type);
                          return (
                            <div
                              key={d.diagnosis_id}
                              className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 ${
                                d.is_primary
                                  ? 'border-blue-200 bg-blue-50/70'
                                  : 'border-slate-200 bg-slate-50'
                              }`}
                            >
                              <div className="space-y-0.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-semibold text-slate-900">{d.name}</span>
                                  <StatusBadge label={dBadge.label} tone={dBadge.tone} />
                                  {d.is_primary && <StatusBadge label="Primary" tone="blue" />}
                                  <span className="font-mono text-[10px] text-slate-500">
                                    {d.icd11_code ? `ICD-11: ${d.icd11_code}` : 'ICD-11: Unassigned (Ready)'}
                                  </span>
                                </div>
                                {d.notes && <p className="text-[11px] text-slate-600">{d.notes}</p>}
                                <p className="text-[10px] text-slate-400">
                                  {d.added_by_name ? `Added by ${d.added_by_name} · ` : ''}
                                  {d.created_at ? formatDateTime(d.created_at) : ''}
                                </p>
                              </div>

                              {canUpdateConsultation && !isClosed && isDraft && canMutateThis && (
                                <div className="flex items-center gap-1.5">
                                  {d.diagnosis_type !== 'final' && (
                                    <button
                                      type="button"
                                      onClick={() => handlePromoteDiagnosis(c.id, d, 'final')}
                                      className="rounded border border-emerald-200 bg-white px-2 py-0.5 text-[11px] font-medium text-emerald-700 hover:bg-emerald-50"
                                    >
                                      Mark Final
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveDiagnosis(c.id, d.diagnosis_id)}
                                    title="Remove diagnosis"
                                    className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                                  >
                                    <X className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      {canCreateConsultation && !isClosed && isDraft && canMutateThis && (
                        <div className="flex flex-wrap items-center gap-2 pt-2">
                          <select
                            aria-label={`Select diagnosis for consultation ${c.id}`}
                            value={diagAttach.consultationId === c.id ? diagAttach.diagnosisId : ''}
                            onChange={(e) =>
                              setDiagAttach({
                                consultationId: c.id,
                                diagnosisId: e.target.value,
                                diagnosisType: 'provisional',
                                isPrimary: false,
                                notes: '',
                              })
                            }
                            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
                          >
                            <option value="">+ Attach diagnosis to draft...</option>
                            {filteredDiagnoses.map((d) => (
                              <option key={d.id} value={d.id}>
                                {d.name} {d.icd11_code ? `[${d.icd11_code}]` : ''}
                              </option>
                            ))}
                          </select>
                          {diagAttach.consultationId === c.id && diagAttach.diagnosisId && (
                            <>
                              <select
                                aria-label="Diagnosis type"
                                value={diagAttach.diagnosisType}
                                onChange={(e) =>
                                  setDiagAttach((p) => ({ ...p, diagnosisType: e.target.value }))
                                }
                                className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs"
                              >
                                {DIAGNOSIS_TYPES.map((t) => (
                                  <option key={t} value={t}>
                                    {DIAGNOSIS_TYPE_META[t].label}
                                  </option>
                                ))}
                              </select>
                              <input
                                type="text"
                                value={diagAttach.notes}
                                onChange={(e) =>
                                  setDiagAttach((p) => ({ ...p, notes: e.target.value }))
                                }
                                placeholder="Diagnosis note..."
                                className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs"
                              />
                              <label className="flex items-center gap-1 text-xs">
                                <input
                                  type="checkbox"
                                  checked={diagAttach.isPrimary}
                                  onChange={(e) =>
                                    setDiagAttach((p) => ({ ...p, isPrimary: e.target.checked }))
                                  }
                                />
                                Primary
                              </label>
                              <button
                                type="button"
                                disabled={attachingDiag}
                                onClick={() => handleAttachDiagnosis(c.id)}
                                className="rounded-lg bg-blue-600 px-3 py-1 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                              >
                                Add Diagnosis
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Immutable Amendment History Trail */}
                    {c.amendments && c.amendments.length > 0 && (
                      <div className="space-y-2 border-t border-indigo-100 pt-3">
                        <p className="font-semibold text-indigo-900 flex items-center gap-1.5">
                          <History className="h-3.5 w-3.5 text-indigo-600" />
                          Formal Amendment History ({c.amendments.length}) — Original Content Preserved
                        </p>
                        {c.amendments.map((amd) => (
                          <div
                            key={amd.id}
                            className="rounded-lg border border-indigo-100 bg-indigo-50/40 p-3 space-y-1.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-semibold text-indigo-950">
                                Amended by {amd.amended_by_name || `User #${amd.amended_by}`}
                              </span>
                              <span className="text-[11px] text-slate-500">
                                {formatDateTime(amd.created_at)}
                              </span>
                            </div>
                            <p className="text-slate-800">
                              <strong>Reason:</strong> {amd.reason}
                            </p>
                            {amd.amended_fields && (
                              <div className="space-y-1 text-[11px] text-slate-700">
                                {Object.entries(amd.amended_fields).map(([fieldKey, diff]) => (
                                  <div key={fieldKey} className="rounded bg-white px-2 py-1 border border-indigo-100">
                                    <span className="font-mono font-semibold text-indigo-800">{fieldKey}:</span>{' '}
                                    <span className="line-through text-slate-400">
                                      {typeof diff.before === 'object'
                                        ? JSON.stringify(diff.before)
                                        : diff.before || '—'}
                                    </span>{' '}
                                    →{' '}
                                    <span className="font-medium text-slate-900">
                                      {typeof diff.after === 'object'
                                        ? JSON.stringify(diff.after)
                                        : diff.after || '—'}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* TAB 2: PRESCRIPTIONS */}
      {activeTab === 'prescriptions' && (
        <div className="space-y-5">
          {canPrescribe && !isClosed && (
            <form
              onSubmit={handleCreateRx}
              className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <Pill className="h-4 w-4 text-blue-600" />
                  Prescribe Medication (Treatment Planning)
                </h2>
                <span className="text-[11px] text-slate-500">
                  Created as <strong>Prescribed</strong>; pharmacy stock deduction happens upon dispensing.
                </span>
              </div>
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-6">
                <div className="lg:col-span-2">
                  <label htmlFor="rx-drug" className="block text-xs font-medium text-slate-700">
                    Drug / Medication <span className="text-red-500">*</span>
                  </label>
                  <select
                    id="rx-drug"
                    value={rxForm.drug_id}
                    onChange={(e) => setRxForm((p) => ({ ...p, drug_id: e.target.value }))}
                    className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800"
                  >
                    <option value="">-- Select Medication --</option>
                    {(catalogs.drugs || []).map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} ({formatRwf(d.unit_price)} / {d.unit || 'unit'})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="rx-dose" className="block text-xs font-medium text-slate-700">
                    Dose <span className="text-red-500">*</span>
                  </label>
                  <input
                    id="rx-dose"
                    type="text"
                    value={rxForm.dose}
                    onChange={(e) => setRxForm((p) => ({ ...p, dose: e.target.value }))}
                    placeholder="e.g. 500mg"
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="rx-freq" className="block text-xs font-medium text-slate-700">
                    Frequency <span className="text-red-500">*</span>
                  </label>
                  <input
                    id="rx-freq"
                    type="text"
                    value={rxForm.frequency}
                    onChange={(e) => setRxForm((p) => ({ ...p, frequency: e.target.value }))}
                    placeholder="e.g. TID (3x/day)"
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="rx-days" className="block text-xs font-medium text-slate-700">
                    Duration (Days)
                  </label>
                  <input
                    id="rx-days"
                    type="number"
                    min={1}
                    max={365}
                    value={rxForm.duration_days}
                    onChange={(e) => setRxForm((p) => ({ ...p, duration_days: e.target.value }))}
                    placeholder="5"
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="rx-qty" className="block text-xs font-medium text-slate-700">
                    Qty <span className="text-red-500">*</span>
                  </label>
                  <input
                    id="rx-qty"
                    type="number"
                    min={1}
                    value={rxForm.quantity}
                    onChange={(e) => setRxForm((p) => ({ ...p, quantity: e.target.value }))}
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-2.5 py-2 text-sm"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label htmlFor="rx-instructions" className="block text-xs font-medium text-slate-700">
                    Patient Administration Instructions (Optional)
                  </label>
                  <input
                    id="rx-instructions"
                    type="text"
                    maxLength={500}
                    value={rxForm.instructions}
                    onChange={(e) => setRxForm((p) => ({ ...p, instructions: e.target.value }))}
                    placeholder="e.g., Take after meals with plenty of water..."
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="rx-cons" className="block text-xs font-medium text-slate-700">
                    Link to Consultation (Optional)
                  </label>
                  <select
                    id="rx-cons"
                    value={rxForm.consultation_id}
                    onChange={(e) => setRxForm((p) => ({ ...p, consultation_id: e.target.value }))}
                    className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="">Visit-level prescription</option>
                    {consultations.map((c) => (
                      <option key={c.id} value={c.id}>
                        Consultation #{c.id} ({c.status})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingRx}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                >
                  <Plus className="h-4 w-4" />
                  {savingRx ? 'Prescribing...' : 'Add Prescription'}
                </button>
              </div>
            </form>
          )}

          <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
            {prescriptions.length === 0 ? (
              <p className="p-6 text-center text-xs text-slate-500">
                No prescriptions recorded for this visit yet.
              </p>
            ) : (
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 font-semibold uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Medication</th>
                    <th className="px-4 py-3">Regimen & Instructions</th>
                    <th className="px-4 py-3 text-right">Qty / Price</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {prescriptions.map((pr) => (
                    <tr key={pr.id}>
                      <td className="px-4 py-3">
                        <p className="font-semibold text-slate-900">{pr.drug_name}</p>
                        <p className="text-[11px] text-slate-500">
                          By Dr. {pr.prescribed_by_name}
                          {pr.consultation_id ? ` · Consultation #${pr.consultation_id}` : ''} ·{' '}
                          {formatDateTime(pr.created_at)}
                        </p>
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        <div>
                          {pr.dose} · {pr.frequency}
                          {pr.duration_days ? ` · ${pr.duration_days} day(s)` : ''}
                        </div>
                        {pr.instructions && (
                          <p className="text-[11px] text-slate-500 italic">{pr.instructions}</p>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div>
                          {pr.quantity} {pr.drug_unit || ''} · {formatRwf(pr.unit_price)}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Dispensed: {Number(pr.dispensed_quantity || 0)}/{pr.quantity}
                        </div>
                        <div className="mt-1 h-1.5 w-24 ml-auto rounded-full bg-slate-100 overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              pr.status === 'dispensed'
                                ? 'bg-emerald-500'
                                : pr.status === 'partially_dispensed'
                                  ? 'bg-indigo-500'
                                  : pr.status === 'cancelled'
                                    ? 'bg-red-400'
                                    : 'bg-slate-300'
                            }`}
                            style={{
                              width: `${
                                pr.quantity > 0
                                  ? Math.min(100, Math.round((Number(pr.dispensed_quantity || 0) / Number(pr.quantity)) * 100))
                                  : 0
                              }%`,
                            }}
                          />
                        </div>
                      </td>
                       <td className="px-4 py-3">
                         <div className="flex flex-wrap items-center gap-1.5">
                           <StatusBadge
                             label={
                               pr.status === 'partially_dispensed'
                                 ? 'Partially Dispensed'
                                 : pr.status === 'dispensed'
                                   ? 'Dispensed'
                                   : pr.status === 'cancelled'
                                     ? 'Cancelled'
                                     : 'Prescribed'
                             }
                             tone={
                               pr.status === 'dispensed'
                                 ? 'emerald'
                                 : pr.status === 'partially_dispensed'
                                   ? 'indigo'
                                   : pr.status === 'cancelled'
                                     ? 'red'
                                     : 'blue'
                             }
                           />
                           {pr.status !== 'cancelled' && (
                             <ClinicalClearanceBadge
                               gate={gateRxMap.get(Number(pr.id))}
                               status={pr.payment_gate_status}
                             />
                           )}
                         </div>
                        {pr.dispensed_by_name && pr.status !== 'cancelled' && (
                          <p className="mt-1 text-[11px] text-slate-500">
                            By {pr.dispensed_by_name}
                            {pr.dispensed_at ? ` · ${formatDateTime(pr.dispensed_at)}` : ''}
                          </p>
                        )}
                        {pr.status === 'cancelled' && pr.status_reason && (
                          <p className="mt-1 text-[11px] text-red-600">
                            {pr.status_reason}
                            {pr.cancelled_by_name ? ` (${pr.cancelled_by_name})` : ''}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {canPrescribe && !isClosed && pr.status === 'prescribed' && Number(pr.dispensed_quantity || 0) === 0 && (
                          <button
                            type="button"
                            onClick={() => handleCancelRx(pr.id)}
                            className="inline-flex items-center gap-1 rounded border border-red-200 bg-white px-2.5 py-1 text-red-600 hover:bg-red-50"
                          >
                            <Trash2 className="h-3 w-3" />
                            Cancel
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: SERVICE ORDERS (LAB / IMAGING / PROCEDURE) */}
      {activeTab === 'orders' && (
        <div className="space-y-5">
          {canOrderServices && !isClosed && (
            <form
              onSubmit={handleCreateOrder}
              className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
            >
              <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                <FlaskConical className="h-4 w-4 text-indigo-600" />
                Request Laboratory, Imaging, or Clinical Procedure
              </h2>
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-5 items-end">
                <div>
                  <label htmlFor="ord-type" className="block text-xs font-medium text-slate-700">
                    Category
                  </label>
                  <select
                    id="ord-type"
                    value={serviceTypeFilter}
                    onChange={(e) => {
                      setServiceTypeFilter(e.target.value);
                      setOrderForm((p) => ({ ...p, service_id: '' }));
                    }}
                    className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700"
                  >
                    <option value="all">All Clinical Services</option>
                    <option value="lab">Laboratory Tests</option>
                    <option value="imaging">Imaging / Radiology</option>
                    <option value="procedure">Medical Procedures</option>
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="ord-srv" className="block text-xs font-medium text-slate-700">
                    Service <span className="text-red-500">*</span>
                  </label>
                  <select
                    id="ord-srv"
                    value={orderForm.service_id}
                    onChange={(e) => setOrderForm((p) => ({ ...p, service_id: e.target.value }))}
                    className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800"
                  >
                    <option value="">-- Select Service --</option>
                    {filteredServices.map((s) => (
                      <option key={s.id} value={s.id}>
                        [{String(s.service_type).toUpperCase()}] {s.name} ({s.rhic_code})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="ord-prio" className="block text-xs font-medium text-slate-700">
                    Priority
                  </label>
                  <select
                    id="ord-prio"
                    value={orderForm.priority || 'routine'}
                    onChange={(e) => setOrderForm((p) => ({ ...p, priority: e.target.value }))}
                    className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800"
                  >
                    <option value="routine">Routine</option>
                    <option value="urgent">Urgent</option>
                    <option value="stat">STAT</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="ord-qty" className="block text-xs font-medium text-slate-700">
                    Quantity
                  </label>
                  <input
                    id="ord-qty"
                    type="number"
                    min={1}
                    max={100}
                    value={orderForm.quantity}
                    onChange={(e) => setOrderForm((p) => ({ ...p, quantity: e.target.value }))}
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label htmlFor="ord-notes" className="block text-xs font-medium text-slate-700">
                    Clinical Indication / Request Notes (Optional)
                  </label>
                  <input
                    id="ord-notes"
                    type="text"
                    maxLength={500}
                    value={orderForm.clinical_notes}
                    onChange={(e) => setOrderForm((p) => ({ ...p, clinical_notes: e.target.value }))}
                    placeholder="e.g., Rule out pneumonia / fever workup..."
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label htmlFor="ord-cons" className="block text-xs font-medium text-slate-700">
                    Link to Consultation (Optional)
                  </label>
                  <select
                    id="ord-cons"
                    value={orderForm.consultation_id}
                    onChange={(e) => setOrderForm((p) => ({ ...p, consultation_id: e.target.value }))}
                    className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="">Visit-level order</option>
                    {consultations.map((c) => (
                      <option key={c.id} value={c.id}>
                        Consultation #{c.id} ({c.status})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingOrder}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                >
                  <Plus className="h-4 w-4" />
                  {savingOrder ? 'Ordering...' : 'Place Investigation / Service Order'}
                </button>
              </div>
            </form>
          )}

          <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
            {service_orders.length === 0 ? (
              <p className="p-6 text-center text-xs text-slate-500">
                No laboratory or imaging orders placed for this visit yet.
              </p>
            ) : (
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 font-semibold uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Service</th>
                    <th className="px-4 py-3">Type / Priority</th>
                    <th className="px-4 py-3 text-right">Qty</th>
                    <th className="px-4 py-3">Status & Released Result</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {service_orders.map((o) => (
                    <tr key={o.id}>
                      <td className="px-4 py-3">
                        <p className="font-semibold text-slate-900">{o.service_name}</p>
                        <p className="text-[11px] text-slate-500">
                          Ordered by {o.ordered_by_name}
                          {o.consultation_id ? ` · Consultation #${o.consultation_id}` : ''} ·{' '}
                          {formatDateTime(o.created_at)}
                        </p>
                        {o.clinical_notes && (
                          <p className="text-[11px] text-slate-600 italic">{o.clinical_notes}</p>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-600">
                        <div>{String(o.service_type).toUpperCase()} · {o.rhic_code}</div>
                        <div className="mt-0.5 font-sans">
                          <StatusBadge
                            label={String(o.priority || 'routine').toUpperCase()}
                            tone={o.priority === 'stat' ? 'red' : o.priority === 'urgent' ? 'amber' : 'slate'}
                          />
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right font-medium">{o.quantity}</td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StatusBadge
                            label={o.workflow_stage ? o.workflow_stage.replace(/_/g, ' ') : o.status}
                            tone={
                              o.status === 'done' || o.workflow_stage === 'released'
                                ? 'emerald'
                                : o.status === 'cancelled' || o.status === 'not_performed' || o.workflow_stage === 'specimen_rejected'
                                  ? 'red'
                                  : 'amber'
                            }
                          />
                          {o.status !== 'cancelled' && (
                            <ClinicalClearanceBadge
                              gate={gateOrderMap.get(Number(o.id))}
                              status={o.payment_gate_status}
                            />
                          )}
                          {o.abnormal_flag && o.abnormal_flag !== 'normal' && (
                            <StatusBadge label={String(o.abnormal_flag).toUpperCase()} tone="red" />
                          )}
                        </div>
                        {o.specimen_collection_status === 'rejected' && o.specimen_rejection_reason && (
                          <p className="mt-1 text-[11px] text-red-600">
                            Specimen rejected: {o.specimen_rejection_reason}
                          </p>
                        )}
                        {o.scheduled_for && o.workflow_stage !== 'released' && (
                          <p className="mt-1 text-[11px] text-indigo-700">
                            Scheduled: {formatDateTime(o.scheduled_for)}
                          </p>
                        )}
                        {['draft', 'verified'].includes(o.result_status) && (
                          <p className="mt-1 text-[11px] text-slate-500 italic">
                            Findings in progress ({o.result_status}) — hidden until officially released.
                          </p>
                        )}
                        {o.not_performed_reason && (
                          <p className="mt-1 text-[11px] text-red-600">
                            Reason: {o.not_performed_reason}
                            {o.cancelled_by_name ? ` (${o.cancelled_by_name})` : ''}
                          </p>
                        )}
                        {o.result_text && <p className="mt-1 text-slate-700">{o.result_text}</p>}
                      </td>
                      <td className="px-4 py-3 text-right space-x-1.5 whitespace-nowrap">
                        {o.result_status === 'released' && (
                          <button
                            type="button"
                            onClick={() => handleOpenReleasedReport(o.id, visit.patient_id)}
                            className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-emerald-700 font-medium hover:bg-emerald-100"
                          >
                            <FileCheck2 className="h-3 w-3" />
                            View Released Report
                          </button>
                        )}
                        {o.result_status === 'released' && o.abnormal_flag === 'critical' && !o.critical_acknowledged_at && o.report_id && (
                          <button
                            type="button"
                            disabled={ackingReportId === o.report_id}
                            onClick={async () => {
                              setAckingReportId(o.report_id);
                              try {
                                await acknowledgeCriticalResult(o.report_id, {
                                  escalation_notes: 'Critical result reviewed in doctor consultation workspace',
                                });
                                setFeedback('Critical diagnostic finding acknowledged and logged.');
                                await loadWorkspace();
                              } catch (err) {
                                setError(getApiErrorMessage(err, 'Failed to acknowledge critical result.'));
                              } finally {
                                setAckingReportId(null);
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded bg-red-600 px-2.5 py-1 text-white font-semibold hover:bg-red-700"
                          >
                            <AlertTriangle className="h-3 w-3" />
                            {ackingReportId === o.report_id ? 'Acknowledging...' : 'Acknowledge Critical'}
                          </button>
                        )}
                        {o.result_status === 'released' && o.critical_acknowledged_at && (
                          <span className="inline-flex items-center rounded bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 border border-emerald-200">
                            Critical Ack ✓
                          </span>
                        )}
                        {!['lab', 'imaging'].includes(String(o.service_type || '').toLowerCase()) &&
                          o.status === 'ordered' &&
                          !isClosed && (
                            <button
                              type="button"
                              disabled={
                                completingOrderId === o.id ||
                                gateOrderMap.get(Number(o.id))?.cleared === false
                              }
                              title={
                                gateOrderMap.get(Number(o.id))?.cleared === false
                                  ? 'Service requires clearance before completion'
                                  : 'Deliver and complete procedure'
                              }
                              onClick={() => handleCompleteProcedureOrder(o.id)}
                              className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-emerald-700 font-medium hover:bg-emerald-100 disabled:opacity-50"
                            >
                              <CheckCircle2 className="h-3 w-3" />
                              {completingOrderId === o.id ? 'Completing...' : 'Complete Procedure'}
                            </button>
                          )}
                        {canOrderServices && !isClosed && o.status === 'ordered' && (!o.workflow_stage || o.workflow_stage === 'pending') && (
                          <button
                            type="button"
                            onClick={() => handleCancelOrder(o.id)}
                            className="inline-flex items-center gap-1 rounded border border-red-200 bg-white px-2.5 py-1 text-red-600 hover:bg-red-50"
                          >
                            <Trash2 className="h-3 w-3" />
                            Cancel
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: PREVIOUS VISITS & PRIOR CONSULTATIONS */}
      {activeTab === 'history' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
            <h2 className="text-sm font-semibold text-slate-900">
              Previous Visits for {visit.patient_name}
            </h2>
            {previous_visits.length === 0 ? (
              <p className="text-xs text-slate-500">No earlier visits recorded for this patient.</p>
            ) : (
              <div className="space-y-2.5 text-xs">
                {previous_visits.map((pv) => (
                  <div key={pv.id} className="flex items-center justify-between rounded-lg border border-slate-200 p-3">
                    <div>
                      <Link
                        to={`/doctor/visits/${pv.id}`}
                        className="font-mono font-semibold text-blue-700 hover:underline"
                      >
                        {pv.visit_no} · {pv.visit_type}
                      </Link>
                      <p className="text-slate-500">
                        {pv.department_name || 'Department'} · {formatDateTime(pv.created_at)}
                      </p>
                    </div>
                    <StatusBadge label={pv.status} tone={pv.status === 'completed' ? 'active' : 'blue'} />
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
            <h2 className="text-sm font-semibold text-slate-900">
              Prior Consultations & Diagnoses ({previous_consultations.length})
            </h2>
            {previous_consultations.length === 0 ? (
              <p className="text-xs text-slate-500">No prior consultations recorded for this patient.</p>
            ) : (
              <div className="space-y-2.5 text-xs">
                {previous_consultations.map((pc) => {
                  const sBadge = getConsultationBadgeProps(pc.status);
                  return (
                    <div key={pc.id} className="rounded-lg border border-slate-200 p-3 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <Link
                          to={`/doctor/visits/${pc.visit_id}`}
                          className="font-mono font-semibold text-blue-700 hover:underline"
                        >
                          {pc.visit_no} · Consultation #{pc.id}
                        </Link>
                        <StatusBadge label={sBadge.label} tone={sBadge.tone} />
                      </div>
                      <p className="text-slate-500">
                        Dr. {pc.doctor_name || pc.doctor_id} · {formatDateTime(pc.created_at)}
                      </p>
                      {pc.assessment && <p className="text-slate-700">{pc.assessment}</p>}
                      {pc.diagnoses?.length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-1">
                          {pc.diagnoses.map((d) => (
                            <StatusBadge
                              key={d.diagnosis_id}
                              label={`${d.name} (${d.diagnosis_type})`}
                              tone={d.is_primary ? 'blue' : 'slate'}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Stage 9: Doctor Inpatient Admission Request Panel */}
      {(canCreateConsultation || canUpdateConsultation) && !isClosed && (
        <div className="rounded-xl border border-indigo-200 bg-white p-5 shadow-xs space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Inpatient Admission Request (Ward &amp; Bed Assignment)</h2>
              <p className="text-slate-500">Request inpatient admission for ward review and concurrency-safe bed assignment.</p>
            </div>
            {visitAdmissionRequests.length > 0 && (
              <StatusBadge
                label={`Latest Request: ${visitAdmissionRequests[0].status.toUpperCase()}`}
                tone={visitAdmissionRequests[0].status === 'admitted' ? 'emerald' : visitAdmissionRequests[0].status === 'rejected' ? 'red' : 'amber'}
              />
            )}
          </div>
          {!visitAdmissionRequests.some((r) => r.status === 'requested' || r.status === 'admitted') ? (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!admReqForm.admission_reason.trim()) return;
                setRequestingAdmission(true);
                setError(null);
                try {
                  await createAdmissionRequest({
                    visit_id: Number(visitId),
                    consultation_id: consultations[0]?.id || undefined,
                    preferred_ward_id: admReqForm.requested_ward_id ? Number(admReqForm.requested_ward_id) : undefined,
                    urgency: admReqForm.priority,
                    admission_reason: admReqForm.admission_reason.trim(),
                    provisional_diagnosis: admReqForm.provisional_diagnosis.trim() || undefined,
                    clinical_notes: admReqForm.clinical_notes.trim() || undefined,
                  });
                  setAdmReqForm({
                    requested_ward_id: '',
                    priority: 'routine',
                    admission_reason: '',
                    provisional_diagnosis: '',
                    clinical_notes: '',
                  });
                  setFeedback('Inpatient admission request sent to Inpatient Admissions & Ward Management.');
                  await loadWorkspace();
                } catch (err) {
                  setError(getApiErrorMessage(err, 'Failed to request inpatient admission.'));
                } finally {
                  setRequestingAdmission(false);
                }
              }}
              className="grid grid-cols-1 gap-3 sm:grid-cols-4"
            >
              <select
                aria-label="Preferred ward"
                value={admReqForm.requested_ward_id}
                onChange={(e) => setAdmReqForm((p) => ({ ...p, requested_ward_id: e.target.value }))}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2"
              >
                <option value="">Any Active Ward</option>
                {wardsList.map((w) => (
                  <option key={w.id} value={w.id}>{w.ward_name} ({w.ward_type})</option>
                ))}
              </select>
              <select
                aria-label="Admission priority"
                value={admReqForm.priority}
                onChange={(e) => setAdmReqForm((p) => ({ ...p, priority: e.target.value }))}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2"
              >
                <option value="routine">Routine Admission</option>
                <option value="urgent">Urgent Admission</option>
                <option value="emergency">Emergency Admission</option>
              </select>
              <input
                type="text"
                required
                minLength={3}
                placeholder="Admission Reason (required) *"
                value={admReqForm.admission_reason}
                onChange={(e) => setAdmReqForm((p) => ({ ...p, admission_reason: e.target.value }))}
                className="rounded-lg border border-slate-300 px-3 py-2"
              />
              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder="Provisional Dx"
                  value={admReqForm.provisional_diagnosis}
                  onChange={(e) => setAdmReqForm((p) => ({ ...p, provisional_diagnosis: e.target.value }))}
                  className="flex-1 rounded-lg border border-slate-300 px-3 py-2"
                />
                <button
                  type="submit"
                  disabled={requestingAdmission}
                  className="rounded-lg bg-indigo-600 px-3.5 py-2 font-semibold text-white hover:bg-indigo-700 disabled:opacity-60 whitespace-nowrap"
                >
                  {requestingAdmission ? 'Sending...' : 'Request Admission'}
                </button>
              </div>
            </form>
          ) : (
            <div className="rounded-lg bg-indigo-50/70 border border-indigo-100 px-3 py-2 text-slate-700">
              Active inpatient admission request recorded ({visitAdmissionRequests[0].admission_reason}) — Status: <strong>{visitAdmissionRequests[0].status}</strong>.
            </div>
          )}
        </div>
      )}

      {/* Finalize Confirmation Modal */}
      <ConfirmationModal
        open={Boolean(finalizeTargetId)}
        title="Finalize Clinical Consultation"
        message={`Finalizing Consultation #${finalizeTargetId} will lock the clinical note and its diagnoses against silent editing. Any future changes must be logged as an audited Formal Amendment preserving the original note. Proceed?`}
        confirmLabel={finalizing ? 'Finalizing...' : 'Finalize & Lock Note'}
        cancelLabel="Cancel"
        loading={finalizing}
        onCancel={() => setFinalizeTargetId(null)}
        onConfirm={handleFinalizeConfirmed}
      />

      {/* Formal Amendment Modal */}
      {amendModal.open && amendModal.consultation && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="amend-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px]" onClick={() => !amending && setAmendModal({ open: false, consultation: null })} />
          <div className="relative z-10 w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4 sticky top-0 bg-white">
              <div>
                <h3 id="amend-modal-title" className="text-base font-semibold text-slate-900">
                  Formal Clinical Amendment — Consultation #{amendModal.consultation.id}
                </h3>
                <p className="text-xs text-slate-500">
                  Original finalized note is preserved immutably inside consultation amendment history.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAmendModal({ open: false, consultation: null })}
                disabled={amending}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleSubmitAmendment} className="p-6 space-y-4">
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 flex items-start gap-2">
                <ShieldAlert className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
                <span>
                  A mandatory amendment justification (at least 5 characters) and field-by-field diff are permanently written to the clinical audit trail.
                </span>
              </div>
              <div>
                <label htmlFor="amd-reason" className="block text-xs font-semibold text-slate-800">
                  Amendment Reason <span className="text-red-500">*</span>
                </label>
                <input
                  id="amd-reason"
                  type="text"
                  maxLength={500}
                  value={amendForm.reason}
                  onChange={(e) => setAmendForm((p) => ({ ...p, reason: e.target.value }))}
                  placeholder="e.g., Added clarification from updated physical examination and lab follow-up..."
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="amd-assessment" className="block text-xs font-medium text-slate-700">
                    Assessment
                  </label>
                  <textarea
                    id="amd-assessment"
                    rows={2}
                    value={amendForm.assessment}
                    onChange={(e) => setAmendForm((p) => ({ ...p, assessment: e.target.value }))}
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="amd-plan" className="block text-xs font-medium text-slate-700">
                    Treatment Plan
                  </label>
                  <textarea
                    id="amd-plan"
                    rows={2}
                    value={amendForm.treatment_plan}
                    onChange={(e) => setAmendForm((p) => ({ ...p, treatment_plan: e.target.value }))}
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="amd-notes" className="block text-xs font-medium text-slate-700">
                    Clinical Notes
                  </label>
                  <textarea
                    id="amd-notes"
                    rows={2}
                    value={amendForm.clinical_notes}
                    onChange={(e) => setAmendForm((p) => ({ ...p, clinical_notes: e.target.value }))}
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="amd-followup" className="block text-xs font-medium text-slate-700">
                    Follow-Up Instructions
                  </label>
                  <textarea
                    id="amd-followup"
                    rows={2}
                    value={amendForm.followup_instructions}
                    onChange={(e) => setAmendForm((p) => ({ ...p, followup_instructions: e.target.value }))}
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>
              </div>
              {amendError && (
                <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
                  {amendError}
                </p>
              )}
              <div className="flex justify-end gap-2 border-t border-slate-200 pt-4">
                <button
                  type="button"
                  disabled={amending}
                  onClick={() => setAmendModal({ open: false, consultation: null })}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={amending}
                  className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
                >
                  {amending ? 'Recording Amendment...' : 'Submit Formal Amendment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Released Diagnostic Report Modal */}
      {reportModal.open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-2xl rounded-xl bg-white p-6 shadow-xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  {reportModal.data?.order?.service_name || 'Released Diagnostic Report'}
                </h3>
                {reportModal.data?.order && (
                  <p className="text-xs text-slate-500 mt-0.5">
                    {reportModal.data.order.service_type?.toUpperCase()} · {reportModal.data.order.rhic_code} ·
                    Visit {reportModal.data.order.visit_no}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setReportModal({ open: false, loading: false, error: null, data: null })}
                className="rounded p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {reportModal.loading && <LoadingSpinner label="Loading verified diagnostic report..." />}

            {reportModal.error && (
              <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
                {reportModal.error}
              </div>
            )}

            {reportModal.data?.report && (
              <div className="space-y-4 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge label="Released" tone="emerald" />
                  {reportModal.data.report.abnormal_flag && (
                    <StatusBadge
                      label={String(reportModal.data.report.abnormal_flag).toUpperCase()}
                      tone={reportModal.data.report.abnormal_flag === 'normal' ? 'emerald' : 'red'}
                    />
                  )}
                </div>

                {reportModal.data.report.numeric_value !== null && (
                  <div className="grid grid-cols-3 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <div>
                      <p className="text-slate-500">Measured Value</p>
                      <p className="text-sm font-bold text-slate-900">
                        {reportModal.data.report.numeric_value} {reportModal.data.report.unit || ''}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Reference Range</p>
                      <p className="font-semibold text-slate-800">
                        {reportModal.data.report.reference_range || '—'}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Priority</p>
                      <p className="font-semibold uppercase text-slate-800">
                        {reportModal.data.order.priority}
                      </p>
                    </div>
                  </div>
                )}

                <div className="rounded-lg border border-slate-200 p-3.5 space-y-2">
                  <p>
                    <strong className="text-slate-800">Findings / Interpretation:</strong>{' '}
                    <span className="text-slate-700">{reportModal.data.report.result_text || '—'}</span>
                  </p>
                  {reportModal.data.report.impression && (
                    <p>
                      <strong className="text-slate-800">Impression:</strong>{' '}
                      <span className="text-slate-700">{reportModal.data.report.impression}</span>
                    </p>
                  )}
                  {reportModal.data.report.result_notes && (
                    <p>
                      <strong className="text-slate-800">Technical Notes:</strong>{' '}
                      <span className="text-slate-600">{reportModal.data.report.result_notes}</span>
                    </p>
                  )}
                </div>

                {reportModal.data.specimens?.length > 0 && (
                  <div className="rounded-lg border border-slate-200 p-3 space-y-1.5">
                    <p className="font-semibold text-slate-800">Specimen History</p>
                    {reportModal.data.specimens.map((sp) => (
                      <p key={sp.id} className="text-slate-600">
                        <span className="font-mono font-semibold text-slate-800">{sp.accession_no}</span> ·{' '}
                        {sp.specimen_type} · <span className="uppercase">{sp.collection_status}</span>
                        {sp.rejection_reason ? ` (${sp.rejection_reason})` : ''}
                      </p>
                    ))}
                  </div>
                )}

                <div className="rounded-lg bg-slate-50 border border-slate-200 p-3 space-y-1 text-[11px] text-slate-600">
                  <p>Entered by: {reportModal.data.report.entered_by_name || 'Specialist'} ({formatDateTime(reportModal.data.report.entered_at)})</p>
                  <p>Verified by: {reportModal.data.report.verified_by_name || 'Reviewer'} ({formatDateTime(reportModal.data.report.verified_at)})</p>
                  <p>Released by: {reportModal.data.report.released_by_name || 'Authorizer'} ({formatDateTime(reportModal.data.report.released_at)})</p>
                  {reportModal.data.report.critical_acknowledged_at && (
                    <p className="text-emerald-700 font-semibold">
                      Critical Result Acknowledged by {reportModal.data.report.critical_acknowledged_by_name || 'Clinician'} ({formatDateTime(reportModal.data.report.critical_acknowledged_at)})
                    </p>
                  )}
                </div>

                {reportModal.data.amendments?.length > 0 && (
                  <div className="rounded-lg border border-indigo-200 bg-indigo-50/40 p-3 space-y-1.5">
                    <p className="font-semibold text-indigo-950">Formal Post-Release Amendments ({reportModal.data.amendments.length})</p>
                    {reportModal.data.amendments.map((amd) => (
                      <div key={amd.id} className="rounded bg-white p-2 border border-indigo-100 text-[11px]">
                        <p className="font-semibold text-slate-800">Reason: {amd.amendment_reason} — by {amd.amended_by_name}</p>
                        <p className="text-slate-500">Original: {amd.previous_result_text || '—'}</p>
                        <p className="text-slate-900">Amended: {amd.amended_result_text || '—'}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {reopenModal.open && reopenModal.consultation && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-xl">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Reopen Expired Consultation #{reopenModal.consultation.id}
                </h3>
                <p className="text-xs text-slate-500">
                  Grants a fresh 24-hour draft window while preserving full lifecycle history.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReopenModal({ open: false, consultation: null })}
                className="rounded p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {reopenError && (
              <div role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {reopenError}
              </div>
            )}

            <form onSubmit={handleSubmitReopen} className="space-y-4">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Mandatory Reopening Reason (5–500 characters)
                </label>
                <textarea
                  rows={3}
                  value={reopenReason}
                  onChange={(e) => setReopenReason(e.target.value)}
                  placeholder="Explain why this expired consultation must be reopened..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none"
                  required
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setReopenModal({ open: false, consultation: null })}
                  className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={reopening}
                  className="rounded-lg bg-amber-600 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                >
                  {reopening ? 'Reopening...' : 'Confirm Reopen'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
