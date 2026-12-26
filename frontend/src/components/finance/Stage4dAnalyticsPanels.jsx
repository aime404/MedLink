import React, { useEffect, useState, useCallback } from 'react';
import { hasAnyPermission, hasPermission } from '../../utils/permissions';
import * as financeService from '../../services/financeService';
import { formatRwf } from '../../utils/formatters';

export function DoctorAttributionPanel({ user, filters }) {
  const canView = hasAnyPermission(user, ['finance.doctor_analytics.view', 'finance.reports.view', 'finance.approve']);
  const [attr, setAttr] = useState(null);
  const [comp, setComp] = useState(null);
  const [drill, setDrill] = useState(null);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    if (!canView) return;
    setErr('');
    try {
      const p = {
        ...(filters?.from ? { from: filters.from } : {}),
        ...(filters?.to ? { to: filters.to } : {}),
        ...(filters?.facility_id ? { facility_id: filters.facility_id } : {}),
      };
      const [a, c] = await Promise.all([financeService.getDoctorAttribution(p), financeService.getDoctorComparisons(p)]);
      setAttr(a);
      setComp(c);
    } catch (e) {
      setErr(e?.response?.data?.message || e.message);
    }
  }, [canView, filters]);

  useEffect(() => { load(); }, [load]);

  if (!canView) return <div className="text-sm text-slate-500">Insufficient permissions to view doctor analytics.</div>;

  return (
    <div className="space-y-4">
      {err && <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</div>}
      {comp?.quality_disclaimer && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
          {comp.quality_disclaimer}
        </div>
      )}
      {attr?.by_doctor && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white p-4">
          <h3 className="mb-3 text-sm font-semibold text-slate-900">Doctor Revenue Attribution &amp; Clinical Activity</h3>
          <table className="w-full text-left text-xs">
            <thead className="border-b text-slate-500">
              <tr>
                <th className="py-2">Clinician</th>
                <th className="py-2 text-right">Items</th>
                <th className="py-2 text-right">Attributed Revenue</th>
                <th className="py-2 text-right">Collected</th>
                <th className="py-2 text-right">Outstanding</th>
                <th className="py-2">Drilldown</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {attr.by_doctor.map((d) => (
                <tr key={d.doctor_id || d.doctor_name}>
                  <td className="py-2 font-medium text-slate-900">{d.doctor_name}</td>
                  <td className="py-2 text-right">{d.item_count}</td>
                  <td className="py-2 text-right">{formatRwf(d.attributed_revenue)}</td>
                  <td className="py-2 text-right text-emerald-700">{formatRwf(d.amount_collected)}</td>
                  <td className="py-2 text-right text-amber-700">{formatRwf(d.outstanding_receivable)}</td>
                  <td className="py-2">
                    {d.doctor_id && (
                      <button
                        type="button"
                        onClick={async () => {
                          setDrill(await financeService.getReportDrilldown({ dimension: 'doctor', key: d.doctor_id, ...(filters?.facility_id ? { facility_id: filters.facility_id } : {}) }));
                        }}
                        className="text-blue-600 hover:underline"
                      >
                        Inspect Lines
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {drill && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 text-xs">
          <div className="mb-2 flex items-center justify-between">
            <span className="font-semibold text-slate-900">Drilldown ({drill.dimension}: {drill.key}) — {drill.count} items</span>
            <button type="button" onClick={() => setDrill(null)} className="text-slate-500 hover:underline">Close</button>
          </div>
          <div className="max-h-56 overflow-y-auto">
            <table className="w-full text-left">
              <thead className="border-b text-slate-500"><tr><th className="py-1">Invoice</th><th className="py-1">Service</th><th className="py-1">Patient</th><th className="py-1 text-right">Amount</th></tr></thead>
              <tbody className="divide-y">
                {drill.rows.map((r) => (
                  <tr key={r.invoice_item_id}>
                    <td className="py-1 font-mono">{r.invoice_no}</td>
                    <td className="py-1">{r.service_name}</td>
                    <td className="py-1">{r.patient_no} — {r.patient_name}</td>
                    <td className="py-1 text-right">{formatRwf(r.line_total)}</td>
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

export function SavedReportsPanel({ user, filters }) {
  const canManage = hasPermission(user, 'finance.saved_reports.manage');
  const [rows, setRows] = useState([]);
  const [name, setName] = useState('');
  const [reportType, setReportType] = useState('management_overview');
  const [execResult, setExecResult] = useState(null);
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    if (!canManage) return;
    try { setRows(await financeService.listSavedReports()); } catch (e) { setErr(e?.response?.data?.message || e.message); }
  }, [canManage]);

  useEffect(() => { load(); }, [load]);

  if (!canManage) return <div className="text-sm text-slate-500">Insufficient permissions to manage saved reports.</div>;

  return (
    <div className="space-y-4">
      {err && <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</div>}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setErr('');
          try {
            await financeService.createSavedReport({
              name,
              report_type: reportType,
              ...(filters?.facility_id ? { facility_id: Number(filters.facility_id) } : {}),
              ...(filters?.from ? { period_from: filters.from } : {}),
              ...(filters?.to ? { period_to: filters.to } : {}),
            });
            setName('');
            await load();
          } catch (ex) { setErr(ex?.response?.data?.message || ex.message); }
        }}
        className="flex flex-wrap gap-3 rounded-xl border border-slate-200 bg-white p-4"
      >
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Saved report name..." className="rounded border border-slate-300 px-3 py-1.5 text-sm" required />
        <select value={reportType} onChange={(e) => setReportType(e.target.value)} className="rounded border border-slate-300 px-3 py-1.5 text-sm">
          <option value="management_overview">Management Overview</option>
          <option value="patient_ar">Patient AR</option>
          <option value="insurance_receivables">Insurance Receivables</option>
          <option value="cashier_performance">Cashier Performance</option>
          <option value="doctor_attribution">Doctor Revenue Attribution</option>
          <option value="consolidated_dashboard">Consolidated Dashboard</option>
          <option value="cash_flow">Cash Flow Statement</option>
          <option value="trial_balance">Trial Balance</option>
        </select>
        <button type="submit" className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-blue-700">Save Report</button>
      </form>
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white p-4">
        <table className="w-full text-left text-xs">
          <thead className="border-b text-slate-500"><tr><th className="py-2">Report #</th><th className="py-2">Name</th><th className="py-2">Type</th><th className="py-2">Actions</th></tr></thead>
          <tbody className="divide-y">
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="py-2 font-mono">{r.report_no}</td>
                <td className="py-2 font-medium">{r.name}</td>
                <td className="py-2">{r.report_type}</td>
                <td className="py-2 space-x-3">
                  <button type="button" onClick={async () => { try { setExecResult(await financeService.executeSavedReport(r.id)); } catch (ex) { setErr(ex?.response?.data?.message || ex.message); } }} className="text-blue-600 hover:underline">Run</button>
                  <button type="button" onClick={async () => { await financeService.deleteSavedReport(r.id); load(); }} className="text-rose-700 hover:underline">Delete</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {execResult && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs">
          <div className="font-semibold text-slate-900">Executed: {execResult.saved_report?.name}</div>
          <pre className="mt-2 max-h-48 overflow-auto text-[11px] text-slate-700">{JSON.stringify(execResult.data?.summary || execResult.data?.kpis || execResult.data, null, 2)}</pre>
        </div>
      )}
    </div>
  );
}
