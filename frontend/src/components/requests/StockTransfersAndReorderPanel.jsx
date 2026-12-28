import { useCallback, useEffect, useState } from 'react';
import {
  approveStockTransfer,
  dispatchStockTransfer,
  generateAutoReorderProposals,
  listAutoReorderProposals,
  listStockTransfers,
  receiveStockTransfer,
  reviewAutoReorderProposal,
} from '../../services/requestsRequisitionsService';

export default function StockTransfersAndReorderPanel() {
  const [transfers, setTransfers] = useState([]);
  const [proposals, setProposals] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [t, p] = await Promise.all([listStockTransfers(), listAutoReorderProposals()]);
      setTransfers(t);
      setProposals(p);
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to load stock transfers & reorder proposals.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function runAction(fn, successMsg) {
    setError('');
    setMessage('');
    try {
      await fn();
      setMessage(successMsg);
      await loadData();
    } catch (err) {
      setError(err?.response?.data?.message || 'Action failed.');
    }
  }

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 mt-6">
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold text-[#0B1F3A]">Inter-Store Stock Transfers</h3>
          <span className="text-xs text-slate-500">{transfers.length} transfers</span>
        </div>
        {error && <div className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>}
        {message && <div className="rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-700">{message}</div>}
        {loading ? (
          <div className="text-sm text-slate-500">Loading transfers...</div>
        ) : transfers.length === 0 ? (
          <div className="text-sm text-slate-500">No inter-store stock transfers yet.</div>
        ) : (
          <div className="space-y-2 text-sm">
            {transfers.map((t) => (
              <div key={t.id} className="rounded-lg border border-slate-200 p-3 flex items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-slate-800">{t.transfer_no}: {t.from_store_name} → {t.to_store_name}</div>
                  <div className="text-xs text-slate-500">Status: <strong>{t.status}</strong> · By {t.requested_by_name}</div>
                </div>
                <div className="flex gap-2 text-xs">
                  {t.status === 'requested' && (
                    <button type="button" onClick={() => runAction(() => approveStockTransfer(t.id), 'Transfer approved.')} className="text-[#1677F2] font-semibold hover:underline">Approve</button>
                  )}
                  {t.status === 'approved' && (
                    <button type="button" onClick={() => runAction(() => dispatchStockTransfer(t.id), 'Transfer dispatched.')} className="text-amber-700 font-semibold hover:underline">Dispatch</button>
                  )}
                  {t.status === 'dispatched' && (
                    <button type="button" onClick={() => runAction(() => receiveStockTransfer(t.id), 'Transfer received.')} className="text-emerald-700 font-semibold hover:underline">Receive</button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold text-[#0B1F3A]">Low-Stock Auto-Reorder Proposals</h3>
          <button
            type="button"
            onClick={() => runAction(() => generateAutoReorderProposals({}), 'Auto-reorder scan completed.')}
            className="rounded-lg bg-[#1677F2] px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
          >
            Scan Low Stock
          </button>
        </div>
        {loading ? (
          <div className="text-sm text-slate-500">Loading proposals...</div>
        ) : proposals.length === 0 ? (
          <div className="text-sm text-slate-500">No pending reorder proposals.</div>
        ) : (
          <div className="space-y-2 text-sm">
            {proposals.map((p) => (
              <div key={p.id} className="rounded-lg border border-slate-200 p-3 flex items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-slate-800">{p.drug_name || p.consumable_name}</div>
                  <div className="text-xs text-slate-500">
                    Stock: {p.current_stock} (Reorder: {p.reorder_level}) · Suggested Qty: <strong>{p.suggested_qty}</strong> · Status: <strong>{p.status}</strong>
                  </div>
                </div>
                {p.status === 'pending' && (
                  <div className="flex gap-2 text-xs">
                    <button type="button" onClick={() => runAction(() => reviewAutoReorderProposal(p.id, { decision: 'approve_to_pr' }), 'Converted to Purchase Request.')} className="text-emerald-700 font-semibold hover:underline">Approve → PR</button>
                    <button type="button" onClick={() => runAction(() => reviewAutoReorderProposal(p.id, { decision: 'dismiss' }), 'Proposal dismissed.')} className="text-slate-500 hover:underline">Dismiss</button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
