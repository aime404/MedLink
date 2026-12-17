import React, { useEffect, useState } from 'react';
import { BarChart3 } from 'lucide-react';
import * as opsService from '../services/operationsService';

function fmt(n) {
  return Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function OperationsReportsPage() {
  const [summary, setSummary] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    (async () => {
      try {
        setSummary(await opsService.getOperationalReportsSummary());
      } catch (err) {
        setError(err?.response?.data?.error?.message || 'Failed to load operational reports.');
      }
    })();
  }, []);

  if (error) {
    return <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>;
  }

  if (!summary) {
    return <div className="py-12 text-center text-sm text-slate-500">Loading live operational reports...</div>;
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
          <BarChart3 className="w-6 h-6 text-blue-600" />
          Hospital Operational Reporting
        </h1>
        <p className="text-sm text-slate-600">
          Live database metrics across registrations, queues, consultations, diagnostics, pharmacy, inpatient beds, and finance.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs uppercase text-slate-500">Patients (Today / Total)</div>
          <div className="mt-1 text-2xl font-bold text-slate-900">{summary.patients.registrations_today} / {summary.patients.total_patients}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs uppercase text-slate-500">Waiting Queue / Appts Today</div>
          <div className="mt-1 text-2xl font-bold text-blue-600">{summary.queues.waiting_queue_count} / {summary.queues.appointments_today}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs uppercase text-slate-500">Consultations (Today / Total)</div>
          <div className="mt-1 text-2xl font-bold text-emerald-600">{summary.consultations.completed_today} / {summary.consultations.total_consultations}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs uppercase text-slate-500">Beds (Occupied / Total)</div>
          <div className="mt-1 text-2xl font-bold text-indigo-600">{summary.inpatient.beds_occupied} / {summary.inpatient.beds_total}</div>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-1">
          <div className="text-sm font-semibold text-slate-800">Diagnostics Workload</div>
          <div className="text-sm text-slate-600">Lab Pending: {summary.diagnostics.lab_pending_orders} | Released Today: {summary.diagnostics.lab_released_today}</div>
          <div className="text-sm text-slate-600">Imaging Pending: {summary.diagnostics.imaging_pending_orders} | Released Today: {summary.diagnostics.imaging_released_today}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-1">
          <div className="text-sm font-semibold text-slate-800">Pharmacy & Quality</div>
          <div className="text-sm text-slate-600">Dispensations Today: {summary.pharmacy.dispensations_today} | Low-Stock Drugs: {summary.pharmacy.low_stock_drugs}</div>
          <div className="text-sm text-slate-600">Open Referrals: {summary.quality.referrals_open} | Open Incidents: {summary.quality.incidents_open}</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-1">
          <div className="text-sm font-semibold text-slate-800">Finance & Receivables</div>
          <div className="text-sm text-slate-600">Patient AR: {fmt(summary.finance.outstanding_patient_ar)} RWF</div>
          <div className="text-sm text-slate-600">Insurance AR: {fmt(summary.finance.outstanding_insurance_ar)} RWF</div>
          <div className="text-sm text-slate-600">Cashier Collected Today: {fmt(summary.finance.cashier_collected_today)} RWF ({summary.finance.cashier_shifts_open} open shifts)</div>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-200 font-semibold text-slate-800">Department Billed Revenue</div>
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
            <tr><th className="px-4 py-2">Department</th><th className="px-4 py-2 text-right">Billed Amount (RWF)</th></tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {summary.finance.department_revenue.map((d) => (
              <tr key={d.department_name}>
                <td className="px-4 py-2">{d.department_name}</td>
                <td className="px-4 py-2 text-right font-mono">{fmt(d.billed_amount)}</td>
              </tr>
            ))}
            {summary.finance.department_revenue.length === 0 && (
              <tr><td colSpan={2} className="px-4 py-4 text-center text-slate-500">No department billing events recorded yet.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
