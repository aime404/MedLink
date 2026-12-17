import React, { useEffect, useState, useCallback } from 'react';
import { Building2, BedDouble, MapPin, Pill, CheckCircle2, Users, ClipboardList, CreditCard } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { hasAnyPermission, hasPermission } from '../utils/permissions';
import * as facilityService from '../services/facilityService';

const TABS = [
  { id: 'readiness', label: 'Operational Readiness', icon: CheckCircle2 },
  { id: 'profile', label: 'Facility Identity & Settings', icon: Building2 },
  { id: 'wards', label: 'Wards & Beds', icon: BedDouble },
  { id: 'locations', label: 'Locations & Equipment', icon: MapPin },
  { id: 'staff', label: 'Staff & Schedules', icon: Users },
  { id: 'services', label: 'Service Availability', icon: ClipboardList },
  { id: 'payments', label: 'Cashier & Payment Methods', icon: CreditCard },
  { id: 'pharmacy', label: 'Pharmacy Opening Stock', icon: Pill },
];

const STATUS_BADGE = {
  configured: 'bg-emerald-100 text-emerald-800',
  incomplete: 'bg-amber-100 text-amber-800',
  needs_verification: 'bg-blue-100 text-blue-800',
  not_applicable: 'bg-slate-100 text-slate-600',
};

const STATUS_LABEL = {
  configured: 'Configured',
  incomplete: 'Incomplete',
  needs_verification: 'Needs Verification',
  not_applicable: 'Not Applicable',
};

