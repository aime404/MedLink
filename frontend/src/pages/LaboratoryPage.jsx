import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  FlaskConical,
  RefreshCw,
  ScanLine,
  Search,
  ShieldAlert,
  TestTube2,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasPermission } from '../utils/permissions';
import {
  getDiagnosticsDashboard,
  listImagingOrders,
  listLabOrders,
} from '../services/diagnosticsService';
import StatCard from '../components/common/StatCard';
import PortalWelcomeHeader from '../components/common/PortalWelcomeHeader';
import StatusBadge from '../components/common/StatusBadge';
import PaymentGateBadge from '../components/common/PaymentGateBadge';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import EmptyState from '../components/common/EmptyState';
import Pagination from '../components/common/Pagination';
import { formatDateTime, formatNumber } from '../utils/formatters';
import {
  getAbnormalFlagBadgeProps,
  getPriorityBadgeProps,
  getWorkflowStageBadgeProps,
} from '../utils/diagnosticsHelpers';

function getApiErrorMessage(err, fallback) {
  return err?.response?.data?.error?.message || err?.message || fallback;
}

export default function LaboratoryPage({ defaultModality = 'lab' }) {
  const { user } = useAuth();
  const canViewLab = hasPermission(user, 'lab.view');
  const canViewImaging = hasPermission(user, 'imaging.view');
  const canMutateLab =
    hasPermission(user, 'lab.specimen') ||
    hasPermission(user, 'lab.result') ||
    hasPermission(user, 'lab.verify') ||
    hasPermission(user, 'lab.release');
  const canMutateImaging =
    hasPermission(user, 'imaging.report') || hasPermission(user, 'imaging.verify');

  const initialTab =
    defaultModality === 'imaging' && canViewImaging
      ? 'imaging'
      : canViewLab
        ? 'lab'
        : 'imaging';

  const [modality, setModality] = useState(initialTab);
  const [dashboard, setDashboard] = useState(null);
  const [orders, setOrders] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 20, total: 0, total_pages: 1 });

  const [search, setSearch] = useState('');
  const [priority, setPriority] = useState('');
  const [stageFilter, setStageFilter] = useState('');
  const [openOnly, setOpenOnly] = useState(false);
  const [page, setPage] = useState(1);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (defaultModality === 'imaging' && canViewImaging) {
      setModality('imaging');
      setPage(1);
    } else if (defaultModality === 'lab' && canViewLab) {
      setModality('lab');
      setPage(1);
    }
  }, [defaultModality, canViewLab, canViewImaging]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const fetchOrders = modality === 'imaging' ? listImagingOrders : listLabOrders;
      const [dash, listData] = await Promise.all([
        getDiagnosticsDashboard(),
        fetchOrders({
          search: search.trim() || undefined,
          priority: priority || undefined,
          workflow_stage: !openOnly && stageFilter ? stageFilter : undefined,
          open_only: openOnly ? '1' : undefined,
          page,
          limit: 20,
        }),
      ]);
      setDashboard(dash);
      setOrders(listData?.orders || []);
      if (listData?.pagination) setPagination(listData.pagination);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load diagnostic orders queue.'));
    } finally {
      setLoading(false);
    }
  }, [modality, search, priority, stageFilter, openOnly, page]);

  useEffect(() => {
    const timer = setTimeout(loadData, search.trim() ? 220 : 0);
    return () => clearTimeout(timer);
  }, [loadData, search]);

  const labStats = dashboard?.lab || {};
  const imgStats = dashboard?.imaging || {};
  const isReadOnlyMode = modality === 'lab' ? !canMutateLab : !canMutateImaging;

  return (
    <div className="space-y-6">
      <PortalWelcomeHeader
        eyebrow={modality === 'imaging' ? 'Radiology Portal · Imaging Operations' : 'Diagnostics Portal · Laboratory'}
        title={modality === 'imaging' ? 'Imaging & Radiology Workstation' : 'Laboratory & Diagnostics Workstation'}
        subtitle={
          modality === 'imaging'
            ? 'Schedule radiology exams, attach imaging studies, record findings and impressions, and verify/release imaging reports.'
            : 'Manage ordered laboratory tests, specimen collection & rejection, result entry, verification, and release.'
        }
        user={user}
        actions={
          <button
            type="button"
            onClick={loadData}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg bg-[#1677F2] px-3.5 py-2 text-sm font-semibold text-white hover:bg-[#1262CA] disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        }
      />

      {modality === 'imaging' && (
        <div className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-600 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
          <ScanLine className="h-4 w-4 shrink-0 text-[#1677F2] mt-0.5" />
          <span>
            <strong className="font-semibold text-[#0B1F3A]">Imaging Storage Mode:</strong> Radiology attachments (PNG/JPEG/PDF/DICOM files) are stored via MEDLINK Patient Documents. External PACS / DICOMweb server streaming is not connected in this environment.
          </span>
        </div>
      )}

      {isReadOnlyMode && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          <ShieldAlert className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
          <span>
            Read-only diagnostic oversight mode: your role holds view permissions without specimen, result-entry, or verification mutation grants.
          </span>
        </div>
      )}

      {/* KPIs */}
      {modality === 'lab' ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard
            label="Pending Lab Orders"
            value={formatNumber(labStats.pending_orders || 0)}
            subtitle={`${formatNumber(labStats.urgent_open || 0)} Urgent / STAT open`}
            icon={Clock}
            tone="amber"
          />
          <StatCard
            label="Specimens Collected"
            value={formatNumber(labStats.specimen_collected || 0)}
            subtitle={`${formatNumber(labStats.specimen_rejected || 0)} rejected pending re-collect`}
            icon={TestTube2}
            tone="blue"
          />
          <StatCard
            label="Draft / Awaiting Verify"
            value={formatNumber(labStats.draft_results || 0)}
            subtitle={`${formatNumber(labStats.verified_pending_release || 0)} verified awaiting release`}
            icon={FlaskConical}
            tone="indigo"
          />
          <StatCard
            label="Released Lab Reports"
            value={formatNumber(labStats.released_total || 0)}
            subtitle="Visible in doctor & patient history"
            icon={CheckCircle2}
            tone="emerald"
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatCard
            label="Pending Imaging"
            value={formatNumber(imgStats.pending_orders || 0)}
            subtitle={`${formatNumber(imgStats.urgent_open || 0)} Urgent / STAT open`}
            icon={Clock}
            tone="amber"
          />
          <StatCard
            label="Scheduled Exams"
            value={formatNumber(imgStats.scheduled || 0)}
            subtitle="Ready for imaging execution"
            icon={ScanLine}
            tone="blue"
          />
          <StatCard
            label="Draft Findings"
            value={formatNumber(imgStats.draft_reports || 0)}
            subtitle={`${formatNumber(imgStats.verified_pending_release || 0)} verified awaiting release`}
            icon={ClipboardCheck}
            tone="indigo"
          />
          <StatCard
            label="Released Reports"
            value={formatNumber(imgStats.released_total || 0)}
            subtitle="Available to ordering clinicians"
            icon={CheckCircle2}
            tone="emerald"
          />
        </div>
      )}

      {/* Modality Switcher (when caller has both permissions) */}
      {canViewLab && canViewImaging && (
        <div className="border-b border-slate-200 flex flex-wrap items-center gap-6">
          <button
            type="button"
            onClick={() => {
              setModality('lab');
              setStageFilter('');
              setPage(1);
            }}
            className={`pb-3 text-sm font-semibold border-b-2 transition-colors inline-flex items-center gap-1.5 ${
              modality === 'lab'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
          >
            <FlaskConical className="h-4 w-4" />
            Laboratory Queue
          </button>
          <button
            type="button"
            onClick={() => {
              setModality('imaging');
              setStageFilter('');
              setPage(1);
            }}
            className={`pb-3 text-sm font-semibold border-b-2 transition-colors inline-flex items-center gap-1.5 ${
              modality === 'imaging'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
          >
            <ScanLine className="h-4 w-4" />
            Imaging & Radiology Queue
          </button>
        </div>
      )}

      {/* Search & Filters */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder={
              modality === 'lab'
                ? 'Search Patient, Visit #, Accession #, Test, or Doctor...'
                : 'Search Patient, Visit #, Imaging Exam, or Doctor...'
            }
            className="block w-full rounded-lg border border-slate-300 py-2 pl-10 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter by priority"
            value={priority}
            onChange={(e) => {
              setPriority(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700"
          >
            <option value="">All Priorities</option>
            <option value="stat">STAT</option>
            <option value="urgent">Urgent</option>
            <option value="routine">Routine</option>
          </select>

          <select
            aria-label="Filter by workflow stage"
            value={stageFilter}
            disabled={openOnly}
            onChange={(e) => {
              setStageFilter(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 disabled:opacity-50"
          >
            <option value="">All Workflow Stages</option>
            <option value="pending">Pending Intake</option>
            {modality === 'lab' ? (
              <>
                <option value="specimen_collected">Specimen Collected</option>
                <option value="specimen_rejected">Specimen Rejected</option>
              </>
            ) : (
              <option value="scheduled">Scheduled</option>
            )}
            <option value="draft_result">Draft Result</option>
            <option value="verified">Verified</option>
            <option value="released">Released</option>
          </select>

          <label className="flex items-center gap-1.5 text-xs font-medium text-slate-700 px-2">
            <input
              type="checkbox"
              checked={openOnly}
              onChange={(e) => {
                setOpenOnly(e.target.checked);
                setPage(1);
              }}
              className="h-4 w-4 rounded border-slate-300 text-blue-600"
            />
            Open Only
          </label>
        </div>
      </div>

      {/* Queue Table */}
      {error ? (
        <ErrorState title="Could not load order queue" message={error} onRetry={loadData} />
      ) : loading ? (
        <div className="rounded-xl border border-slate-200 bg-white py-14">
          <LoadingSpinner label={`Loading ${modality === 'imaging' ? 'imaging' : 'laboratory'} queue...`} />
        </div>
      ) : orders.length === 0 ? (
        <EmptyState
          title={`No ${modality === 'imaging' ? 'imaging' : 'laboratory'} orders found`}
          description="Service orders placed during Doctor Consultations appear here automatically."
        />
      ) : (
        <div className="rounded-xl border border-slate-200 bg-white shadow-xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-4 py-3">Patient & Visit</th>
                  <th className="px-4 py-3">Requested Test / Exam</th>
                  <th className="px-4 py-3">Priority</th>
                  <th className="px-4 py-3">{modality === 'lab' ? 'Specimen' : 'Schedule'}</th>
                  <th className="px-4 py-3">Workflow Stage</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {orders.map((o) => {
                  const pBadge = getPriorityBadgeProps(o.priority);
                  const wBadge = getWorkflowStageBadgeProps(o.workflow_stage);
                  const fBadge = o.abnormal_flag && o.abnormal_flag !== 'normal'
                    ? getAbnormalFlagBadgeProps(o.abnormal_flag)
                    : null;
                  const targetPath =
                    modality === 'imaging'
                      ? `/imaging/orders/${o.id}`
                      : `/laboratory/orders/${o.id}`;

                  return (
                    <tr key={o.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3">
                        <p className="font-semibold text-slate-900">
                          <Link to={`/patients/${o.patient_id}`} className="hover:text-blue-600 hover:underline">
                            {o.patient_name}
                          </Link>
                        </p>
                        <p className="text-xs text-slate-500">
                          {o.patient_no} · Visit {o.visit_no}
                        </p>
                        {o.patient_allergies && (
                          <span className="mt-1 inline-flex items-center gap-1 rounded bg-red-50 px-1.5 py-0.5 text-[11px] font-medium text-red-700 border border-red-200">
                            <AlertTriangle className="h-3 w-3" />
                            Allergy: {o.patient_allergies}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-semibold text-slate-900">{o.service_name}</p>
                        <p className="text-xs text-slate-500">
                          {o.rhic_code} · By {o.ordered_by_name || 'Doctor'} · {formatDateTime(o.created_at)}
                        </p>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <StatusBadge label={pBadge.label} tone={pBadge.tone} />
                      </td>
                      <td className="px-4 py-3 text-xs">
                        {modality === 'lab' ? (
                          o.accession_no ? (
                            <div>
                              <p className="font-mono font-semibold text-slate-800">{o.accession_no}</p>
                              <p className="text-slate-500">
                                {o.specimen_type} ({o.collection_status})
                              </p>
                            </div>
                          ) : (
                            <span className="text-slate-400">Not collected</span>
                          )
                        ) : o.scheduled_for ? (
                          <span className="text-slate-700">{formatDateTime(o.scheduled_for)}</span>
                        ) : (
                          <span className="text-slate-400">Unscheduled</span>
                        )}
                      </td>
                      <td className="px-4 py-3 space-y-1">
                        <div>
                          <StatusBadge label={wBadge.label} tone={wBadge.tone} />
                        </div>
                        {o.payment_gate_enforced && (
                          <div>
                            <PaymentGateBadge status={o.payment_gate_status} />
                          </div>
                        )}
                        {fBadge && (
                          <div>
                            <StatusBadge label={`Flag: ${fBadge.label}`} tone={fBadge.tone} />
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <Link
                          to={targetPath}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
                        >
                          {o.workflow_stage === 'released' ? 'View Report' : 'Open Workspace'}
                        </Link>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="border-t border-slate-200 px-4 py-3">
            <Pagination
              page={pagination.page}
              limit={pagination.limit}
              totalPages={pagination.total_pages}
              total={pagination.total}
              onPageChange={setPage}
            />
          </div>
        </div>
      )}
    </div>
  );
}
