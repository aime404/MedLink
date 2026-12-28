import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  BedDouble,
  CheckCircle2,
  ClipboardList,
  Eye,
  HeartPulse,
  Pill,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasPermission } from '../utils/permissions';
import { listVisits } from '../services/visitsService';
import { acknowledgeNurseHandover, getNurseDashboard } from '../services/operationsService';
import PortalWelcomeHeader from '../components/common/PortalWelcomeHeader';
import SectionCard from '../components/common/SectionCard';
import ClinicalAlertPanel from '../components/common/ClinicalAlertPanel';
import StatCard from '../components/common/StatCard';
import StatusBadge from '../components/common/StatusBadge';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import EmptyState from '../components/common/EmptyState';
import RecordTriageModal from '../components/visits/RecordTriageModal';
import { formatDateTime, formatNumber } from '../utils/formatters';
import { getQueueBadgeProps, getUrgencyBadgeProps } from '../utils/visitsHelpers';

export default function TriageQueuePage() {
  const { user } = useAuth();
  const canRecordTriage = hasPermission(user, 'triage.record');

  const [visits, setVisits] = useState([]);
  const [nurseDash, setNurseDash] = useState(null);
  const [acknowledgingId, setAcknowledgingId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [search, setSearch] = useState('');
  const [stageFilter, setStageFilter] = useState('pending_triage'); // 'pending_triage' | 'all_active'
  const [triageTarget, setTriageTarget] = useState(null);

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [data, dash] = await Promise.all([
        listVisits({
          search,
          active_only: 'true',
          limit: 50,
        }),
        getNurseDashboard().catch(() => null),
      ]);
      setVisits(data?.visits || []);
      setNurseDash(dash);
    } catch (err) {
      setError(err?.response?.data?.error?.message || err?.message || 'Could not load triage queue.');
    } finally {
      setLoading(false);
    }
  }, [search]);

  const handleAcknowledgeHandover = async (assignmentId) => {
    setAcknowledgingId(assignmentId);
    setError(null);
    try {
      await acknowledgeNurseHandover(assignmentId, {});
      setFeedback('Shift handover acknowledged.');
      await loadQueue();
    } catch (err) {
      setError(err?.response?.data?.error?.message || err?.message || 'Could not acknowledge handover.');
    } finally {
      setAcknowledgingId(null);
    }
  };

  useEffect(() => {
    loadQueue();
  }, [loadQueue]);

  const displayedVisits = visits.filter((v) => {
    if (stageFilter === 'pending_triage') {
      return ['waiting_reception', 'checked_in', 'waiting_triage', 'in_triage'].includes(
        v.queue_status
      );
    }
    return true;
  });

  return (
    <div className="space-y-6">
      <PortalWelcomeHeader
        eyebrow="Nurse Portal · Nursing Operations"
        title="Nursing Triage & Inpatient Care Station"
        subtitle="Monitor waiting triage, record vital signs, manage inpatient assignments, administer MAR, and acknowledge shift handovers."
        user={user}
        actions={
          <>
            <Link
              to="/admissions"
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <BedDouble className="h-4 w-4 text-[#1677F2]" />
              Inpatient & MAR
            </Link>
            <Link
              to="/visits"
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <ClipboardList className="h-4 w-4 text-slate-500" />
              Full Visits Queue
            </Link>
            <button
              type="button"
              onClick={loadQueue}
              disabled={loading}
              className="inline-flex items-center gap-2 rounded-lg bg-[#1677F2] px-3.5 py-2 text-sm font-semibold text-white hover:bg-[#1262CA] disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </>
        }
      />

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

      {/* Nurse Operational Summary */}
      {nurseDash?.summary && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <StatCard
            label="Waiting Triage"
            value={formatNumber(nurseDash.summary.waiting_triage_count)}
            subtitle="Patients queued for vitals"
            icon={HeartPulse}
            tone="amber"
          />
          <StatCard
            label="Assigned Inpatients"
            value={formatNumber(nurseDash.summary.assigned_inpatients_count)}
            subtitle={`${formatNumber(nurseDash.summary.pending_handovers_count)} pending handover`}
            icon={BedDouble}
            tone="blue"
          />
          <StatCard
            label="Active Inpatients"
            value={formatNumber(nurseDash.summary.active_inpatients_count)}
            subtitle="Admitted in facility"
            icon={Activity}
            tone="indigo"
          />
          <StatCard
            label="Pending MAR"
            value={formatNumber(nurseDash.summary.pending_mar_count)}
            subtitle="Due medications today"
            icon={Pill}
            tone="emerald"
          />
          <StatCard
            label="Clinical Alerts"
            value={formatNumber(nurseDash.summary.open_alerts_count)}
            subtitle="Open deterioration alerts"
            icon={AlertTriangle}
            tone="rose"
          />
        </div>
      )}

      {/* Assigned Inpatients, Handovers & Critical Alerts */}
      {(nurseDash?.assigned_patients?.length > 0 || nurseDash?.critical_alerts?.length > 0) && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <SectionCard
            title="Assigned Inpatients & Shift Handovers"
            badge={nurseDash?.assigned_patients?.length || 0}
            icon={BedDouble}
            headerAction={
              <Link to="/admissions" className="text-xs font-semibold text-[#1677F2] hover:underline">
                Open Inpatient MAR & Care Plans →
              </Link>
            }
          >
            {!nurseDash?.assigned_patients?.length ? (
              <p className="py-3 text-center text-xs text-slate-500">No active inpatient assignments.</p>
            ) : (
              <div className="space-y-2.5 max-h-60 overflow-y-auto">
                {nurseDash.assigned_patients.map((ap) => (
                  <div
                    key={ap.assignment_id}
                    className="flex items-start justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900">
                        {ap.patient_name}{' '}
                        <span className="font-mono font-normal text-slate-500">({ap.patient_no})</span>
                      </p>
                      <p className="text-slate-600">
                        {ap.ward_name || 'Ward'} · Bed {ap.bed_number || 'Unassigned'} · {ap.admission_no}
                      </p>
                      {ap.handover_notes && (
                        <p className="mt-1 text-slate-700">Handover: {ap.handover_notes}</p>
                      )}
                    </div>
                    {ap.acknowledged_at ? (
                      <span className="shrink-0 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                        Acknowledged
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleAcknowledgeHandover(ap.assignment_id)}
                        disabled={acknowledgingId === ap.assignment_id}
                        className="shrink-0 rounded-lg bg-[#1677F2] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#1262CA] disabled:opacity-60"
                      >
                        {acknowledgingId === ap.assignment_id ? 'Saving...' : 'Acknowledge'}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </SectionCard>
          <ClinicalAlertPanel
            title="Active Deterioration & Clinical Alerts"
            alerts={nurseDash?.critical_alerts || []}
            emptyText="No active deterioration alerts in your facility."
          />
        </div>
      )}

      {/* Search & Stage Filter */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search patient name, Patient ID, or Visit #..."
            className="block w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <select
          aria-label="Filter triage queue stage"
          value={stageFilter}
          onChange={(e) => setStageFilter(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
        >
          <option value="pending_triage">Awaiting / In Triage</option>
          <option value="all_active">All Active Visits</option>
        </select>
      </div>

      {/* Queue Cards */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        {loading ? (
          <div className="py-12">
            <LoadingSpinner label="Loading triage queue..." />
          </div>
        ) : error ? (
          <div className="p-6">
            <ErrorState title="Could not load triage queue" message={error} onRetry={loadQueue} />
          </div>
        ) : displayedVisits.length === 0 ? (
          <EmptyState
            title="No visits waiting for triage"
            description="Checked-in patients routed to triage will appear here."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-5 py-3.5">Queue / Visit</th>
                  <th className="px-5 py-3.5">Patient & Alerts</th>
                  <th className="px-5 py-3.5">Department</th>
                  <th className="px-5 py-3.5">Queue Stage</th>
                  <th className="px-5 py-3.5">Triage Readings</th>
                  <th className="px-5 py-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {displayedVisits.map((v) => {
                  const qBadge = getQueueBadgeProps(v.queue_status);
                  const urgBadge = v.latest_triage_urgency_category || v.latest_triage_urgent
                    ? getUrgencyBadgeProps(v.latest_triage_urgency_category, v.latest_triage_urgent)
                    : null;
                  return (
                    <tr key={v.id} className="hover:bg-slate-50/70">
                      <td className="px-5 py-3.5 text-xs">
                        <p className="font-mono font-semibold text-blue-700">
                          {v.queue_number || v.visit_no}
                        </p>
                        <p className="font-mono text-[11px] text-slate-500">
                          {v.visit_no} · {v.visit_type}
                        </p>
                        <p className="text-[11px] text-slate-400">{formatDateTime(v.created_at)}</p>
                      </td>
                      <td className="px-5 py-3.5 text-xs">
                        <Link
                          to={`/patients/${v.patient_id}`}
                          className="text-sm font-semibold text-slate-900 hover:text-blue-600"
                        >
                          {v.patient_name}
                        </Link>
                        <p className="font-mono text-[11px] text-slate-500">
                          {v.patient_no} · {v.patient_sex} · DOB {v.patient_dob}
                        </p>
                        {v.patient_allergies && (
                          <span className="inline-flex items-center gap-1 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                            <AlertTriangle className="h-3 w-3" />
                            Allergies: {v.patient_allergies}
                          </span>
                        )}
                      </td>
                      <td className="px-5 py-3.5 text-xs text-slate-700">
                        {v.department_name || 'Unassigned'}
                      </td>
                      <td className="px-5 py-3.5">
                        <StatusBadge label={qBadge.label} tone={qBadge.tone} />
                      </td>
                      <td className="px-5 py-3.5 text-xs">
                        <span>{formatNumber(v.triage_count)} recorded</span>
                        {v.latest_triage_at && (
                          <p className="text-[11px] text-slate-400">
                            {formatDateTime(v.latest_triage_at)}
                          </p>
                        )}
                        {urgBadge && (
                          <div className="mt-1">
                            <StatusBadge label={urgBadge.label} tone={urgBadge.tone} />
                          </div>
                        )}
                      </td>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center justify-end gap-1.5">
                          {canRecordTriage && (
                            <button
                              type="button"
                              onClick={() => setTriageTarget(v)}
                              className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
                            >
                              <HeartPulse className="h-3.5 w-3.5" />
                              Capture Vitals
                            </button>
                          )}
                          <Link
                            to={`/visits/${v.id}`}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            Visit
                          </Link>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <RecordTriageModal
        open={Boolean(triageTarget)}
        visit={triageTarget}
        onClose={() => setTriageTarget(null)}
        onSuccess={async (res) => {
          const vNo = res?.visit?.visit_no || triageTarget?.visit_no;
          setTriageTarget(null);
          setFeedback(`Vitals and triage assessment saved for ${vNo}.`);
          await loadQueue();
        }}
      />
    </div>
  );
}
