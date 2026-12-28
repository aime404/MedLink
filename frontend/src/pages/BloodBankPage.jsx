import { useCallback, useEffect, useState } from 'react';
import {
  approveBloodProtocol,
  collectBloodUnit,
  createBloodProtocol,
  createBloodStorageUnit,
  disposeBloodUnit,
  getBloodBankDashboard,
  getBloodUnitTraceability,
  issueBloodUnit,
  listBloodDonors,
  listBloodProtocols,
  listBloodRequests,
  listBloodStorageUnits,
  listBloodUnits,
  recallBloodUnit,
  recordBloodCrossmatch,
  recordBloodUnitTest,
  recordStorageTemperature,
  registerBloodDonor,
  releaseBloodUnit,
} from '../services/bloodBankService';
import { useAuth } from '../contexts/AuthContext';
import { hasPermission } from '../utils/permissions';

const TABS = [
  { key: 'dashboard', label: 'Dashboard & Inventory' },
  { key: 'donors', label: 'Donors & Screening' },
  { key: 'units', label: 'Collection, Testing & Release' },
  { key: 'requests', label: 'Requests & Compatibility' },
  { key: 'storage', label: 'Storage & Cold Chain' },
  { key: 'protocols', label: 'Clinical Protocols' },
];

export default function BloodBankPage() {
  const { user } = useAuth();
  const canManage = hasPermission(user, 'bloodbank.manage');
  const canApprove = hasPermission(user, 'bloodbank.approve');

  const [activeTab, setActiveTab] = useState('dashboard');
  const [dashboard, setDashboard] = useState(null);
  const [donors, setDonors] = useState([]);
  const [units, setUnits] = useState([]);
  const [requests, setRequests] = useState([]);
  const [storageUnits, setStorageUnits] = useState([]);
  const [protocols, setProtocols] = useState([]);
  const [traceData, setTraceData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [donorForm, setDonorForm] = useState({ full_name: '', date_of_birth: '1995-01-01', sex: 'M', phone: '', blood_group: 'O', rh_factor: 'positive', consent_signed: true });
  const [collectForm, setCollectForm] = useState({ donor_id: '', component_type: 'whole_blood', volume_ml: 450, expiry_date: '' });
  const [storageForm, setStorageForm] = useState({ unit_code: '', name: '', min_temp_c: 2, max_temp_c: 6 });
  const [protocolForm, setProtocolForm] = useState({ protocol_name: 'National Blood Safety Standard', required_screening_tests: 'HIV, HBV, HCV, Syphilis', allow_emergency_release: false });

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [d, dn, u, r, s, p] = await Promise.all([
        getBloodBankDashboard(),
        listBloodDonors(),
        listBloodUnits(),
        listBloodRequests(),
        listBloodStorageUnits(),
        listBloodProtocols(),
      ]);
      setDashboard(d);
      setDonors(dn);
      setUnits(u);
      setRequests(r);
      setStorageUnits(s);
      setProtocols(p);
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to load Blood Bank data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  async function runAction(fn, msg) {
    setError('');
    setSuccess('');
    try {
      await fn();
      setSuccess(msg);
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.message || 'Operation failed.');
    }
  }

  return (
    <div className="space-y-5 bg-[#F5F7FB] min-h-screen p-1">
      <div className="rounded-xl bg-[#0B1F3A] p-5 text-white shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold">Blood Bank Management</h1>
          <p className="text-xs text-slate-300 mt-0.5">
            Donor-to-recipient traceability, fail-closed screening protocols, crossmatching, cold-chain monitoring &amp; hemovigilance
          </p>
        </div>
        <button type="button" onClick={loadAll} className="rounded-lg bg-[#1677F2] px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700">
          Refresh Registry
        </button>
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">{error}</div>}
      {success && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-700">{success}</div>}

      <div className="border-b border-slate-200 flex flex-wrap gap-5 bg-white px-4 pt-3 rounded-t-xl">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setActiveTab(t.key)}
            className={`pb-3 text-sm font-semibold border-b-2 transition-colors ${
              activeTab === t.key ? 'border-[#1677F2] text-[#1677F2]' : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="rounded-xl bg-white p-6 text-sm text-slate-500">Loading Blood Bank records...</div>
      ) : (
        <>
          {activeTab === 'dashboard' && dashboard && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <div className="text-xs text-slate-500">Available Released Units</div>
                  <div className="text-2xl font-bold text-[#1677F2] mt-1">{dashboard.units?.available_units || 0}</div>
                  <div className="text-xs text-slate-500 mt-1">Total Units: {dashboard.units?.total_units || 0}</div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <div className="text-xs text-slate-500">Quarantine / Under Testing</div>
                  <div className="text-2xl font-bold text-amber-700 mt-1">{dashboard.units?.quarantine_testing_units || 0}</div>
                  <div className="text-xs text-slate-500 mt-1">Reserved: {dashboard.units?.reserved_units || 0}</div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <div className="text-xs text-slate-500">Pending Blood Requests</div>
                  <div className="text-2xl font-bold text-[#0B1F3A] mt-1">{dashboard.requests?.pending_requests || 0}</div>
                  <div className="text-xs text-red-600 mt-1">Emergency Open: {dashboard.requests?.urgent_open_requests || 0}</div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <div className="text-xs text-slate-500">Transfusions &amp; Reactions</div>
                  <div className="text-2xl font-bold text-emerald-700 mt-1">{dashboard.transfusions?.total_transfusions || 0}</div>
                  <div className="text-xs text-red-600 mt-1">Adverse Reactions: {dashboard.transfusions?.adverse_reactions || 0}</div>
                </div>
              </div>

              {protocols.filter((p) => Number(p.is_approved) === 1).length === 0 && (
                <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
                  <strong>Configuration Required:</strong> No approved Blood Bank Clinical Protocol is active for this facility. Routine unit release will fail closed until a clinical administrator configures and approves a protocol in the <em>Clinical Protocols</em> tab.
                </div>
              )}
            </div>
          )}

          {activeTab === 'donors' && (
            <div className="space-y-4">
              {canManage && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    runAction(() => registerBloodDonor(donorForm), 'Donor registered.');
                  }}
                  className="rounded-xl border border-slate-200 bg-white p-5 grid grid-cols-1 gap-3 md:grid-cols-6"
                >
                  <input required placeholder="Full Name" value={donorForm.full_name} onChange={(e) => setDonorForm({ ...donorForm, full_name: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                  <input required type="date" value={donorForm.date_of_birth} onChange={(e) => setDonorForm({ ...donorForm, date_of_birth: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                  <select value={donorForm.sex} onChange={(e) => setDonorForm({ ...donorForm, sex: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                    <option value="M">Male</option><option value="F">Female</option><option value="O">Other</option>
                  </select>
                  <input required placeholder="Phone" value={donorForm.phone} onChange={(e) => setDonorForm({ ...donorForm, phone: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                  <select value={donorForm.blood_group} onChange={(e) => setDonorForm({ ...donorForm, blood_group: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                    <option value="O">O</option><option value="A">A</option><option value="B">B</option><option value="AB">AB</option><option value="unknown">Unknown</option>
                  </select>
                  <button type="submit" className="rounded-lg bg-[#1677F2] px-4 py-2 text-sm font-semibold text-white">Register Donor</button>
                </form>
              )}

              <div className="rounded-xl border border-slate-200 bg-white p-5 overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-200 text-sm text-left">
                  <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                    <tr><th className="px-3 py-2">Donor #</th><th className="px-3 py-2">Name</th><th className="px-3 py-2">Group</th><th className="px-3 py-2">Eligibility</th><th className="px-3 py-2">Donations</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {donors.map((d) => (
                      <tr key={d.id}>
                        <td className="px-3 py-2 font-mono text-xs">{d.donor_no}</td>
                        <td className="px-3 py-2 font-medium">{d.full_name}</td>
                        <td className="px-3 py-2">{d.blood_group} {d.rh_factor}</td>
                        <td className="px-3 py-2"><span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs">{d.eligibility_status}</span></td>
                        <td className="px-3 py-2">{d.total_donations}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {activeTab === 'units' && (
            <div className="space-y-4">
              {canManage && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    runAction(() => collectBloodUnit(collectForm), 'Blood unit collected into quarantine.');
                  }}
                  className="rounded-xl border border-slate-200 bg-white p-5 grid grid-cols-1 gap-3 md:grid-cols-5"
                >
                  <select required value={collectForm.donor_id} onChange={(e) => setCollectForm({ ...collectForm, donor_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                    <option value="">Select eligible donor...</option>
                    {donors.filter((d) => d.eligibility_status === 'eligible').map((d) => (
                      <option key={d.id} value={d.id}>{d.donor_no} — {d.full_name}</option>
                    ))}
                  </select>
                  <select value={collectForm.component_type} onChange={(e) => setCollectForm({ ...collectForm, component_type: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                    <option value="whole_blood">Whole Blood</option><option value="packed_rbc">Packed RBC</option><option value="platelets">Platelets</option><option value="ffp">FFP</option>
                  </select>
                  <input type="number" min={50} value={collectForm.volume_ml} onChange={(e) => setCollectForm({ ...collectForm, volume_ml: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                  <input required type="date" value={collectForm.expiry_date} onChange={(e) => setCollectForm({ ...collectForm, expiry_date: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                  <button type="submit" className="rounded-lg bg-[#1677F2] px-4 py-2 text-sm font-semibold text-white">Record Collection</button>
                </form>
              )}

              <div className="rounded-xl border border-slate-200 bg-white p-5 overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-200 text-xs text-left">
                  <thead className="bg-slate-50 uppercase text-slate-500">
                    <tr><th className="px-3 py-2">Unit #</th><th className="px-3 py-2">Donor</th><th className="px-3 py-2">Group / Component</th><th className="px-3 py-2">Expiry</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Actions</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {units.map((u) => (
                      <tr key={u.id}>
                        <td className="px-3 py-2 font-mono">{u.unit_no}</td>
                        <td className="px-3 py-2">{u.donor_name}</td>
                        <td className="px-3 py-2">{u.abo_group} {u.rh_factor} · {u.component_type}</td>
                        <td className="px-3 py-2">{u.expiry_date_str}</td>
                        <td className="px-3 py-2"><span className="rounded-full bg-slate-100 px-2 py-0.5">{u.status}</span></td>
                        <td className="px-3 py-2 flex flex-wrap gap-2">
                          <button type="button" onClick={async () => setTraceData(await getBloodUnitTraceability(u.id))} className="text-[#1677F2] font-semibold hover:underline">Trace</button>
                          {canManage && ['collected_quarantine', 'under_testing'].includes(u.status) && (
                            <button type="button" onClick={() => runAction(() => recordBloodUnitTest(u.id, { test_category: 'abo_rh_grouping', test_name: 'ABO/Rh', result: 'confirmed', abo_result: 'O', rh_result: 'positive' }), 'Grouping recorded.')} className="text-slate-700 hover:underline">Confirm Group</button>
                          )}
                          {canApprove && ['collected_quarantine', 'under_testing'].includes(u.status) && (
                            <button type="button" onClick={() => runAction(() => releaseBloodUnit(u.id), 'Unit released.')} className="text-emerald-700 font-semibold hover:underline">Release</button>
                          )}
                          {canApprove && u.status === 'available' && (
                            <button type="button" onClick={() => { const r = window.prompt('Recall reason:'); if (r) runAction(() => recallBloodUnit(u.id, { recall_reason: r }), 'Unit recalled.'); }} className="text-red-700 font-semibold hover:underline">Recall</button>
                          )}
                          {canApprove && ['recalled', 'expired', 'collected_quarantine'].includes(u.status) && (
                            <button type="button" onClick={() => { const r = window.prompt('Disposal reason:'); if (r) runAction(() => disposeBloodUnit(u.id, { disposal_reason: r }), 'Unit disposed.'); }} className="text-red-800 hover:underline">Dispose</button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {traceData && (
                <div className="rounded-xl border border-blue-200 bg-white p-4 text-xs space-y-1">
                  <div className="flex justify-between font-bold text-[#0B1F3A]">
                    <span>Traceability: {traceData.unit.unit_no} (Donor: {traceData.unit.donor_name})</span>
                    <button type="button" onClick={() => setTraceData(null)} className="text-slate-500">Close</button>
                  </div>
                  <div>Tests: {traceData.tests.length} · Crossmatches: {traceData.crossmatches.length} · Issues: {traceData.issues.length} · Transfusions: {traceData.transfusions.length} · Recalls: {traceData.recalls.length}</div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'requests' && (
            <div className="rounded-xl border border-slate-200 bg-white p-5 overflow-x-auto">
              <h3 className="text-base font-semibold text-[#0B1F3A] mb-3">Clinical Blood Requests &amp; Compatibility</h3>
              <table className="min-w-full divide-y divide-slate-200 text-xs text-left">
                <thead className="bg-slate-50 uppercase text-slate-500">
                  <tr><th className="px-3 py-2">Request #</th><th className="px-3 py-2">Patient</th><th className="px-3 py-2">Component / Group</th><th className="px-3 py-2">Priority</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Actions</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {requests.map((r) => (
                    <tr key={r.id}>
                      <td className="px-3 py-2 font-mono">{r.request_no}</td>
                      <td className="px-3 py-2 font-medium">{r.patient_name}</td>
                      <td className="px-3 py-2">{r.requested_component} ({r.requested_abo} {r.requested_rh}) × {r.quantity_units}</td>
                      <td className="px-3 py-2 uppercase font-semibold">{r.priority}</td>
                      <td className="px-3 py-2">{r.status}</td>
                      <td className="px-3 py-2 flex gap-2">
                        {canManage && r.status === 'submitted' && units.find((u) => u.status === 'available') && (
                          <button type="button" onClick={() => runAction(() => recordBloodCrossmatch(r.id, { blood_unit_id: units.find((u) => u.status === 'available').id, patient_sample_ref: `SMP-${r.id}`, compatibility_result: 'compatible', reserve: true }), 'Crossmatch compatible & unit reserved.')} className="text-[#1677F2] font-semibold hover:underline">Crossmatch &amp; Reserve</button>
                        )}
                        {canApprove && r.status === 'reserved' && units.find((u) => u.status === 'reserved') && (
                          <button type="button" onClick={() => runAction(() => issueBloodUnit(r.id, { blood_unit_id: units.find((u) => u.status === 'reserved').id }), 'Unit issued.')} className="text-emerald-700 font-semibold hover:underline">Issue Unit</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {activeTab === 'storage' && (
            <div className="space-y-4">
              {canManage && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    runAction(() => createBloodStorageUnit(storageForm), 'Storage unit created.');
                  }}
                  className="rounded-xl border border-slate-200 bg-white p-5 grid grid-cols-1 gap-3 md:grid-cols-5"
                >
                  <input required placeholder="Unit Code (e.g. FRIDGE-01)" value={storageForm.unit_code} onChange={(e) => setStorageForm({ ...storageForm, unit_code: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                  <input required placeholder="Storage Name" value={storageForm.name} onChange={(e) => setStorageForm({ ...storageForm, name: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                  <input required type="number" step="0.1" placeholder="Min °C" value={storageForm.min_temp_c} onChange={(e) => setStorageForm({ ...storageForm, min_temp_c: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                  <input required type="number" step="0.1" placeholder="Max °C" value={storageForm.max_temp_c} onChange={(e) => setStorageForm({ ...storageForm, max_temp_c: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                  <button type="submit" className="rounded-lg bg-[#1677F2] px-4 py-2 text-sm font-semibold text-white">Add Storage Unit</button>
                </form>
              )}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                {storageUnits.map((s) => (
                  <div key={s.id} className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
                    <div className="font-semibold text-[#0B1F3A]">{s.name} ({s.unit_code})</div>
                    <div className="text-xs text-slate-500">Range: {s.min_temp_c}°C to {s.max_temp_c}°C · Current: <strong>{s.current_temp_c !== null ? `${s.current_temp_c}°C` : 'No reading'}</strong></div>
                    {canManage && (
                      <button type="button" onClick={() => { const t = window.prompt('Enter temperature (°C):'); if (t !== null && t !== '') runAction(() => recordStorageTemperature(s.id, { temperature_c: Number(t) }), 'Temperature logged.'); }} className="text-xs font-semibold text-[#1677F2] hover:underline">Log Temperature</button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {activeTab === 'protocols' && (
            <div className="space-y-4">
              {canManage && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    runAction(() => createBloodProtocol({
                      protocol_name: protocolForm.protocol_name,
                      required_screening_tests: protocolForm.required_screening_tests.split(',').map((x) => x.trim()).filter(Boolean),
                      allow_emergency_release: protocolForm.allow_emergency_release,
                    }), 'Clinical protocol created (pending approval).');
                  }}
                  className="rounded-xl border border-slate-200 bg-white p-5 grid grid-cols-1 gap-3 md:grid-cols-4 items-center"
                >
                  <input required placeholder="Protocol Name" value={protocolForm.protocol_name} onChange={(e) => setProtocolForm({ ...protocolForm, protocol_name: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                  <input required placeholder="Mandatory Screening Tests (comma-separated)" value={protocolForm.required_screening_tests} onChange={(e) => setProtocolForm({ ...protocolForm, required_screening_tests: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                  <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={protocolForm.allow_emergency_release} onChange={(e) => setProtocolForm({ ...protocolForm, allow_emergency_release: e.target.checked })} /> Allow Emergency Uncrossmatched Release</label>
                  <button type="submit" className="rounded-lg bg-[#1677F2] px-4 py-2 text-sm font-semibold text-white">Save Protocol</button>
                </form>
              )}
              <div className="space-y-2">
                {protocols.map((p) => (
                  <div key={p.id} className="rounded-xl border border-slate-200 bg-white p-4 flex items-center justify-between text-sm">
                    <div>
                      <div className="font-semibold text-[#0B1F3A]">{p.protocol_name} {Number(p.is_approved) === 1 ? '✓ Approved' : '⏳ Pending Approval'}</div>
                      <div className="text-xs text-slate-500">Required Screening: {(p.required_screening_tests || []).join(', ')} · Emergency Release: {Number(p.allow_emergency_release) === 1 ? 'Enabled' : 'Disabled'}</div>
                    </div>
                    {canApprove && Number(p.is_approved) === 0 && (
                      <button type="button" onClick={() => runAction(() => approveBloodProtocol(p.id), 'Protocol approved.')} className="rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white">Approve Protocol</button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
