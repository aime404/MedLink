import { useCallback, useEffect, useState } from 'react';
import {
  createDrugBatch,
  createPosSale,
  getPharmacyAnalytics,
  listControlledDrugLogs,
  listDrugBatches,
  listDrugRecalls,
  listPosSales,
  quarantineDrugBatch,
  returnPosSale,
  verifyDrugRecall,
} from '../../services/pharmacyService';

export function PharmacyPosTab({ drugs = [], canSell = false, canApproveReturn = false, onSaleComplete }) {
  const [sales, setSales] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [selectedDrugId, setSelectedDrugId] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('cash');
  const [discountAmount, setDiscountAmount] = useState(0);
  const [submitting, setSubmitting] = useState(false);

  const otcDrugs = drugs.filter((d) => Number(d.requires_prescription) === 0 && Number(d.is_active ?? 1) === 1);
  const selectedDrug = otcDrugs.find((d) => String(d.id) === String(selectedDrugId));
  const subtotal = selectedDrug ? Number(selectedDrug.unit_price || 0) * Math.max(1, Number(quantity || 1)) : 0;
  const total = Math.max(0, subtotal - Number(discountAmount || 0));

  const loadSales = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const rows = await listPosSales();
      setSales(rows);
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to load POS sales.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSales();
  }, [loadSales]);

  async function handleCheckout(e) {
    e.preventDefault();
    if (!selectedDrugId) {
      setError('Select an OTC medicine first.');
      return;
    }
    setSubmitting(true);
    setError('');
    setSuccess('');
    try {
      const res = await createPosSale({
        customer_name: customerName || 'Walk-in Customer',
        customer_phone: customerPhone || null,
        payment_method: paymentMethod,
        discount_amount: Number(discountAmount || 0),
        client_request_id: `POS-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        items: [{ drug_id: Number(selectedDrugId), quantity: Number(quantity) }],
      });
      setSuccess(`OTC Sale ${res.sale_no} completed (Receipt: ${res.receipt_no}, Total: ${res.total_amount} RWF).`);
      setQuantity(1);
      setDiscountAmount(0);
      await loadSales();
      if (onSaleComplete) onSaleComplete();
    } catch (err) {
      setError(err?.response?.data?.message || 'OTC POS checkout failed.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleReturn(saleId) {
    const reason = window.prompt('Enter return/refund reason:');
    if (!reason) return;
    try {
      await returnPosSale(saleId, { return_reason: reason, restock_verified: false });
      setSuccess('POS sale refunded and returned stock quarantined for inspection.');
      await loadSales();
      if (onSaleComplete) onSaleComplete();
    } catch (err) {
      setError(err?.response?.data?.message || 'Refund failed.');
    }
  }

  return (
    <div className="space-y-4">
      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{error}</div>}
      {success && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-700">{success}</div>}

      {canSell && (
        <form onSubmit={handleCheckout} className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold text-[#0B1F3A]">Walk-In OTC Point of Sale (POS)</h3>
            <span className="text-xs text-slate-500">Prescription-only medicines are blocked from OTC POS</span>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">OTC Product</label>
              <select
                value={selectedDrugId}
                onChange={(e) => setSelectedDrugId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="">Select OTC product...</option>
                {otcDrugs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.stock_qty} {d.unit || 'unit'} avail) — {d.unit_price} RWF
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Quantity</label>
              <input
                type="number"
                min={1}
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Payment Method</label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="cash">Cash</option>
                <option value="momo">MTN MoMo</option>
                <option value="mtn_momo_code">MoMo Pay Code</option>
                <option value="airtel">Airtel Money</option>
                <option value="card">Card</option>
                <option value="bank">Bank Transfer</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Customer Name</label>
              <input
                type="text"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                placeholder="Walk-in Customer"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Customer Phone</label>
              <input
                type="text"
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                placeholder="078..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Discount (RWF)</label>
              <input
                type="number"
                min={0}
                value={discountAmount}
                onChange={(e) => setDiscountAmount(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>
          <div className="flex items-center justify-between pt-2 border-t border-slate-100">
            <div className="text-sm text-slate-700">
              Subtotal: <strong>{subtotal.toFixed(2)} RWF</strong> · Total Payable: <strong className="text-[#1677F2]">{total.toFixed(2)} RWF</strong>
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-[#1677F2] px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {submitting ? 'Processing...' : 'Complete OTC Sale & Issue Receipt'}
            </button>
          </div>
        </form>
      )}

      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
        <h3 className="text-base font-semibold text-[#0B1F3A] mb-3">OTC POS Sales History</h3>
        {loading ? (
          <div className="text-sm text-slate-500">Loading POS sales...</div>
        ) : sales.length === 0 ? (
          <div className="text-sm text-slate-500">No OTC POS sales recorded yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm text-left">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-3 py-2">Sale #</th>
                  <th className="px-3 py-2">Customer</th>
                  <th className="px-3 py-2">Method</th>
                  <th className="px-3 py-2">Total</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sales.map((s) => (
                  <tr key={s.id}>
                    <td className="px-3 py-2 font-mono text-xs">{s.sale_no}</td>
                    <td className="px-3 py-2">{s.customer_name || 'Walk-in'}</td>
                    <td className="px-3 py-2 uppercase text-xs">{s.payment_method}</td>
                    <td className="px-3 py-2 font-medium">{Number(s.total_amount).toFixed(2)} RWF</td>
                    <td className="px-3 py-2">
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium">{s.status}</span>
                    </td>
                    <td className="px-3 py-2">
                      {canApproveReturn && s.status === 'paid' && (
                        <button
                          type="button"
                          onClick={() => handleReturn(s.id)}
                          className="text-xs font-semibold text-red-600 hover:underline"
                        >
                          Return / Refund
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export function PharmacyBatchesAndRecallsTab({ drugs = [], canManageStock = false, onChanged }) {
  const [batches, setBatches] = useState([]);
  const [recalls, setRecalls] = useState([]);
  const [ctrlLogs, setCtrlLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [batchForm, setBatchForm] = useState({ drug_id: '', batch_number: '', expiry_date: '', quantity: 10, unit_cost: '' });

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [b, r, c] = await Promise.all([listDrugBatches(), listDrugRecalls(), listControlledDrugLogs()]);
      setBatches(b);
      setRecalls(r);
      setCtrlLogs(c);
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to load batches & recalls.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  async function handleAddBatch(e) {
    e.preventDefault();
    setError('');
    try {
      await createDrugBatch({
        drug_id: Number(batchForm.drug_id),
        batch_number: batchForm.batch_number,
        expiry_date: batchForm.expiry_date,
        quantity: Number(batchForm.quantity),
        unit_cost: batchForm.unit_cost !== '' ? Number(batchForm.unit_cost) : null,
      });
      setBatchForm({ drug_id: '', batch_number: '', expiry_date: '', quantity: 10, unit_cost: '' });
      await loadAll();
      if (onChanged) onChanged();
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to create drug batch.');
    }
  }

  async function handleQuarantine(batchId) {
    const reason = window.prompt('Enter quarantine/recall reason:');
    if (!reason) return;
    try {
      await quarantineDrugBatch(batchId, { recall_type: 'quarantine', reason });
      await loadAll();
      if (onChanged) onChanged();
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to quarantine batch.');
    }
  }

  async function handleVerifyRecall(recallId, decision) {
    try {
      await verifyDrugRecall(recallId, { decision, disposal_notes: `Verified ${decision}` });
      await loadAll();
      if (onChanged) onChanged();
    } catch (err) {
      setError(err?.response?.data?.message || 'Verification failed.');
    }
  }

  return (
    <div className="space-y-4">
      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">{error}</div>}

      {canManageStock && (
        <form onSubmit={handleAddBatch} className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-3">
          <h3 className="text-base font-semibold text-[#0B1F3A]">Receive New Drug Batch (FEFO)</h3>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-5">
            <select
              required
              value={batchForm.drug_id}
              onChange={(e) => setBatchForm({ ...batchForm, drug_id: e.target.value })}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">Select medicine...</option>
              {drugs.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
            <input
              required
              type="text"
              placeholder="Batch #"
              value={batchForm.batch_number}
              onChange={(e) => setBatchForm({ ...batchForm, batch_number: e.target.value })}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              required
              type="date"
              value={batchForm.expiry_date}
              onChange={(e) => setBatchForm({ ...batchForm, expiry_date: e.target.value })}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              required
              type="number"
              min={1}
              placeholder="Qty"
              value={batchForm.quantity}
              onChange={(e) => setBatchForm({ ...batchForm, quantity: e.target.value })}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <button type="submit" className="rounded-lg bg-[#1677F2] px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700">
              Receive Batch
            </button>
          </div>
        </form>
      )}

      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
        <h3 className="text-base font-semibold text-[#0B1F3A] mb-3">FEFO Batch Register (Earliest Expiry First)</h3>
        {loading ? (
          <div className="text-sm text-slate-500">Loading batches...</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm text-left">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-3 py-2">Medicine</th>
                  <th className="px-3 py-2">Batch #</th>
                  <th className="px-3 py-2">Expiry</th>
                  <th className="px-3 py-2">Remaining</th>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {batches.map((b) => (
                  <tr key={b.id}>
                    <td className="px-3 py-2 font-medium">{b.drug_name}</td>
                    <td className="px-3 py-2 font-mono text-xs">{b.batch_number}</td>
                    <td className="px-3 py-2">{b.expiry_date}</td>
                    <td className="px-3 py-2">{b.remaining_qty} / {b.received_qty}</td>
                    <td className="px-3 py-2"><span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs">{b.status}</span></td>
                    <td className="px-3 py-2">
                      {canManageStock && b.status === 'active' && (
                        <button type="button" onClick={() => handleQuarantine(b.id)} className="text-xs font-semibold text-amber-700 hover:underline">
                          Quarantine / Recall
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <h3 className="text-base font-semibold text-[#0B1F3A] mb-3">Recalls, Returns & Quarantine ({recalls.length})</h3>
          {recalls.length === 0 ? (
            <div className="text-sm text-slate-500">No quarantined or recalled batches.</div>
          ) : (
            <div className="space-y-2 text-sm">
              {recalls.map((r) => (
                <div key={r.id} className="rounded-lg border border-slate-200 p-3 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-medium">{r.drug_name} ({r.batch_number || 'N/A'}) — {r.recall_type}</div>
                    <div className="text-xs text-slate-500">{r.reason} · Status: <strong>{r.status}</strong></div>
                  </div>
                  {canManageStock && r.status === 'quarantined' && (
                    <div className="flex gap-2">
                      <button type="button" onClick={() => handleVerifyRecall(r.id, 'returned_to_stock')} className="text-xs font-semibold text-emerald-700 hover:underline">Return to Stock</button>
                      <button type="button" onClick={() => handleVerifyRecall(r.id, 'disposed')} className="text-xs font-semibold text-red-700 hover:underline">Dispose</button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
          <h3 className="text-base font-semibold text-[#0B1F3A] mb-3">Controlled Substance Register ({ctrlLogs.length})</h3>
          {ctrlLogs.length === 0 ? (
            <div className="text-sm text-slate-500">No controlled substance movements recorded.</div>
          ) : (
            <div className="space-y-2 text-xs">
              {ctrlLogs.slice(0, 15).map((l) => (
                <div key={l.id} className="rounded-lg border border-slate-100 p-2.5 flex justify-between">
                  <div>
                    <strong>{l.drug_name}</strong> ({l.action_type}) · Δ {l.quantity_delta} (Bal: {l.balance_after})
                    <div className="text-slate-500">By {l.performed_by_name}{l.witnessed_by_name ? ` · Witness: ${l.witnessed_by_name}` : ''}</div>
                  </div>
                  <span className="text-slate-400">{String(l.created_at).slice(0, 10)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function PharmacyAnalyticsTab() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    getPharmacyAnalytics()
      .then(setData)
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div className="text-sm text-slate-500">Loading pharmacy analytics...</div>;
  if (!data) return <div className="text-sm text-slate-500">Analytics unavailable.</div>;

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="text-xs text-slate-500">Total Stock Value</div>
        <div className="text-xl font-bold text-[#0B1F3A] mt-1">{Number(data.stock?.total_stock_value || 0).toFixed(2)} RWF</div>
        <div className="text-xs text-slate-500 mt-1">Low Stock: {data.stock?.low_stock_count || 0} · Out: {data.stock?.out_of_stock_count || 0}</div>
      </div>
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="text-xs text-slate-500">Batch Expiry & Quarantine</div>
        <div className="text-xl font-bold text-amber-700 mt-1">{data.batches?.near_expiry_30d_batches || 0} Near Expiry</div>
        <div className="text-xs text-slate-500 mt-1">Expired: {data.batches?.expired_batches || 0} · Quarantined/Recalled: {data.batches?.quarantined_or_recalled_batches || 0}</div>
      </div>
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="text-xs text-slate-500">OTC POS Revenue</div>
        <div className="text-xl font-bold text-[#1677F2] mt-1">{Number(data.pos?.pos_revenue || 0).toFixed(2)} RWF</div>
        <div className="text-xs text-slate-500 mt-1">Sales: {data.pos?.total_pos_sales || 0} · Refunds: {Number(data.pos?.pos_refunds || 0).toFixed(2)} RWF</div>
      </div>
      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="text-xs text-slate-500">Prescriptions & Controlled</div>
        <div className="text-xl font-bold text-emerald-700 mt-1">{data.prescriptions?.dispensed_rx || 0} Dispensed</div>
        <div className="text-xs text-slate-500 mt-1">Pending: {data.prescriptions?.pending_rx || 0} · Controlled Logs: {data.controlled?.controlled_movements_count || 0}</div>
      </div>
    </div>
  );
}
