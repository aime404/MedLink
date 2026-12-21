import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Building2, CheckCircle2, FileCheck2, Plus, RefreshCw, ShieldCheck, Users, X } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasAnyPermission, hasPermission } from '../utils/permissions';
import {
  adjudicateClaim,
  createCoverageRule,
  updateInsurancePlan,
  updateCoverageRule,
  createInsurancePlan,
  createInsurer,
  createPatientInsurance,
  listClaims,
  listInsuranceCatalog,
  listInsurers,
  listPatientInsurances,
  listTariffs,
  resubmitClaim,
  updatePatientInsurance,
} from '../services/billingService';
import { listPatients } from '../services/patientsService';
import StatusBadge from '../components/common/StatusBadge';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import { formatDateTime, formatRwf } from '../utils/formatters';
import { getClaimStatusBadgeProps } from '../utils/billingHelpers';

function getApiErrorMessage(err, fallback) {
  return err?.response?.data?.error?.message || err?.message || fallback;
}

export default function InsurancePage() {
  const { user } = useAuth();
  const canManageInsurance = hasAnyPermission(user, ['insurance.claims.manage', 'billing.manage']);
  const canAdjudicateClaims = hasPermission(user, 'insurance.claims.approve');

  const [tab, setTab] = useState('claims');
  const [claims, setClaims] = useState([]);
  const [policies, setPolicies] = useState([]);
  const [insurers, setInsurers] = useState([]);
  const [catalogInsurers, setCatalogInsurers] = useState([]);
  const [regulatoryRef, setRegulatoryRef] = useState([]);
  const [tariffGroups, setTariffGroups] = useState([]);
  const [servicesList, setServicesList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [statusFilter, setStatusFilter] = useState('');

  // Adjudication + Resubmit state
  const [adjTarget, setAdjTarget] = useState(null);
  const [adjDecision, setAdjDecision] = useState('approved');
  const [adjAmount, setAdjAmount] = useState('');
  const [adjReason, setAdjReason] = useState('');
  const [adjError, setAdjError] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  // Add Insurer / Plan / Rule forms
  const [insModalOpen, setInsModalOpen] = useState(false);
  const [insForm, setInsForm] = useState({ code: '', name: '', scheme_type: 'public', tariff_group_id: '1', copay_percent: '15', contact_phone: '' });
  const [insError, setInsError] = useState(null);
  const [planFormOpenFor, setPlanFormOpenFor] = useState(null);
  const [planForm, setPlanForm] = useState({ plan_code: '', plan_name: '', default_copay_percent: '15', per_visit_limit: '', deductible_amount: '0' });
  const [ruleFormOpenFor, setRuleFormOpenFor] = useState(null);
  const [ruleForm, setRuleForm] = useState({ rule_code: '', item_category: 'lab', is_excluded: false, coverage_type: 'percentage', coverage_percent: '85', fixed_benefit_amount: '', priority: '50' });

  // Add Patient Policy modal (including Child/Dependant linking)
  const [polModalOpen, setPolModalOpen] = useState(false);
  const [patientsList, setPatientsList] = useState([]);
  const [polForm, setPolForm] = useState({
    patient_id: '',
    insurer_id: '',
    plan_id: '',
    card_number: '',
    principal_name: '',
    relationship_to_principal: 'self',
    dependant_number: '',
    guardian_patient_id: '',
    amount_limit: '',
    valid_from: '',
    valid_to: '',
    eligibility_status: 'verified',
  });
  const [polError, setPolError] = useState(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [clRes, polRes, insRes, catRes, tarRes] = await Promise.all([
        listClaims({ status: statusFilter, limit: 50 }),
        listPatientInsurances(),
        listInsurers(),
        listInsuranceCatalog().catch(() => ({ insurers: [], regulatory_reference: [] })),
        listTariffs().catch(() => ({ tariff_groups: [], services: [] })),
      ]);
      setClaims(clRes?.claims || []);
      setPolicies(polRes?.policies || []);
      setInsurers(insRes?.insurers || []);
      setCatalogInsurers(catRes?.insurers || []);
      setRegulatoryRef(catRes?.regulatory_reference || []);
      setTariffGroups(tarRes?.tariff_groups || []);
      setServicesList(tarRes?.services || []);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load insurance and claims records.'));
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleConfirmAdjudication = async (e) => {
    e.preventDefault();
    if (!adjTarget) return;
    setSubmitting(true);
    setAdjError(null);
    try {
      await adjudicateClaim(adjTarget.id, {
        decision: adjDecision,
        approved_amount: adjDecision === 'partially_approved' ? Number(adjAmount) : undefined,
        decision_reason: adjReason.trim() || undefined,
      });
      setAdjTarget(null);
      setFeedback(`Claim ${adjTarget.claim_no} updated to ${adjDecision.replace('_', ' ')}.`);
      await loadAll();
    } catch (err) {
      setAdjError(getApiErrorMessage(err, 'Failed to adjudicate claim.'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateInsurer = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setInsError(null);
    try {
      await createInsurer({
        code: insForm.code.trim() || undefined,
        name: insForm.name.trim(),
        scheme_type: insForm.scheme_type || 'other',
        tariff_group_id: Number(insForm.tariff_group_id),
        copay_percent: Number(insForm.copay_percent || 0),
        contact_phone: insForm.contact_phone.trim() || undefined,
      });
      setInsModalOpen(false);
      setInsForm({ code: '', name: '', scheme_type: 'public', tariff_group_id: '1', copay_percent: '15', contact_phone: '' });
      setFeedback('Insurance provider registered cleanly.');
      await loadAll();
    } catch (err) {
      setInsError(getApiErrorMessage(err, 'Failed to register insurer.'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreatePlan = async (e) => {
    e.preventDefault();
    if (!planFormOpenFor) return;
    setSubmitting(true);
    try {
      await createInsurancePlan({
        insurer_id: planFormOpenFor.id,
        plan_code: planForm.plan_code.trim(),
        plan_name: planForm.plan_name.trim(),
        default_copay_percent: Number(planForm.default_copay_percent || 0),
        per_visit_limit: planForm.per_visit_limit ? Number(planForm.per_visit_limit) : undefined,
        deductible_amount: Number(planForm.deductible_amount || 0),
      });
      setPlanFormOpenFor(null);
      setPlanForm({ plan_code: '', plan_name: '', default_copay_percent: '15', per_visit_limit: '', deductible_amount: '0' });
      setFeedback('Insurance plan configured.');
      await loadAll();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to create insurance plan.'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateRule = async (e) => {
    e.preventDefault();
    if (!ruleFormOpenFor) return;
    setSubmitting(true);
    try {
      await createCoverageRule(ruleFormOpenFor.id, {
        rule_code: ruleForm.rule_code.trim() || undefined,
        item_category: ruleForm.item_category,
        is_excluded: Boolean(ruleForm.is_excluded),
        coverage_type: ruleForm.coverage_type,
        coverage_percent: !ruleForm.is_excluded && ruleForm.coverage_type === 'percentage' ? Number(ruleForm.coverage_percent || 0) : undefined,
        fixed_benefit_amount: !ruleForm.is_excluded && ruleForm.coverage_type === 'fixed_benefit' ? Number(ruleForm.fixed_benefit_amount || 0) : undefined,
        priority: Number(ruleForm.priority || 50),
      });
      setRuleFormOpenFor(null);
      setFeedback('Coverage rule added to plan.');
      await loadAll();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to create coverage rule.'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleTogglePlanActive = async (pl) => {
    setSubmitting(true);
    try {
      await updateInsurancePlan(pl.id, { is_active: !pl.is_active });
      setFeedback(`Plan ${pl.plan_code} ${pl.is_active ? 'deactivated' : 'activated'}.`);
      await loadAll();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to update insurance plan.'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleRuleActive = async (r) => {
    setSubmitting(true);
    try {
      await updateCoverageRule(r.id, { is_active: !r.is_active });
      setFeedback(`Coverage rule ${r.is_active ? 'deactivated' : 'activated'}.`);
      await loadAll();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to update coverage rule.'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleResubmitClaim = async (c) => {
    setSubmitting(true);
    try {
      await resubmitClaim(c.id, { submission_notes: `Resubmission/Appeal for ${c.claim_no}` });
      setFeedback(`Submitted follow-up claim for ${c.claim_no}.`);
      await loadAll();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to resubmit claim.'));
    } finally {
      setSubmitting(false);
    }
  };

  const openPolModal = async () => {
    setPolModalOpen(true);
    setPolError(null);
    if (insurers.length > 0 && !polForm.insurer_id) {
      setPolForm((p) => ({ ...p, insurer_id: String(insurers[0].id) }));
    }
    try {
      const pRes = await listPatients({ limit: 50 }).catch(() => ({ patients: [] }));
      setPatientsList(pRes?.patients || []);
    } catch {
      setPatientsList([]);
    }
  };

  const handleCreatePolicy = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setPolError(null);
    try {
      await createPatientInsurance({
        patient_id: Number(polForm.patient_id),
        insurer_id: Number(polForm.insurer_id),
        plan_id: polForm.plan_id ? Number(polForm.plan_id) : undefined,
        card_number: polForm.card_number.trim(),
        principal_name: polForm.principal_name.trim() || undefined,
        relationship_to_principal: polForm.relationship_to_principal || 'self',
        dependant_number: polForm.dependant_number.trim() || undefined,
        guardian_patient_id: polForm.guardian_patient_id ? Number(polForm.guardian_patient_id) : undefined,
        amount_limit: polForm.amount_limit ? Number(polForm.amount_limit) : undefined,
        valid_from: polForm.valid_from || undefined,
        valid_to: polForm.valid_to || undefined,
        eligibility_status: polForm.eligibility_status,
      });
      setPolModalOpen(false);
      setPolForm({
        patient_id: '', insurer_id: insurers[0]?.id ? String(insurers[0].id) : '', plan_id: '',
        card_number: '', principal_name: '', relationship_to_principal: 'self', dependant_number: '',
        guardian_patient_id: '', amount_limit: '', valid_from: '', valid_to: '', eligibility_status: 'verified',
      });
      setFeedback('Patient insurance membership saved.');
      await loadAll();
    } catch (err) {
      setPolError(getApiErrorMessage(err, 'Failed to create patient insurance policy.'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleEligibility = async (policy, nextStatus) => {
    try {
      await updatePatientInsurance(policy.id, { eligibility_status: nextStatus });
      setFeedback(`Policy ${policy.card_number} marked ${nextStatus}.`);
      await loadAll();
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to update policy eligibility.'));
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Insurance, Memberships & Claims</h1>
          <p className="mt-1 text-xs text-slate-600">
            Staff-managed insurance directory, membership eligibility verification, claim submissions, adjudication decisions, and settlement tracking.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {canManageInsurance && (
            <>
              <button
                type="button"
                onClick={() => { setInsError(null); setInsModalOpen(true); }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <Plus className="h-4 w-4" /> Add Insurer
              </button>
              <button
                type="button"
                onClick={openPolModal}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <Plus className="h-4 w-4" /> Register Member Policy
              </button>
            </>
          )}
          <button
            type="button"
            onClick={loadAll}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
      </div>

      {feedback && (
        <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-800">
          <span className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4 text-emerald-600" /> {feedback}</span>
          <button type="button" onClick={() => setFeedback(null)}><X className="h-4 w-4" /></button>
        </div>
      )}

      {error && <ErrorState title="Could not load insurance data" message={error} onRetry={loadAll} />}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => setTab('claims')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold ${tab === 'claims' ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700'}`}
          >
            <FileCheck2 className="h-3.5 w-3.5" /> Claims ({claims.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('policies')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold ${tab === 'policies' ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700'}`}
          >
            <Users className="h-3.5 w-3.5" /> Patient Policies ({policies.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('insurers')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold ${tab === 'insurers' ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-700'}`}
          >
            <Building2 className="h-3.5 w-3.5" /> Insurers ({insurers.length})
          </button>
        </div>

        {tab === 'claims' && (
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
          >
            <option value="">All Claim Statuses</option>
            <option value="submitted">Submitted</option>
            <option value="under_review">Under Review</option>
            <option value="approved">Approved (Unpaid)</option>
            <option value="partially_approved">Partially Approved</option>
            <option value="partially_settled">Partially Settled</option>
            <option value="settled">Settled</option>
            <option value="rejected">Rejected</option>
          </select>
        )}
      </div>

      {loading ? (
        <LoadingSpinner label="Loading insurance workspace..." />
      ) : tab === 'claims' ? (
        <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
          {claims.length === 0 ? (
            <p className="p-8 text-center text-xs text-slate-500">No insurance claims recorded yet.</p>
          ) : (
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 font-semibold uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Claim / Invoice</th>
                  <th className="px-4 py-3">Patient / Insurer</th>
                  <th className="px-4 py-3 text-right">Claimed</th>
                  <th className="px-4 py-3 text-right">Approved</th>
                  <th className="px-4 py-3 text-right">Received</th>
                  <th className="px-4 py-3">Status</th>
                  {(canAdjudicateClaims || canManageInsurance) && <th className="px-4 py-3 text-right">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {claims.map((c) => {
                  const badge = getClaimStatusBadgeProps(c.status);
                  const canDecide = canAdjudicateClaims && ['submitted', 'under_review'].includes(c.status);
                  const canResubmit = canManageInsurance && ['rejected', 'partially_approved'].includes(c.status);
                  return (
                    <tr key={c.id}>
                      <td className="px-4 py-3">
                        <p className="font-mono font-semibold text-slate-900">
                          {c.claim_no} {c.resubmission_count > 0 ? `(Resub #${c.resubmission_count})` : ''}
                        </p>
                        <Link to={`/billing/invoices/${c.invoice_id}`} className="text-[11px] font-mono text-blue-700 hover:underline">
                          {c.invoice_no}
                        </Link>
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-medium text-slate-900">{c.patient_name}</p>
                        <p className="text-[11px] text-slate-500">{c.insurer_name}{c.claim_reference ? ` · Ref: ${c.claim_reference}` : ''}</p>
                      </td>
                      <td className="px-4 py-3 text-right font-semibold">{formatRwf(c.claimed_amount)}</td>
                      <td className="px-4 py-3 text-right text-indigo-700 font-semibold">{formatRwf(c.approved_amount)}</td>
                      <td className="px-4 py-3 text-right text-emerald-700 font-semibold">{formatRwf(c.paid_amount)}</td>
                      <td className="px-4 py-3">
                        <StatusBadge label={badge.label} tone={badge.tone} />
                        {c.decision_reason && <p className="mt-1 text-[11px] text-slate-500">{c.decision_reason}</p>}
                      </td>
                      {(canAdjudicateClaims || canManageInsurance) && (
                        <td className="px-4 py-3 text-right whitespace-nowrap space-x-1">
                          {canDecide && (
                            <button
                              type="button"
                              onClick={() => {
                                setAdjTarget(c);
                                setAdjDecision('approved');
                                setAdjAmount(String(c.claimed_amount));
                                setAdjReason('');
                                setAdjError(null);
                              }}
                              className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1 font-semibold text-white hover:bg-indigo-700"
                            >
                              <ShieldCheck className="h-3.5 w-3.5" /> Adjudicate
                            </button>
                          )}
                          {canResubmit && (
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={() => handleResubmitClaim(c)}
                              className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1 font-semibold text-amber-800 hover:bg-amber-100"
                            >
                              {c.status === 'partially_approved' ? 'Appeal Disputed' : 'Resubmit'}
                            </button>
                          )}
                          {!canDecide && !canResubmit && '—'}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      ) : tab === 'policies' ? (
        <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
          {policies.length === 0 ? (
            <p className="p-8 text-center text-xs text-slate-500">No patient insurance policies registered yet.</p>
          ) : (
            <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
              <thead className="bg-slate-50 font-semibold uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-3">Patient</th>
                  <th className="px-4 py-3">Insurer & Card #</th>
                  <th className="px-4 py-3">Validity Window</th>
                  <th className="px-4 py-3 text-right">Limit</th>
                  <th className="px-4 py-3">Eligibility</th>
                  {canManageInsurance && <th className="px-4 py-3 text-right">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {policies.map((p) => (
                  <tr key={p.id}>
                    <td className="px-4 py-3 font-medium text-slate-900">
                      {p.patient_name}
                      <p className="font-mono text-[11px] text-slate-500">{p.patient_no}</p>
                    </td>
                    <td className="px-4 py-3">
                      <span className="font-semibold text-slate-800">{p.insurer_name}</span> ({p.copay_percent}% copay)
                      <p className="font-mono text-[11px] text-slate-500">Card: {p.card_number}</p>
                    </td>
                    <td className="px-4 py-3 text-slate-600">{p.valid_from || '—'} to {p.valid_to || 'Open'}</td>
                    <td className="px-4 py-3 text-right">{p.amount_limit !== null ? formatRwf(p.amount_limit) : 'No limit'}</td>
                    <td className="px-4 py-3">
                      <StatusBadge
                        label={p.is_currently_valid ? 'Verified Active' : p.eligibility_status}
                        tone={p.is_currently_valid ? 'emerald' : 'red'}
                      />
                    </td>
                    {canManageInsurance && (
                      <td className="px-4 py-3 text-right space-x-1">
                        {p.eligibility_status !== 'verified' && (
                          <button type="button" onClick={() => handleToggleEligibility(p, 'verified')} className="rounded border border-emerald-200 bg-emerald-50 px-2 py-1 text-emerald-700">Verify</button>
                        )}
                        {p.eligibility_status === 'verified' && (
                          <button type="button" onClick={() => handleToggleEligibility(p, 'suspended')} className="rounded border border-red-200 bg-red-50 px-2 py-1 text-red-700">Suspend</button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {/* Rwanda Statutory Baseline vs Facility Contract Notice */}
          {regulatoryRef.length > 0 && (
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-4 text-xs space-y-2">
              <p className="font-bold text-indigo-950">Rwanda Insurance Regulatory Baseline (Distinguished from Facility-Configured Contracts)</p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {regulatoryRef.map((ref) => (
                  <div key={ref.code} className="rounded-lg border border-indigo-200 bg-white p-2.5">
                    <p className="font-semibold text-slate-900">{ref.name}</p>
                    <p className="text-[11px] text-slate-600 mt-0.5">{ref.verified_statutory_summary}</p>
                    <p className="text-[10px] font-medium text-amber-700 mt-1">{ref.contract_status}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
            {catalogInsurers.length === 0 ? (
              <p className="p-8 text-center text-xs text-slate-500">No insurance providers configured yet.</p>
            ) : (
              <div className="divide-y divide-slate-200 text-xs">
                {catalogInsurers.map((ins) => (
                  <div key={ins.id} className="p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-bold text-slate-900 text-sm">{ins.name}</span>{' '}
                        <span className="font-mono text-slate-500">({ins.code || 'NO-CODE'} · {ins.scheme_type})</span>
                        <p className="text-slate-600">Tariff Group: {ins.tariff_group_code} · Default Patient Co-pay: <strong>{ins.copay_percent}%</strong></p>
                      </div>
                      {canManageInsurance && (
                        <button type="button" onClick={() => setPlanFormOpenFor(ins)} className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 font-semibold text-blue-700 hover:bg-blue-100">
                          + Add Benefit Plan
                        </button>
                      )}
                    </div>

                    {(ins.plans || []).length > 0 && (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {ins.plans.map((pl) => (
                          <div key={pl.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                            <div className="flex items-center justify-between">
                              <div>
                                <p className="font-semibold text-slate-900">{pl.plan_name} ({pl.plan_code})</p>
                                <p className="text-[11px] text-slate-600">
                                  Default Co-pay: {pl.default_copay_percent}% {pl.per_visit_limit ? `· Visit Cap: ${formatRwf(pl.per_visit_limit)}` : ''} {pl.deductible_amount > 0 ? `· Deductible: ${formatRwf(pl.deductible_amount)}` : ''}
                                </p>
                              </div>
                              {canManageInsurance && (
                                <div className="flex items-center gap-1">
                                  <button type="button" onClick={() => handleTogglePlanActive(pl)} className={`rounded border px-2 py-1 text-[11px] font-medium ${pl.is_active ? 'border-emerald-300 bg-emerald-50 text-emerald-700' : 'border-slate-300 bg-slate-100 text-slate-600'}`}>
                                    {pl.is_active ? 'Active' : 'Inactive'}
                                  </button>
                                  <button type="button" onClick={() => setRuleFormOpenFor(pl)} className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700">
                                    + Rule
                                  </button>
                                </div>
                              )}
                            </div>
                            {(pl.rules || []).length > 0 && (
                              <ul className="space-y-1 text-[11px] text-slate-700">
                                {pl.rules.map((r) => (
                                  <li key={r.id} className="rounded bg-white px-2 py-1 border border-slate-200 flex items-center justify-between gap-2">
                                    <span><strong>{r.item_category}</strong> {r.service_name ? `(${r.service_name})` : ''}</span>
                                    <span className="flex items-center gap-2">
                                      <span>{r.is_excluded ? 'Excluded (0%)' : r.coverage_type === 'fixed_benefit' ? `Fixed ${formatRwf(r.fixed_benefit_amount)}` : `${r.coverage_percent}% covered`}</span>
                                      {canManageInsurance && (
                                        <button type="button" onClick={() => handleToggleRuleActive(r)} className={`rounded px-1.5 py-0.5 text-[10px] ${r.is_active ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-600'}`}>
                                          {r.is_active ? 'Active' : 'Off'}
                                        </button>
                                      )}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Adjudicate Modal */}
      {adjTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl space-y-4">
            <h3 className="text-base font-bold text-slate-900">Adjudicate Claim {adjTarget.claim_no}</h3>
            <form onSubmit={handleConfirmAdjudication} className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-700 mb-1">Decision</label>
                <select
                  value={adjDecision}
                  onChange={(e) => setAdjDecision(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2"
                >
                  <option value="approved">Approve Full Claimed Amount ({formatRwf(adjTarget.claimed_amount)})</option>
                  <option value="partially_approved">Partially Approve</option>
                  <option value="under_review">Mark Under Review</option>
                  <option value="rejected">Reject Claim</option>
                </select>
              </div>
              {adjDecision === 'partially_approved' && (
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Approved Amount (RWF) *</label>
                  <input
                    type="number"
                    min="1"
                    step="0.01"
                    required
                    value={adjAmount}
                    onChange={(e) => setAdjAmount(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2"
                  />
                </div>
              )}
              <div>
                <label className="block font-medium text-slate-700 mb-1">Decision Notes / Reason</label>
                <input
                  type="text"
                  required={adjDecision === 'rejected'}
                  value={adjReason}
                  onChange={(e) => setAdjReason(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              {adjError && <p className="text-red-600">{adjError}</p>}
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setAdjTarget(null)} className="rounded-lg border border-slate-300 px-3 py-1.5">Back</button>
                <button type="submit" disabled={submitting} className="rounded-lg bg-indigo-600 px-4 py-1.5 font-semibold text-white">Save Decision</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Insurer Modal */}
      {insModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl space-y-4">
            <h3 className="text-base font-bold text-slate-900">Register Insurance Provider</h3>
            <form onSubmit={handleCreateInsurer} className="space-y-3 text-xs">
              <input type="text" placeholder="Short Code (e.g. TEST-INS)" value={insForm.code} onChange={(e) => setInsForm((p) => ({ ...p, code: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              <input type="text" required placeholder="Provider Name *" value={insForm.name} onChange={(e) => setInsForm((p) => ({ ...p, name: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              <select value={insForm.scheme_type} onChange={(e) => setInsForm((p) => ({ ...p, scheme_type: e.target.value }))} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2">
                <option value="public">Public Statutory Scheme (e.g. RSSB)</option>
                <option value="cbhi">Community-Based Health Insurance (CBHI)</option>
                <option value="private">Private Commercial Insurance</option>
                <option value="employer">Employer Sponsored</option>
                <option value="institutional">Institutional Sponsor</option>
              </select>
              <select value={insForm.tariff_group_id} onChange={(e) => setInsForm((p) => ({ ...p, tariff_group_id: e.target.value }))} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2">
                {tariffGroups.map((t) => <option key={t.id} value={t.id}>{t.code} — {t.name}</option>)}
              </select>
              <div>
                <label className="block font-medium text-slate-700 mb-1">Patient Co-pay Percentage (%)</label>
                <input type="number" min="0" max="100" step="0.5" value={insForm.copay_percent} onChange={(e) => setInsForm((p) => ({ ...p, copay_percent: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              </div>
              {insError && <p className="text-red-600">{insError}</p>}
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setInsModalOpen(false)} className="rounded-lg border border-slate-300 px-3 py-1.5">Cancel</button>
                <button type="submit" disabled={submitting} className="rounded-lg bg-blue-600 px-4 py-1.5 font-semibold text-white">Create Provider</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Patient Policy Modal */}
      {polModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl space-y-4">
            <h3 className="text-base font-bold text-slate-900">Register Patient Insurance Policy</h3>
            <form onSubmit={handleCreatePolicy} className="space-y-3 text-xs">
              <select required value={polForm.patient_id} onChange={(e) => setPolForm((p) => ({ ...p, patient_id: e.target.value }))} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2">
                <option value="">— Select Patient * —</option>
                {patientsList.map((pt) => <option key={pt.id} value={pt.id}>{pt.full_name} ({pt.patient_no})</option>)}
              </select>
              <select required value={polForm.insurer_id} onChange={(e) => setPolForm((p) => ({ ...p, insurer_id: e.target.value, plan_id: '' }))} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2">
                <option value="">— Select Insurer * —</option>
                {insurers.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.copay_percent}% copay)</option>)}
              </select>
              {(() => {
                const selIns = catalogInsurers.find((ci) => Number(ci.id) === Number(polForm.insurer_id));
                return selIns?.plans?.length ? (
                  <select value={polForm.plan_id} onChange={(e) => setPolForm((p) => ({ ...p, plan_id: e.target.value }))} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2">
                    <option value="">— Optional Benefit Plan —</option>
                    {selIns.plans.map((pl) => <option key={pl.id} value={pl.id}>{pl.plan_name} ({pl.default_copay_percent}% default copay)</option>)}
                  </select>
                ) : null;
              })()}
              <input type="text" required placeholder="Policy / Card Number *" value={polForm.card_number} onChange={(e) => setPolForm((p) => ({ ...p, card_number: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              <div className="grid grid-cols-2 gap-2">
                <select value={polForm.relationship_to_principal} onChange={(e) => setPolForm((p) => ({ ...p, relationship_to_principal: e.target.value }))} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
                  <option value="self">Principal Member (Self)</option>
                  <option value="child">Child / Paediatric Dependant</option>
                  <option value="spouse">Spouse</option>
                  <option value="dependant">Other Dependant</option>
                </select>
                <select value={polForm.eligibility_status} onChange={(e) => setPolForm((p) => ({ ...p, eligibility_status: e.target.value }))} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
                  <option value="verified">Eligibility Verified</option>
                  <option value="pending">Pending Verification</option>
                </select>
              </div>
              {polForm.relationship_to_principal !== 'self' && (
                <div className="grid grid-cols-2 gap-2">
                  <input type="text" placeholder="Principal Member Name" value={polForm.principal_name} onChange={(e) => setPolForm((p) => ({ ...p, principal_name: e.target.value }))} className="rounded-lg border border-slate-300 px-2.5 py-1.5" />
                  <select value={polForm.guardian_patient_id} onChange={(e) => setPolForm((p) => ({ ...p, guardian_patient_id: e.target.value }))} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
                    <option value="">— Link Guardian Patient (opt) —</option>
                    {patientsList.filter((pt) => String(pt.id) !== String(polForm.patient_id)).map((pt) => (
                      <option key={pt.id} value={pt.id}>{pt.full_name} ({pt.patient_no})</option>
                    ))}
                  </select>
                </div>
              )}
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-slate-500">Valid From</label>
                  <input type="date" value={polForm.valid_from} onChange={(e) => setPolForm((p) => ({ ...p, valid_from: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5" />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500">Valid To</label>
                  <input type="date" value={polForm.valid_to} onChange={(e) => setPolForm((p) => ({ ...p, valid_to: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5" />
                </div>
              </div>
              {polError && <p className="text-red-600">{polError}</p>}
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setPolModalOpen(false)} className="rounded-lg border border-slate-300 px-3 py-1.5">Cancel</button>
                <button type="submit" disabled={submitting} className="rounded-lg bg-blue-600 px-4 py-1.5 font-semibold text-white">Save Policy</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {planFormOpenFor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl space-y-4 text-xs">
            <h3 className="text-base font-bold text-slate-900">Add Benefit Plan — {planFormOpenFor.name}</h3>
            <form onSubmit={handleCreatePlan} className="space-y-3">
              <input required placeholder="Plan Code (e.g. RAMA-STD)" value={planForm.plan_code} onChange={(e) => setPlanForm((p) => ({ ...p, plan_code: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              <input required placeholder="Plan Name *" value={planForm.plan_name} onChange={(e) => setPlanForm((p) => ({ ...p, plan_name: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-3 py-2" />
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-[11px] text-slate-500">Co-pay %</label>
                  <input type="number" min="0" max="100" value={planForm.default_copay_percent} onChange={(e) => setPlanForm((p) => ({ ...p, default_copay_percent: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-2 py-1.5" />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500">Visit Cap (RWF)</label>
                  <input type="number" min="0" value={planForm.per_visit_limit} onChange={(e) => setPlanForm((p) => ({ ...p, per_visit_limit: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-2 py-1.5" />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500">Deductible</label>
                  <input type="number" min="0" value={planForm.deductible_amount} onChange={(e) => setPlanForm((p) => ({ ...p, deductible_amount: e.target.value }))} className="w-full rounded-lg border border-slate-300 px-2 py-1.5" />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setPlanFormOpenFor(null)} className="rounded-lg border border-slate-300 px-3 py-1.5">Cancel</button>
                <button type="submit" disabled={submitting} className="rounded-lg bg-blue-600 px-4 py-1.5 font-semibold text-white">Save Plan</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {ruleFormOpenFor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl space-y-4 text-xs">
            <h3 className="text-base font-bold text-slate-900">Add Coverage Rule — {ruleFormOpenFor.plan_name}</h3>
            <form onSubmit={handleCreateRule} className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <input placeholder="Rule Code (optional)" value={ruleForm.rule_code} onChange={(e) => setRuleForm((p) => ({ ...p, rule_code: e.target.value }))} className="rounded-lg border border-slate-300 px-3 py-2" />
                <select value={ruleForm.item_category} onChange={(e) => setRuleForm((p) => ({ ...p, item_category: e.target.value }))} className="rounded-lg border border-slate-300 bg-white px-3 py-2">
                  {['all', 'consultation', 'lab', 'imaging', 'pharmacy', 'procedure', 'hospitalization', 'nursing'].map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <label className="inline-flex items-center gap-2 text-slate-700">
                <input type="checkbox" checked={ruleForm.is_excluded} onChange={(e) => setRuleForm((p) => ({ ...p, is_excluded: e.target.checked }))} />
                Exclude this category / service from coverage (0% insured)
              </label>
              {!ruleForm.is_excluded && (
                <div className="grid grid-cols-2 gap-2">
                  <select value={ruleForm.coverage_type} onChange={(e) => setRuleForm((p) => ({ ...p, coverage_type: e.target.value }))} className="rounded-lg border border-slate-300 bg-white px-3 py-2">
                    <option value="percentage">Percentage Covered</option>
                    <option value="fixed_benefit">Fixed Benefit Cap (RWF)</option>
                  </select>
                  {ruleForm.coverage_type === 'percentage' ? (
                    <input type="number" min="0" max="100" placeholder="Coverage %" value={ruleForm.coverage_percent} onChange={(e) => setRuleForm((p) => ({ ...p, coverage_percent: e.target.value }))} className="rounded-lg border border-slate-300 px-3 py-2" />
                  ) : (
                    <input type="number" min="0" placeholder="Fixed Amount RWF" value={ruleForm.fixed_benefit_amount} onChange={(e) => setRuleForm((p) => ({ ...p, fixed_benefit_amount: e.target.value }))} className="rounded-lg border border-slate-300 px-3 py-2" />
                  )}
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setRuleFormOpenFor(null)} className="rounded-lg border border-slate-300 px-3 py-1.5">Cancel</button>
                <button type="submit" disabled={submitting} className="rounded-lg bg-blue-600 px-4 py-1.5 font-semibold text-white">Add Rule</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
