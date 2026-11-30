import { useCallback, useEffect, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  Edit3,
  Eye,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Search,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasPermission, hasRole } from '../utils/permissions';
import {
  DEPARTMENT_TYPES,
  createDepartment,
  getDepartmentById,
  listDepartments,
  updateDepartment,
  updateDepartmentStatus,
} from '../services/departmentsService';
import { normalizeApiError } from '../services/apiClient';
import { formatNumber } from '../utils/formatters';
import StatCard from '../components/common/StatCard';
import StatusBadge from '../components/common/StatusBadge';
import LoadingSpinner from '../components/common/LoadingSpinner';
import ErrorState from '../components/common/ErrorState';
import EmptyState from '../components/common/EmptyState';
import ConfirmationModal from '../components/common/ConfirmationModal';

const TYPE_TONES = {
  clinical: 'blue',
  lab: 'indigo',
  imaging: 'amber',
  pharmacy: 'active',
  admin: 'inactive',
};

export default function DepartmentsPage() {
  const { user } = useAuth();
  const isAdmin = hasRole(user, 'admin');
  const canViewDetails = hasPermission(user, 'users.view');

  // Filter state
  const [filters, setFilters] = useState({ search: '', type: '', is_active: '' });
  const [draftSearch, setDraftSearch] = useState('');
  const [draftType, setDraftType] = useState('');
  const [draftStatus, setDraftStatus] = useState('');

  // List state
  const [departments, setDepartments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [successNotice, setSuccessNotice] = useState(null);

  // Create / Edit modal state
  const [formOpen, setFormOpen] = useState(false);
  const [editingDept, setEditingDept] = useState(null);
  const [formName, setFormName] = useState('');
  const [formType, setFormType] = useState('clinical');
  const [formFieldError, setFormFieldError] = useState(null);
  const [formApiError, setFormApiError] = useState(null);
  const [formSubmitting, setFormSubmitting] = useState(false);

  // Detail modal state
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(null);
  const [detailDept, setDetailDept] = useState(null);

  // Status confirmation modal state
  const [statusTarget, setStatusTarget] = useState(null);
  const [statusSubmitting, setStatusSubmitting] = useState(false);
  const [statusError, setStatusError] = useState(null);

  const loadDepartments = useCallback(async (activeFilters) => {
    setLoading(true);
    setError(null);
    try {
      const result = await listDepartments(activeFilters);
      setDepartments(result?.departments || []);
    } catch (err) {
      setError(normalizeApiError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDepartments(filters);
  }, [filters, loadDepartments]);

  const handleApplyFilters = (e) => {
    e.preventDefault();
    setFilters({
      search: draftSearch.trim(),
      type: draftType,
      is_active: draftStatus,
    });
  };

  const handleResetFilters = () => {
    setDraftSearch('');
    setDraftType('');
    setDraftStatus('');
    setFilters({ search: '', type: '', is_active: '' });
  };

  // Create / Edit handlers
  const openCreateModal = () => {
    setEditingDept(null);
    setFormName('');
    setFormType('clinical');
    setFormFieldError(null);
    setFormApiError(null);
    setFormOpen(true);
  };

  const openEditModal = (dept) => {
    setEditingDept(dept);
    setFormName(dept.name);
    setFormType(dept.type);
    setFormFieldError(null);
    setFormApiError(null);
    setFormOpen(true);
  };

  const handleFormSubmit = async (e) => {
    e.preventDefault();
    setFormFieldError(null);
    setFormApiError(null);

    const cleanedName = formName.trim();
    if (cleanedName.length < 2 || cleanedName.length > 100) {
      setFormFieldError('Department name must be between 2 and 100 characters.');
      return;
    }
    if (!DEPARTMENT_TYPES.includes(formType)) {
      setFormFieldError('Select a valid department type.');
      return;
    }

    setFormSubmitting(true);
    try {
      if (editingDept) {
        const updated = await updateDepartment(editingDept.id, {
          name: cleanedName,
          type: formType,
        });
        setSuccessNotice(`Department "${updated.name}" updated successfully.`);
      } else {
        const created = await createDepartment({
          name: cleanedName,
          type: formType,
        });
        setSuccessNotice(`Department "${created.name}" created successfully.`);
      }
      setFormOpen(false);
      await loadDepartments(filters);
    } catch (err) {
      const normalized = normalizeApiError(err);
      setFormApiError(normalized.message);
    } finally {
      setFormSubmitting(false);
    }
  };

  // Detail modal handler
  const openDetailModal = async (deptId) => {
    setDetailOpen(true);
    setDetailLoading(true);
    setDetailError(null);
    setDetailDept(null);
    try {
      const detail = await getDepartmentById(deptId);
      setDetailDept(detail);
    } catch (err) {
      setDetailError(normalizeApiError(err));
    } finally {
      setDetailLoading(false);
    }
  };

  // Status toggle handler
  const handleConfirmStatusChange = async (reason) => {
    if (!statusTarget) return;
    setStatusSubmitting(true);
    setStatusError(null);
    const nextActive = !statusTarget.is_active;
    try {
      const updated = await updateDepartmentStatus(statusTarget.id, {
        is_active: nextActive,
        reason,
      });
      setSuccessNotice(
        `Department "${updated.name}" ${updated.is_active ? 'activated' : 'deactivated'} successfully.`
      );
      setStatusTarget(null);
      await loadDepartments(filters);
    } catch (err) {
      setStatusError(normalizeApiError(err).message);
    } finally {
      setStatusSubmitting(false);
    }
  };

  const activeCount = departments.filter((d) => d.is_active).length;
  const inactiveCount = departments.length - activeCount;
  const totalStaff = departments.reduce((sum, d) => sum + (d.stats?.staff_count || 0), 0);
  const hasStats = departments.some((d) => Boolean(d.stats));

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-bold text-slate-900">Department Management</h2>
          <p className="mt-1 text-sm text-slate-600">
            Configure hospital clinical, diagnostic, pharmacy, and administrative departments.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => loadDepartments(filters)}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 transition-colors"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {isAdmin && (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-blue-700 transition-colors"
            >
              <Plus className="h-4 w-4" />
              Add Department
            </button>
          )}
        </div>
      </div>

      {/* Success Banner */}
      {successNotice && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
            <span>{successNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessNotice(null)}
            aria-label="Dismiss notification"
            className="rounded p-1 text-emerald-700 hover:bg-emerald-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Summary KPIs */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          label="Matching Departments"
          value={formatNumber(departments.length)}
          icon={Building2}
          tone="blue"
        />
        <StatCard
          label="Active Departments"
          value={formatNumber(activeCount)}
          icon={CheckCircle2}
          tone="emerald"
        />
        <StatCard
          label="Inactive Departments"
          value={formatNumber(inactiveCount)}
          icon={Power}
          tone="slate"
        />
        <StatCard
          label="Assigned Staff"
          value={hasStats ? formatNumber(totalStaff) : '—'}
          sublabel={hasStats ? 'Across matching departments' : 'Requires users.view or reports.view'}
          icon={Users}
          tone="indigo"
        />
      </div>

      {/* Search & Filter Bar */}
      <form
        onSubmit={handleApplyFilters}
        className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="relative">
            <label htmlFor="dept-search" className="block text-xs font-medium text-slate-600">
              Search Name
            </label>
            <div className="relative mt-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                id="dept-search"
                type="text"
                maxLength={100}
                value={draftSearch}
                onChange={(e) => setDraftSearch(e.target.value)}
                placeholder="e.g. Laboratory, OPD..."
                className="block w-full rounded-lg border border-slate-300 py-1.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>

          <div>
            <label htmlFor="dept-type" className="block text-xs font-medium text-slate-600">
              Department Type
            </label>
            <select
              id="dept-type"
              value={draftType}
              onChange={(e) => setDraftType(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">All types</option>
              {DEPARTMENT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t.charAt(0).toUpperCase() + t.slice(1)}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="dept-status" className="block text-xs font-medium text-slate-600">
              Status
            </label>
            <select
              id="dept-status"
              value={draftStatus}
              onChange={(e) => setDraftStatus(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">All statuses</option>
              <option value="true">Active</option>
              <option value="false">Inactive</option>
            </select>
          </div>

          <div className="flex items-end gap-2">
            <button
              type="submit"
              className="flex-1 rounded-lg bg-blue-600 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-blue-700 transition-colors"
            >
              Filter
            </button>
            <button
              type="button"
              onClick={handleResetFilters}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 transition-colors"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset
            </button>
          </div>
        </div>
      </form>

      {/* Content Area */}
      {loading && departments.length === 0 ? (
        <LoadingSpinner label="Loading hospital departments..." />
      ) : error ? (
        <ErrorState
          title="Unable to Load Departments"
          message={error.message}
          onRetry={() => loadDepartments(filters)}
        />
      ) : departments.length === 0 ? (
        <EmptyState
          title="No departments found"
          description="No departments match your current search or filter criteria."
          icon={Building2}
        />
      ) : (
        <section className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50">
                <tr className="text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <th className="px-5 py-3">Department</th>
                  <th className="px-5 py-3">Type</th>
                  <th className="px-5 py-3">Status</th>
                  {hasStats && (
                    <>
                      <th className="px-5 py-3 text-right">Active / Total Staff</th>
                      <th className="px-5 py-3 text-right">Active Wards</th>
                      <th className="px-5 py-3 text-right">Appointments</th>
                    </>
                  )}
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {departments.map((dept) => (
                  <tr key={dept.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="px-5 py-3.5 font-semibold text-slate-900">{dept.name}</td>
                    <td className="px-5 py-3.5">
                      <StatusBadge
                        label={dept.type.charAt(0).toUpperCase() + dept.type.slice(1)}
                        tone={TYPE_TONES[dept.type] || 'blue'}
                      />
                    </td>
                    <td className="px-5 py-3.5">
                      <StatusBadge
                        label={dept.is_active ? 'Active' : 'Inactive'}
                        tone={dept.is_active ? 'active' : 'inactive'}
                      />
                    </td>
                    {hasStats && (
                      <>
                        <td className="px-5 py-3.5 text-right text-slate-700">
                          {dept.stats
                            ? `${formatNumber(dept.stats.active_staff_count)} / ${formatNumber(dept.stats.staff_count)}`
                            : '—'}
                        </td>
                        <td className="px-5 py-3.5 text-right text-slate-700">
                          {dept.stats ? formatNumber(dept.stats.ward_count) : '—'}
                        </td>
                        <td className="px-5 py-3.5 text-right text-slate-700">
                          {dept.stats ? formatNumber(dept.stats.appointment_count) : '—'}
                        </td>
                      </>
                    )}
                    <td className="px-5 py-3.5 text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        {canViewDetails && (
                          <button
                            type="button"
                            onClick={() => openDetailModal(dept.id)}
                            title="View department details and staff"
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span>View</span>
                          </button>
                        )}
                        {isAdmin && (
                          <>
                            <button
                              type="button"
                              onClick={() => openEditModal(dept)}
                              title="Edit department"
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-50 hover:border-blue-200"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                              <span>Edit</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setStatusError(null);
                                setStatusTarget(dept);
                              }}
                              title={dept.is_active ? 'Deactivate department' : 'Activate department'}
                              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                                dept.is_active
                                  ? 'border-red-200 bg-white text-red-600 hover:bg-red-50'
                                  : 'border-emerald-200 bg-white text-emerald-700 hover:bg-emerald-50'
                              }`}
                            >
                              <Power className="h-3.5 w-3.5" />
                              <span>{dept.is_active ? 'Deactivate' : 'Activate'}</span>
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Create / Edit Modal */}
      {formOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="dept-form-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px]"
            onClick={() => !formSubmitting && setFormOpen(false)}
            aria-hidden="true"
          />
          <div className="relative z-10 w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-4">
              <h3 id="dept-form-title" className="text-base font-semibold text-slate-900">
                {editingDept ? 'Edit Department' : 'Create Department'}
              </h3>
              <button
                type="button"
                disabled={formSubmitting}
                onClick={() => setFormOpen(false)}
                aria-label="Close modal"
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleFormSubmit} noValidate className="mt-4 space-y-4">
              {formApiError && (
                <div role="alert" className="rounded-lg bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
                  {formApiError}
                </div>
              )}

              <div>
                <label htmlFor="modal-dept-name" className="block text-sm font-medium text-slate-700">
                  Department Name
                </label>
                <input
                  id="modal-dept-name"
                  type="text"
                  maxLength={100}
                  value={formName}
                  onChange={(e) => {
                    setFormName(e.target.value);
                    if (formFieldError) setFormFieldError(null);
                  }}
                  disabled={formSubmitting}
                  placeholder="e.g. Pediatrics, Cardiology"
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                {formFieldError && <p className="mt-1 text-xs text-red-600">{formFieldError}</p>}
              </div>

              <div>
                <label htmlFor="modal-dept-type" className="block text-sm font-medium text-slate-700">
                  Department Type
                </label>
                <select
                  id="modal-dept-type"
                  value={formType}
                  onChange={(e) => setFormType(e.target.value)}
                  disabled={formSubmitting}
                  className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  {DEPARTMENT_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t.charAt(0).toUpperCase() + t.slice(1)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={formSubmitting}
                  onClick={() => setFormOpen(false)}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={formSubmitting}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
                >
                  {formSubmitting ? 'Saving...' : editingDept ? 'Save Changes' : 'Create Department'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Department Details & Assigned Staff Modal */}
      {detailOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="dept-detail-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
        >
          <div
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-[1px]"
            onClick={() => setDetailOpen(false)}
            aria-hidden="true"
          />
          <div className="relative z-10 max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-4">
              <h3 id="dept-detail-title" className="text-base font-semibold text-slate-900">
                {detailDept ? `${detailDept.name} — Department Details` : 'Department Details'}
              </h3>
              <button
                type="button"
                onClick={() => setDetailOpen(false)}
                aria-label="Close modal"
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4">
              {detailLoading ? (
                <LoadingSpinner label="Loading department details..." />
              ) : detailError ? (
                <ErrorState title="Unable to Load Details" message={detailError.message} />
              ) : detailDept ? (
                <div className="space-y-5">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge
                      label={detailDept.type.charAt(0).toUpperCase() + detailDept.type.slice(1)}
                      tone={TYPE_TONES[detailDept.type] || 'blue'}
                    />
                    <StatusBadge
                      label={detailDept.is_active ? 'Active' : 'Inactive'}
                      tone={detailDept.is_active ? 'active' : 'inactive'}
                    />
                  </div>

                  <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <div className="rounded-lg bg-slate-50 p-3">
                      <dt className="text-xs text-slate-500">Total Staff</dt>
                      <dd className="mt-1 text-lg font-bold text-slate-900">
                        {formatNumber(detailDept.stats?.staff_count)}
                      </dd>
                    </div>
                    <div className="rounded-lg bg-slate-50 p-3">
                      <dt className="text-xs text-slate-500">Active Staff</dt>
                      <dd className="mt-1 text-lg font-bold text-emerald-700">
                        {formatNumber(detailDept.stats?.active_staff_count)}
                      </dd>
                    </div>
                    <div className="rounded-lg bg-slate-50 p-3">
                      <dt className="text-xs text-slate-500">Active Wards</dt>
                      <dd className="mt-1 text-lg font-bold text-slate-900">
                        {formatNumber(detailDept.stats?.ward_count)}
                      </dd>
                    </div>
                    <div className="rounded-lg bg-slate-50 p-3">
                      <dt className="text-xs text-slate-500">Appointments</dt>
                      <dd className="mt-1 text-lg font-bold text-slate-900">
                        {formatNumber(detailDept.stats?.appointment_count)}
                      </dd>
                    </div>
                  </dl>

                  <div>
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                      Assigned Staff ({detailDept.staff?.length || 0})
                    </h4>
                    {!detailDept.staff || detailDept.staff.length === 0 ? (
                      <div className="mt-2">
                        <EmptyState
                          title="No staff assigned"
                          description="No staff members are currently assigned to this department."
                          icon={Users}
                        />
                      </div>
                    ) : (
                      <div className="mt-2 overflow-x-auto rounded-lg border border-slate-200">
                        <table className="min-w-full divide-y divide-slate-200 text-xs">
                          <thead className="bg-slate-50">
                            <tr className="text-left font-semibold uppercase text-slate-500">
                              <th className="px-3.5 py-2.5">Full Name</th>
                              <th className="px-3.5 py-2.5">Email</th>
                              <th className="px-3.5 py-2.5">Roles</th>
                              <th className="px-3.5 py-2.5">License</th>
                              <th className="px-3.5 py-2.5">Status</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {detailDept.staff.map((member) => (
                              <tr key={member.id}>
                                <td className="px-3.5 py-2.5 font-medium text-slate-900">
                                  {member.full_name}
                                </td>
                                <td className="px-3.5 py-2.5 text-slate-600">{member.email}</td>
                                <td className="px-3.5 py-2.5 capitalize text-slate-700">
                                  {member.roles?.join(', ') || '—'}
                                </td>
                                <td className="px-3.5 py-2.5 text-slate-600">
                                  {member.license_no || '—'}
                                </td>
                                <td className="px-3.5 py-2.5">
                                  <StatusBadge
                                    label={member.is_active ? 'Active' : 'Inactive'}
                                    tone={member.is_active ? 'active' : 'inactive'}
                                  />
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      )}

      {/* Activate / Deactivate Confirmation Modal */}
      <ConfirmationModal
        open={Boolean(statusTarget)}
        title={
          statusTarget?.is_active
            ? `Deactivate "${statusTarget?.name}"?`
            : `Activate "${statusTarget?.name}"?`
        }
        message={
          statusTarget?.is_active
            ? 'Deactivating this department marks it inactive without deleting historical records. You can reactivate it at any time.'
            : 'Activating this department makes it active again for hospital operations.'
        }
        confirmLabel={statusTarget?.is_active ? 'Deactivate Department' : 'Activate Department'}
        variant={statusTarget?.is_active ? 'danger' : 'primary'}
        showReasonInput
        loading={statusSubmitting}
        errorMessage={statusError}
        onConfirm={handleConfirmStatusChange}
        onCancel={() => {
          setStatusError(null);
          setStatusTarget(null);
        }}
      />
    </div>
  );
}
