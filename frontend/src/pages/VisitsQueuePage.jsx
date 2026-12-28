import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  CalendarCheck2,
  CheckCircle2,
  ClipboardList,
  Clock,
  Eye,
  HeartPulse,
  Plus,
  RefreshCw,
  Search,
  Stethoscope,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasAnyPermission, hasPermission } from '../utils/permissions';
import {
  getVisitOptions,
  listEligibleAppointments,
  listVisits,
  updateVisitQueue,
} from '../services/visitsService';
import { checkInAppointment } from '../services/appointmentsService';
import StatCard from '../components/common/StatCard';
import PortalWelcomeHeader from '../components/common/PortalWelcomeHeader';
import SectionCard from '../components/common/SectionCard';
import StatusBadge from '../components/common/StatusBadge';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import EmptyState from '../components/common/EmptyState';
import Pagination from '../components/common/Pagination';
import OpenVisitModal from '../components/visits/OpenVisitModal';
import RecordTriageModal from '../components/visits/RecordTriageModal';
import { formatDateTime, formatNumber } from '../utils/formatters';
import {
  QUEUE_STATUS_META,
  VISIT_TYPES,
  formatPayerType,
  getQueueBadgeProps,
  getUrgencyBadgeProps,
  getVisitBadgeProps,
} from '../utils/visitsHelpers';

function getApiErrorMessage(err, fallback) {
  return err?.response?.data?.error?.message || err?.message || fallback;
}

