import React, { useEffect, useState, useCallback } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { hasPermission } from '../utils/permissions';
import * as hrSvc from '../services/hrProcurementService';

function fmt(v) {
  return Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function HrPayrollPage() {
  const { user } = useAuth();
  const [tab, setTab] = useState('employees');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [employees, setEmployees] = useState([]);
  const [attendance, setAttendance] = useState([]);
  const [leaveRequests, setLeaveRequests] = useState([]);
  const [leaveTypes, setLeaveTypes] = useState([]);
  const [periods, setPeriods] = useState([]);
  const [runs, setRuns] = useState([]);
  const [mySummary, setMySummary] = useState({ employee: null, leave_balances: [], payslips: [] });

  const canManageHr = hasPermission(user, 'hr.staff.manage');
  const canApproveHr = hasPermission(user, 'hr.approve');
  const canPreparePayroll = hasPermission(user, 'payroll.prepare');
  const canApprovePayroll = hasPermission(user, 'payroll.approve');
  const canPayPayroll = hasPermission(user, 'payroll.pay');

  const [empName, setEmpName] = useState('');
  const [empTitle, setEmpTitle] = useState('');
  const [empHire, setEmpHire] = useState(new Date().toISOString().slice(0, 10));

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [emps, att, lrs, lts, pds, rns, me] = await Promise.all([
        hrSvc.listEmployees().catch(() => []),
        hrSvc.listAttendance().catch(() => []),
        hrSvc.listLeaveRequests().catch(() => []),
        hrSvc.listLeaveTypes().catch(() => []),
        hrSvc.listPayrollPeriods().catch(() => []),
        hrSvc.listPayrollRuns().catch(() => []),
        hrSvc.getMyHrSummary().catch(() => ({ employee: null, leave_balances: [], payslips: [] })),
      ]);
      setEmployees(emps);
      setAttendance(att);
      setLeaveRequests(lrs);
      setLeaveTypes(lts);
      setPeriods(pds);
      setRuns(rns);
      setMySummary(me || { employee: null, leave_balances: [], payslips: [] });
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to load HR & Payroll data.');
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
      setError(err?.response?.data?.error?.message || err.message || 'Action failed.');
    }
  }

  return (
    <div className="space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Human Resources & Payroll</h1>
        <p className="text-sm text-slate-500">Employee records, attendance, leave management, payroll processing & GL integration.</p>
      </div>

      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        {[
          { id: 'employees', label: `Employees (${employees.length})` },
          { id: 'attendance', label: `Attendance (${attendance.length})` },
          { id: 'leave', label: `Leave (${leaveRequests.length})` },
          { id: 'payroll', label: `Payroll Runs (${runs.length})` },
          { id: 'payslips', label: `My Payslips (${mySummary.payslips?.length || 0})` },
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
      {loading && <div className="text-xs text-slate-500">Loading HR & Payroll...</div>}

      {tab === 'employees' && (
        <div className="space-y-4">
          {canManageHr && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                runAction(
                  () => hrSvc.registerEmployee({ full_name: empName, job_title: empTitle, hire_date: empHire, facility_id: user?.facility_id || 1 }),
                  'Employee registered.'
                );
                setEmpName('');
                setEmpTitle('');
              }}
              className="rounded-xl border border-slate-200 bg-white p-4 grid gap-2 sm:grid-cols-4 items-end text-xs"
            >
              <input required placeholder="Full name" value={empName} onChange={(e) => setEmpName(e.target.value)} className="rounded border border-slate-300 px-2.5 py-1.5" />
              <input required placeholder="Job title" value={empTitle} onChange={(e) => setEmpTitle(e.target.value)} className="rounded border border-slate-300 px-2.5 py-1.5" />
              <input required type="date" value={empHire} onChange={(e) => setEmpHire(e.target.value)} className="rounded border border-slate-300 px-2.5 py-1.5" />
              <button type="submit" className="rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-700">Register Employee</button>
            </form>
          )}
          <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="p-2.5 text-left">Emp No</th>
                  <th className="p-2.5 text-left">Name</th>
                  <th className="p-2.5 text-left">Job Title</th>
                  <th className="p-2.5 text-left">Facility</th>
                  <th className="p-2.5 text-left">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {employees.map((e) => (
                  <tr key={e.id}>
                    <td className="p-2.5 font-mono">{e.employee_no}</td>
                    <td className="p-2.5">{e.full_name}</td>
                    <td className="p-2.5">{e.job_title}</td>
                    <td className="p-2.5">{e.facility_name}</td>
                    <td className="p-2.5">{e.status}</td>
                  </tr>
                ))}
                {employees.length === 0 && <tr><td colSpan={5} className="p-4 text-center text-slate-400">No employees registered.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'attendance' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="p-2.5 text-left">Date</th>
                <th className="p-2.5 text-left">Employee</th>
                <th className="p-2.5 text-left">Status</th>
                <th className="p-2.5 text-right">Overtime (hrs)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {attendance.map((a) => (
                <tr key={a.id}>
                  <td className="p-2.5">{String(a.attendance_date).slice(0, 10)}</td>
                  <td className="p-2.5">{a.full_name} ({a.employee_no})</td>
                  <td className="p-2.5">{a.status}</td>
                  <td className="p-2.5 text-right">{a.overtime_hours}</td>
                </tr>
              ))}
              {attendance.length === 0 && <tr><td colSpan={4} className="p-4 text-center text-slate-400">No attendance records.</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'leave' && (
        <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="p-2.5 text-left">Employee</th>
                <th className="p-2.5 text-left">Type</th>
                <th className="p-2.5 text-left">Dates</th>
                <th className="p-2.5 text-right">Days</th>
                <th className="p-2.5 text-left">Status</th>
                <th className="p-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {leaveRequests.map((lr) => (
                <tr key={lr.id}>
                  <td className="p-2.5">{lr.full_name}</td>
                  <td className="p-2.5">{lr.leave_type_name}</td>
                  <td className="p-2.5">{String(lr.start_date).slice(0, 10)} to {String(lr.end_date).slice(0, 10)}</td>
                  <td className="p-2.5 text-right">{lr.days_requested}</td>
                  <td className="p-2.5">{lr.status}</td>
                  <td className="p-2.5 text-right space-x-1">
                    {canApproveHr && lr.status === 'pending' && (
                      <>
                        <button type="button" onClick={() => runAction(() => hrSvc.reviewLeave(lr.id, { decision: 'approved' }), 'Leave approved.')} className="rounded bg-emerald-600 px-2 py-1 text-[11px] text-white">Approve</button>
                        <button type="button" onClick={() => runAction(() => hrSvc.reviewLeave(lr.id, { decision: 'rejected', decision_reason: 'Rejected' }), 'Leave rejected.')} className="rounded bg-rose-600 px-2 py-1 text-[11px] text-white">Reject</button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
              {leaveRequests.length === 0 && <tr><td colSpan={6} className="p-4 text-center text-slate-400">No leave requests ({leaveTypes.length} leave types configured).</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'payroll' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="p-2.5 text-left">Run No</th>
                  <th className="p-2.5 text-left">Period</th>
                  <th className="p-2.5 text-left">Status</th>
                  <th className="p-2.5 text-right">Gross (RWF)</th>
                  <th className="p-2.5 text-right">Net Pay (RWF)</th>
                  <th className="p-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td className="p-2.5 font-mono">{r.run_no}</td>
                    <td className="p-2.5">{r.period_name}</td>
                    <td className="p-2.5">{r.status}</td>
                    <td className="p-2.5 text-right">{fmt(r.total_gross)}</td>
                    <td className="p-2.5 text-right font-semibold">{fmt(r.total_net_pay)}</td>
                    <td className="p-2.5 text-right space-x-1">
                      {canApprovePayroll && r.status === 'draft' && (
                        <button type="button" onClick={() => runAction(() => hrSvc.approvePayrollRun(r.id), `Approved ${r.run_no}`)} className="rounded bg-emerald-600 px-2 py-1 text-[11px] text-white">Approve</button>
                      )}
                      {canPayPayroll && r.status === 'approved' && (
                        <button type="button" onClick={() => runAction(() => hrSvc.payPayrollRun(r.id, { reference_no: `PAY-${r.run_no}` }), `Disbursed ${r.run_no}`)} className="rounded bg-sky-600 px-2 py-1 text-[11px] text-white">Pay Salaries</button>
                      )}
                    </td>
                  </tr>
                ))}
                {runs.length === 0 && <tr><td colSpan={6} className="p-4 text-center text-slate-400">No payroll runs ({periods.length} periods configured, prepare: {String(canPreparePayroll)}).</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'payslips' && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3 text-xs">
          <h3 className="text-sm font-semibold text-slate-900">My Payslips & Leave Balances</h3>
          {mySummary.payslips?.length ? (
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="p-2 text-left">Period</th>
                  <th className="p-2 text-right">Gross</th>
                  <th className="p-2 text-right">Deductions</th>
                  <th className="p-2 text-right">Net Pay</th>
                  <th className="p-2 text-left">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {mySummary.payslips.map((ps) => (
                  <tr key={ps.id}>
                    <td className="p-2">{ps.period_name}</td>
                    <td className="p-2 text-right">{fmt(ps.gross_pay)}</td>
                    <td className="p-2 text-right">{fmt(Number(ps.statutory_deductions) + Number(ps.loan_deductions) + Number(ps.other_deductions))}</td>
                    <td className="p-2 text-right font-semibold">{fmt(ps.net_pay)}</td>
                    <td className="p-2">{ps.run_status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="text-slate-400">No approved payslips available for your linked employee profile.</div>
          )}
        </div>
      )}
    </div>
  );
}
