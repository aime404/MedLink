import { useCallback, useEffect, useState } from 'react';
import {
  getPortalBillingOverview,
  getPortalInvoiceDetail,
  getPortalReceipt,
  listMyPortalFeedback,
  submitPortalBillingInquiry,
  submitPortalFeedback,
} from '../../services/feedbackAndBillingPortalService';

export function PatientBillingSelfServiceSection({ activePatientId = null }) {
  const [data, setData] = useState(null);
  const [selectedInvoice, setSelectedInvoice] = useState(null);
  const [receipt, setReceipt] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [inqForm, setInqForm] = useState({ invoice_id: '', subject: '', message: '' });

  const loadBilling = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await getPortalBillingOverview(activePatientId ? { patient_id: activePatientId } : {});
      setData(res);
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to load billing history.');
    } finally {
      setLoading(false);
    }
  }, [activePatientId]);

  useEffect(() => {
    loadBilling();
  }, [loadBilling]);

  async function handleViewInvoice(invId) {
    setError('');
    try {
      const detail = await getPortalInvoiceDetail(invId, activePatientId ? { patient_id: activePatientId } : {});
      setSelectedInvoice(detail);
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to load invoice details.');
    }
  }

  async function handleViewReceipt(payId) {
    setError('');
    try {
      const r = await getPortalReceipt(payId, activePatientId ? { patient_id: activePatientId } : {});
      setReceipt(r);
    } catch (err) {
      setError(err?.response?.data?.message || 'Receipt unavailable.');
    }
  }

  async function handleInquiry(e) {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      const res = await submitPortalBillingInquiry({
        patient_id: activePatientId || null,
        invoice_id: inqForm.invoice_id ? Number(inqForm.invoice_id) : null,
        subject: inqForm.subject,
        message: inqForm.message,
        client_request_id: `INQ-${Date.now()}`,
      });
      setSuccess(`Billing inquiry ${res.inquiry_no} submitted.`);
      setInqForm({ invoice_id: '', subject: '', message: '' });
      await loadBilling();
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to submit billing inquiry.');
    }
  }

  if (loading) return <div className="rounded-xl bg-white p-5 text-sm text-slate-500">Loading billing self-service...</div>;

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-base font-semibold text-[#0B1F3A]">Billing, Insurance &amp; Receipts</h3>
        <span className="text-xs text-slate-500">Patient vs Insurer balances &amp; official receipts</span>
      </div>

      {error && <div className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>}
      {success && <div className="rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-700">{success}</div>}

      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-slate-200 text-xs text-left">
          <thead className="bg-slate-50 uppercase text-slate-500">
            <tr>
              <th className="px-3 py-2">Invoice #</th>
              <th className="px-3 py-2">Total</th>
              <th className="px-3 py-2">Patient Share</th>
              <th className="px-3 py-2">Insurer Share</th>
              <th className="px-3 py-2">Approved Paid</th>
              <th className="px-3 py-2">Pending Approval</th>
              <th className="px-3 py-2">Patient Due</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {(data?.invoices || []).map((inv) => (
              <tr key={inv.id}>
                <td className="px-3 py-2 font-mono">{inv.invoice_no}</td>
                <td className="px-3 py-2">{inv.total_amount.toFixed(2)}</td>
                <td className="px-3 py-2">{inv.patient_amount.toFixed(2)}</td>
                <td className="px-3 py-2">{inv.insurance_amount.toFixed(2)}</td>
                <td className="px-3 py-2 text-emerald-700">{inv.approved_patient_paid.toFixed(2)}</td>
                <td className="px-3 py-2 text-amber-700">{inv.pending_approval_amount.toFixed(2)}</td>
                <td className="px-3 py-2 font-semibold">{inv.outstanding_patient_balance.toFixed(2)}</td>
                <td className="px-3 py-2">{inv.status}</td>
                <td className="px-3 py-2">
                  <button type="button" onClick={() => handleViewInvoice(inv.id)} className="text-[#1677F2] font-semibold hover:underline">View Items</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {(data?.invoices || []).length === 0 && <div className="text-xs text-slate-500 py-2">No invoices found.</div>}
      </div>

      {selectedInvoice && (
        <div className="rounded-lg border border-blue-200 bg-[#F5F7FB] p-4 text-xs space-y-2">
          <div className="flex justify-between font-semibold text-[#0B1F3A]">
            <span>Invoice {selectedInvoice.invoice.invoice_no} — Itemized Charges</span>
            <button type="button" onClick={() => setSelectedInvoice(null)} className="text-slate-500">Close</button>
          </div>
          {(selectedInvoice.items || []).map((it) => (
            <div key={it.id} className="flex justify-between border-b border-slate-200 py-1">
              <span>{it.description} × {it.quantity}</span>
              <span>{Number(it.line_total).toFixed(2)} RWF (Pat: {Number(it.patient_share).toFixed(2)} / Ins: {Number(it.insurance_share).toFixed(2)})</span>
            </div>
          ))}
        </div>
      )}

      {(data?.payments || []).length > 0 && (
        <div className="space-y-2">
          <div className="text-xs font-semibold text-slate-700">Payment History</div>
          <div className="space-y-1.5 text-xs">
            {data.payments.map((p) => (
              <div key={p.id} className="rounded border border-slate-200 p-2.5 flex items-center justify-between">
                <div>
                  <strong>{p.amount.toFixed(2)} RWF</strong> via {p.method} ({p.invoice_no}) — <strong>{p.approval_status}</strong>
                  <div className="text-slate-500">{p.status_explanation}</div>
                </div>
                {p.receipt_available && (
                  <button type="button" onClick={() => handleViewReceipt(p.id)} className="text-[#1677F2] font-semibold hover:underline">View Receipt</button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {receipt && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs space-y-1">
          <div className="flex justify-between font-bold text-emerald-900">
            <span>Official Receipt: {receipt.receipt_no}</span>
            <button type="button" onClick={() => setReceipt(null)}>Close</button>
          </div>
          <div>Facility: {receipt.facility_name} · Invoice: {receipt.invoice_no} · Amount: {receipt.amount.toFixed(2)} RWF ({receipt.method})</div>
        </div>
      )}

      <form onSubmit={handleInquiry} className="border-t pt-3 space-y-2">
        <div className="text-xs font-semibold text-[#0B1F3A]">Submit Billing Assistance / Dispute Request</div>
        <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
          <select value={inqForm.invoice_id} onChange={(e) => setInqForm({ ...inqForm, invoice_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs">
            <option value="">General billing inquiry...</option>
            {(data?.invoices || []).map((inv) => <option key={inv.id} value={inv.id}>{inv.invoice_no}</option>)}
          </select>
          <input required placeholder="Subject" value={inqForm.subject} onChange={(e) => setInqForm({ ...inqForm, subject: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs" />
          <input required placeholder="Describe your billing question..." value={inqForm.message} onChange={(e) => setInqForm({ ...inqForm, message: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs" />
        </div>
        <button type="submit" className="rounded-lg bg-[#1677F2] px-3 py-1.5 text-xs font-semibold text-white">Submit Billing Inquiry</button>
      </form>
    </div>
  );
}

export function PatientCustomerFeedbackSection({ activePatientId = null }) {
  const [history, setHistory] = useState([]);
  const [form, setForm] = useState({
    service_category: 'reception',
    rating: 'Excellent',
    problem_description: '',
    comments: '',
    suggestions: '',
    is_anonymous: false,
    is_confidential: false,
  });
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const loadFeedback = useCallback(async () => {
    try {
      const rows = await listMyPortalFeedback(activePatientId ? { patient_id: activePatientId } : {});
      setHistory(rows);
    } catch {
      // ignore
    }
  }, [activePatientId]);

  useEffect(() => {
    loadFeedback();
  }, [loadFeedback]);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      const res = await submitPortalFeedback({
        ...form,
        patient_id: activePatientId || null,
        client_request_id: `FB-${Date.now()}`,
      });
      setSuccess(`Feedback submitted! Reference: ${res.reference_no}`);
      setForm({ service_category: 'reception', rating: 'Excellent', problem_description: '', comments: '', suggestions: '', is_anonymous: false, is_confidential: false });
      await loadFeedback();
    } catch (err) {
      setError(err?.response?.data?.message || 'Failed to submit feedback.');
    }
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
      <h3 className="text-base font-semibold text-[#0B1F3A]">Customer Feedback &amp; Service Quality</h3>
      {error && <div className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{error}</div>}
      {success && <div className="rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-700">{success}</div>}

      <form onSubmit={handleSubmit} className="space-y-3">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <select value={form.service_category} onChange={(e) => setForm({ ...form, service_category: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs">
            <option value="reception">Reception</option>
            <option value="doctor">Doctor Consultation</option>
            <option value="nursing">Nursing Care</option>
            <option value="pharmacy">Pharmacy</option>
            <option value="laboratory">Laboratory</option>
            <option value="imaging">Imaging</option>
            <option value="billing">Billing &amp; Payments</option>
            <option value="waiting_time">Waiting Time</option>
            <option value="cleanliness">Cleanliness</option>
            <option value="other">Other</option>
          </select>
          <select value={form.rating} onChange={(e) => setForm({ ...form, rating: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs">
            <option value="Excellent">Excellent</option>
            <option value="Good">Good</option>
            <option value="Poor">Poor</option>
          </select>
          <label className="flex items-center gap-2 text-xs text-slate-700">
            <input type="checkbox" checked={form.is_anonymous} onChange={(e) => setForm({ ...form, is_anonymous: e.target.checked })} />
            Submit Anonymously
          </label>
        </div>
        {form.rating === 'Poor' && (
          <textarea
            required
            placeholder="Describe the problem (mandatory for Poor rating)..."
            value={form.problem_description}
            onChange={(e) => setForm({ ...form, problem_description: e.target.value })}
            className="w-full rounded-lg border border-red-300 px-3 py-2 text-xs"
            rows={2}
          />
        )}
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
          <input placeholder="Comments" value={form.comments} onChange={(e) => setForm({ ...form, comments: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
          <input placeholder="Suggestions for improvement" value={form.suggestions} onChange={(e) => setForm({ ...form, suggestions: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs" />
        </div>
        <button type="submit" className="rounded-lg bg-[#1677F2] px-4 py-2 text-xs font-semibold text-white">Submit Feedback</button>
      </form>

      {history.length > 0 && (
        <div className="space-y-2 border-t pt-3 text-xs">
          <div className="font-semibold text-slate-700">Your Submitted Feedback</div>
          {history.map((f) => (
            <div key={f.id} className="rounded border border-slate-200 p-2.5 flex justify-between">
              <div>
                <strong>{f.reference_no}</strong> · {f.service_category} · <strong>{f.rating}</strong>
                {f.corrective_action && <div className="text-emerald-700">Resolution: {f.corrective_action}</div>}
              </div>
              <span className="font-semibold">{f.status}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
