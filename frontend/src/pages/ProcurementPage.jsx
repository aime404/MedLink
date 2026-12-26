import React, { useEffect, useState, useCallback } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { hasPermission } from '../utils/permissions';
import * as procSvc from '../services/hrProcurementService';

function fmt(v) {
  return Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function ProcurementPage() {
  const { user } = useAuth();
  const [tab, setTab] = useState('prs');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [suppliers, setSuppliers] = useState([]);
  const [prs, setPrs] = useState([]);
  const [pos, setPos] = useState([]);
  const [grns, setGrns] = useState([]);

  const canCreate = hasPermission(user, 'procurement.create');
  const canApprove = hasPermission(user, 'procurement.approve');
  const canCreateApBill = hasPermission(user, 'finance.expenses.manage') || canApprove;

  const [supName, setSupName] = useState('');
  const [supCategory, setSupCategory] = useState('Medical Supplies');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [s, pr, po, gr] = await Promise.all([
        procSvc.listSuppliers().catch(() => []),
        procSvc.listPurchaseRequests().catch(() => []),
        procSvc.listPurchaseOrders().catch(() => []),
        procSvc.listGrns().catch(() => []),
      ]);
      setSuppliers(s);
      setPrs(pr);
      setPos(po);
      setGrns(gr);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to load procurement data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadAll(); }, [loadAll]);

  async function runAction(fn, msg) {
    setError('');
    setNotice('');
    try {
      await fn();
      setNotice(msg);
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || err.message || 'Operation failed.');
    }
  }

  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Procurement & Supply Chain</h1>
        <p className="text-sm text-slate-500">Suppliers, Purchase Requests, Purchase Orders, Goods Received Notes (GRN) & AP integration.</p>
      </div>

      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        {[
          { id: 'prs', label: `Purchase Requests (${prs.length})` },
          { id: 'pos', label: `Purchase Orders (${pos.length})` },
          { id: 'grns', label: `Goods Received Notes (${grns.length})` },
          { id: 'suppliers', label: `Suppliers (${suppliers.length})` },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium ${tab === t.id ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">{error}</div>}
      {notice && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">{notice}</div>}
      {loading && <div className="text-xs text-slate-500">Loading procurement data...</div>}

      {tab === 'suppliers' && (
        <div className="space-y-4">
          {canCreate && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                runAction(() => procSvc.registerSupplier({ name: supName, supplier_category: supCategory }), 'Supplier registered.');
                setSupName('');
              }}
              className="rounded-xl border border-slate-200 bg-white p-4 grid gap-2 sm:grid-cols-3 items-end text-xs"
            >
              <input required placeholder="Supplier name" value={supName} onChange={(e) => setSupName(e.target.value)} className="rounded border border-slate-300 px-2.5 py-1.5" />
              <input placeholder="Category" value={supCategory} onChange={(e) => setSupCategory(e.target.value)} className="rounded border border-slate-300 px-2.5 py-1.5" />
              <button type="submit" className="rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-700">Register Supplier</button>
            </form>
          )}
          <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="p-2.5 text-left">Code</th>
                  <th className="p-2.5 text-left">Supplier</th>
                  <th className="p-2.5 text-left">Category</th>
                  <th className="p-2.5 text-right">POs</th>
                  <th className="p-2.5 text-right">Open AP (RWF)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {suppliers.map((s) => (
                  <tr key={s.id}>
                    <td className="p-2.5 font-mono">{s.vendor_code}</td>
                    <td className="p-2.5">{s.name}</td>
                    <td className="p-2.5">{s.supplier_category || 'General'}</td>
                    <td className="p-2.5 text-right">{s.po_count || 0}</td>
                    <td className="p-2.5 text-right">{fmt(s.open_ap_balance)}</td>
                  </tr>
                ))}
                {suppliers.length === 0 && <tr><td colSpan={5} className="p-4 text-center text-slate-400">No suppliers registered.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'prs' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="p-2.5 text-left">PR No</th>
                <th className="p-2.5 text-left">Justification</th>
                <th className="p-2.5 text-left">Priority</th>
                <th className="p-2.5 text-left">Status</th>
                <th className="p-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {prs.map((pr) => (
                <tr key={pr.id}>
                  <td className="p-2.5 font-mono">{pr.pr_no}</td>
                  <td className="p-2.5">{pr.justification}</td>
                  <td className="p-2.5">{pr.priority}</td>
                  <td className="p-2.5">{pr.status}</td>
                  <td className="p-2.5 text-right space-x-1">
                    {canApprove && pr.status === 'submitted' && (
                      <>
                        <button type="button" onClick={() => runAction(() => procSvc.reviewPurchaseRequest(pr.id, { decision: 'approved' }), `Approved ${pr.pr_no}`)} className="rounded bg-emerald-600 px-2 py-1 text-[11px] text-white">Approve</button>
                        <button type="button" onClick={() => runAction(() => procSvc.reviewPurchaseRequest(pr.id, { decision: 'rejected', decision_reason: 'Rejected' }), `Rejected ${pr.pr_no}`)} className="rounded bg-rose-600 px-2 py-1 text-[11px] text-white">Reject</button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
              {prs.length === 0 && <tr><td colSpan={5} className="p-4 text-center text-slate-400">No purchase requests.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'pos' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="p-2.5 text-left">PO No</th>
                <th className="p-2.5 text-left">Supplier</th>
                <th className="p-2.5 text-left">Order Date</th>
                <th className="p-2.5 text-right">Total (RWF)</th>
                <th className="p-2.5 text-left">Status</th>
                <th className="p-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {pos.map((po) => (
                <tr key={po.id}>
                  <td className="p-2.5 font-mono">{po.po_no}</td>
                  <td className="p-2.5">{po.vendor_name}</td>
                  <td className="p-2.5">{String(po.order_date).slice(0, 10)}</td>
                  <td className="p-2.5 text-right font-semibold">{fmt(po.total_amount)}</td>
                  <td className="p-2.5">{po.status}</td>
                  <td className="p-2.5 text-right">
                    {canApprove && po.status === 'draft' && (
                      <button type="button" onClick={() => runAction(() => procSvc.approvePurchaseOrder(po.id), `Approved ${po.po_no}`)} className="rounded bg-emerald-600 px-2 py-1 text-[11px] text-white">Approve PO</button>
                    )}
                  </td>
                </tr>
              ))}
              {pos.length === 0 && <tr><td colSpan={6} className="p-4 text-center text-slate-400">No purchase orders.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'grns' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="p-2.5 text-left">GRN No</th>
                <th className="p-2.5 text-left">PO No</th>
                <th className="p-2.5 text-left">Supplier</th>
                <th className="p-2.5 text-left">Received Date</th>
                <th className="p-2.5 text-left">Status</th>
                <th className="p-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {grns.map((g) => (
                <tr key={g.id}>
                  <td className="p-2.5 font-mono">{g.grn_no}</td>
                  <td className="p-2.5 font-mono">{g.po_no}</td>
                  <td className="p-2.5">{g.vendor_name}</td>
                  <td className="p-2.5">{String(g.received_date).slice(0, 10)}</td>
                  <td className="p-2.5">{g.status}</td>
                  <td className="p-2.5 text-right">
                    {canCreateApBill && g.status === 'recorded' && (
                      <button type="button" onClick={() => runAction(() => procSvc.createApBillFromGrn(g.id, {}), `Created AP Bill from ${g.grn_no}`)} className="rounded bg-sky-600 px-2 py-1 text-[11px] text-white">Generate AP Bill</button>
                    )}
                  </td>
                </tr>
              ))}
              {grns.length === 0 && <tr><td colSpan={6} className="p-4 text-center text-slate-400">No Goods Received Notes recorded.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
