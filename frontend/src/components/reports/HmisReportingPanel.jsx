import { useCallback, useEffect, useState } from 'react';
import {
  approveHmisReport,
  exportHmisReportJson,
  generateHmisReport,
  getHmisReport,
  listHmisReports,
  reopenHmisReport,
  reviewHmisReport,
} from '../../services/hmisService';

export default function HmisReportingPanel({ canExport = false }) {
  const [reports, setReports] = useState([]);
  const [selected, setSelected] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [periodType, setPeriodType] = useState('monthly');
  const [periodStart, setPeriodStart] = useState(() => `${new Date().toISOString().slice(0, 7)}-01`);
  const [periodEnd, setPeriodEnd] = useState(() => new Date().toISOString().slice(0, 10));

  const loadList = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const rows = await listHmisReports();
      setReports(rows);
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to load HMIS reports.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadList();
  }, [loadList]);

  async function handleGenerate(e) {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      const rep = await generateHmisReport({ period_type: periodType, period_start: periodStart, period_end: periodEnd });
      setSelected(rep);
      setSuccess(`Generated ${rep.report_no} (Completeness: ${rep.completeness_score}%).`);
      await loadList();
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to generate HMIS report.');
    }
  }

  async function openDetails(id) {
    setError('');
    try {
      const rep = await getHmisReport(id);
      setSelected(rep);
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to load HMIS report detail.');
    }
  }

  async function handleTransition(fn, msg) {
    setError('');
    setSuccess('');
    try {
      const rep = await fn();
      setSelected(rep);
      setSuccess(msg);
      await loadList();
    } catch (err) {
      setError(err?.response?.data?.message || 'Action failed.');
    }
  }

  async function handleExport(id) {
    setError('');
    try {
      const res = await exportHmisReportJson(id);
      const blob = new Blob([res.csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = res.filename || 'hmis-report.csv';
      a.click();
      URL.revokeObjectURL(url);
      setSuccess(`Exported aggregate CSV ${res.filename} (no patient PII).`);
      await openDetails(id);
      await loadList();
    } catch (err) {
      setError(err?.response?.data?.message || 'Export failed.');
    }
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-[#0B1F3A]">Official MINISANTE HMIS Reporting</h3>
          <p className="text-xs text-slate-500">
            Aggregate MOH indicator compilation, completeness validation, SoD approval &amp; CSV export (External DHIS2/HMIS API: Manual Export Only — Unconfigured)
          </p>
        </div>
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>}
      {success && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700">{success}</div>}

      <form onSubmit={handleGenerate} className="grid grid-cols-1 gap-3 md:grid-cols-4 items-end bg-[#F5F7FB] p-3 rounded-lg">
        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">Period Type</label>
          <select value={periodType} onChange={(e) => setPeriodType(e.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm">
            <option value="monthly">Monthly</option>
            <option value="quarterly">Quarterly</option>
            <option value="custom">Custom</option>
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">Period Start</label>
          <input type="date" value={periodStart} onChange={(e) => setPeriodStart(e.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm" />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">Period End</label>
          <input type="date" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm" />
        </div>
        <button type="submit" className="rounded-lg bg-[#1677F2] px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700">
          Generate HMIS Report
        </button>
      </form>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="space-y-2">
          <div className="text-xs font-semibold uppercase text-slate-500">Generated Reports ({reports.length})</div>
          {loading ? (
            <div className="text-sm text-slate-500">Loading...</div>
          ) : reports.length === 0 ? (
            <div className="text-sm text-slate-500">No HMIS reports generated yet.</div>
          ) : (
            reports.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => openDetails(r.id)}
                className={`w-full text-left rounded-lg border p-3 text-xs ${selected?.id === r.id ? 'border-[#1677F2] bg-blue-50/40' : 'border-slate-200 hover:bg-slate-50'}`}
              >
                <div className="font-semibold text-[#0B1F3A]">{r.report_no}</div>
                <div className="text-slate-600">{r.period_start} → {r.period_end}</div>
                <div className="mt-1 flex justify-between text-slate-500">
                  <span>Status: <strong>{r.status}</strong></span>
                  <span>Completeness: {r.completeness_score}%</span>
                </div>
              </button>
            ))
          )}
        </div>

        <div className="lg:col-span-2">
          {!selected ? (
            <div className="rounded-lg border border-dashed border-slate-200 p-6 text-center text-sm text-slate-500">
              Select or generate an HMIS report to inspect indicators, validation warnings, and approval history.
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
                <div>
                  <div className="text-sm font-bold text-[#0B1F3A]">{selected.report_no} — {selected.facility_name}</div>
                  <div className="text-xs text-slate-500">Status: <strong>{selected.status}</strong> · Channel: <strong>{selected.submission_channel}</strong></div>
                </div>
                <div className="flex flex-wrap gap-2 text-xs">
                  {selected.status === 'draft' && (
                    <button type="button" onClick={() => handleTransition(() => reviewHmisReport(selected.id), 'Report marked reviewed.')} className="rounded bg-amber-600 px-3 py-1.5 font-semibold text-white">Review</button>
                  )}
                  {canExport && selected.status === 'reviewed' && (
                    <button type="button" onClick={() => handleTransition(() => approveHmisReport(selected.id), 'Report approved.')} className="rounded bg-emerald-600 px-3 py-1.5 font-semibold text-white">Approve</button>
                  )}
                  {canExport && selected.status !== 'draft' && (
                    <button
                      type="button"
                      onClick={() => {
                        const reason = window.prompt('Reason for reopening HMIS report:');
                        if (reason) handleTransition(() => reopenHmisReport(selected.id, { reason }), 'Report reopened to draft.');
                      }}
                      className="rounded border border-slate-300 px-3 py-1.5 font-semibold text-slate-700"
                    >
                      Reopen
                    </button>
                  )}
                  {canExport && ['approved', 'exported'].includes(selected.status) && (
                    <button type="button" onClick={() => handleExport(selected.id)} className="rounded bg-[#1677F2] px-3 py-1.5 font-semibold text-white">Export CSV</button>
                  )}
                </div>
              </div>

              {selected.validation_warnings?.length > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 space-y-1">
                  <div className="font-semibold">Data Completeness Warnings (Score: {selected.completeness_score}%)</div>
                  {selected.validation_warnings.map((w, idx) => (
                    <div key={idx}>• {w.code}: {w.message} ({w.count})</div>
                  ))}
                </div>
              )}

              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-200 text-xs text-left">
                  <thead className="bg-slate-50 uppercase text-slate-500">
                    <tr>
                      <th className="px-2 py-2">Code</th>
                      <th className="px-2 py-2">Indicator</th>
                      <th className="px-2 py-2">Num</th>
                      <th className="px-2 py-2">Denom</th>
                      <th className="px-2 py-2">Result</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(selected.indicators || []).map((ind) => (
                      <tr key={ind.id}>
                        <td className="px-2 py-2 font-mono">{ind.indicator_code}</td>
                        <td className="px-2 py-2 font-medium">{ind.indicator_name}</td>
                        <td className="px-2 py-2">{ind.numerator}</td>
                        <td className="px-2 py-2">{ind.denominator ?? '—'}</td>
                        <td className="px-2 py-2 font-semibold">{ind.calculated_result} {ind.unit}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
