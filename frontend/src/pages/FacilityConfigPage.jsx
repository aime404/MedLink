import React, { useEffect, useState, useCallback } from 'react';
import { Building2, BedDouble, MapPin, Pill, CheckCircle2, Users, ClipboardList, CreditCard } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasAnyPermission, hasPermission } from '../utils/permissions';
import * as facilityService from '../services/facilityService';
import { upsertTariff } from '../services/billingService';

const TABS = [
  { id: 'readiness', label: 'Operational Readiness', icon: CheckCircle2 },
  { id: 'profile', label: 'Facility Identity & Settings', icon: Building2 },
  { id: 'wards', label: 'Wards & Beds', icon: BedDouble },
  { id: 'locations', label: 'Locations & Equipment', icon: MapPin },
  { id: 'staff', label: 'Staff & Schedules', icon: Users },
  { id: 'services', label: 'Service Availability', icon: ClipboardList },
  { id: 'tariffs', label: 'Tariff Catalogue', icon: ClipboardList },
  { id: 'payments', label: 'Cashier & Payment Methods', icon: CreditCard },
  { id: 'pharmacy', label: 'Pharmacy Opening Stock', icon: Pill },
];

const STATUS_BADGE = {
  ready: 'bg-emerald-100 text-emerald-800',
  configured: 'bg-emerald-100 text-emerald-800',
  incomplete: 'bg-amber-100 text-amber-800',
  needs_verification: 'bg-blue-100 text-blue-800',
  blocked: 'bg-red-100 text-red-800',
  not_applicable: 'bg-slate-100 text-slate-600',
};

const STATUS_LABEL = {
  ready: 'Ready',
  configured: 'Configured',
  incomplete: 'Incomplete',
  needs_verification: 'Needs Verification',
  blocked: 'Blocked',
  not_applicable: 'Not Applicable',
};

const TAB_FALLBACK = {
  departments: 'services',
};