export default function VisitsQueuePage() {
  const { user } = useAuth();
  const canOpenVisit = hasPermission(user, 'visits.create');
  const canManageQueue = hasPermission(user, 'visits.manage_queue');
  const canRecordTriage = hasPermission(user, 'triage.record');
  const canSeeTriage = hasAnyPermission(user, ['triage.view', 'triage.record']);

  const [visits, setVisits] = useState([]);
  const [queueSummary, setQueueSummary] = useState({
    waiting_reception: 0,
    checked_in: 0,
    waiting_triage: 0,
    in_triage: 0,
    awaiting_doctor: 0,
    in_consultation: 0,
    total_active: 0,
  });
  const [pagination, setPagination] = useState({ page: 1, limit: 20, total: 0, total_pages: 1 });
  const [departments, setDepartments] = useState([]);
  const [eligibleAppointments, setEligibleAppointments] = useState([]);
  const [checkingInId, setCheckingInId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [feedback, setFeedback] = useState(null);

  const [search, setSearch] = useState('');
  const [activeOnly, setActiveOnly] = useState(true);
  const [queueFilter, setQueueFilter] = useState('');
  const [visitTypeFilter, setVisitTypeFilter] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [page, setPage] = useState(1);

  const [openVisitOpen, setOpenVisitOpen] = useState(false);
  const [triageTarget, setTriageTarget] = useState(null);
  const [busyVisitId, setBusyVisitId] = useState(null);

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [listData, optsData, apptData] = await Promise.all([
        listVisits({
          search,
          active_only: activeOnly ? 'true' : '',
          queue_status: queueFilter,
          visit_type: visitTypeFilter,
          department_id: departmentFilter,
          page,
          limit: 20,
        }),
        getVisitOptions(),
        canOpenVisit ? listEligibleAppointments() : Promise.resolve({ appointments: [] }),
      ]);
      setVisits(listData?.visits || []);
      setQueueSummary(listData?.queue_summary || {});
      setPagination(listData?.pagination || { page: 1, limit: 20, total: 0, total_pages: 1 });
      setDepartments(optsData?.departments || []);
      setEligibleAppointments(apptData?.appointments || []);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Could not load visits and reception queue.'));
    } finally {
      setLoading(false);
    }
  }, [search, activeOnly, queueFilter, visitTypeFilter, departmentFilter, page, canOpenVisit]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  const handleArrivalCheckIn = async (appt) => {
    setCheckingInId(appt.id);
    setError(null);
    try {
      const res = await checkInAppointment(appt.id, {});
      const visitNo = res?.visit?.visit_no || 'Visit';
      setFeedback({
        type: 'success',
        message: `${appt.appointment_no} (${appt.patient_name}) checked in -> ${visitNo}.`,
      });
      await fetchData();
    } catch (err) {
      setFeedback(null);
      setError(getApiErrorMessage(err, 'Could not check in scheduled arrival.'));
    } finally {
      setCheckingInId(null);
    }
  };

  const handleQuickQueueTransition = async (visit, nextStatus) => {
    setBusyVisitId(visit.id);
    setError(null);
    try {
      const updated = await updateVisitQueue(visit.id, { queue_status: nextStatus });
      const label = QUEUE_STATUS_META[nextStatus]?.label || nextStatus;
      setFeedback({
        type: 'success',
        message: `${updated.visit_no} (${updated.patient_name}) moved to "${label}".`,
      });
      await fetchData();
    } catch (err) {
      setFeedback(null);
      setError(getApiErrorMessage(err, 'Could not update queue status.'));
    } finally {
      setBusyVisitId(null);
    }
  };

  return (
    <div className="space-y-6">
      <PortalWelcomeHeader
        eyebrow="Receptionist Portal · Front Desk & Arrivals"
        title="Visits, Arrivals & Reception Queue"
        subtitle="Check in scheduled arrivals, open walk-in visits, verify payment readiness, and hand off patients to nursing triage."
        user={user}
        actions={
          <>
            <Link
              to="/patients"
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Patient Registry
            </Link>
            {canSeeTriage && (
              <Link
                to="/triage"
                className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                <HeartPulse className="h-4 w-4 text-rose-500" />
                Nursing Triage Desk
              </Link>
            )}
            <button
              type="button"
              onClick={fetchData}
              disabled={loading}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            {canOpenVisit && (
              <button
                type="button"
                onClick={() => setOpenVisitOpen(true)}
                className="inline-flex items-center gap-2 rounded-lg bg-[#1677F2] px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-[#1262CA]"
              >
                <Plus className="h-4 w-4" />
                Open New Visit
              </button>
            )}
          </>
        }
      />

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

      {/* Queue KPI Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Active Queue"
          value={formatNumber(queueSummary.total_active)}
          subtitle="Pending or in-progress visits"
          icon={ClipboardList}
          tone="blue"
        />
        <StatCard
          label="Waiting Triage"
          value={formatNumber((queueSummary.waiting_triage || 0) + (queueSummary.checked_in || 0))}
          subtitle="Checked in & queued for vitals"
          icon={Clock}
          tone="amber"
        />
        <StatCard
          label="In Triage"
          value={formatNumber(queueSummary.in_triage || 0)}
          subtitle="Currently with triage nurse"
          icon={HeartPulse}
          tone="indigo"
        />
        <StatCard
          label="Awaiting / In Doctor"
          value={formatNumber((queueSummary.awaiting_doctor || 0) + (queueSummary.in_consultation || 0))}
          subtitle="Triaged and ready for clinician"
          icon={Stethoscope}
          tone="emerald"
        />
      </div>

      {/* Unified Receptionist Scheduled Arrivals & Check-In Handoff */}
      {canOpenVisit && eligibleAppointments.length > 0 && (
        <div className="rounded-xl border border-blue-200 bg-blue-50/40 p-4 shadow-xs">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CalendarCheck2 className="h-4 w-4 text-blue-600" />
              <h2 className="text-sm font-semibold text-slate-900">
                Scheduled Arrivals Ready for Check-In ({eligibleAppointments.length})
              </h2>
            </div>
            <Link
              to="/appointments"
              className="text-xs font-medium text-blue-700 hover:text-blue-800"
            >
              Open Full Appointments Calendar →
            </Link>
          </div>
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">
            {eligibleAppointments.slice(0, 6).map((appt) => (
              <div
                key={appt.id}
                className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-xs shadow-2xs"
              >
                <div className="min-w-0">
                  <p className="truncate font-semibold text-slate-900">
                    {appt.patient_name}{' '}
                    <span className="font-mono font-normal text-slate-500">
                      ({appt.patient_no})
                    </span>
                  </p>
                  <p className="truncate text-slate-600">
                    {appt.appointment_date} {appt.appointment_time || ''} ·{' '}
                    {appt.department_name || 'General'}
                    {appt.doctor_name ? ` · ${appt.doctor_name}` : ''}
                  </p>
                  <p className="font-mono text-[11px] text-blue-700">{appt.appointment_no}</p>
                </div>
                <button
                  type="button"
                  onClick={() => handleArrivalCheckIn(appt)}
                  disabled={checkingInId === appt.id}
                  className="shrink-0 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                >
                  {checkingInId === appt.id ? 'Checking in...' : 'Check In'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Filters */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search by Visit #, Queue #, Patient ID, or Patient Name..."
              className="block w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter scope"
              value={activeOnly ? 'active' : 'all'}
              onChange={(e) => {
                setActiveOnly(e.target.value === 'active');
                setPage(1);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="active">Active Queue Only</option>
              <option value="all">All Visits (History Included)</option>
            </select>

            <select
              aria-label="Filter by queue status"
              value={queueFilter}
              onChange={(e) => {
                setQueueFilter(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">All Queue Stages</option>
              {Object.entries(QUEUE_STATUS_META).map(([key, meta]) => (
                <option key={key} value={key}>
                  {meta.label}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by department"
              value={departmentFilter}
              onChange={(e) => {
                setDepartmentFilter(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">All Departments</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by visit type"
              value={visitTypeFilter}
              onChange={(e) => {
                setVisitTypeFilter(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">All Types</option>
              {VISIT_TYPES.map((vt) => (
                <option key={vt} value={vt}>
                  {vt}
                </option>
              ))}
            </select>

            {(search || !activeOnly || queueFilter || departmentFilter || visitTypeFilter) && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setActiveOnly(true);
                  setQueueFilter('');
                  setDepartmentFilter('');
                  setVisitTypeFilter('');
                  setPage(1);
                }}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50"
              >
                Reset
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Visits / Queue Table */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        {loading ? (
          <div className="py-12">
            <LoadingSpinner label="Loading active queue and visits..." />
          </div>
        ) : error ? (
          <div className="p-6">
            <ErrorState title="Could not load queue" message={error} onRetry={fetchData} />
          </div>
        ) : visits.length === 0 ? (
          <EmptyState
            title="No matching visits in queue"
            description="Open a new walk-in or appointment-based visit, or adjust filters to inspect historical visits."
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-5 py-3.5">Queue / Visit #</th>
                    <th className="px-5 py-3.5">Patient</th>
                    <th className="px-5 py-3.5">Department & Doctor</th>
                    <th className="px-5 py-3.5">Visit / Queue Status</th>
                    <th className="px-5 py-3.5">Triage</th>
                    <th className="px-5 py-3.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {visits.map((v) => {
                    const qBadge = getQueueBadgeProps(v.queue_status);
                    const vBadge = getVisitBadgeProps(v.status);
                    const urgBadge =
                      v.latest_triage_urgency_category || v.latest_triage_urgent
                        ? getUrgencyBadgeProps(v.latest_triage_urgency_category, v.latest_triage_urgent)
                        : null;
                    const isTerminal = ['completed', 'cancelled'].includes(v.status);
                    const isBusy = busyVisitId === v.id;

                    return (
                      <tr key={v.id} className="hover:bg-slate-50/70">
                        <td className="px-5 py-3.5 text-xs">
                          <div className="space-y-1">
                            <p className="font-mono font-semibold text-blue-700">
                              {v.queue_number || v.visit_no}
                            </p>
                            <p className="font-mono text-[11px] text-slate-600">
                              {v.visit_no} · {v.visit_type} (
                              {v.visit_source === 'appointment'
                                ? v.appointment_no
                                  ? `Appt ${v.appointment_no}`
                                  : 'Appt'
                                : 'Walk-in'}
                              )
                            </p>
                            {v.payer_type && (
                              <span className="inline-block rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-700">
                                {formatPayerType(v.payer_type)}
                              </span>
                            )}
                            <p className="text-[11px] text-slate-400">
                              {formatDateTime(v.created_at)}
                            </p>
                          </div>
                        </td>

                        <td className="px-5 py-3.5 text-xs">
                          <div className="space-y-0.5">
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
                                Allergy note on file
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="px-5 py-3.5 text-xs">
                          <p className="font-medium text-slate-800">
                            {v.department_name || 'Unassigned Dept'}
                          </p>
                          {v.service_name && (
                            <p className="text-[11px] text-indigo-700 font-medium">{v.service_name}</p>
                          )}
                          <p className="text-slate-500">
                            {v.assigned_doctor_name ? `Dr. ${v.assigned_doctor_name}` : 'Clinician pending'}
                          </p>
                          {v.assigned_by_name && (
                            <p className="text-[10px] text-slate-400">
                              Routed by {v.assigned_by_name}
                            </p>
                          )}
                        </td>

                        <td className="px-5 py-3.5">
                          <div className="flex flex-col items-start gap-1">
                            {v.queue_status && <StatusBadge label={qBadge.label} tone={qBadge.tone} />}
                            <StatusBadge label={`Visit: ${vBadge.label}`} tone={vBadge.tone} />
                          </div>
                        </td>

                        <td className="px-5 py-3.5 text-xs">
                          <div className="flex flex-col items-start gap-1">
                            <span className="font-medium text-slate-700">
                              {formatNumber(v.triage_count)} reading(s)
                            </span>
                            {urgBadge && <StatusBadge label={urgBadge.label} tone={urgBadge.tone} />}
                          </div>
                        </td>

                        <td className="px-5 py-3.5">
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            {canManageQueue && !isTerminal && v.queue_status === 'waiting_reception' && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleQuickQueueTransition(v, 'waiting_triage')}
                                className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                              >
                                <Activity className="h-3.5 w-3.5" />
                                Send to Triage
                              </button>
                            )}

                            {canManageQueue && !isTerminal && v.queue_status === 'checked_in' && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleQuickQueueTransition(v, 'waiting_triage')}
                                className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                              >
                                <Activity className="h-3.5 w-3.5" />
                                Send to Triage
                              </button>
                            )}

                            {canRecordTriage && !isTerminal && (
                              <button
                                type="button"
                                onClick={() => setTriageTarget(v)}
                                className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-100"
                              >
                                <HeartPulse className="h-3.5 w-3.5" />
                                Record Triage
                              </button>
                            )}

                            <Link
                              to={`/visits/${v.id}`}
                              className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100"
                            >
                              <Eye className="h-3.5 w-3.5" />
                              Details
                            </Link>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination
              page={pagination.page}
              limit={pagination.limit}
              total={pagination.total}
              totalPages={pagination.total_pages}
              onPageChange={setPage}
            />
          </>
        )}
      </div>

      {/* Open Visit Modal */}
      <OpenVisitModal
        open={openVisitOpen}
        onClose={() => setOpenVisitOpen(false)}
        onSuccess={async (created) => {
          setOpenVisitOpen(false);
          setFeedback({
            type: 'success',
            message: `Visit ${created.visit_no} opened (Queue ${created.queue_number}) for ${created.patient_name}.`,
          });
          await fetchData();
        }}
      />

      {/* Nursing Triage Modal */}
      <RecordTriageModal
        open={Boolean(triageTarget)}
        visit={triageTarget}
        onClose={() => setTriageTarget(null)}
        onSuccess={async (res) => {
          const vNo = res?.visit?.visit_no || triageTarget?.visit_no;
          setTriageTarget(null);
          setFeedback({
            type: 'success',
            message: `Nursing triage & vitals recorded for ${vNo}.`,
          });
          await fetchData();
        }}
      />
    </div>
  );
}