export default function FacilityConfigPage() {
  const { user } = useAuth();
  const [tab, setTab] = useState('readiness');
  const [readiness, setReadiness] = useState(null);
  const [profile, setProfile] = useState({
    code: '', name: '', facility_type: 'hospital', registration_no: '', phone: '', email: '',
    address: '', province: '', district: '', default_tariff_level: 1, operating_status: 'open', operating_hours: '24/7',
  });
  const [wards, setWards] = useState([]);
  const [beds, setBeds] = useState([]);
  const [locations, setLocations] = useState([]);
  const [drugs, setDrugs] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [schedules, setSchedules] = useState([]);
  const [deptServices, setDeptServices] = useState([]);
  const [paymentMethods, setPaymentMethods] = useState([]);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  const [wardForm, setWardForm] = useState({ ward_name: '', ward_type: 'General' });
  const [bedForm, setBedForm] = useState({ ward_id: '', bed_number: '', bed_type: 'standard', daily_rate: '15000', status: 'available' });
  const [locForm, setLocForm] = useState({ location_code: '', name: '', location_type: 'consultation_room', room_number: '', capacity: '1', equipment_ref: '', equipment_verified: false });
  const [drugForm, setDrugForm] = useState({ code: '', name: '', unit: 'tablet', unit_price: '0', stock_qty: '0', batch_number: '', expiry_date: '', reorder_level: '10' });
  const [assignForm, setAssignForm] = useState({ user_id: '', department_id: '', location_id: '', assignment_role: '' });
  const [schedForm, setSchedForm] = useState({ user_id: '', department_id: '', location_id: '', day_of_week: 'MON', shift_name: 'Day Shift', start_time: '08:00', end_time: '17:00', break_start: '12:30', break_end: '13:30' });
  const [dsForm, setDsForm] = useState({ department_id: '', service_id: '', location_id: '', is_active: true });

  const canManageFacility = hasPermission(user, 'facility.manage');
  const canManageWards = hasAnyPermission(user, ['admissions.manage', 'facility.manage']);
  const canManageStock = hasPermission(user, 'pharmacy.stock.manage');
  const canManageStaff = hasAnyPermission(user, ['facility.manage', 'hr.staff.manage']);

  const loadAll = useCallback(async () => {
    try {
      setError('');
      const [r, prof, w, b, l, d, sa, ss, ds, pm] = await Promise.all([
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
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to load facility configuration.');
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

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
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {(readiness.domains || []).map((d) => (
              <div key={d.key} className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col justify-between gap-3">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-900">{d.label}</span>
                    <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_BADGE[d.status] || STATUS_BADGE.incomplete}`}>
                      {STATUS_LABEL[d.status] || d.status}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-600">{d.detail}</p>
                </div>
                <button type="button" onClick={() => setTab(d.tab)} className="self-start text-xs font-medium text-blue-600 hover:underline">
                  Configure →
                </button>
              </div>
            ))}
          </div>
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
          </div>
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
                    <td className="px-4 py-2">
                      {canManageWards && b.status !== 'occupied' && (
                        <select value={b.status} onChange={(e) => changeBedStatus(b.id, e.target.value)} className="rounded border border-slate-300 px-2 py-1 text-xs">
                          <option value="available">Available</option>
                          <option value="cleaning">Cleaning</option>
                          <option value="maintenance">Maintenance</option>
                          <option value="reserved">Reserved</option>
                        </select>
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
                    <td className="px-4 py-2">{l.operational_status}</td>
                  </tr>
                ))}
                {locations.length === 0 && <tr><td colSpan={5} className="px-4 py-4 text-center text-slate-500">No service rooms/locations configured yet.</td></tr>}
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
                  <input type="number" required placeholder="User ID" value={assignForm.user_id} onChange={(e) => setAssignForm({ ...assignForm, user_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                  <input type="number" required placeholder="Department ID" value={assignForm.department_id} onChange={(e) => setAssignForm({ ...assignForm, department_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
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
                  <input type="number" required placeholder="User ID" value={schedForm.user_id} onChange={(e) => setSchedForm({ ...schedForm, user_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                  <input type="number" required placeholder="Dept ID" value={schedForm.department_id} onChange={(e) => setSchedForm({ ...schedForm, department_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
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
              <div className="px-4 py-2 border-b text-xs font-semibold uppercase text-slate-600">Staff Assignments ({assignments.length})</div>
              <table className="min-w-full divide-y divide-slate-200 text-sm">
                <tbody className="divide-y divide-slate-100">
                  {assignments.map((a) => (
                    <tr key={a.id}><td className="px-4 py-2 font-medium">{a.user_name}</td><td className="px-4 py-2">{a.department_name}</td><td className="px-4 py-2">{a.location_name || '-'}</td></tr>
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
                    <tr key={s.id}><td className="px-4 py-2 font-medium">{s.user_name}</td><td className="px-4 py-2">{s.day_of_week}</td><td className="px-4 py-2">{s.start_time}–{s.end_time}</td></tr>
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
            <form onSubmit={saveDeptService} className="rounded-xl border border-slate-200 bg-white p-4 grid grid-cols-1 md:grid-cols-4 gap-3">
              <input type="number" required placeholder="Department ID" value={dsForm.department_id} onChange={(e) => setDsForm({ ...dsForm, department_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="number" required placeholder="Service ID" value={dsForm.service_id} onChange={(e) => setDsForm({ ...dsForm, service_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <select value={dsForm.location_id} onChange={(e) => setDsForm({ ...dsForm, location_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                <option value="">Optional Room/Location...</option>
                {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
              <button type="submit" className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white">Enable Service in Dept</button>
            </form>
          )}
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                <tr><th className="px-4 py-2">Department</th><th className="px-4 py-2">Service</th><th className="px-4 py-2">Location</th><th className="px-4 py-2">Status</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {deptServices.map((ds) => (
                  <tr key={ds.id}><td className="px-4 py-2">{ds.department_name}</td><td className="px-4 py-2">{ds.rhic_code} — {ds.service_name}</td><td className="px-4 py-2">{ds.location_name || '-'}</td><td className="px-4 py-2">{ds.is_active ? 'Active' : 'Inactive'}</td></tr>
                ))}
                {deptServices.length === 0 && <tr><td colSpan={4} className="px-4 py-4 text-center text-slate-500">No department service mappings configured yet.</td></tr>}
              </tbody>
            </table>
          </div>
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
    </div>
  );
}
