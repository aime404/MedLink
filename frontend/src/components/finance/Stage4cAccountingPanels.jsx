import React, { useEffect, useState, useCallback } from 'react';
import { hasAnyPermission, hasPermission } from '../../utils/permissions';
import * as financeService from '../../services/financeService';

function fmt(val) {
  return Number(val || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function CashFlowPanel({ user }) {
  const canView = hasAnyPermission(user, ['finance.cash_flow.view', 'finance.reports.view', 'finance.approve']);
  const [data, setData] = useState(null);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    if (!canView) return;
    setErr('');
    try {
      setData(await financeService.getCashFlowStatement({ ...(dateFrom ? { date_from: dateFrom } : {}), ...(dateTo ? { date_to: dateTo } : {}) }));
    } catch (e) {
      setErr(e?.response?.data?.message || e.message || 'Unable to load cash flow statement.');
    }
  }, [canView, dateFrom, dateTo]);

  useEffect(() => { load(); }, [load]);

  if (!canView) return <div className="text-sm text-slate-500">You do not have permission to view the Cash Flow Statement.</div>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4">
        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">From</label>
          <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="rounded border border-slate-300 px-2.5 py-1.5 text-sm" />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600 mb-1">To</label>
          <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="rounded border border-slate-300 px-2.5 py-1.5 text-sm" />
        </div>
        <button type="button" onClick={load} className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-blue-700">Refresh Cash Flow</button>
      </div>
      {err && <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</div>}
      {data && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2 text-sm">
            <h3 className="font-semibold text-slate-900">Cash Flow Summary ({data.currency})</h3>
            <div className="flex justify-between"><span>Opening Cash &amp; Equivalents</span><span className="font-mono">{fmt(data.opening_cash_and_equivalents)}</span></div>
            <div className="flex justify-between"><span>Operating Activities</span><span className="font-mono">{fmt(data.operating_activities?.net_cash_from_operating_activities)}</span></div>
            <div className="flex justify-between"><span>Investing Activities</span><span className="font-mono">{fmt(data.investing_activities?.net_cash_from_investing_activities)}</span></div>
            <div className="flex justify-between"><span>Financing Activities</span><span className="font-mono">{fmt(data.financing_activities?.net_cash_from_financing_activities)}</span></div>
            <div className="flex justify-between border-t pt-2 font-semibold"><span>Net Change in Cash</span><span className="font-mono">{fmt(data.net_change_in_cash)}</span></div>
            <div className="flex justify-between font-semibold text-emerald-700"><span>Closing Cash &amp; Equivalents</span><span className="font-mono">{fmt(data.closing_cash_and_equivalents)}</span></div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2 text-sm">
            <h3 className="font-semibold text-slate-900">GL Cash &amp; Bank Reconciliation</h3>
            <div className="flex justify-between"><span>GL Closing Cash (1010 + 1020)</span><span className="font-mono">{fmt(data.gl_reconciliation?.gl_closing_cash_balance)}</span></div>
            <div className="flex justify-between"><span>Cash Flow Closing Balance</span><span className="font-mono">{fmt(data.gl_reconciliation?.cash_flow_closing_balance)}</span></div>
            <div className="flex justify-between"><span>Variance</span><span className="font-mono">{fmt(data.gl_reconciliation?.variance)}</span></div>
            <div className="text-xs text-slate-600">Status: {data.gl_reconciliation?.is_reconciled ? 'Reconciled' : 'Variance Detected'} · Internal transfers excluded from totals: {(data.internal_cash_bank_transfers || []).length}</div>
          </div>
        </div>
      )}
    </div>
  );
}

