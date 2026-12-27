import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ClipboardList,
  Clock,
  Eye,
  HeartPulse,
  RefreshCw,
  Search,
  Stethoscope,
} from 'lucide-react';
import { getVisitOptions } from '../services/visitsService';
import { getDoctorDashboard, listDoctorQueue } from '../services/consultationsService';
import {
  listDoctorVirtualRooms,
  transitionDoctorVirtualRoom,
  requestDoctorLiveKitToken,
  listDoctorRoomMessages,
  sendDoctorRoomMessage,
  listDoctorRoomDocuments,
  uploadDoctorRoomDocument,
  downloadDoctorRoomDocument,
} from '../services/virtualConsultationsService';
import LiveKitTelehealthRoom from '../components/telehealth/LiveKitTelehealthRoom';
import StatCard from '../components/common/StatCard';
import StatusBadge from '../components/common/StatusBadge';
import ClinicalClearanceBadge from '../components/common/ClinicalClearanceBadge';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import EmptyState from '../components/common/EmptyState';
import Pagination from '../components/common/Pagination';
import { formatDateTime, formatNumber } from '../utils/formatters';
import { getQueueBadgeProps, getVisitBadgeProps } from '../utils/visitsHelpers';

export default function DoctorWorkstationPage() {
  const [visits, setVisits] = useState([]);
  const [summary, setSummary] = useState({
    awaiting_doctor: 0,
    in_consultation: 0,
    pending_triage: 0,
  });
  const [doctorDash, setDoctorDash] = useState(null);
  const [pagination, setPagination] = useState({ page: 1, limit: 20, total: 0, total_pages: 1 });
  const [departments, setDepartments] = useState([]);
  const [virtualRooms, setVirtualRooms] = useState([]);
  const [vcError, setVcError] = useState('');
  const [activeTelehealthRoom, setActiveTelehealthRoom] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const [search, setSearch] = useState('');
  const [queueFilter, setQueueFilter] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [includeCompleted, setIncludeCompleted] = useState(false);
  const [page, setPage] = useState(1);

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [queueData, opts, dashData] = await Promise.all([
        listDoctorQueue({
          search,
          queue_status: queueFilter,
          department_id: departmentFilter,
          include_completed: includeCompleted ? 'true' : '',
          page,
          limit: 20,
        }),
        getVisitOptions().catch(() => ({ departments: [] })),
        getDoctorDashboard().catch(() => null),
      ]);
      setVisits(queueData?.visits || []);
      setSummary(queueData?.summary || { awaiting_doctor: 0, in_consultation: 0, pending_triage: 0 });
      setDoctorDash(dashData);
      setPagination(queueData?.pagination || { page: 1, limit: 20, total: 0, total_pages: 1 });
      setDepartments(opts?.departments || []);
      const vRooms = await listDoctorVirtualRooms().catch(() => []);
      setVirtualRooms(vRooms || []);
    } catch (err) {
      setError(err?.response?.data?.error?.message || err?.message || 'Could not load doctor queue.');
    } finally {
      setLoading(false);
    }
  }, [search, queueFilter, departmentFilter, includeCompleted, page]);

  useEffect(() => {
    loadQueue();
  }, [loadQueue]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Doctor Consultation Queue</h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Review triaged visits awaiting clinician assessment, inspect vitals and history, record diagnoses, prescriptions, and lab/imaging orders.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/visits"
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            <ClipboardList className="h-4 w-4 text-slate-500" />
            Reception Queue
          </Link>
          <button
            type="button"
            onClick={loadQueue}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <StatCard
          label="Awaiting Doctor"
          value={formatNumber(summary.awaiting_doctor)}
          subtitle="Triaged visits ready for consultation"
          icon={Stethoscope}
          tone="blue"
        />
        <StatCard
          label="In Consultation"
          value={formatNumber(summary.in_consultation)}
          subtitle={`${formatNumber(doctorDash?.summary?.active_draft_consultations_count || 0)} active drafts`}
          icon={ClipboardList}
          tone="indigo"
        />
        <StatCard
          label="Today's Appointments"
          value={formatNumber(doctorDash?.summary?.todays_appointments_count || 0)}
          subtitle={`${formatNumber(doctorDash?.summary?.assigned_patients_count || 0)} assigned patients`}
          icon={Clock}
          tone="emerald"
        />
        <StatCard
          label="Outstanding Orders"
          value={formatNumber(
            (doctorDash?.summary?.outstanding_lab_orders_count || 0) +
              (doctorDash?.summary?.outstanding_imaging_orders_count || 0)
          )}
          subtitle={`${formatNumber(doctorDash?.summary?.outstanding_lab_orders_count || 0)} Lab · ${formatNumber(doctorDash?.summary?.outstanding_imaging_orders_count || 0)} Imaging`}
          icon={HeartPulse}
          tone="amber"
        />
        <StatCard
          label="Critical Alerts"
          value={formatNumber(doctorDash?.summary?.open_critical_alerts_count || 0)}
          subtitle={`${formatNumber(summary.pending_triage)} pending triage`}
          icon={AlertTriangle}
          tone="rose"
        />
      </div>

      {/* Doctor Outstanding Investigations & Critical Alerts */}
      {(doctorDash?.outstanding_orders?.length > 0 || doctorDash?.critical_alerts?.length > 0) && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {doctorDash?.outstanding_orders?.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
              <h2 className="mb-2.5 text-sm font-semibold text-slate-900">
                Outstanding Lab & Imaging Orders ({doctorDash.outstanding_orders.length})
              </h2>
              <div className="space-y-2 max-h-48 overflow-y-auto">
                {doctorDash.outstanding_orders.slice(0, 6).map((ord) => (
                  <div
                    key={ord.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-slate-900">
                        {ord.patient_name} · {ord.service_name}
                      </p>
                      <p className="font-mono text-[11px] text-slate-500">
                        {ord.visit_no} · {ord.service_type.toUpperCase()} · {ord.workflow_stage}
                      </p>
                    </div>
                    <Link
                      to={`/doctor/visits/${ord.visit_id}`}
                      className="shrink-0 font-semibold text-blue-600 hover:text-blue-700"
                    >
                      Open →
                    </Link>
                  </div>
                ))}
              </div>
            </div>
          )}
          {doctorDash?.critical_alerts?.length > 0 && (
            <div className="rounded-xl border border-rose-200 bg-rose-50/40 p-4 shadow-xs">
              <h2 className="mb-2.5 text-sm font-semibold text-rose-900">
                Open Clinical & Deterioration Alerts ({doctorDash.critical_alerts.length})
              </h2>
              <div className="space-y-2 max-h-48 overflow-y-auto">
                {doctorDash.critical_alerts.slice(0, 6).map((al) => (
                  <div
                    key={al.id}
                    className="rounded-lg border border-rose-200 bg-white px-3 py-2 text-xs"
                  >
                    <p className="font-semibold text-slate-900">
                      [{String(al.severity || '').toUpperCase()}] {al.title}
                    </p>
                    {al.description && <p className="mt-0.5 text-slate-600">{al.description}</p>}
                  </div>
                ))}
              </div>
            </div>
          )}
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
              placeholder="Search Visit #, Queue #, Patient ID, or Patient Name..."
              className="block w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter doctor queue stage"
              value={queueFilter}
              onChange={(e) => {
                setQueueFilter(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700"
            >
              <option value="">All Active Doctor/Queue Stages</option>
              <option value="awaiting_doctor">Awaiting Doctor</option>
              <option value="in_consultation">In Consultation</option>
              <option value="waiting_triage">Waiting Triage</option>
              <option value="in_triage">In Triage</option>
              <option value="completed">Completed Visits</option>
            </select>

            <select
              aria-label="Filter by department"
              value={departmentFilter}
              onChange={(e) => {
                setDepartmentFilter(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700"
            >
              <option value="">All Departments</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>

            <label className="flex items-center gap-1.5 text-xs font-medium text-slate-700 px-2">
              <input
                type="checkbox"
                checked={includeCompleted}
                onChange={(e) => {
                  setIncludeCompleted(e.target.checked);
                  setPage(1);
                }}
                className="h-4 w-4 rounded border-slate-300 text-blue-600"
              />
              Include Closed
            </label>
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        {loading ? (
          <div className="py-12">
            <LoadingSpinner label="Loading clinical queue..." />
          </div>
        ) : error ? (
          <div className="p-6">
            <ErrorState title="Could not load doctor queue" message={error} onRetry={loadQueue} />
          </div>
        ) : visits.length === 0 ? (
          <EmptyState
            title="No visits in doctor queue"
            description="Visits checked in through Reception and Nursing Triage will appear here."
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
                <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-5 py-3.5">Visit / Queue</th>
                    <th className="px-5 py-3.5">Patient & Alerts</th>
                    <th className="px-5 py-3.5">Department</th>
                    <th className="px-5 py-3.5">Stage</th>
                    <th className="px-5 py-3.5">Clinical Progress</th>
                    <th className="px-5 py-3.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {visits.map((v) => {
                    const qBadge = getQueueBadgeProps(v.queue_status);
                    const vBadge = getVisitBadgeProps(v.status);
                    return (
                      <tr key={v.id} className="hover:bg-slate-50/70">
                        <td className="px-5 py-3.5 text-xs">
                          <p className="font-mono font-semibold text-blue-700">{v.visit_no}</p>
                          <p className="font-mono text-[11px] text-slate-500">
                            {v.queue_number} · {v.visit_type}
                          </p>
                          <p className="text-[11px] text-slate-400">{formatDateTime(v.created_at)}</p>
                        </td>
                        <td className="px-5 py-3.5 text-xs">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Link
                              to={`/patients/${v.patient_id}`}
                              className="text-sm font-semibold text-slate-900 hover:text-blue-600"
                            >
                              {v.patient_name}
                            </Link>
                            {v.urgent_flagged && <StatusBadge label="Urgent" tone="red" />}
                            {Boolean(v.requires_clinical_followup) && (
                              <StatusBadge label="Clinical Follow-Up" tone="amber" />
                            )}
                          </div>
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
                          <p className="font-medium">{v.department_name || 'Unassigned'}</p>
                          <p className="text-slate-500">
                            {v.assigned_doctor_name ? `Dr. ${v.assigned_doctor_name}` : 'Clinician open'}
                          </p>
                        </td>
                        <td className="px-5 py-3.5">
                          <div className="flex flex-col items-start gap-1">
                            <StatusBadge label={qBadge.label} tone={qBadge.tone} />
                            <StatusBadge label={vBadge.label} tone={vBadge.tone} />
                            {v.consultation_clinical_status?.status && (
                              <ClinicalClearanceBadge status={v.consultation_clinical_status.status} />
                            )}
                          </div>
                        </td>
                        <td className="px-5 py-3.5 text-xs text-slate-600 space-y-0.5">
                          <p className="flex items-center gap-1">
                            <HeartPulse className="h-3.5 w-3.5 text-red-500" />
                            Triage: {formatNumber(v.triage_count)}
                          </p>
                          <p>
                            Notes: {formatNumber(v.consultation_count)} · Rx:{' '}
                            {formatNumber(v.prescription_count)} · Orders: {formatNumber(v.order_count)}
                          </p>
                        </td>
                        <td className="px-5 py-3.5 text-right">
                          <Link
                            to={`/doctor/visits/${v.id}`}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-blue-700"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            Open Consultation
                          </Link>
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

      {/* Module 6B & 6C: Virtual Consultation Queue */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Virtual Consultation Queue</h3>
            <p className="text-xs text-slate-500">Admit consented &amp; cleared virtual patients, start/end sessions, open telehealth room, and open clinical EMR.</p>
          </div>
          <span className="text-xs font-medium text-slate-500">{virtualRooms.length} room(s)</span>
        </div>
        {vcError && <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{vcError}</div>}
        {activeTelehealthRoom && (
          <LiveKitTelehealthRoom
            room={activeTelehealthRoom}
            role="doctor"
            onRequestToken={requestDoctorLiveKitToken}
            onListMessages={listDoctorRoomMessages}
            onSendMessage={sendDoctorRoomMessage}
            onListDocuments={listDoctorRoomDocuments}
            onUploadDocument={uploadDoctorRoomDocument}
            onDownloadDocument={downloadDoctorRoomDocument}
            onEndConsultation={async (roomId) => {
              try {
                setVcError('');
                await transitionDoctorVirtualRoom(roomId, 'end');
                setActiveTelehealthRoom(null);
                await loadQueue();
              } catch (err) {
                setVcError(err?.response?.data?.error?.message || 'Cannot end consultation.');
              }
            }}
            onLeave={() => setActiveTelehealthRoom(null)}
          />
        )}
        {virtualRooms.length === 0 ? (
          <p className="text-xs text-slate-400">No virtual consultation rooms assigned.</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {virtualRooms.map((vr) => (
              <div key={vr.id} className="py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div>
                  <span className="font-semibold text-slate-900">{vr.patient_name}</span>{' '}
                  <span className="font-mono text-slate-500">({vr.appointment_no})</span>
                  <div className="text-slate-500">
                    {vr.appointment_date} {String(vr.appointment_time || '').slice(0, 5)} · {vr.service_name} · Status: <strong>{vr.status}</strong> · Consent: <strong>{vr.consent_status}</strong> · Payment: <strong>{vr.payment_cleared ? 'Cleared' : vr.payment_status}</strong>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {vr.status === 'waiting' && (
                    <>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            setVcError('');
                            await transitionDoctorVirtualRoom(vr.id, 'admit');
                            await loadQueue();
                          } catch (err) {
                            setVcError(err?.response?.data?.error?.message || 'Cannot admit patient.');
                          }
                        }}
                        className="rounded bg-emerald-600 px-2.5 py-1 font-medium text-white"
                      >
                        Admit
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            setVcError('');
                            await transitionDoctorVirtualRoom(vr.id, 'reject', 'Rejected by clinician');
                            await loadQueue();
                          } catch (err) {
                            setVcError(err?.response?.data?.error?.message || 'Cannot reject patient.');
                          }
                        }}
                        className="rounded border border-rose-300 px-2.5 py-1 text-rose-700"
                      >
                        Reject
                      </button>
                    </>
                  )}
                  {vr.status === 'admitted' && (
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          setVcError('');
                          await transitionDoctorVirtualRoom(vr.id, 'start');
                          await loadQueue();
                        } catch (err) {
                          setVcError(err?.response?.data?.error?.message || 'Cannot start consultation.');
                        }
                      }}
                      className="rounded bg-blue-600 px-2.5 py-1 font-medium text-white"
                    >
                      Start Consultation
                    </button>
                  )}
                  {vr.status === 'in_progress' && (
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          setVcError('');
                          await transitionDoctorVirtualRoom(vr.id, 'end');
                          await loadQueue();
                        } catch (err) {
                          setVcError(err?.response?.data?.error?.message || 'Cannot end consultation.');
                        }
                      }}
                      className="rounded bg-slate-800 px-2.5 py-1 font-medium text-white"
                    >
                      End Consultation
                    </button>
                  )}
                  {['waiting', 'admitted', 'in_progress'].includes(vr.status) && (
                    <button
                      type="button"
                      onClick={() => {
                        setVcError('');
                        setActiveTelehealthRoom(vr);
                      }}
                      className="rounded bg-indigo-600 px-2.5 py-1 font-medium text-white"
                    >
                      Open Telehealth Room
                    </button>
                  )}
                  {vr.visit_id && (
                    <Link
                      to={`/doctor/visits/${vr.visit_id}`}
                      className="rounded border border-slate-300 px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Open EMR
                    </Link>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
