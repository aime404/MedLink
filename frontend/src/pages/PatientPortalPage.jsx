import React, { useEffect, useState } from 'react';
import * as portalSvc from '../services/patientPortalService';

export default function PatientPortalPage() {
  const [data, setData] = useState(null);
  const [selectedPatientId, setSelectedPatientId] = useState('');
  const [ipsData, setIpsData] = useState(null);
  const [tab, setTab] = useState('appointments');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState({ facility_id: '1', appointment_date: '', appointment_time: '09:00:00', reason: '' });

  async function loadDashboard(pid = selectedPatientId) {
    setLoading(true);
    setError('');
    try {
      const res = await portalSvc.getPortalDashboard(pid ? { patient_id: pid } : {});
      setData(res);
      try {
        const ipsRes = await portalSvc.getPortalIps(pid ? { patient_id: pid } : {});
        setIpsData(ipsRes);
      } catch {
        setIpsData(null);
      }
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Unable to load patient portal.');
      setData(null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadDashboard(selectedPatientId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPatientId]);

  async function handleBook(e) {
    e.preventDefault();
    setError('');
    try {
      await portalSvc.bookPortalAppointment({
        patient_id: selectedPatientId || data?.profile?.id,
        facility_id: Number(form.facility_id || 1),
        appointment_date: form.appointment_date,
        appointment_time: form.appointment_time,
        reason: form.reason,
      });
      setForm((f) => ({ ...f, appointment_date: '', reason: '' }));
      await loadDashboard();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Booking failed.');
    }
  }

  async function handleCancel(apptId) {
    setError('');
    try {
      await portalSvc.cancelPortalAppointment(apptId, 'Cancelled by patient via portal');
      await loadDashboard();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Cancellation failed.');
    }
  }

  async function handleDownload(doc) {
    try {
      const blob = await portalSvc.downloadPortalDocument(doc.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = doc.original_filename || `document-${doc.id}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Download failed.');
    }
  }

  return (
    <div className="space-y-5 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Patient Portal</h1>
          <p className="text-sm text-slate-500">View your profile, appointments, released results, prescriptions, invoices, and documents.</p>
        </div>
        {data?.dependents?.length > 0 && (
          <select value={selectedPatientId} onChange={(e) => setSelectedPatientId(e.target.value)} className="rounded border px-3 py-1.5 text-xs">
            <option value="">My Record ({data.profile?.full_name})</option>
            {data.dependents.map((d) => (
              <option key={d.patient_id} value={d.patient_id}>{d.full_name} ({d.relationship})</option>
            ))}
          </select>
        )}
      </div>

      {error && <div className="rounded border border-red-200 bg-red-50 p-3 text-xs text-red-700">{error}</div>}
      {loading && <div className="p-6 text-center text-sm text-slate-500">Loading patient portal...</div>}

      {!loading && data && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">Patient</div><div className="font-semibold">{data.profile?.full_name}</div><div className="text-[11px] font-mono text-slate-400">{data.profile?.patient_no}</div></div>
            <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">Appointments</div><div className="text-xl font-bold">{data.appointments?.length || 0}</div></div>
            <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">Released Results</div><div className="text-xl font-bold">{data.released_results?.length || 0}</div></div>
            <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">Invoices</div><div className="text-xl font-bold">{data.invoices?.length || 0}</div></div>
          </div>

          <div className="flex flex-wrap gap-2 border-b pb-2">
            {[
              { id: 'appointments', label: 'Appointments' },
              { id: 'results', label: 'Released Results' },
              { id: 'prescriptions', label: 'Prescriptions' },
              { id: 'invoices', label: 'Invoices' },
              { id: 'documents', label: 'Documents' },
              { id: 'ips', label: 'Patient Summary (IPS)' },
            ].map((t) => (
              <button key={t.id} type="button" onClick={() => setTab(t.id)} className={`rounded-md px-3 py-1.5 text-xs font-medium ${tab === t.id ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'}`}>{t.label}</button>
            ))}
          </div>

          {tab === 'appointments' && (
            <div className="space-y-4">
              <form onSubmit={handleBook} className="grid grid-cols-1 gap-2 rounded-lg border bg-white p-3 sm:grid-cols-4">
                <input type="date" value={form.appointment_date} onChange={(e) => setForm((f) => ({ ...f, appointment_date: e.target.value }))} className="rounded border px-2 py-1.5 text-xs" required />
                <input type="time" value={form.appointment_time.slice(0, 5)} onChange={(e) => setForm((f) => ({ ...f, appointment_time: `${e.target.value}:00` }))} className="rounded border px-2 py-1.5 text-xs" required />
                <input type="text" value={form.reason} onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))} placeholder="Reason for visit" className="rounded border px-2 py-1.5 text-xs" />
                <button type="submit" className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white">Request Appointment</button>
              </form>
              <div className="rounded-lg border bg-white p-4">
                <table className="w-full text-left text-xs">
                  <thead><tr className="border-b text-slate-500"><th className="py-1.5">Ref</th><th className="py-1.5">Date</th><th className="py-1.5">Time</th><th className="py-1.5">Status</th><th className="py-1.5">Actions</th></tr></thead>
                  <tbody>
                    {(data.appointments || []).map((a) => (
                      <tr key={a.id} className="border-b last:border-0">
                        <td className="py-1.5 font-mono">{a.appointment_no}</td>
                        <td className="py-1.5">{String(a.appointment_date).slice(0, 10)}</td>
                        <td className="py-1.5">{a.appointment_time}</td>
                        <td className="py-1.5">{a.status}</td>
                        <td className="py-1.5">{a.status === 'scheduled' && <button type="button" onClick={() => handleCancel(a.id)} className="text-rose-600 hover:underline">Cancel</button>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {tab === 'results' && (
            <div className="rounded-lg border bg-white p-4">
              {(data.released_results || []).map((r) => (
                <div key={r.id} className="border-b py-2 text-xs last:border-0">
                  <div className="font-semibold">{r.test_name} ({r.modality}) — {r.abnormal_flag}</div>
                  <div className="text-slate-600">{r.result_text || r.impression}</div>
                </div>
              ))}
              {(data.released_results || []).length === 0 && <p className="text-xs text-slate-400">No released diagnostic results available.</p>}
            </div>
          )}

          {tab === 'prescriptions' && (
            <div className="rounded-lg border bg-white p-4">
              {(data.prescriptions || []).map((p) => (
                <div key={p.id} className="border-b py-2 text-xs last:border-0">
                  <div className="font-semibold">{p.drug_name} — {p.dose} ({p.frequency}, {p.duration_days}d)</div>
                  <div className="text-slate-500">Status: {p.status}</div>
                </div>
              ))}
              {(data.prescriptions || []).length === 0 && <p className="text-xs text-slate-400">No prescriptions found.</p>}
            </div>
          )}

          {tab === 'invoices' && (
            <div className="rounded-lg border bg-white p-4">
              {(data.invoices || []).map((inv) => (
                <div key={inv.id} className="border-b py-2 text-xs last:border-0">
                  <span className="font-mono font-semibold">{inv.invoice_no}</span> — Total: {inv.total_amount} | Patient Share: {inv.patient_amount} | Paid: {inv.paid_amount} | Status: {inv.status}
                </div>
              ))}
              {(data.invoices || []).length === 0 && <p className="text-xs text-slate-400">No invoices found.</p>}
            </div>
          )}

          {tab === 'documents' && (
            <div className="rounded-lg border bg-white p-4">
              {(data.documents || []).map((doc) => (
                <div key={doc.id} className="flex items-center justify-between border-b py-2 text-xs last:border-0">
                  <span>{doc.title || doc.original_filename} ({doc.doc_type})</span>
                  <button type="button" onClick={() => handleDownload(doc)} className="rounded border px-2 py-0.5 text-[11px]">Download</button>
                </div>
              ))}
              {(data.documents || []).length === 0 && <p className="text-xs text-slate-400">No permitted documents available.</p>}
            </div>
          )}

          {tab === 'ips' && (
            <div className="rounded-lg border bg-white p-4 space-y-3 text-xs">
              {!ipsData?.available ? (
                <p className="text-slate-500">{ipsData?.message || 'No clinically approved International Patient Summary is available yet.'}</p>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
                    <div>
                      <span className="font-semibold text-slate-900">Approved IPS v{ipsData.ips.version_no}</span>
                      <span className="ml-2 text-slate-500">Approved by {ipsData.ips.approved_by_name || 'Clinician'}</span>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        const blob = await portalSvc.downloadPortalIpsPdf(selectedPatientId ? { patient_id: selectedPatientId } : {});
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = `IPS-v${ipsData.ips.version_no}.pdf`;
                        a.click();
                        URL.revokeObjectURL(url);
                      }}
                      className="rounded border px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Download IPS PDF
                    </button>
                  </div>
                  {ipsData.ips.needs_re_review && (
                    <div className="rounded border border-amber-200 bg-amber-50 p-2 text-amber-800">
                      Newer clinical updates exist; this approved summary is awaiting clinical re-review.
                    </div>
                  )}
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="rounded border p-2">
                      <div className="font-semibold">Allergies</div>
                      <div className="text-slate-600">{ipsData.ips.summary?.sections?.allergies?.summary_text}</div>
                    </div>
                    <div className="rounded border p-2">
                      <div className="font-semibold">Immunizations</div>
                      <div className="text-slate-600">{ipsData.ips.summary?.sections?.immunizations?.note}</div>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
