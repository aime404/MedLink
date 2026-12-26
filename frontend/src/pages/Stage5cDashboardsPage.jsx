import React, { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { hasPermission } from '../utils/permissions';
import * as svc from '../services/hrProcurementService';

function formatRwf(n) {
  return `${Number(n || 0).toLocaleString()} RWF`;
}

export default function Stage5cDashboardsPage() {
  const { user } = useAuth();
  const canHr = hasPermission(user, 'hr.staff.view') || hasPermission(user, 'hr.staff.manage') || hasPermission(user, 'hr.approve');
  const canPayroll = hasPermission(user, 'payroll.view');
  const canProc = hasPermission(user, 'procurement.view') || hasPermission(user, 'procurement.create') || hasPermission(user, 'procurement.approve') || hasPermission(user, 'procurement.receive');
  const canAp = hasPermission(user, 'finance.view') || hasPermission(user, 'finance.expenses.manage') || hasPermission(user, 'finance.approve') || hasPermission(user, 'reports.view') || hasPermission(user, 'procurement.view');
  const canInv = hasPermission(user, 'inventory.view') || hasPermission(user, 'procurement.view') || hasPermission(user, 'finance.view');

  const tabs = useMemo(() => {
    const list = [];
    if (canHr) list.push({ id: 'hr', label: 'HR Management', reportType: 'hr_dashboard' });
    if (canPayroll) list.push({ id: 'payroll', label: 'Payroll & GL', reportType: 'payroll_dashboard' });
    if (canProc) list.push({ id: 'procurement', label: 'Procurement', reportType: 'procurement_dashboard' });
    if (canAp) list.push({ id: 'ap', label: 'Suppliers & AP', reportType: 'supplier_ap_dashboard' });
    if (canInv) list.push({ id: 'inventory', label: 'Inventory Purchasing', reportType: 'inventory_purchasing_dashboard' });
    return list;
  }, [canHr, canPayroll, canProc, canAp, canInv]);

  const [activeTab, setActiveTab] = useState(tabs[0]?.id || 'hr');
  const [filters, setFilters] = useState({ from: '', to: '', facility_id: '', department_id: '', search: '', page: 1 });
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (tabs.length && !tabs.some((t) => t.id === activeTab)) {
      setActiveTab(tabs[0].id);
    }
  }, [tabs, activeTab]);

  async function loadDashboard() {
    if (!tabs.length) return;
    setLoading(true);
    setError('');
    try {
      const params = Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== '' && v !== null));
      let res = null;
      if (activeTab === 'hr') res = await svc.getHrDashboard(params);
      else if (activeTab === 'payroll') res = await svc.getPayrollDashboard(params);
      else if (activeTab === 'procurement') res = await svc.getProcurementDashboard(params);
      else if (activeTab === 'ap') res = await svc.getSupplierApDashboard(params);
      else if (activeTab === 'inventory') res = await svc.getInventoryPurchasingDashboard(params);
      setData(res);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to load management dashboard.');
      setData(null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadDashboard();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, filters.page]);

  async function handleExport(format) {
    const tabMeta = tabs.find((t) => t.id === activeTab);
    if (!tabMeta) return;
    try {
      const params = {
        report_type: tabMeta.reportType,
        format,
        ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== '' && v !== null)),
      };
      const blob = await svc.exportStage5cReport(params);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `medlink-${tabMeta.reportType}.${format === 'excel' ? 'xls' : format}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Export failed.');
    }
  }

  return (
    <div className="space-y-5 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">HR, Payroll & Procurement Analytics</h1>
          <p className="text-sm text-slate-500">
            Operational KPIs, GL & AP reconciliation, inventory purchasing, and audited exports.
            {data?.generated_at && ` Generated: ${new Date(data.generated_at).toLocaleString()}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => handleExport('csv')} className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">Export CSV</button>
          <button type="button" onClick={() => handleExport('excel')} className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">Export Excel</button>
          <button type="button" onClick={() => handleExport('pdf')} className="rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">Export PDF</button>
        </div>
      </div>

      {/* Filters */}
      <div className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-white p-3 sm:grid-cols-5">
        <input type="date" value={filters.from} onChange={(e) => setFilters((f) => ({ ...f, from: e.target.value }))} className="rounded border border-slate-300 px-2.5 py-1.5 text-xs" placeholder="From" />
        <input type="date" value={filters.to} onChange={(e) => setFilters((f) => ({ ...f, to: e.target.value }))} className="rounded border border-slate-300 px-2.5 py-1.5 text-xs" placeholder="To" />
        <input type="text" value={filters.facility_id} onChange={(e) => setFilters((f) => ({ ...f, facility_id: e.target.value }))} className="rounded border border-slate-300 px-2.5 py-1.5 text-xs" placeholder="Facility ID (optional)" />
        <input type="text" value={filters.search} onChange={(e) => setFilters((f) => ({ ...f, search: e.target.value }))} className="rounded border border-slate-300 px-2.5 py-1.5 text-xs" placeholder="Search..." />
        <button type="button" onClick={loadDashboard} className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800">Apply Filters</button>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setActiveTab(t.id)}
            className={`rounded-md px-3 py-1.5 text-xs font-medium ${activeTab === t.id ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && <div className="rounded border border-red-200 bg-red-50 p-3 text-xs text-red-700">{error}</div>}
      {loading && <div className="p-6 text-center text-sm text-slate-500">Loading dashboard metrics...</div>}

      {!loading && data && activeTab === 'hr' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">Active Employees</div><div className="text-xl font-bold">{data.workforce.active_employees}</div></div>
            <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">Inactive Employees</div><div className="text-xl font-bold">{data.workforce.inactive_employees}</div></div>
            <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">Attendance Present</div><div className="text-xl font-bold">{data.attendance.present_count}</div></div>
            <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">Overtime Hours</div><div className="text-xl font-bold">{data.attendance.total_overtime_hours}</div></div>
          </div>
          <div className="rounded-lg border bg-white p-4">
            <h2 className="mb-2 text-sm font-semibold">Workforce by Department</h2>
            <table className="w-full text-left text-xs">
              <thead><tr className="border-b text-slate-500"><th className="py-1.5">Department</th><th className="py-1.5">Employees</th></tr></thead>
              <tbody>
                {data.workforce.by_department.map((d) => (
                  <tr key={d.department_id} className="border-b last:border-0"><td className="py-1.5">{d.department_name}</td><td className="py-1.5">{d.employee_count}</td></tr>
                ))}
                {data.workforce.by_department.length === 0 && <tr><td colSpan={2} className="py-3 text-center text-slate-400">No HR records in scope.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {!loading && data && activeTab === 'payroll' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">Gross Payroll</div><div className="text-xl font-bold">{formatRwf(data.kpis.total_gross)}</div></div>
            <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">Net Payroll</div><div className="text-xl font-bold">{formatRwf(data.kpis.total_net_pay)}</div></div>
            <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">Paid Payroll</div><div className="text-xl font-bold">{formatRwf(data.kpis.paid_net)}</div></div>
            <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">GL 2150 Payable</div><div className="text-xl font-bold">{formatRwf(data.gl_reconciliation.gl_2150_net_salaries_payable)}</div></div>
          </div>
          <div className="rounded-lg border bg-white p-4">
            <h2 className="mb-2 text-sm font-semibold">Payroll Register</h2>
            <table className="w-full text-left text-xs">
              <thead><tr className="border-b text-slate-500"><th className="py-1.5">Run</th><th className="py-1.5">Employee</th><th className="py-1.5">Department</th><th className="py-1.5">Gross</th><th className="py-1.5">Net</th><th className="py-1.5">Status</th></tr></thead>
              <tbody>
                {data.register.items.map((r) => (
                  <tr key={r.id} className="border-b last:border-0"><td className="py-1.5 font-mono">{r.run_no}</td><td className="py-1.5">{r.full_name}</td><td className="py-1.5">{r.department_name}</td><td className="py-1.5">{formatRwf(r.gross_pay)}</td><td className="py-1.5">{formatRwf(r.net_pay)}</td><td className="py-1.5">{r.run_status}</td></tr>
                ))}
                {data.register.items.length === 0 && <tr><td colSpan={6} className="py-3 text-center text-slate-400">No payroll register items in scope.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {!loading && data && activeTab === 'procurement' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">Purchase Requests</div><div className="text-xl font-bold">{data.purchase_requests.total_prs}</div></div>
            <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">Purchase Orders</div><div className="text-xl font-bold">{data.purchase_orders.total_pos}</div></div>
            <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">Received Qty</div><div className="text-xl font-bold">{data.receiving.total_received_qty}</div></div>
            <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">Rejected / Damaged</div><div className="text-xl font-bold">{data.receiving.total_rejected_qty} / {data.receiving.total_damaged_qty}</div></div>
          </div>
        </div>
      )}

      {!loading && data && activeTab === 'ap' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">Active Suppliers</div><div className="text-xl font-bold">{data.suppliers.active_suppliers}</div></div>
            <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">Open AP Balance</div><div className="text-xl font-bold">{formatRwf(data.ap_summary.open_payable_balance)}</div></div>
            <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">Total Paid AP</div><div className="text-xl font-bold">{formatRwf(data.ap_summary.total_paid_amount)}</div></div>
            <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">GL 2010 AP Control</div><div className="text-xl font-bold">{formatRwf(data.ap_summary.gl_2010_accounts_payable)}</div></div>
          </div>
        </div>
      )}

      {!loading && data && activeTab === 'inventory' && (
        <div className="space-y-4">
          {data.valuation?.missing_cost_disclosure && (
            <div className="rounded border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
              {data.valuation.missing_cost_disclosure}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">Valued Stock Total</div><div className="text-xl font-bold">{formatRwf(data.valuation?.subledger_valued_total)}</div></div>
            <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">GL 1200 Inventory</div><div className="text-xl font-bold">{formatRwf(data.valuation?.gl_1200_inventory)}</div></div>
            <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">Unvalued SKUs</div><div className="text-xl font-bold">{data.valuation?.unvalued_sku_count || 0}</div></div>
            <div className="rounded-lg border bg-white p-3"><div className="text-xs text-slate-500">Low Stock Drugs</div><div className="text-xl font-bold">{data.low_stock?.drugs?.length || 0}</div></div>
          </div>
        </div>
      )}
    </div>
  );
}