export default function FacilityConfigPage() {
  const { user } = useAuth();
  const [tab, setTab] = useState('readiness');
  const [readiness, setReadiness] = useState(null);
  const [profile, setProfile] = useState({
    code: '', name: '', facility_type: 'hospital', registration_no: '', phone: '', email: '',
    address: '', province: '', district: '', default_tariff_level: 1, operating_status: 'open', operating_hours: '24/7',
    admission_deposit_days: '', admission_deposit_service_id: '', bed_transfer_service_id: '',
  });
  const [wards, setWards] = useState([]);
  const [beds, setBeds] = useState([]);
  const [locations, setLocations] = useState([]);
  const [drugs, setDrugs] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [schedules, setSchedules] = useState([]);
  const [deptServices, setDeptServices] = useState([]);
  const [paymentMethods, setPaymentMethods] = useState([]);
  const [stores, setStores] = useState([]);
  const [unpricedInfo, setUnpricedInfo] = useState({ total_unpriced: 0, services: [] });
  const [departmentsList, setDepartmentsList] = useState([]);
  const [usersList, setUsersList] = useState([]);
  const [servicePickerResults, setServicePickerResults] = useState([]);
  const [serviceSearch, setServiceSearch] = useState('');
  const [tariffCatalog, setTariffCatalog] = useState({ tariff_groups: [], items: [], pagination: { page: 1, limit: 25, total: 0, total_pages: 1 } });
  const [tariffFilters, setTariffFilters] = useState({ search: '', service_type: '', missing_prices_only: false, tariff_group_id: 1, page: 1 });
  const [tariffEdit, setTariffEdit] = useState(null);
  const [editEntity, setEditEntity] = useState(null);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  const [wardForm, setWardForm] = useState({ ward_name: '', ward_type: 'General' });
  const [bedForm, setBedForm] = useState({ ward_id: '', bed_number: '', bed_type: 'standard', daily_rate: '15000', status: 'available' });
  const [locForm, setLocForm] = useState({ location_code: '', name: '', location_type: 'consultation_room', room_number: '', capacity: '1', equipment_ref: '', equipment_verified: false });
  const [drugForm, setDrugForm] = useState({ code: '', name: '', unit: 'tablet', unit_price: '0', stock_qty: '0', batch_number: '', expiry_date: '', reorder_level: '10' });
  const [storeForm, setStoreForm] = useState({ code: '', name: '', store_type: 'pharmacy' });
  const [assignForm, setAssignForm] = useState({ user_id: '', department_id: '', location_id: '', assignment_role: '' });
  const [schedForm, setSchedForm] = useState({ user_id: '', department_id: '', location_id: '', day_of_week: 'MON', shift_name: 'Day Shift', start_time: '08:00', end_time: '17:00', break_start: '12:30', break_end: '13:30' });
  const [dsForm, setDsForm] = useState({ department_id: '', service_id: '', location_id: '', is_active: true });
  const [equipment, setEquipment] = useState([]);
  const [eqForm, setEqForm] = useState({ equipment_code: '', name: '', equipment_type: 'clinical', department_id: '', location_id: '', operational_status: 'available' });

  const canManageFacility = hasPermission(user, 'facility.manage');
  const canManageWards = hasAnyPermission(user, ['admissions.manage', 'facility.manage']);
  const canManageStock = hasPermission(user, 'pharmacy.stock.manage');
  const canManageStaff = hasAnyPermission(user, ['facility.manage', 'hr.staff.manage']);
  const userRoles = Array.isArray(user?.roles) ? user.roles.map((r) => String(typeof r === 'string' ? r : r?.name).toLowerCase()) : [];
  const canEditTariffs = String(user?.role || '').toLowerCase() === 'admin' || userRoles.includes('admin') || userRoles.includes('director_of_finance');

  const loadAll = useCallback(async () => {
    try {
      setError('');
      const [r, prof, w, b, l, d, sa, ss, ds, pm, st, up, depts, usrs, eqList] = await Promise.all([
        facilityService.getOperationalReadiness().catch(() => null),
        facilityService.getFacilityProfile(),
        facilityService.listWards().catch(() => []),
        facilityService.listBeds().catch(() => []),
        facilityService.listLocations().catch(() => []),
        facilityService.listDrugs().catch(() => []),
        facilityService.listStaffAssignments().catch(() => []),
        facilityService.listStaffSchedules().catch(() => []),
        facilityService.listDepartmentServices().catch(() => []),
        facilityService.listPaymentMethods().catch(() => []),
        facilityService.listStores().catch(() => []),
        facilityService.listUnpricedServices().catch(() => ({ total_unpriced: 0, services: [] })),
        facilityService.listDepartments({ is_active: true }).catch(() => []),
        facilityService.listActiveUsers().catch(() => []),
        facilityService.listEquipment().catch(() => []),
      ]);
      setReadiness(r);
      if (prof?.facility) {
        setProfile({
          code: prof.facility.code || '',
          name: prof.facility.name || '',
          facility_type: prof.facility.facility_type || 'hospital',
          registration_no: prof.facility.registration_no || '',
          phone: prof.facility.phone || '',
          email: prof.facility.email || '',
          address: prof.facility.address || '',
          province: prof.facility.province || '',
          district: prof.facility.district || '',
          default_tariff_level: prof.facility.default_tariff_level || 1,
          operating_status: prof.facility.operating_status || 'open',
          operating_hours: prof.facility.operating_hours || '24/7',
          admission_deposit_days: prof.facility.admission_deposit_days ?? '',
          admission_deposit_service_id: prof.facility.admission_deposit_service_id ?? '',
          bed_transfer_service_id: prof.facility.bed_transfer_service_id ?? '',
          is_active: prof.facility.is_active !== 0,
        });
      }
      setWards(w);
      setBeds(b);
      setLocations(l);
      setDrugs(d);
      setAssignments(sa);
      setSchedules(ss);
      setDeptServices(ds);
      setPaymentMethods(pm);
      setStores(st);
      setUnpricedInfo(up);
      setDepartmentsList(depts);
      setUsersList(usrs);
      setEquipment(eqList || []);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to load facility configuration.');
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (tab !== 'services') return;
    facilityService.listServicesCatalog({ search: serviceSearch, limit: 25 })
      .then((res) => setServicePickerResults(res.items || []))
      .catch(() => setServicePickerResults([]));
  }, [tab, serviceSearch]);

  useEffect(() => {
    if (tab !== 'tariffs') return;
    facilityService.listServicesCatalog({
      search: tariffFilters.search,
      serviceType: tariffFilters.service_type,
      missingPricesOnly: tariffFilters.missing_prices_only,
      tariffGroupId: tariffFilters.tariff_group_id || 1,
      page: tariffFilters.page,
      limit: 25,
    })
      .then((res) => setTariffCatalog(res))
      .catch(() => {});
  }, [tab, tariffFilters]);

  async function saveTariffEdit(e) {
    e.preventDefault();
    if (!tariffEdit || !tariffEdit.confirmed) return;
    try {
      setError('');
      const payload = {
        service_id: tariffEdit.service.id,
        tariff_group_id: Number(tariffFilters.tariff_group_id || 1),
        reason: tariffEdit.reason || undefined,
      };
      if (tariffEdit.editL1 && tariffEdit.price_level1 !== '') payload.price_level1 = Number(tariffEdit.price_level1);
      if (tariffEdit.editL2 && tariffEdit.price_level2 !== '') payload.price_level2 = Number(tariffEdit.price_level2);
      if (tariffEdit.editL3 && tariffEdit.price_level3 !== '') payload.price_level3 = Number(tariffEdit.price_level3);
      await upsertTariff(payload);
      setFeedback(`Updated tariff for ${tariffEdit.service.rhic_code} (${tariffEdit.service.name}).`);
      setTariffEdit(null);
      const res = await facilityService.listServicesCatalog({
        search: tariffFilters.search,
        serviceType: tariffFilters.service_type,
        missingPricesOnly: tariffFilters.missing_prices_only,
        tariffGroupId: tariffFilters.tariff_group_id || 1,
        page: tariffFilters.page,
        limit: 25,
      });
      setTariffCatalog(res);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to save tariff price.');
    }
  }

  async function saveEntityEdit(e) {
    e.preventDefault();
    if (!editEntity) return;
    try {
      setError('');
      const { kind, id, form } = editEntity;
      if (kind === 'ward') {
        await facilityService.updateWard(id, { ward_name: form.ward_name, ward_type: form.ward_type, is_active: form.is_active });
      } else if (kind === 'bed') {
        await facilityService.updateBed(id, { bed_number: form.bed_number, bed_type: form.bed_type, daily_rate: Number(form.daily_rate || 0), status: form.status });
      } else if (kind === 'location') {
        await facilityService.updateLocation(id, { name: form.name, room_number: form.room_number, equipment_ref: form.equipment_ref, equipment_verified: form.equipment_verified, operational_status: form.operational_status });
      } else if (kind === 'store') {
        await facilityService.updateStore(id, { name: form.name, store_type: form.store_type, is_active: form.is_active });
      }
      setFeedback(`Updated ${kind} configuration.`);
      setEditEntity(null);
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to save configuration changes.');
    }
  }

  async function toggleWardActive(w) {
    try {
      setError('');
      await facilityService.updateWard(w.id, { is_active: !w.is_active });
      setFeedback(`Ward "${w.ward_name}" ${w.is_active ? 'deactivated' : 'activated'}.`);
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to update ward.');
    }
  }

  async function toggleLocationVerify(l) {
    try {
      setError('');
      await facilityService.updateLocation(l.id, { equipment_verified: !l.equipment_verified });
      setFeedback(`Location "${l.name}" equipment ${l.equipment_verified ? 'marked unverified' : 'verified'}.`);
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to update location.');
    }
  }

  async function toggleStoreActive(s) {
    try {
      setError('');
      await facilityService.updateStore(s.id, { is_active: !s.is_active });
      setFeedback(`Store "${s.name}" ${s.is_active ? 'deactivated' : 'activated'}.`);
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to update store.');
    }
  }

  async function toggleAssignmentActive(a) {
    try {
      setError('');
      await facilityService.updateStaffAssignment(a.id, { is_active: !a.is_active });
      setFeedback(`Staff assignment ${a.is_active ? 'deactivated' : 'activated'}.`);
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to update assignment.');
    }
  }

  async function toggleScheduleActive(s) {
    try {
      setError('');
      await facilityService.updateStaffSchedule(s.id, { is_active: !s.is_active });
      setFeedback(`Schedule ${s.is_active ? 'deactivated' : 'activated'}.`);
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to update schedule.');
    }
  }

  async function toggleDeptServiceActive(ds) {
    try {
      setError('');
      await facilityService.updateDepartmentService(ds.id, { is_active: !ds.is_active });
      setFeedback(`Service mapping ${ds.is_active ? 'deactivated' : 'activated'}.`);
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to update service mapping.');
    }
  }

  async function saveProfile(e) {
    e.preventDefault();
    try {
      setError('');
      await facilityService.upsertFacilityProfile({ ...profile, default_tariff_level: Number(profile.default_tariff_level) });
      setFeedback('Facility identity and operational settings saved.');
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to save facility profile.');
    }
  }

  async function addStore(e) {
    e.preventDefault();
    try {
      setError('');
      await facilityService.createStore(storeForm);
      setFeedback('Pharmacy / clinical store created.');
      setStoreForm({ code: '', name: '', store_type: 'pharmacy' });
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to create store.');
    }
  }

  async function addWard(e) {
    e.preventDefault();
    try {
      setError('');
      await facilityService.createWard(wardForm);
      setWardForm({ ward_name: '', ward_type: 'General' });
      setFeedback('Ward created.');
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to create ward.');
    }
  }

  async function addBed(e) {
    e.preventDefault();
    try {
      setError('');
      await facilityService.createBed({ ...bedForm, ward_id: Number(bedForm.ward_id), daily_rate: Number(bedForm.daily_rate || 0) });
      setBedForm({ ward_id: bedForm.ward_id, bed_number: '', bed_type: 'standard', daily_rate: '15000', status: 'available' });
      setFeedback('Bed created.');
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to create bed.');
    }
  }

  async function changeBedStatus(bedId, status) {
    try {
      setError('');
      await facilityService.updateBed(bedId, { status });
      setFeedback(`Bed status updated to ${status}.`);
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to update bed status.');
    }
  }

  async function addLocation(e) {
    e.preventDefault();
    try {
      setError('');
      await facilityService.createLocation({ ...locForm, capacity: Number(locForm.capacity || 1) });
      setLocForm({ location_code: '', name: '', location_type: 'consultation_room', room_number: '', capacity: '1', equipment_ref: '', equipment_verified: false });
      setFeedback('Service location created.');
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to create location.');
    }
  }

  async function addEquipment(e) {
    e.preventDefault();
    try {
      setError('');
      await facilityService.createEquipment({
        ...eqForm,
        facility_id: readiness?.validation_issues?.facility_id || undefined,
        department_id: eqForm.department_id ? Number(eqForm.department_id) : null,
        location_id: eqForm.location_id ? Number(eqForm.location_id) : null,
      });
      setEqForm({ equipment_code: '', name: '', equipment_type: 'clinical', department_id: '', location_id: '', operational_status: 'available' });
      setFeedback('Hospital equipment registered.');
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to register equipment.');
    }
  }

  async function setEquipmentStatus(eqId, operational_status) {
    try {
      setError('');
      await facilityService.updateEquipment(eqId, { operational_status });
      setFeedback(`Equipment status updated to ${operational_status}.`);
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to update equipment status.');
    }
  }

  async function addDrug(e) {
    e.preventDefault();
    try {
      setError('');
      await facilityService.createDrug({ ...drugForm, unit_price: Number(drugForm.unit_price || 0), stock_qty: Number(drugForm.stock_qty || 0), reorder_level: Number(drugForm.reorder_level || 10) });
      setDrugForm({ code: '', name: '', unit: 'tablet', unit_price: '0', stock_qty: '0', batch_number: '', expiry_date: '', reorder_level: '10' });
      setFeedback('Drug inventory item configured.');
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to configure drug.');
    }
  }

  async function addAssignment(e) {
    e.preventDefault();
    try {
      setError('');
      await facilityService.createStaffAssignment({
        user_id: Number(assignForm.user_id),
        department_id: Number(assignForm.department_id),
        location_id: assignForm.location_id ? Number(assignForm.location_id) : null,
        assignment_role: assignForm.assignment_role,
      });
      setAssignForm({ user_id: '', department_id: '', location_id: '', assignment_role: '' });
      setFeedback('Staff assignment saved.');
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to assign staff.');
    }
  }

  async function addSchedule(e) {
    e.preventDefault();
    try {
      setError('');
      await facilityService.createStaffSchedule({
        ...schedForm,
        user_id: Number(schedForm.user_id),
        department_id: Number(schedForm.department_id),
        location_id: schedForm.location_id ? Number(schedForm.location_id) : null,
      });
      setFeedback('Staff schedule saved.');
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to save schedule.');
    }
  }

  async function saveDeptService(e) {
    e.preventDefault();
    try {
      setError('');
      await facilityService.upsertDepartmentService({
        department_id: Number(dsForm.department_id),
        service_id: Number(dsForm.service_id),
        location_id: dsForm.location_id ? Number(dsForm.location_id) : null,
        is_active: dsForm.is_active,
      });
      setDsForm({ department_id: '', service_id: '', location_id: '', is_active: true });
      setFeedback('Department service availability updated.');
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to map department service.');
    }
  }

  async function togglePaymentMethod(pm, updates) {
    try {
      setError('');
      await facilityService.updatePaymentMethod(pm.id, updates);
      setFeedback(`Updated payment method ${pm.display_name}.`);
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to update payment method.');
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Facility Configuration & Operational Readiness</h1>
        <p className="text-sm text-slate-600">
          Configure hospital identity, wards/beds, rooms & equipment, staff assignments & schedules, service availability, payment methods, and pharmacy opening stock.
        </p>
      </div>

      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        {TABS.map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium ${tab === t.id ? 'bg-blue-600 text-white' : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-50'}`}
            >
              <Icon className="w-4 h-4" /> {t.label}
            </button>
          );
        })}
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
      {feedback && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{feedback}</div>}

      {tab === 'readiness' && readiness && (
        <div className="space-y-4">
          {readiness.summary_counts && (
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              <div className="rounded-xl border border-slate-200 bg-white p-3">
                <div className="text-xs text-slate-500">Overall Readiness</div>
                <div className="mt-1"><span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_BADGE[readiness.overall_status] || STATUS_BADGE.incomplete}`}>{STATUS_LABEL[readiness.overall_status] || readiness.overall_status}</span></div>
              </div>
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3"><div className="text-xs text-emerald-700">Ready</div><div className="text-xl font-bold text-emerald-900">{readiness.summary_counts.ready}</div></div>
              <div className="rounded-xl border border-blue-200 bg-blue-50 p-3"><div className="text-xs text-blue-700">Needs Verification</div><div className="text-xl font-bold text-blue-900">{readiness.summary_counts.needs_verification}</div></div>
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3"><div className="text-xs text-amber-700">Incomplete</div><div className="text-xl font-bold text-amber-900">{readiness.summary_counts.incomplete}</div></div>
              <div className="rounded-xl border border-red-200 bg-red-50 p-3"><div className="text-xs text-red-700">Blocked</div><div className="text-xl font-bold text-red-900">{readiness.summary_counts.blocked}</div></div>
            </div>
          )}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {(readiness.central_readiness || readiness.domains || []).map((d) => (
              <div key={d.key} className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col justify-between gap-3">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-900">{d.label}</span>
                    <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_BADGE[d.status] || STATUS_BADGE.incomplete}`}>
                      {STATUS_LABEL[d.status] || d.status}
                    </span>
                  </div>
                  <p className="text-xs text-slate-700">{d.reason || d.detail}</p>
                  {d.missing_configuration?.length > 0 && (
                    <p className="text-xs text-red-700"><strong>Missing:</strong> {d.missing_configuration.join('; ')}</p>
                  )}
                  {d.required_action && d.required_action !== 'None' && (
                    <p className="text-xs text-slate-600"><strong>Action ({d.responsible_role || 'admin'}):</strong> {d.required_action}</p>
                  )}
                </div>
                <button type="button" onClick={() => setTab(TAB_FALLBACK[d.tab] || d.tab)} className="self-start text-xs font-medium text-blue-600 hover:underline">
                  Configure →
                </button>
              </div>
            ))}
          </div>

          {readiness.validation_issues && (
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">
                  Configuration Validation Issues (Tariff Level {readiness.validation_issues.tariff_level})
                </h3>
                <span className="text-xs text-slate-500">
                  {(readiness.validation_issues.blocking_errors || []).length} issue group(s) detected from database
                </span>
              </div>
              {(readiness.validation_issues.blocking_errors || []).length === 0 ? (
                <p className="text-xs text-emerald-700">No configuration blockers detected for this facility.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {readiness.validation_issues.blocking_errors.map((issue) => (
                    <div key={issue.key} className="py-2 flex items-center justify-between gap-4">
                      <div>
                        <div className="text-sm font-medium text-slate-800">{issue.label} ({issue.count})</div>
                        <div className="text-xs text-slate-500">{issue.detail}</div>
                      </div>
                      <button type="button" onClick={() => setTab(TAB_FALLBACK[issue.tab] || issue.tab)} className="rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-blue-600 hover:bg-slate-50">
                        Resolve →
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {tab === 'profile' && (
        <form onSubmit={saveProfile} className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <h2 className="text-base font-semibold text-slate-900">Hospital Identity & Operational Settings</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <input type="text" required placeholder="Facility Code" value={profile.code} onChange={(e) => setProfile({ ...profile, code: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input type="text" required placeholder="Official Facility Name" value={profile.name} onChange={(e) => setProfile({ ...profile, name: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <select value={profile.facility_type} onChange={(e) => setProfile({ ...profile, facility_type: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
              <option value="hospital">Hospital</option>
              <option value="clinic">Clinic</option>
              <option value="health_center">Health Center</option>
              <option value="hq">Headquarters</option>
            </select>
            <input type="text" placeholder="Registration Number" value={profile.registration_no} onChange={(e) => setProfile({ ...profile, registration_no: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input type="text" placeholder="Phone" value={profile.phone} onChange={(e) => setProfile({ ...profile, phone: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input type="email" placeholder="Official Email" value={profile.email} onChange={(e) => setProfile({ ...profile, email: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <select value={profile.default_tariff_level} onChange={(e) => setProfile({ ...profile, default_tariff_level: Number(e.target.value) })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
              <option value={1}>Primary Tariff (Level 1)</option>
              <option value={2}>Secondary Tariff (Level 2)</option>
              <option value={3}>Tertiary Tariff (Level 3)</option>
            </select>
            <select value={profile.operating_status} onChange={(e) => setProfile({ ...profile, operating_status: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
              <option value="open">Open (Normal Operations)</option>
              <option value="restricted">Restricted</option>
              <option value="emergency_only">Emergency Only</option>
              <option value="closed">Closed</option>
            </select>
            <input type="text" placeholder="Operating Hours (e.g. 24/7)" value={profile.operating_hours} onChange={(e) => setProfile({ ...profile, operating_hours: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input type="text" placeholder="Street Address" value={profile.address} onChange={(e) => setProfile({ ...profile, address: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input type="text" placeholder="Province" value={profile.province} onChange={(e) => setProfile({ ...profile, province: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input type="text" placeholder="District" value={profile.district} onChange={(e) => setProfile({ ...profile, district: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input type="number" min="0" placeholder="Admission Deposit Days (required)" value={profile.admission_deposit_days} onChange={(e) => setProfile({ ...profile, admission_deposit_days: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input type="number" min="1" placeholder="Admission Deposit Service ID (optional)" value={profile.admission_deposit_service_id} onChange={(e) => setProfile({ ...profile, admission_deposit_service_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input type="number" min="1" placeholder="Bed Transfer Fee Service ID (optional)" value={profile.bed_transfer_service_id} onChange={(e) => setProfile({ ...profile, bed_transfer_service_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-slate-700">
            <input type="checkbox" checked={profile.is_active !== false} onChange={(e) => setProfile({ ...profile, is_active: e.target.checked })} />
            Facility Active
          </label>
          {canManageFacility && (
            <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700">
              Save Facility Configuration
            </button>
          )}
        </form>
      )}

      {tab === 'wards' && (
        <div className="space-y-4">
          {canManageWards && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <form onSubmit={addWard} className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                <h3 className="text-sm font-semibold text-slate-800">Add Inpatient Ward</h3>
                <div className="grid grid-cols-2 gap-2">
                  <input type="text" required placeholder="Ward Name" value={wardForm.ward_name} onChange={(e) => setWardForm({ ...wardForm, ward_name: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                  <input type="text" placeholder="Ward Type (General, ICU)" value={wardForm.ward_type} onChange={(e) => setWardForm({ ...wardForm, ward_type: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                </div>
                <button type="submit" className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white">Create Ward</button>
              </form>

              <form onSubmit={addBed} className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                <h3 className="text-sm font-semibold text-slate-800">Add Bed to Ward</h3>
                <div className="grid grid-cols-2 gap-2">
                  <select required value={bedForm.ward_id} onChange={(e) => setBedForm({ ...bedForm, ward_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                    <option value="">Select ward...</option>
                    {wards.map((w) => <option key={w.id} value={w.id}>{w.ward_name}</option>)}
                  </select>
                  <input type="text" required placeholder="Bed Number" value={bedForm.bed_number} onChange={(e) => setBedForm({ ...bedForm, bed_number: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                  <select value={bedForm.bed_type} onChange={(e) => setBedForm({ ...bedForm, bed_type: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                    <option value="standard">Standard</option>
                    <option value="icu">ICU</option>
                    <option value="pediatric">Pediatric</option>
                    <option value="maternity">Maternity</option>
                    <option value="isolation">Isolation</option>
                    <option value="emergency">Emergency</option>
                  </select>
                  <input type="number" placeholder="Daily Rate (RWF)" value={bedForm.daily_rate} onChange={(e) => setBedForm({ ...bedForm, daily_rate: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                </div>
                <button type="submit" className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white">Add Bed</button>
              </form>
            </div>
          )}

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-4 py-2 border-b text-xs font-semibold uppercase text-slate-600">Configured Wards ({wards.length})</div>
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                <tr><th className="px-4 py-2">Ward Name</th><th className="px-4 py-2">Type</th><th className="px-4 py-2">Status</th><th className="px-4 py-2">Action</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {wards.map((w) => (
                  <tr key={w.id}>
                    <td className="px-4 py-2 font-medium">{w.ward_name}</td>
                    <td className="px-4 py-2">{w.ward_type || '-'}</td>
                    <td className="px-4 py-2">{w.is_active ? 'Active' : 'Inactive'}</td>
                    <td className="px-4 py-2">
                      {canManageWards && (
                        <div className="flex items-center gap-1">
                          <button type="button" onClick={() => setEditEntity({ kind: 'ward', id: w.id, form: { ward_name: w.ward_name, ward_type: w.ward_type || 'General', is_active: Boolean(w.is_active) } })} className="rounded border border-slate-300 px-2 py-0.5 text-xs hover:bg-slate-50">Edit</button>
                          <button type="button" onClick={() => toggleWardActive(w)} className="rounded border border-slate-300 px-2 py-0.5 text-xs hover:bg-slate-50">
                            {w.is_active ? 'Deactivate' : 'Activate'}
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
                {wards.length === 0 && <tr><td colSpan={4} className="px-4 py-4 text-center text-slate-500">No wards configured yet.</td></tr>}
              </tbody>
            </table>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                <tr><th className="px-4 py-2">Ward</th><th className="px-4 py-2">Bed</th><th className="px-4 py-2">Type</th><th className="px-4 py-2">Status</th><th className="px-4 py-2">Occupant</th><th className="px-4 py-2">Quick Status</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {beds.map((b) => (
                  <tr key={b.id}>
                    <td className="px-4 py-2 font-medium">{b.ward_name}</td>
                    <td className="px-4 py-2">{b.bed_number}</td>
                    <td className="px-4 py-2">{b.bed_type}</td>
                    <td className="px-4 py-2">{b.status}</td>
                    <td className="px-4 py-2">{b.patient_name || '-'}</td>
                    <td className="px-4 py-2 flex items-center gap-2">
                      {canManageWards && b.status !== 'occupied' && (
                        <>
                          <button type="button" onClick={() => setEditEntity({ kind: 'bed', id: b.id, form: { bed_number: b.bed_number, bed_type: b.bed_type || 'standard', daily_rate: b.daily_rate ?? 0, status: b.status } })} className="rounded border border-slate-300 px-2 py-0.5 text-xs hover:bg-slate-50">Edit</button>
                          <select value={b.status} onChange={(e) => changeBedStatus(b.id, e.target.value)} className="rounded border border-slate-300 px-2 py-1 text-xs">
                            <option value="available">Available</option>
                            <option value="cleaning">Cleaning</option>
                            <option value="maintenance">Maintenance</option>
                            <option value="reserved">Reserved</option>
                          </select>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
                {beds.length === 0 && <tr><td colSpan={6} className="px-4 py-4 text-center text-slate-500">No wards or beds configured yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'locations' && (
        <div className="space-y-4">
          {canManageFacility && (
            <form onSubmit={addLocation} className="rounded-xl border border-slate-200 bg-white p-4 grid grid-cols-1 md:grid-cols-3 gap-3">
              <input type="text" required placeholder="Location Code" value={locForm.location_code} onChange={(e) => setLocForm({ ...locForm, location_code: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="text" required placeholder="Location Name" value={locForm.name} onChange={(e) => setLocForm({ ...locForm, name: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <select value={locForm.location_type} onChange={(e) => setLocForm({ ...locForm, location_type: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                <option value="consultation_room">Consultation Room</option>
                <option value="lab_section">Laboratory Section</option>
                <option value="imaging_room">Imaging Room</option>
                <option value="pharmacy_location">Pharmacy Location</option>
                <option value="operating_room">Operating Room</option>
                <option value="procedure_room">Procedure Room</option>
                <option value="triage_station">Triage Station</option>
              </select>
              <input type="text" placeholder="Room Number" value={locForm.room_number} onChange={(e) => setLocForm({ ...locForm, room_number: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="text" placeholder="Equipment Reference (for Lab/Imaging)" value={locForm.equipment_ref} onChange={(e) => setLocForm({ ...locForm, equipment_ref: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" checked={locForm.equipment_verified} onChange={(e) => setLocForm({ ...locForm, equipment_verified: e.target.checked })} />
                Equipment Verified Ready
              </label>
              <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white">Add Location</button>
            </form>
          )}
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-4 py-2 border-b text-xs font-semibold uppercase text-slate-600">Configured Wards ({wards.length})</div>
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                <tr><th className="px-4 py-2">Ward Name</th><th className="px-4 py-2">Type</th><th className="px-4 py-2">Status</th><th className="px-4 py-2">Action</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {wards.map((w) => (
                  <tr key={w.id}>
                    <td className="px-4 py-2 font-medium">{w.ward_name}</td>
                    <td className="px-4 py-2">{w.ward_type || '-'}</td>
                    <td className="px-4 py-2">{w.is_active ? 'Active' : 'Inactive'}</td>
                    <td className="px-4 py-2">
                      {canManageWards && (
                        <div className="flex items-center gap-1">
                          <button type="button" onClick={() => setEditEntity({ kind: 'ward', id: w.id, form: { ward_name: w.ward_name, ward_type: w.ward_type || 'General', is_active: Boolean(w.is_active) } })} className="rounded border border-slate-300 px-2 py-0.5 text-xs hover:bg-slate-50">Edit</button>
                          <button type="button" onClick={() => toggleWardActive(w)} className="rounded border border-slate-300 px-2 py-0.5 text-xs hover:bg-slate-50">
                            {w.is_active ? 'Deactivate' : 'Activate'}
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
                {wards.length === 0 && <tr><td colSpan={4} className="px-4 py-4 text-center text-slate-500">No wards configured yet.</td></tr>}
              </tbody>
            </table>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                <tr><th className="px-4 py-2">Code</th><th className="px-4 py-2">Name</th><th className="px-4 py-2">Type</th><th className="px-4 py-2">Equipment</th><th className="px-4 py-2">Status</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {locations.map((l) => (
                  <tr key={l.id}>
                    <td className="px-4 py-2 font-mono text-xs">{l.location_code}</td>
                    <td className="px-4 py-2 font-medium">{l.name}</td>
                    <td className="px-4 py-2">{l.location_type}</td>
                    <td className="px-4 py-2">{l.equipment_ref ? `${l.equipment_ref} (${l.equipment_verified ? 'Verified' : 'Unverified'})` : '-'}</td>
                    <td className="px-4 py-2 flex items-center gap-2">
                      <span>{l.operational_status}</span>
                      {canManageFacility && (
                        <>
                          <button type="button" onClick={() => setEditEntity({ kind: 'location', id: l.id, form: { name: l.name, room_number: l.room_number || '', equipment_ref: l.equipment_ref || '', equipment_verified: Boolean(l.equipment_verified), operational_status: l.operational_status || 'active' } })} className="rounded border border-slate-300 px-2 py-0.5 text-xs hover:bg-slate-50">Edit</button>
                          <button type="button" onClick={() => toggleLocationVerify(l)} className="rounded border border-slate-300 px-2 py-0.5 text-xs hover:bg-slate-50">
                            {l.equipment_verified ? 'Unverify' : 'Verify Equip'}
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
                {locations.length === 0 && <tr><td colSpan={5} className="px-4 py-4 text-center text-slate-500">No service rooms/locations configured yet.</td></tr>}
              </tbody>
            </table>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <h3 className="text-sm font-semibold text-slate-800">Hospital Equipment Registry ({equipment.length})</h3>
            {canManageFacility && (
              <form onSubmit={addEquipment} className="grid grid-cols-1 md:grid-cols-6 gap-2">
                <input type="text" required placeholder="Code (e.g. EQ-XR-01)" value={eqForm.equipment_code} onChange={(e) => setEqForm({ ...eqForm, equipment_code: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm" />
                <input type="text" required placeholder="Equipment Name" value={eqForm.name} onChange={(e) => setEqForm({ ...eqForm, name: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm" />
                <input type="text" placeholder="Type (lab/imaging)" value={eqForm.equipment_type} onChange={(e) => setEqForm({ ...eqForm, equipment_type: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm" />
                <select value={eqForm.department_id} onChange={(e) => setEqForm({ ...eqForm, department_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm">
                  <option value="">Department...</option>
                  {departmentsList.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
                <select value={eqForm.location_id} onChange={(e) => setEqForm({ ...eqForm, location_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm">
                  <option value="">Location...</option>
                  {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select>
                <button type="submit" className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white">Register Equipment</button>
              </form>
            )}
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                <tr><th className="px-3 py-2">Code</th><th className="px-3 py-2">Name</th><th className="px-3 py-2">Dept / Location</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Action</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {equipment.map((eq) => (
                  <tr key={eq.id}>
                    <td className="px-3 py-2 font-mono text-xs">{eq.equipment_code}</td>
                    <td className="px-3 py-2 font-medium">{eq.name}</td>
                    <td className="px-3 py-2 text-xs text-slate-600">{eq.department_name || '-'} / {eq.location_name || '-'}</td>
                    <td className="px-3 py-2 text-xs uppercase">{eq.operational_status}</td>
                    <td className="px-3 py-2">
                      {canManageFacility && (
                        <div className="flex items-center gap-1">
                          {eq.operational_status !== 'available' && (
                            <button type="button" onClick={() => setEquipmentStatus(eq.id, 'available')} className="rounded border border-slate-300 px-2 py-0.5 text-xs hover:bg-slate-50">Available</button>
                          )}
                          {eq.operational_status !== 'unavailable' && (
                            <button type="button" onClick={() => setEquipmentStatus(eq.id, 'unavailable')} className="rounded border border-slate-300 px-2 py-0.5 text-xs hover:bg-slate-50">Mark Unavailable</button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
                {equipment.length === 0 && <tr><td colSpan={5} className="px-3 py-3 text-center text-slate-500">No equipment registered yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'staff' && (
        <div className="space-y-4">
          {canManageStaff && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <form onSubmit={addAssignment} className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                <h3 className="text-sm font-semibold text-slate-800">Assign Staff to Department & Location</h3>
                <div className="grid grid-cols-2 gap-2">
                  <select required value={assignForm.user_id} onChange={(e) => setAssignForm({ ...assignForm, user_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                    <option value="">Select Active Staff...</option>
                    {usersList.map((u) => <option key={u.id} value={u.id}>{u.full_name} ({u.role || u.email})</option>)}
                  </select>
                  <select required value={assignForm.department_id} onChange={(e) => setAssignForm({ ...assignForm, department_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                    <option value="">Select Department...</option>
                    {departmentsList.map((d) => <option key={d.id} value={d.id}>{d.name} ({d.type})</option>)}
                  </select>
                  <select value={assignForm.location_id} onChange={(e) => setAssignForm({ ...assignForm, location_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                    <option value="">Optional Room/Location...</option>
                    {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                  </select>
                  <input type="text" placeholder="Assignment Role" value={assignForm.assignment_role} onChange={(e) => setAssignForm({ ...assignForm, assignment_role: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                </div>
                <button type="submit" className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white">Assign Staff</button>
              </form>

              <form onSubmit={addSchedule} className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                <h3 className="text-sm font-semibold text-slate-800">Add Staff Shift Schedule</h3>
                <div className="grid grid-cols-3 gap-2">
                  <select required value={schedForm.user_id} onChange={(e) => setSchedForm({ ...schedForm, user_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                    <option value="">Select Active Staff...</option>
                    {usersList.map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}
                  </select>
                  <select required value={schedForm.department_id} onChange={(e) => setSchedForm({ ...schedForm, department_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                    <option value="">Select Department...</option>
                    {departmentsList.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                  <select value={schedForm.day_of_week} onChange={(e) => setSchedForm({ ...schedForm, day_of_week: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                    {['MON','TUE','WED','THU','FRI','SAT','SUN'].map((d) => <option key={d} value={d}>{d}</option>)}
                  </select>
                  <input type="time" required value={schedForm.start_time} onChange={(e) => setSchedForm({ ...schedForm, start_time: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                  <input type="time" required value={schedForm.end_time} onChange={(e) => setSchedForm({ ...schedForm, end_time: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                  <input type="text" placeholder="Shift Name" value={schedForm.shift_name} onChange={(e) => setSchedForm({ ...schedForm, shift_name: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                </div>
                <button type="submit" className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white">Save Schedule</button>
              </form>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-4 py-2 border-b text-xs font-semibold uppercase text-slate-600">Configured Wards ({wards.length})</div>
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                <tr><th className="px-4 py-2">Ward Name</th><th className="px-4 py-2">Type</th><th className="px-4 py-2">Status</th><th className="px-4 py-2">Action</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {wards.map((w) => (
                  <tr key={w.id}>
                    <td className="px-4 py-2 font-medium">{w.ward_name}</td>
                    <td className="px-4 py-2">{w.ward_type || '-'}</td>
                    <td className="px-4 py-2">{w.is_active ? 'Active' : 'Inactive'}</td>
                    <td className="px-4 py-2">
                      {canManageWards && (
                        <div className="flex items-center gap-1">
                          <button type="button" onClick={() => setEditEntity({ kind: 'ward', id: w.id, form: { ward_name: w.ward_name, ward_type: w.ward_type || 'General', is_active: Boolean(w.is_active) } })} className="rounded border border-slate-300 px-2 py-0.5 text-xs hover:bg-slate-50">Edit</button>
                          <button type="button" onClick={() => toggleWardActive(w)} className="rounded border border-slate-300 px-2 py-0.5 text-xs hover:bg-slate-50">
                            {w.is_active ? 'Deactivate' : 'Activate'}
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
                {wards.length === 0 && <tr><td colSpan={4} className="px-4 py-4 text-center text-slate-500">No wards configured yet.</td></tr>}
              </tbody>
            </table>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-4 py-2 border-b text-xs font-semibold uppercase text-slate-600">Staff Assignments ({assignments.length})</div>
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <tbody className="divide-y divide-slate-100">
                  {assignments.map((a) => (
                    <tr key={a.id}>
                      <td className="px-4 py-2 font-medium">{a.user_name}</td>
                      <td className="px-4 py-2">{a.department_name}</td>
                      <td className="px-4 py-2">{a.location_name || '-'}</td>
                      <td className="px-4 py-2">
                        {canManageStaff && (
                          <button type="button" onClick={() => toggleAssignmentActive(a)} className="rounded border border-slate-300 px-2 py-0.5 text-xs">
                            {a.is_active ? 'Deactivate' : 'Activate'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {assignments.length === 0 && <tr><td colSpan={3} className="px-4 py-4 text-center text-slate-500">No staff assignments configured.</td></tr>}
                </tbody>
              </table>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-4 py-2 border-b text-xs font-semibold uppercase text-slate-600">Staff Schedules ({schedules.length})</div>
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <tbody className="divide-y divide-slate-100">
                  {schedules.map((s) => (
                    <tr key={s.id}>
                      <td className="px-4 py-2 font-medium">{s.user_name}</td>
                      <td className="px-4 py-2">{s.day_of_week}</td>
                      <td className="px-4 py-2">{s.start_time}–{s.end_time}</td>
                      <td className="px-4 py-2">
                        {canManageStaff && (
                          <button type="button" onClick={() => toggleScheduleActive(s)} className="rounded border border-slate-300 px-2 py-0.5 text-xs">
                            {s.is_active ? 'Deactivate' : 'Activate'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {schedules.length === 0 && <tr><td colSpan={3} className="px-4 py-4 text-center text-slate-500">No schedules configured.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'services' && (
        <div className="space-y-4">
          {canManageFacility && (
            <form onSubmit={saveDeptService} className="rounded-xl border border-slate-200 bg-white p-4 grid grid-cols-1 md:grid-cols-5 gap-3">
              <select required value={dsForm.department_id} onChange={(e) => setDsForm({ ...dsForm, department_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                <option value="">Select Department...</option>
                {departmentsList.map((d) => <option key={d.id} value={d.id}>{d.name} ({d.type})</option>)}
              </select>
              <input type="text" placeholder="Search Service (name/code)..." value={serviceSearch} onChange={(e) => setServiceSearch(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <select required value={dsForm.service_id} onChange={(e) => setDsForm({ ...dsForm, service_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                <option value="">Select Service ({servicePickerResults.length} shown)...</option>
                {servicePickerResults.map((s) => <option key={s.id} value={s.id}>{s.rhic_code} — {s.name}</option>)}
              </select>
              <select value={dsForm.location_id} onChange={(e) => setDsForm({ ...dsForm, location_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                <option value="">Optional Room/Location...</option>
                {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
              <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white">Enable Service in Dept</button>
            </form>
          )}
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-4 py-2 border-b text-xs font-semibold uppercase text-slate-600">Configured Wards ({wards.length})</div>
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                <tr><th className="px-4 py-2">Ward Name</th><th className="px-4 py-2">Type</th><th className="px-4 py-2">Status</th><th className="px-4 py-2">Action</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {wards.map((w) => (
                  <tr key={w.id}>
                    <td className="px-4 py-2 font-medium">{w.ward_name}</td>
                    <td className="px-4 py-2">{w.ward_type || '-'}</td>
                    <td className="px-4 py-2">{w.is_active ? 'Active' : 'Inactive'}</td>
                    <td className="px-4 py-2">
                      {canManageWards && (
                        <div className="flex items-center gap-1">
                          <button type="button" onClick={() => setEditEntity({ kind: 'ward', id: w.id, form: { ward_name: w.ward_name, ward_type: w.ward_type || 'General', is_active: Boolean(w.is_active) } })} className="rounded border border-slate-300 px-2 py-0.5 text-xs hover:bg-slate-50">Edit</button>
                          <button type="button" onClick={() => toggleWardActive(w)} className="rounded border border-slate-300 px-2 py-0.5 text-xs hover:bg-slate-50">
                            {w.is_active ? 'Deactivate' : 'Activate'}
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
                {wards.length === 0 && <tr><td colSpan={4} className="px-4 py-4 text-center text-slate-500">No wards configured yet.</td></tr>}
              </tbody>
            </table>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                <tr><th className="px-4 py-2">Department</th><th className="px-4 py-2">Service</th><th className="px-4 py-2">Location</th><th className="px-4 py-2">Status</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {deptServices.map((ds) => (
                  <tr key={ds.id}>
                    <td className="px-4 py-2">{ds.department_name}</td>
                    <td className="px-4 py-2">{ds.rhic_code} — {ds.service_name}</td>
                    <td className="px-4 py-2">{ds.location_name || '-'}</td>
                    <td className="px-4 py-2 flex items-center gap-2">
                      <span>{ds.is_active ? 'Active' : 'Inactive'}</span>
                      {canManageFacility && (
                        <button type="button" onClick={() => toggleDeptServiceActive(ds)} className="rounded border border-slate-300 px-2 py-0.5 text-xs">
                          {ds.is_active ? 'Deactivate' : 'Activate'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {deptServices.length === 0 && <tr><td colSpan={4} className="px-4 py-4 text-center text-slate-500">No department service mappings configured yet.</td></tr>}
              </tbody>
            </table>
          </div>
          {unpricedInfo.total_unpriced > 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-2">
              <div className="text-sm font-semibold text-amber-900">Unpriced Active Services Flagged for Tariff Review ({unpricedInfo.total_unpriced})</div>
              <ul className="list-disc pl-5 text-xs text-amber-900 space-y-0.5">
                {unpricedInfo.services.slice(0, 10).map((s) => (
                  <li key={s.id}>{s.rhic_code} — {s.name} ({s.service_type})</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {tab === 'tariffs' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <select value={tariffFilters.tariff_group_id} onChange={(e) => setTariffFilters((p) => ({ ...p, tariff_group_id: Number(e.target.value), page: 1 }))} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium">
                {(tariffCatalog.tariff_groups || []).length === 0 ? <option value={1}>RAMA_MMI</option> : tariffCatalog.tariff_groups.map((tg) => (
                  <option key={tg.id} value={tg.id}>{tg.code} — {tg.name}</option>
                ))}
              </select>
              <input type="text" placeholder="Search service name or code..." value={tariffFilters.search} onChange={(e) => setTariffFilters((p) => ({ ...p, search: e.target.value, page: 1 }))} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm" />
              <select value={tariffFilters.service_type} onChange={(e) => setTariffFilters((p) => ({ ...p, service_type: e.target.value, page: 1 }))} className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm">
                <option value="">All Categories</option>
                {['consultation','lab','imaging','procedure','nursing','hospitalization','other'].map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-700">
                <input type="checkbox" checked={tariffFilters.missing_prices_only} onChange={(e) => setTariffFilters((p) => ({ ...p, missing_prices_only: e.target.checked, page: 1 }))} />
                Missing Prices Only
              </label>
            </div>
            <div className="text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-full px-3 py-1">
              Facility Tariff Level: {profile.default_tariff_level === 3 ? 'Tertiary (Level 3)' : profile.default_tariff_level === 2 ? 'Secondary (Level 2)' : 'Primary (Level 1)'}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-4 py-2">Code</th><th className="px-4 py-2">Service</th><th className="px-4 py-2">Category</th>
                  <th className="px-4 py-2 text-right">Primary (L1)</th><th className="px-4 py-2 text-right">Secondary (L2)</th><th className="px-4 py-2 text-right">Tertiary (L3)</th><th className="px-4 py-2">Status</th><th className="px-4 py-2">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(tariffCatalog.items || []).map((t) => (
                  <tr key={t.id}>
                    <td className="px-4 py-2 font-mono text-xs">{t.rhic_code}</td>
                    <td className="px-4 py-2 font-medium">{t.name}</td>
                    <td className="px-4 py-2">{t.service_type}</td>
                    <td className="px-4 py-2 text-right">{t.primary_price !== null ? Number(t.primary_price).toLocaleString() : '—'}</td>
                    <td className="px-4 py-2 text-right">{t.secondary_price !== null ? Number(t.secondary_price).toLocaleString() : '—'}</td>
                    <td className="px-4 py-2 text-right">{t.tertiary_price !== null ? Number(t.tertiary_price).toLocaleString() : '—'}</td>
                    <td className="px-4 py-2">{t.missing_price ? <span className="text-xs font-medium text-amber-700">Missing Price</span> : <span className="text-xs text-emerald-700">Priced</span>}</td>
                    <td className="px-4 py-2">
                      {canEditTariffs && (
                        <button
                          type="button"
                          onClick={() => setTariffEdit({
                            service: t,
                            editL1: false,
                            editL2: false,
                            editL3: false,
                            price_level1: t.primary_price ?? '',
                            price_level2: t.secondary_price ?? '',
                            price_level3: t.tertiary_price ?? '',
                            reason: '',
                            confirmed: false,
                          })}
                          className="rounded border border-blue-300 bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700 hover:bg-blue-100"
                        >
                          Edit Tariff
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="px-4 py-2 border-t flex items-center justify-between text-xs text-slate-600">
              <span>Total: {tariffCatalog.pagination?.total || 0} services</span>
              <div className="flex items-center gap-2">
                <button type="button" disabled={(tariffCatalog.pagination?.page || 1) <= 1} onClick={() => setTariffFilters((p) => ({ ...p, page: p.page - 1 }))} className="rounded border px-2 py-1 disabled:opacity-50">Prev</button>
                <span>Page {tariffCatalog.pagination?.page || 1} / {tariffCatalog.pagination?.total_pages || 1}</span>
                <button type="button" disabled={(tariffCatalog.pagination?.page || 1) >= (tariffCatalog.pagination?.total_pages || 1)} onClick={() => setTariffFilters((p) => ({ ...p, page: p.page + 1 }))} className="rounded border px-2 py-1 disabled:opacity-50">Next</button>
              </div>
            </div>
          </div>

          {tariffEdit && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
              <form onSubmit={saveTariffEdit} className="w-full max-w-lg rounded-xl bg-white p-6 shadow-xl space-y-4">
                <h3 className="text-base font-bold text-slate-900">Edit Tariff Price — {tariffEdit.service.rhic_code}</h3>
                <p className="text-xs text-slate-600">{tariffEdit.service.name} · Group ID {tariffFilters.tariff_group_id}</p>
                <div className="space-y-2 text-xs">
                  <label className="flex items-center justify-between gap-3 rounded border p-2">
                    <span className="flex items-center gap-2"><input type="checkbox" checked={tariffEdit.editL1} onChange={(e) => setTariffEdit((p) => ({ ...p, editL1: e.target.checked }))} /> Primary (L1) [Current: {tariffEdit.service.primary_price ?? '—'}]</span>
                    <input type="number" min="0" step="0.01" disabled={!tariffEdit.editL1} value={tariffEdit.price_level1} onChange={(e) => setTariffEdit((p) => ({ ...p, price_level1: e.target.value }))} className="w-32 rounded border px-2 py-1 disabled:bg-slate-100" />
                  </label>
                  <label className="flex items-center justify-between gap-3 rounded border p-2">
                    <span className="flex items-center gap-2"><input type="checkbox" checked={tariffEdit.editL2} onChange={(e) => setTariffEdit((p) => ({ ...p, editL2: e.target.checked }))} /> Secondary (L2) [Current: {tariffEdit.service.secondary_price ?? '—'}]</span>
                    <input type="number" min="0" step="0.01" disabled={!tariffEdit.editL2} value={tariffEdit.price_level2} onChange={(e) => setTariffEdit((p) => ({ ...p, price_level2: e.target.value }))} className="w-32 rounded border px-2 py-1 disabled:bg-slate-100" />
                  </label>
                  <label className="flex items-center justify-between gap-3 rounded border p-2">
                    <span className="flex items-center gap-2"><input type="checkbox" checked={tariffEdit.editL3} onChange={(e) => setTariffEdit((p) => ({ ...p, editL3: e.target.checked }))} /> Tertiary (L3) [Current: {tariffEdit.service.tertiary_price ?? '—'}]</span>
                    <input type="number" min="0" step="0.01" disabled={!tariffEdit.editL3} value={tariffEdit.price_level3} onChange={(e) => setTariffEdit((p) => ({ ...p, price_level3: e.target.value }))} className="w-32 rounded border px-2 py-1 disabled:bg-slate-100" />
                  </label>
                  <input type="text" required placeholder="Audit reason for tariff change *" value={tariffEdit.reason} onChange={(e) => setTariffEdit((p) => ({ ...p, reason: e.target.value }))} className="w-full rounded border px-3 py-2" />
                  <label className="flex items-center gap-2 text-slate-700">
                    <input type="checkbox" required checked={tariffEdit.confirmed} onChange={(e) => setTariffEdit((p) => ({ ...p, confirmed: e.target.checked }))} />
                    I confirm this change updates selected levels only and will not reprice historical invoices.
                  </label>
                </div>
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setTariffEdit(null)} className="rounded-lg border px-3 py-1.5 text-xs">Cancel</button>
                  <button type="submit" disabled={!tariffEdit.confirmed || (!tariffEdit.editL1 && !tariffEdit.editL2 && !tariffEdit.editL3)} className="rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-50">Confirm & Save Tariff</button>
                </div>
              </form>
            </div>
          )}
        </div>
      )}

      {tab === 'payments' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
              <tr><th className="px-4 py-2">Method</th><th className="px-4 py-2">GL Account</th><th className="px-4 py-2">Cashier Desk Location</th><th className="px-4 py-2">Status</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paymentMethods.map((pm) => (
                <tr key={pm.id}>
                  <td className="px-4 py-2 font-medium">{pm.display_name} ({pm.method_code})</td>
                  <td className="px-4 py-2 font-mono text-xs">{pm.gl_account_code}</td>
                  <td className="px-4 py-2">
                    <select value={pm.location_id || ''} onChange={(e) => togglePaymentMethod(pm, { location_id: e.target.value ? Number(e.target.value) : null })} className="rounded border border-slate-300 px-2 py-1 text-xs">
                      <option value="">Unlinked</option>
                      {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                    </select>
                  </td>
                  <td className="px-4 py-2">
                    <button type="button" onClick={() => togglePaymentMethod(pm, { is_active: !pm.is_active })} className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${pm.is_active ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>
                      {pm.is_active ? 'Active' : 'Inactive'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'pharmacy' && (
        <div className="space-y-4">
          {canManageFacility && (
            <form onSubmit={addStore} className="rounded-xl border border-slate-200 bg-white p-4 grid grid-cols-1 md:grid-cols-4 gap-3">
              <input type="text" required placeholder="Store Code (e.g. PH-MAIN)" value={storeForm.code} onChange={(e) => setStoreForm({ ...storeForm, code: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="text" required placeholder="Store Name" value={storeForm.name} onChange={(e) => setStoreForm({ ...storeForm, name: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <select value={storeForm.store_type} onChange={(e) => setStoreForm({ ...storeForm, store_type: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                <option value="pharmacy">Pharmacy Store</option>
                <option value="main">Main Store</option>
                <option value="clinical">Clinical Store</option>
                <option value="lab_reagent">Lab Reagent Store</option>
              </select>
              <button type="submit" className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white">Add Store ({stores.length})</button>
            </form>
          )}
          {stores.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                  <tr><th className="px-4 py-2">Code</th><th className="px-4 py-2">Store Name</th><th className="px-4 py-2">Type</th><th className="px-4 py-2">Status</th><th className="px-4 py-2">Action</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {stores.map((s) => (
                    <tr key={s.id}>
                      <td className="px-4 py-2 font-mono text-xs">{s.code}</td>
                      <td className="px-4 py-2 font-medium">{s.name}</td>
                      <td className="px-4 py-2">{s.store_type}</td>
                      <td className="px-4 py-2">{s.is_active ? 'Active' : 'Inactive'}</td>
                      <td className="px-4 py-2">
                        {canManageFacility && (
                          <div className="flex items-center gap-1">
                            <button type="button" onClick={() => setEditEntity({ kind: 'store', id: s.id, form: { name: s.name, store_type: s.store_type || 'pharmacy', is_active: Boolean(s.is_active) } })} className="rounded border border-slate-300 px-2 py-0.5 text-xs">Edit</button>
                            <button type="button" onClick={() => toggleStoreActive(s)} className="rounded border border-slate-300 px-2 py-0.5 text-xs">
                              {s.is_active ? 'Deactivate' : 'Activate'}
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {canManageStock && (
            <form onSubmit={addDrug} className="rounded-xl border border-slate-200 bg-white p-4 grid grid-cols-1 md:grid-cols-4 gap-3">
              <input type="text" placeholder="Drug Code" value={drugForm.code} onChange={(e) => setDrugForm({ ...drugForm, code: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="text" required placeholder="Drug Name" value={drugForm.name} onChange={(e) => setDrugForm({ ...drugForm, name: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="text" placeholder="Unit (tablet, vial)" value={drugForm.unit} onChange={(e) => setDrugForm({ ...drugForm, unit: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="number" placeholder="Unit Price (RWF)" value={drugForm.unit_price} onChange={(e) => setDrugForm({ ...drugForm, unit_price: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="number" placeholder="Opening Stock Qty" value={drugForm.stock_qty} onChange={(e) => setDrugForm({ ...drugForm, stock_qty: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="text" placeholder="Batch Number" value={drugForm.batch_number} onChange={(e) => setDrugForm({ ...drugForm, batch_number: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="date" value={drugForm.expiry_date} onChange={(e) => setDrugForm({ ...drugForm, expiry_date: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white">Add Drug Item</button>
            </form>
          )}
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-4 py-2 border-b text-xs font-semibold uppercase text-slate-600">Configured Wards ({wards.length})</div>
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                <tr><th className="px-4 py-2">Ward Name</th><th className="px-4 py-2">Type</th><th className="px-4 py-2">Status</th><th className="px-4 py-2">Action</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {wards.map((w) => (
                  <tr key={w.id}>
                    <td className="px-4 py-2 font-medium">{w.ward_name}</td>
                    <td className="px-4 py-2">{w.ward_type || '-'}</td>
                    <td className="px-4 py-2">{w.is_active ? 'Active' : 'Inactive'}</td>
                    <td className="px-4 py-2">
                      {canManageWards && (
                        <div className="flex items-center gap-1">
                          <button type="button" onClick={() => setEditEntity({ kind: 'ward', id: w.id, form: { ward_name: w.ward_name, ward_type: w.ward_type || 'General', is_active: Boolean(w.is_active) } })} className="rounded border border-slate-300 px-2 py-0.5 text-xs hover:bg-slate-50">Edit</button>
                          <button type="button" onClick={() => toggleWardActive(w)} className="rounded border border-slate-300 px-2 py-0.5 text-xs hover:bg-slate-50">
                            {w.is_active ? 'Deactivate' : 'Activate'}
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
                {wards.length === 0 && <tr><td colSpan={4} className="px-4 py-4 text-center text-slate-500">No wards configured yet.</td></tr>}
              </tbody>
            </table>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                <tr><th className="px-4 py-2">Code</th><th className="px-4 py-2">Name</th><th className="px-4 py-2">Stock</th><th className="px-4 py-2">Batch / Expiry</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {drugs.map((d) => (
                  <tr key={d.id}>
                    <td className="px-4 py-2 font-mono text-xs">{d.code || '-'}</td>
                    <td className="px-4 py-2 font-medium">{d.name}</td>
                    <td className="px-4 py-2">{d.stock_qty} {d.unit}</td>
                    <td className="px-4 py-2">{d.batch_number || '-'} / {d.expiry_date || '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {editEntity && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form onSubmit={saveEntityEdit} className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl space-y-3 text-xs">
            <h3 className="text-base font-bold text-slate-900 capitalize">Edit {editEntity.kind}</h3>
            {editEntity.kind === 'ward' && (
              <>
                <input type="text" required value={editEntity.form.ward_name} onChange={(e) => setEditEntity((p) => ({ ...p, form: { ...p.form, ward_name: e.target.value } }))} className="w-full rounded border px-3 py-2" placeholder="Ward Name" />
                <input type="text" value={editEntity.form.ward_type} onChange={(e) => setEditEntity((p) => ({ ...p, form: { ...p.form, ward_type: e.target.value } }))} className="w-full rounded border px-3 py-2" placeholder="Ward Type" />
                <label className="flex items-center gap-2"><input type="checkbox" checked={editEntity.form.is_active} onChange={(e) => setEditEntity((p) => ({ ...p, form: { ...p.form, is_active: e.target.checked } }))} /> Active</label>
              </>
            )}
            {editEntity.kind === 'bed' && (
              <>
                <input type="text" required value={editEntity.form.bed_number} onChange={(e) => setEditEntity((p) => ({ ...p, form: { ...p.form, bed_number: e.target.value } }))} className="w-full rounded border px-3 py-2" placeholder="Bed Number" />
                <select value={editEntity.form.bed_type} onChange={(e) => setEditEntity((p) => ({ ...p, form: { ...p.form, bed_type: e.target.value } }))} className="w-full rounded border px-3 py-2">
                  {['standard','icu','pediatric','maternity','isolation','emergency'].map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
                <input type="number" min="0" value={editEntity.form.daily_rate} onChange={(e) => setEditEntity((p) => ({ ...p, form: { ...p.form, daily_rate: e.target.value } }))} className="w-full rounded border px-3 py-2" placeholder="Daily Rate (RWF)" />
              </>
            )}
            {editEntity.kind === 'location' && (
              <>
                <input type="text" required value={editEntity.form.name} onChange={(e) => setEditEntity((p) => ({ ...p, form: { ...p.form, name: e.target.value } }))} className="w-full rounded border px-3 py-2" placeholder="Location Name" />
                <input type="text" value={editEntity.form.room_number} onChange={(e) => setEditEntity((p) => ({ ...p, form: { ...p.form, room_number: e.target.value } }))} className="w-full rounded border px-3 py-2" placeholder="Room Number" />
                <input type="text" value={editEntity.form.equipment_ref} onChange={(e) => setEditEntity((p) => ({ ...p, form: { ...p.form, equipment_ref: e.target.value } }))} className="w-full rounded border px-3 py-2" placeholder="Equipment Reference" />
                <select value={editEntity.form.operational_status} onChange={(e) => setEditEntity((p) => ({ ...p, form: { ...p.form, operational_status: e.target.value } }))} className="w-full rounded border px-3 py-2">
                  <option value="active">Active</option>
                  <option value="maintenance">Maintenance</option>
                  <option value="closed">Closed</option>
                </select>
                <label className="flex items-center gap-2"><input type="checkbox" checked={editEntity.form.equipment_verified} onChange={(e) => setEditEntity((p) => ({ ...p, form: { ...p.form, equipment_verified: e.target.checked } }))} /> Equipment Verified</label>
              </>
            )}
            {editEntity.kind === 'store' && (
              <>
                <input type="text" required value={editEntity.form.name} onChange={(e) => setEditEntity((p) => ({ ...p, form: { ...p.form, name: e.target.value } }))} className="w-full rounded border px-3 py-2" placeholder="Store Name" />
                <select value={editEntity.form.store_type} onChange={(e) => setEditEntity((p) => ({ ...p, form: { ...p.form, store_type: e.target.value } }))} className="w-full rounded border px-3 py-2">
                  {['pharmacy','main','clinical','lab_reagent'].map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
                <label className="flex items-center gap-2"><input type="checkbox" checked={editEntity.form.is_active} onChange={(e) => setEditEntity((p) => ({ ...p, form: { ...p.form, is_active: e.target.checked } }))} /> Active</label>
              </>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditEntity(null)} className="rounded border px-3 py-1.5">Cancel</button>
              <button type="submit" className="rounded bg-blue-600 px-4 py-1.5 font-semibold text-white">Save Changes</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