export function SettlementReconPanel({ user }) {
  const canView = hasAnyPermission(user, ['finance.bank_recon.view', 'finance.settlement_recon.manage', 'finance.settlement_recon.approve', 'finance.reports.view']);
  const canManage = hasPermission(user, 'finance.settlement_recon.manage');
  const canApprove = hasPermission(user, 'finance.settlement_recon.approve');
  const [rows, setRows] = useState([]);
  const [channelType, setChannelType] = useState('momo');
  const [providerName, setProviderName] = useState('MTN MoMo Rwanda');
  const [periodFrom, setPeriodFrom] = useState(new Date().toISOString().slice(0, 10));
  const [periodTo, setPeriodTo] = useState(new Date().toISOString().slice(0, 10));
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    if (!canView) return;
    try { setRows(await financeService.listSettlementReconciliations()); } catch (e) { setErr(e?.response?.data?.message || e.message); }
  }, [canView]);
  useEffect(() => { load(); }, [load]);

  const onCreate = async (e) => {
    e.preventDefault();
    setErr('');
    try {
      await financeService.createSettlementReconciliation({ channel_type: channelType, provider_name: providerName, period_from: periodFrom, period_to: periodTo });
      await load();
    } catch (ex) { setErr(ex?.response?.data?.message || ex.message); }
  };

  if (!canView) return <div className="text-sm text-slate-500">Insufficient permissions for Settlement Reconciliations.</div>;

  return (
    <div className="space-y-4">
      {err && <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</div>}
      {canManage && (
        <form onSubmit={onCreate} className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-5">
          <select value={channelType} onChange={(e) => setChannelType(e.target.value)} className="rounded border border-slate-300 px-2.5 py-1.5 text-sm">
            <option value="momo">Mobile Money (MTN)</option>
            <option value="airtel">Airtel Money</option>
            <option value="card_gateway">Card / Payment Gateway</option>
            <option value="insurance">Insurance Settlement</option>
          </select>
          <input value={providerName} onChange={(e) => setProviderName(e.target.value)} placeholder="Provider" className="rounded border border-slate-300 px-2.5 py-1.5 text-sm" required />
          <input type="date" value={periodFrom} onChange={(e) => setPeriodFrom(e.target.value)} className="rounded border border-slate-300 px-2.5 py-1.5 text-sm" required />
          <input type="date" value={periodTo} onChange={(e) => setPeriodTo(e.target.value)} className="rounded border border-slate-300 px-2.5 py-1.5 text-sm" required />
          <button type="submit" className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700">New Settlement Batch</button>
        </form>
      )}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white p-4">
        <table className="w-full text-left text-xs">
          <thead className="border-b text-slate-500">
            <tr><th className="py-2">Recon #</th><th className="py-2">Channel</th><th className="py-2">Provider</th><th className="py-2 text-right">Expected</th><th className="py-2 text-right">Settled</th><th className="py-2 text-right">Fees</th><th className="py-2 text-right">Outstanding</th><th className="py-2">Status</th><th className="py-2">Action</th></tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="py-2 font-mono">{r.reconciliation_no}</td>
                <td className="py-2 uppercase">{r.channel_type}</td>
                <td className="py-2">{r.provider_name}</td>
                <td className="py-2 text-right">{fmt(r.expected_gross_amount)}</td>
                <td className="py-2 text-right">{fmt(r.actual_settled_amount)}</td>
                <td className="py-2 text-right">{fmt(r.total_fees_amount)}</td>
                <td className="py-2 text-right font-semibold">{fmt(r.outstanding_balance)}</td>
                <td className="py-2 uppercase">{r.status}</td>
                <td className="py-2">{canApprove && r.status !== 'approved' && <button type="button" onClick={async () => { await financeService.approveSettlementReconciliation(r.id); load(); }} className="text-blue-600 hover:underline">Approve</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function FinancialNotesPanel({ user }) {
  const canView = hasAnyPermission(user, ['finance.notes.view', 'finance.reports.view']);
  const canEdit = hasPermission(user, 'finance.notes.edit');
  const canApprove = hasPermission(user, 'finance.notes.approve');
  const [notesData, setNotesData] = useState(null);
  const [cat, setCat] = useState('accounting_policies');
  const [narrative, setNarrative] = useState('');
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    if (!canView) return;
    try { setNotesData(await financeService.listFinancialNotes()); } catch (e) { setErr(e?.response?.data?.message || e.message); }
  }, [canView]);
  useEffect(() => { load(); }, [load]);

  if (!canView) return <div className="text-sm text-slate-500">Insufficient permissions to view Financial Statement Notes.</div>;

  return (
    <div className="space-y-4">
      {err && <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</div>}
      {canEdit && notesData?.categories && (
        <form onSubmit={async (e) => { e.preventDefault(); setErr(''); try { await financeService.upsertFinancialNote({ note_category: cat, narrative }); setNarrative(''); load(); } catch (ex) { setErr(ex?.response?.data?.message || ex.message); } }} className="space-y-2 rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex flex-wrap gap-3">
            <select value={cat} onChange={(e) => setCat(e.target.value)} className="rounded border border-slate-300 px-2.5 py-1.5 text-sm">
              {notesData.categories.map((c) => <option key={c.key} value={c.key}>{c.title}</option>)}
            </select>
            <button type="submit" className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700">Save Draft Note</button>
          </div>
          <textarea value={narrative} onChange={(e) => setNarrative(e.target.value)} rows={2} placeholder="Explanatory accounting narrative..." className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-sm" required />
        </form>
      )}
      <div className="space-y-2">
        {(notesData?.notes || []).map((n) => (
          <div key={n.id} className="rounded-xl border border-slate-200 bg-white p-4 text-sm">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-900">{n.title} (v{n.version_no})</span>
              <div className="flex items-center gap-2">
                <span className="rounded bg-slate-100 px-2 py-0.5 text-xs uppercase">{n.status}</span>
                {canApprove && n.status !== 'approved' && <button type="button" onClick={async () => { await financeService.approveFinancialNote(n.id); load(); }} className="text-xs font-medium text-emerald-700 hover:underline">Approve</button>}
              </div>
            </div>
            <p className="mt-1 text-slate-700">{n.narrative}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

export function AccountingPeriodsPanel({ user }) {
  const canView = hasAnyPermission(user, ['finance.periods.manage', 'finance.periods.close', 'finance.reports.view', 'finance.cash_flow.view']);
  const canManage = hasAnyPermission(user, ['finance.periods.manage', 'finance.periods.close']);
  const canClose = hasPermission(user, 'finance.periods.close');
  const [periods, setPeriods] = useState([]);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [err, setErr] = useState('');

  const load = useCallback(async () => {
    if (!canView) return;
    try { setPeriods(await financeService.listAccountingPeriods()); } catch (e) { setErr(e?.response?.data?.message || e.message); }
  }, [canView]);
  useEffect(() => { load(); }, [load]);

  if (!canView) return <div className="text-sm text-slate-500">Insufficient permissions for Accounting Periods.</div>;

  return (
    <div className="space-y-4">
      {err && <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</div>}
      {canManage && (
        <form onSubmit={async (e) => { e.preventDefault(); setErr(''); try { await financeService.createAccountingPeriod({ period_code: code, period_name: name, start_date: startDate, end_date: endDate }); setCode(''); setName(''); load(); } catch (ex) { setErr(ex?.response?.data?.message || ex.message); } }} className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-5">
          <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="2026-12" className="rounded border border-slate-300 px-2.5 py-1.5 text-sm" required />
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="December 2026" className="rounded border border-slate-300 px-2.5 py-1.5 text-sm" required />
          <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="rounded border border-slate-300 px-2.5 py-1.5 text-sm" required />
          <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className="rounded border border-slate-300 px-2.5 py-1.5 text-sm" required />
          <button type="submit" className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700">Open Period</button>
        </form>
      )}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white p-4">
        <table className="w-full text-left text-xs">
          <thead className="border-b text-slate-500">
            <tr><th className="py-2">Code</th><th className="py-2">Period</th><th className="py-2">Start</th><th className="py-2">End</th><th className="py-2">Status</th><th className="py-2">Actions</th></tr>
          </thead>
          <tbody className="divide-y">
            {periods.map((p) => (
              <tr key={p.id}>
                <td className="py-2 font-mono">{p.period_code}</td>
                <td className="py-2">{p.period_name}</td>
                <td className="py-2">{String(p.start_date).slice(0, 10)}</td>
                <td className="py-2">{String(p.end_date).slice(0, 10)}</td>
                <td className="py-2 uppercase font-semibold">{p.status}</td>
                <td className="py-2 space-x-2">
                  {canManage && p.status !== 'closed' && <button type="button" onClick={async () => { await financeService.runPeriodPreCloseCheck(p.id); load(); }} className="text-blue-600 hover:underline">Pre-Close Check</button>}
                  {canClose && p.status !== 'closed' && <button type="button" onClick={async () => { try { await financeService.closeAccountingPeriod(p.id, {}); load(); } catch (ex) { setErr(ex?.response?.data?.message || ex.message); } }} className="text-rose-700 hover:underline">Close</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
