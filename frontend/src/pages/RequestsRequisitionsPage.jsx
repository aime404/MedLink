import { useCallback, useEffect, useState } from 'react';
import { ClipboardList, PackageCheck, ShoppingCart } from 'lucide-react';
import StockTransfersAndReorderPanel from '../components/requests/StockTransfersAndReorderPanel';
import {
  getRequestsDashboard,
  listInternalRequests,
  getInternalRequestDetails,
  createInternalRequest,
  submitInternalRequest,
  reviewInternalRequest,
  fulfillInternalRequest,
  createShortageRequisition,
} from '../services/requestsRequisitionsService';

export default function RequestsRequisitionsPage() {
  const [dashboard, setDashboard] = useState(null);
  const [requests, setRequests] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [details, setDetails] = useState(null);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');

  const [form, setForm] = useState({
    department_id: '',
    purpose: '',
    required_date: '',
    item_name: '',
    item_category: 'medical_supply',
    quantity_requested: '1',
    unit_of_measure: 'box',
    submit_immediately: true,
  });

  const loadAll = useCallback(async () => {
    try {
      setError('');
      const [dash, list] = await Promise.all([
        getRequestsDashboard().catch(() => null),
        listInternalRequests().catch(() => []),
      ]);
      setDashboard(dash);
      setRequests(list || []);
      if (selectedId) {
        const d = await getInternalRequestDetails(selectedId);
        setDetails(d);
      }
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Unable to load requests and requisitions.');
    }
  }, [selectedId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  async function selectRequest(id) {
    setSelectedId(id);
    setError('');
    try {
      const d = await getInternalRequestDetails(id);
      setDetails(d);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Unable to load request details.');
    }
  }

  async function handleCreate(e) {
    e.preventDefault();
    setError('');
    setFeedback('');
    try {
      const created = await createInternalRequest({
        department_id: Number(form.department_id),
        purpose: form.purpose,
        required_date: form.required_date || null,
        submit_immediately: form.submit_immediately,
        items: [
          {
            item_name: form.item_name,
            item_category: form.item_category,
            quantity_requested: Number(form.quantity_requested),
            unit_of_measure: form.unit_of_measure,
          },
        ],
      });
      setForm((f) => ({ ...f, purpose: '', item_name: '', quantity_requested: '1' }));
      setFeedback(`Request ${created.request_no} created (${created.status}).`);
      await selectRequest(created.id);
      await loadAll();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to create internal request.');
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
          <ClipboardList className="w-5 h-5 text-blue-600" />
          Requests &amp; Requisitions
        </h1>
        <p className="text-xs text-slate-500">
          Internal departmental supply requests, storekeeper stock verification &amp; fulfilment, shortage requisitions, and procurement tracking.
        </p>
      </div>

      {error && <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}</div>}
      {feedback && <div className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700">{feedback}</div>}

      {dashboard && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <div className="rounded-lg border bg-white p-3">
            <div className="text-[11px] text-slate-500">Internal Requests</div>
            <div className="text-lg font-bold">{(dashboard.internal_requests_by_status || []).reduce((a, b) => a + Number(b.count || 0), 0)}</div>
          </div>
          <div className="rounded-lg border bg-white p-3">
            <div className="text-[11px] text-slate-500">Stock Shortages</div>
            <div className="text-lg font-bold text-amber-700">{dashboard.stock_shortages?.length || 0}</div>
          </div>
          <div className="rounded-lg border bg-white p-3">
            <div className="text-[11px] text-slate-500">Purchase Requisitions</div>
            <div className="text-lg font-bold text-blue-700">{(dashboard.requisitions_summary || []).reduce((a, b) => a + Number(b.count || 0), 0)}</div>
          </div>
          <div className="rounded-lg border bg-white p-3">
            <div className="text-[11px] text-slate-500">Purchase Orders</div>
            <div className="text-lg font-bold text-emerald-700">{(dashboard.purchase_orders_summary || []).reduce((a, b) => a + Number(b.count || 0), 0)}</div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <div className="space-y-4">
          <form onSubmit={handleCreate} className="rounded-xl border border-slate-200 bg-white p-4 space-y-2 text-xs">
            <div className="font-semibold text-slate-800">New Departmental Supply Request</div>
            <input type="number" required placeholder="Department ID" value={form.department_id} onChange={(e) => setForm((f) => ({ ...f, department_id: e.target.value }))} className="w-full rounded border px-2 py-1.5" />
            <input type="text" required placeholder="Item name" value={form.item_name} onChange={(e) => setForm((f) => ({ ...f, item_name: e.target.value }))} className="w-full rounded border px-2 py-1.5" />
            <div className="grid grid-cols-3 gap-1.5">
              <select value={form.item_category} onChange={(e) => setForm((f) => ({ ...f, item_category: e.target.value }))} className="rounded border px-2 py-1 bg-white">
                <option value="medical_supply">Medical</option>
                <option value="medication">Medication</option>
                <option value="non_medical">Non-Medical</option>
              </select>
              <input type="number" min="1" required value={form.quantity_requested} onChange={(e) => setForm((f) => ({ ...f, quantity_requested: e.target.value }))} className="rounded border px-2 py-1" />
              <input type="text" required value={form.unit_of_measure} onChange={(e) => setForm((f) => ({ ...f, unit_of_measure: e.target.value }))} className="rounded border px-2 py-1" />
            </div>
            <input type="text" required placeholder="Purpose / justification" value={form.purpose} onChange={(e) => setForm((f) => ({ ...f, purpose: e.target.value }))} className="w-full rounded border px-2 py-1.5" />
            <input type="date" value={form.required_date} onChange={(e) => setForm((f) => ({ ...f, required_date: e.target.value }))} className="w-full rounded border px-2 py-1.5" />
            <button type="submit" className="w-full rounded bg-blue-600 py-1.5 text-white font-medium">Submit Request</button>
          </form>

          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2 text-xs">
            <div className="font-semibold text-slate-800">Internal Requests ({requests.length})</div>
            <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
              {requests.map((r) => (
                <button key={r.id} type="button" onClick={() => selectRequest(r.id)} className={`w-full text-left py-2 px-2 rounded ${selectedId === r.id ? 'bg-blue-50' : 'hover:bg-slate-50'}`}>
                  <div className="font-semibold text-slate-900">{r.request_no} · {r.department_name}</div>
                  <div className="text-slate-500">By {r.requested_by_name} · Status: <strong>{r.status}</strong></div>
                </button>
              ))}
              {requests.length === 0 && <div className="text-slate-400 py-2">No internal requests yet.</div>}
            </div>
          </div>
        </div>

        <div className="lg:col-span-2 space-y-4">
          {!details ? (
            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-400">
              Select an internal request to review items, approve/reject, fulfill stock, or raise a shortage requisition.
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
                <div>
                  <h2 className="text-sm font-bold text-slate-900">{details.request_no} · {details.department_name}</h2>
                  <div className="text-slate-500">Purpose: {details.purpose} · Status: <strong>{details.status}</strong></div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {details.status === 'draft' && (
                    <button type="button" onClick={async () => { await submitInternalRequest(details.id); await loadAll(); }} className="rounded bg-blue-600 px-2.5 py-1 text-white">Submit</button>
                  )}
                  {['submitted', 'pending_approval'].includes(details.status) && (
                    <>
                      <button type="button" onClick={async () => { await reviewInternalRequest(details.id, { action: 'approve' }); await loadAll(); }} className="rounded bg-emerald-600 px-2.5 py-1 text-white">Approve</button>
                      <button type="button" onClick={async () => { const r = window.prompt('Rejection reason:'); if (r) { await reviewInternalRequest(details.id, { action: 'reject', reason: r }); await loadAll(); } }} className="rounded border border-rose-300 px-2.5 py-1 text-rose-700">Reject</button>
                    </>
                  )}
                  {['approved', 'partially_fulfilled'].includes(details.status) && (
                    <>
                      <button
                        type="button"
                        onClick={async () => {
                          await fulfillInternalRequest(details.id, {
                            idempotency_key: `ui-${Date.now()}`,
                            lines: details.items.map((it) => ({ request_item_id: it.id, issue_qty: Math.max(0, it.quantity_requested - it.quantity_issued) })),
                          });
                          await loadAll();
                        }}
                        className="inline-flex items-center gap-1 rounded bg-indigo-600 px-2.5 py-1 text-white"
                      >
                        <PackageCheck className="w-3.5 h-3.5" /> Fulfill Available
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await createShortageRequisition(details.id, { justification: `Shortage from ${details.request_no}` });
                          setFeedback('Shortage procurement requisition created.');
                          await loadAll();
                        }}
                        className="inline-flex items-center gap-1 rounded bg-amber-600 px-2.5 py-1 text-white"
                      >
                        <ShoppingCart className="w-3.5 h-3.5" /> Raise Requisition
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div>
                <div className="font-semibold text-slate-800 mb-1">Requested Items</div>
                {(details.items || []).map((it) => (
                  <div key={it.id} className="flex justify-between border-b py-1.5">
                    <span><strong>{it.item_name}</strong> ({it.item_category})</span>
                    <span>Requested: {it.quantity_requested} {it.unit_of_measure} · Issued: {it.quantity_issued} · Shortage: {it.quantity_shortage}</span>
                  </div>
                ))}
              </div>

              <div>
                <div className="font-semibold text-slate-800 mb-1">Lifecycle History</div>
                {(details.events || []).map((ev) => (
                  <div key={ev.id} className="text-[11px] text-slate-600 border-b py-1">
                    <strong>{ev.new_status}</strong> by {ev.actor_name} — {ev.note} ({String(ev.created_at).slice(0, 19).replace('T', ' ')})
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      <StockTransfersAndReorderPanel />
    </div>
  );
}
