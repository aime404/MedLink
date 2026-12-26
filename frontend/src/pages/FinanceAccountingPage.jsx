import React, { useEffect, useState, useCallback } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { hasPermission, hasAnyPermission } from '../utils/permissions';
import * as financeService from '../services/financeService';
import * as billingService from '../services/billingService';
import PaymentGateBadge from '../components/common/PaymentGateBadge';
import {
  CashFlowPanel,
  SettlementReconPanel,
  FinancialNotesPanel,
  AccountingPeriodsPanel,
} from '../components/finance/Stage4cAccountingPanels';
import { Stage4fSubledgerPanel } from '../components/finance/Stage4fSubledgerPanels';

const TABS = [
  { id: 'gl', label: 'General Ledger & COA' },
  { id: 'expenses', label: 'Expenses & Income' },
  { id: 'ap', label: 'Accounts Payable' },
  { id: 'subledgers', label: 'Assets, Inventory & Loans' },
  { id: 'bank', label: 'Bank Reconciliation' },
  { id: 'settlements', label: 'MoMo / Gateway / Insurer Recon' },
  { id: 'reports', label: 'Statements & Aging' },
  { id: 'cashflow', label: 'Cash Flow Statement' },
  { id: 'notes', label: 'Financial Notes' },
  { id: 'periods', label: 'Accounting Periods' },
  { id: 'tariffs', label: 'Tariff Governance' },
  { id: 'gates', label: 'Payment Gates & Emergencies' },
];

function fmt(val) {
  return Number(val || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function FinanceAccountingPage() {
  const { user } = useAuth();
  const [activeTab, setActiveTab] = useState('gl');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Shared COA
  const [accounts, setAccounts] = useState([]);

  // GL Tab
  const [journals, setJournals] = useState([]);
  const [selectedJournal, setSelectedJournal] = useState(null);
  const [jeDesc, setJeDesc] = useState('');
  const [jeDebitAcct, setJeDebitAcct] = useState('');
  const [jeCreditAcct, setJeCreditAcct] = useState('');
  const [jeAmount, setJeAmount] = useState('');

  // Expenses & Income Tab
  const [expenses, setExpenses] = useState([]);
  const [otherIncome, setOtherIncome] = useState([]);
  const [expCategory, setExpCategory] = useState('Utilities');
  const [expAcctId, setExpAcctId] = useState('');
  const [expPayAcctId, setExpPayAcctId] = useState('');
  const [expVendor, setExpVendor] = useState('');
  const [expDesc, setExpDesc] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [expPayModal, setExpPayModal] = useState(null);

  const [incCategory, setIncCategory] = useState('Cafeteria / Misc');
  const [incRevAcctId, setIncRevAcctId] = useState('');
  const [incDepAcctId, setIncDepAcctId] = useState('');
  const [incPayer, setIncPayer] = useState('');
  const [incDesc, setIncDesc] = useState('');
  const [incAmount, setIncAmount] = useState('');

  // AP Tab
  const [vendors, setVendors] = useState([]);
  const [apBills, setApBills] = useState([]);
  const [vndName, setVndName] = useState('');
  const [vndPhone, setVndPhone] = useState('');
  const [billVendorId, setBillVendorId] = useState('');
  const [billExpAcctId, setBillExpAcctId] = useState('');
  const [billDesc, setBillDesc] = useState('');
  const [billAmount, setBillAmount] = useState('');
  const [billDueDate, setBillDueDate] = useState(new Date().toISOString().slice(0, 10));
  const [apPayModal, setApPayModal] = useState(null);

  // Bank Tab
  const [bankAccounts, setBankAccounts] = useState([]);
  const [reconciliations, setReconciliations] = useState([]);
  const [bankName, setBankName] = useState('');
  const [bankAccNum, setBankAccNum] = useState('');
  const [bankGlId, setBankGlId] = useState('');
  const [bankOpenBal, setBankOpenBal] = useState('0');
  const [recBankId, setRecBankId] = useState('');
  const [recStmtBal, setRecStmtBal] = useState('');
  const [recNotes, setRecNotes] = useState('');

  // Reports Tab
  const [trialBalance, setTrialBalance] = useState(null);
  const [incomeStmt, setIncomeStmt] = useState(null);
  const [balanceSheet, setBalanceSheet] = useState(null);
  const [agingReport, setAgingReport] = useState(null);
  const [glRecon, setGlRecon] = useState(null);

  // Tariffs Tab
  const [tariffRequests, setTariffRequests] = useState([]);
  const [tariffs, setTariffs] = useState([]);
  const [tcrServiceId, setTcrServiceId] = useState('');
  const [tcrGroupId, setTcrGroupId] = useState('');
  const [tcrPrice1, setTcrPrice1] = useState('');
  const [tcrReason, setTcrReason] = useState('');

  // Payment Gates Tab
  const [gateVisitId, setGateVisitId] = useState('');
  const [gateData, setGateData] = useState(null);
  const [emergReason, setEmergReason] = useState('');
  const [emergencyFollowups, setEmergencyFollowups] = useState([]);

  const canApprove = hasPermission(user, 'finance.approve');
  const canResolveEmergencyFollowup = hasAnyPermission(user, ['billing.manage', 'finance.approve']);
  const canManageExpenses = hasPermission(user, 'finance.expenses.manage');
  const canCollectPayments = hasPermission(user, 'finance.payments.collect');
  const canManageShifts = hasPermission(user, 'finance.shifts.manage');
  const canManageTariffs = hasPermission(user, 'billing.tariffs.manage') || hasPermission(user, 'billing.manage');
  const canCreateJournal = canManageExpenses || canApprove;
  const canCreateExpense = canManageExpenses;
  const canPayExpense = canManageExpenses || canApprove;
  const canRecordIncome = canManageExpenses || canCollectPayments || canApprove;
  const canCreateVendor = canManageExpenses || canApprove;
  const canCreateApBill = canManageExpenses;
  const canPayApBill = canManageExpenses || canApprove;
  const canCreateBankAccount = canApprove;
  const canRecordReconciliation = canManageShifts || canManageExpenses || canApprove;
  const canCreateTariffRequest = canManageTariffs || canManageExpenses;
  const canAuthorizeEmergency =
    hasPermission(user, 'consultations.create') ||
    hasPermission(user, 'consultations.update') ||
    hasPermission(user, 'triage.record');
  const canSyncGates =
    canCollectPayments ||
    hasPermission(user, 'finance.invoices.create') ||
    hasPermission(user, 'billing.clearance.approve') ||
    canApprove;
  const isDirector = (user?.roles || []).includes('director_of_finance');

  const loadAccounts = useCallback(async () => {
    try {
      const list = await financeService.listAccounts({ active_only: 1 });
      setAccounts(list);
      const firstExp = list.find((a) => a.account_type === 'expense');
      const firstAsset = list.find((a) => a.account_code === '1020') || list.find((a) => a.account_type === 'asset');
      const firstRev = list.find((a) => a.account_code === '4090') || list.find((a) => a.account_type === 'revenue');
      if (firstExp) {
        setExpAcctId((v) => v || String(firstExp.id));
        setBillExpAcctId((v) => v || String(firstExp.id));
      }
      if (firstAsset) {
        setExpPayAcctId((v) => v || String(firstAsset.id));
        setIncDepAcctId((v) => v || String(firstAsset.id));
        setBankGlId((v) => v || String(firstAsset.id));
      }
      if (firstRev) {
        setIncRevAcctId((v) => v || String(firstRev.id));
      }
    } catch (e) {
      setError(e?.response?.data?.message || 'Failed to load Chart of Accounts');
    }
  }, []);

  const loadActiveTab = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      if (activeTab === 'gl') {
        const res = await financeService.listJournalEntries({ limit: 30 });
        setJournals(res?.data || []);
      } else if (activeTab === 'expenses') {
        const [exps, incs] = await Promise.all([financeService.listExpenses(), financeService.listOtherIncome()]);
        setExpenses(exps);
        setOtherIncome(incs);
      } else if (activeTab === 'ap') {
        const [vList, bList, baList] = await Promise.all([
          financeService.listVendors(),
          financeService.listApBills(),
          financeService.listBankAccounts().catch(() => []),
        ]);
        setVendors(vList);
        setApBills(bList);
        setBankAccounts(Array.isArray(baList) ? baList : []);
      } else if (activeTab === 'bank') {
        const [ba, br] = await Promise.all([financeService.listBankAccounts(), financeService.listBankReconciliations()]);
        setBankAccounts(ba);
        setReconciliations(br);
      } else if (activeTab === 'reports') {
        const [tb, pl, bs, ag, gr] = await Promise.all([
          financeService.getTrialBalance(),
          financeService.getIncomeStatement(),
          financeService.getBalanceSheet(),
          financeService.getAgingReport(),
          financeService.getGlReconciliation(),
        ]);
        setTrialBalance(tb);
        setIncomeStmt(pl);
        setBalanceSheet(bs);
        setAgingReport(ag);
        setGlRecon(gr);
      } else if (activeTab === 'tariffs') {
        const [reqs, tList] = await Promise.all([
          financeService.listTariffChangeRequests(),
          billingService.listTariffs().catch(() => []),
        ]);
        setTariffRequests(reqs);
        setTariffs(Array.isArray(tList) ? tList : []);
      } else if (activeTab === 'gates') {
        const followups = await financeService.listEmergencyExceptions({ limit: 50 }).catch(() => []);
        setEmergencyFollowups(Array.isArray(followups) ? followups : []);
      }
    } catch (e) {
      setError(e?.response?.data?.message || 'Failed to load finance data');
    } finally {
      setLoading(false);
    }
  }, [activeTab]);

  useEffect(() => {
    loadAccounts();
  }, [loadAccounts]);

  useEffect(() => {
    loadActiveTab();
  }, [loadActiveTab]);

  async function handleAction(fn, successMsg) {
    setError('');
    setNotice('');
    try {
      await fn();
      setNotice(successMsg);
      await loadActiveTab();
    } catch (e) {
      setError(e?.response?.data?.message || e.message || 'Operation failed');
    }
  }

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Finance &amp; Double-Entry Accounting</h1>
          <p className="text-sm text-slate-600">
            General Ledger, Expenses, Accounts Payable, Bank Reconciliation, Financial Statements &amp; Tariff Governance
          </p>
        </div>
        <button
          onClick={loadActiveTab}
          className="px-3 py-1.5 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50"
        >
          Refresh
        </button>
      </div>

      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => {
              setActiveTab(t.id);
              setError('');
              setNotice('');
            }}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition ${
              activeTab === t.id
                ? 'bg-sky-600 text-white shadow-sm'
                : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-sm">{error}</div>}
      {notice && <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm">{notice}</div>}
      {loading && <div className="text-sm text-slate-500">Loading...</div>}

      {/* TAB 1: GENERAL LEDGER */}
      {activeTab === 'gl' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 space-y-4">
            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <h2 className="text-base font-semibold text-slate-900 mb-3">Journal Entries</h2>
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-3 py-2">Entry No</th>
                      <th className="px-3 py-2">Date</th>
                      <th className="px-3 py-2">Source</th>
                      <th className="px-3 py-2">Description</th>
                      <th className="px-3 py-2 text-right">Amount (RWF)</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {journals.map((j) => (
                      <tr key={j.id} className="hover:bg-slate-50">
                        <td className="px-3 py-2 font-mono text-xs">{j.entry_no}</td>
                        <td className="px-3 py-2">{String(j.entry_date).slice(0, 10)}</td>
                        <td className="px-3 py-2 text-xs">{j.source_type}</td>
                        <td className="px-3 py-2">{j.description}</td>
                        <td className="px-3 py-2 text-right font-medium">{fmt(j.total_debit)}</td>
                        <td className="px-3 py-2">
                          <span className={`px-2 py-0.5 rounded text-xs ${j.status === 'posted' ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>
                            {j.status}
                          </span>
                        </td>
                        <td className="px-3 py-2 space-x-2">
                          <button
                            onClick={async () => setSelectedJournal(await financeService.getJournalEntryDetail(j.id))}
                            className="text-sky-600 hover:underline text-xs"
                          >
                            Lines
                          </button>
                          {canApprove && j.status === 'posted' && (
                            <button
                              onClick={() => {
                                const reason = window.prompt('Reversal reason:');
                                if (reason) handleAction(() => financeService.reverseJournalEntry(j.id, reason), `Journal ${j.entry_no} reversed.`);
                              }}
                              className="text-rose-600 hover:underline text-xs"
                            >
                              Reverse
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                    {journals.length === 0 && (
                      <tr><td colSpan={7} className="px-3 py-6 text-center text-slate-400">No journal entries posted yet.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {selectedJournal && (
              <div className="bg-white rounded-xl border border-sky-200 p-4">
                <div className="flex justify-between items-center mb-2">
                  <h3 className="font-semibold text-slate-900">Journal Detail: {selectedJournal.entry_no}</h3>
                  <button onClick={() => setSelectedJournal(null)} className="text-xs text-slate-500 hover:underline">Close</button>
                </div>
                <table className="w-full text-sm">
                  <thead className="bg-slate-50">
                    <tr>
                      <th className="px-3 py-1.5 text-left">Account</th>
                      <th className="px-3 py-1.5 text-left">Memo</th>
                      <th className="px-3 py-1.5 text-right">Debit</th>
                      <th className="px-3 py-1.5 text-right">Credit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(selectedJournal.lines || []).map((l) => (
                      <tr key={l.id}>
                        <td className="px-3 py-1.5">{l.account_code} — {l.account_name}</td>
                        <td className="px-3 py-1.5 text-slate-500">{l.memo || '—'}</td>
                        <td className="px-3 py-1.5 text-right">{Number(l.debit_amount) > 0 ? fmt(l.debit_amount) : '—'}</td>
                        <td className="px-3 py-1.5 text-right">{Number(l.credit_amount) > 0 ? fmt(l.credit_amount) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="space-y-4">
            {canCreateJournal && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleAction(
                  () =>
                    financeService.createManualJournalEntry({
                      description: jeDesc,
                      lines: [
                        { account_id: Number(jeDebitAcct), debit_amount: Number(jeAmount), credit_amount: 0 },
                        { account_id: Number(jeCreditAcct), debit_amount: 0, credit_amount: Number(jeAmount) },
                      ],
                    }),
                  'Manual balanced journal entry posted.'
                );
              }}
              className="bg-white rounded-xl border border-slate-200 p-4 space-y-3"
            >
              <h2 className="text-base font-semibold text-slate-900">Post Manual Journal Entry</h2>
              <input
                type="text"
                required
                placeholder="Description"
                value={jeDesc}
                onChange={(e) => setJeDesc(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <select value={jeDebitAcct} onChange={(e) => setJeDebitAcct(e.target.value)} required className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
                <option value="">Select Debit Account...</option>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.account_code} — {a.account_name}</option>)}
              </select>
              <select value={jeCreditAcct} onChange={(e) => setJeCreditAcct(e.target.value)} required className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
                <option value="">Select Credit Account...</option>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.account_code} — {a.account_name}</option>)}
              </select>
              <input
                type="number"
                min="1"
                step="0.01"
                required
                placeholder="Amount (RWF)"
                value={jeAmount}
                onChange={(e) => setJeAmount(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <button type="submit" className="w-full rounded-lg bg-sky-600 text-white py-2 text-sm font-medium hover:bg-sky-700">
                Post Balanced Entry
              </button>
            </form>
            )}

            <div className="bg-white rounded-xl border border-slate-200 p-4">
              <h2 className="text-base font-semibold text-slate-900 mb-2">Chart of Accounts ({accounts.length})</h2>
              <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 text-xs">
                {accounts.map((a) => (
                  <div key={a.id} className="py-1.5 flex justify-between">
                    <span><strong className="font-mono">{a.account_code}</strong> {a.account_name}</span>
                    <span className="uppercase text-slate-500">{a.account_type}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: EXPENSES & OTHER INCOME */}
      {activeTab === 'expenses' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="space-y-4">
            {canCreateExpense && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleAction(
                  () =>
                    financeService.createExpense({
                      category: expCategory,
                      expense_account_id: Number(expAcctId),
                      payment_account_id: Number(expPayAcctId),
                      vendor_name: expVendor,
                      description: expDesc,
                      amount: Number(expAmount),
                    }),
                  'Expense submitted for approval.'
                );
              }}
              className="bg-white rounded-xl border border-slate-200 p-4 space-y-3"
            >
              <h2 className="text-base font-semibold text-slate-900">Submit Hospital Expense</h2>
              <div className="grid grid-cols-2 gap-2">
                <input type="text" required placeholder="Category" value={expCategory} onChange={(e) => setExpCategory(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                <input type="text" placeholder="Vendor Name" value={expVendor} onChange={(e) => setExpVendor(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select value={expAcctId} onChange={(e) => setExpAcctId(e.target.value)} required className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                  <option value="">Expense GL...</option>
                  {accounts.filter((a) => a.account_type === 'expense').map((a) => <option key={a.id} value={a.id}>{a.account_code} {a.account_name}</option>)}
                </select>
                <select value={expPayAcctId} onChange={(e) => setExpPayAcctId(e.target.value)} required className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                  <option value="">Payment GL...</option>
                  {accounts.filter((a) => a.account_type === 'asset').map((a) => <option key={a.id} value={a.id}>{a.account_code} {a.account_name}</option>)}
                </select>
              </div>
              <input type="text" required placeholder="Description" value={expDesc} onChange={(e) => setExpDesc(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="number" min="1" step="0.01" required placeholder="Amount (RWF)" value={expAmount} onChange={(e) => setExpAmount(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <button type="submit" className="w-full rounded-lg bg-sky-600 text-white py-2 text-sm font-medium">Submit Expense</button>
            </form>
            )}

            <div className="bg-white rounded-xl border border-slate-200 p-4 overflow-x-auto">
              <h3 className="font-semibold text-slate-900 mb-2">Expenses Queue</h3>
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50">
                  <tr><th className="p-2">No</th><th className="p-2">Description</th><th className="p-2 text-right">Amount</th><th className="p-2">Status</th><th className="p-2">Actions</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {expenses.map((ex) => (
                    <tr key={ex.id}>
                      <td className="p-2 font-mono">{ex.expense_no}</td>
                      <td className="p-2">{ex.description}</td>
                      <td className="p-2 text-right">{fmt(ex.amount)}</td>
                      <td className="p-2">{ex.status}</td>
                      <td className="p-2 space-x-2">
                        {canApprove && ex.status === 'pending_approval' && Number(ex.requested_by) !== Number(user?.id) && (
                          <button onClick={() => handleAction(() => financeService.approveExpense(ex.id, 'Approved'), `Approved ${ex.expense_no}`)} className="text-emerald-600 hover:underline">Approve</button>
                        )}
                        {canPayExpense && ex.status === 'approved' && (
                          <button
                            type="button"
                            onClick={() => setExpPayModal({ expense: ex, method: ex.payment_method || 'cash', referenceNo: '' })}
                            className="text-sky-600 hover:underline font-medium"
                          >
                            Pay
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="space-y-4">
            {canRecordIncome && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleAction(
                  () =>
                    financeService.recordOtherIncome({
                      category: incCategory,
                      revenue_account_id: Number(incRevAcctId),
                      deposit_account_id: Number(incDepAcctId),
                      payer_name: incPayer,
                      description: incDesc,
                      amount: Number(incAmount),
                    }),
                  'Other income recorded and posted to GL.'
                );
              }}
              className="bg-white rounded-xl border border-slate-200 p-4 space-y-3"
            >
              <h2 className="text-base font-semibold text-slate-900">Record Other Hospital Income</h2>
              <div className="grid grid-cols-2 gap-2">
                <input type="text" required placeholder="Category" value={incCategory} onChange={(e) => setIncCategory(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
                <input type="text" required placeholder="Payer Name" value={incPayer} onChange={(e) => setIncPayer(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select value={incRevAcctId} onChange={(e) => setIncRevAcctId(e.target.value)} required className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                  <option value="">Revenue GL...</option>
                  {accounts.filter((a) => a.account_type === 'revenue').map((a) => <option key={a.id} value={a.id}>{a.account_code} {a.account_name}</option>)}
                </select>
                <select value={incDepAcctId} onChange={(e) => setIncDepAcctId(e.target.value)} required className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
                  <option value="">Deposit GL...</option>
                  {accounts.filter((a) => a.account_type === 'asset').map((a) => <option key={a.id} value={a.id}>{a.account_code} {a.account_name}</option>)}
                </select>
              </div>
              <input type="text" required placeholder="Description" value={incDesc} onChange={(e) => setIncDesc(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="number" min="1" step="0.01" required placeholder="Amount (RWF)" value={incAmount} onChange={(e) => setIncAmount(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <button type="submit" className="w-full rounded-lg bg-emerald-600 text-white py-2 text-sm font-medium">Record Income</button>
            </form>
            )}

            <div className="bg-white rounded-xl border border-slate-200 p-4 overflow-x-auto">
              <h3 className="font-semibold text-slate-900 mb-2">Other Income Ledger</h3>
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50">
                  <tr><th className="p-2">No</th><th className="p-2">Payer</th><th className="p-2">Description</th><th className="p-2 text-right">Amount</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {otherIncome.map((inc) => (
                    <tr key={inc.id}>
                      <td className="p-2 font-mono">{inc.income_no}</td>
                      <td className="p-2">{inc.payer_name}</td>
                      <td className="p-2">{inc.description}</td>
                      <td className="p-2 text-right">{fmt(inc.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: ACCOUNTS PAYABLE */}
      {activeTab === 'ap' && (
        <div className={`grid grid-cols-1 ${(canCreateVendor || canCreateApBill) ? 'lg:grid-cols-3' : ''} gap-6`}>
          {(canCreateVendor || canCreateApBill) && (
          <div className="space-y-4">
            {canCreateVendor && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleAction(() => financeService.createVendor({ name: vndName, phone: vndPhone }), 'Vendor created.');
              }}
              className="bg-white rounded-xl border border-slate-200 p-4 space-y-3"
            >
              <h2 className="text-base font-semibold text-slate-900">New Supplier / Vendor</h2>
              <input type="text" required placeholder="Vendor Name" value={vndName} onChange={(e) => setVndName(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="text" placeholder="Phone" value={vndPhone} onChange={(e) => setVndPhone(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <button type="submit" className="w-full rounded-lg bg-slate-800 text-white py-2 text-sm font-medium">Create Vendor</button>
            </form>
            )}

            {canCreateApBill && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleAction(
                  () =>
                    financeService.createApBill({
                      vendor_id: Number(billVendorId),
                      expense_account_id: Number(billExpAcctId),
                      due_date: billDueDate,
                      description: billDesc,
                      total_amount: Number(billAmount),
                    }),
                  'Supplier bill created and pending approval.'
                );
              }}
              className="bg-white rounded-xl border border-slate-200 p-4 space-y-3"
            >
              <h2 className="text-base font-semibold text-slate-900">Enter Supplier Bill</h2>
              <select value={billVendorId} onChange={(e) => setBillVendorId(e.target.value)} required className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
                <option value="">Select Vendor...</option>
                {vendors.map((v) => <option key={v.id} value={v.id}>{v.vendor_code} — {v.name}</option>)}
              </select>
              <select value={billExpAcctId} onChange={(e) => setBillExpAcctId(e.target.value)} required className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
                <option value="">Expense GL...</option>
                {accounts.filter((a) => a.account_type === 'expense' || a.account_type === 'asset').map((a) => <option key={a.id} value={a.id}>{a.account_code} {a.account_name}</option>)}
              </select>
              <input type="date" value={billDueDate} onChange={(e) => setBillDueDate(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="text" required placeholder="Bill Description" value={billDesc} onChange={(e) => setBillDesc(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="number" min="1" step="0.01" required placeholder="Total Amount (RWF)" value={billAmount} onChange={(e) => setBillAmount(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <button type="submit" className="w-full rounded-lg bg-sky-600 text-white py-2 text-sm font-medium">Create AP Bill</button>
            </form>
            )}
          </div>
          )}

          <div className={`${(canCreateVendor || canCreateApBill) ? 'lg:col-span-2' : ''} bg-white rounded-xl border border-slate-200 p-4 overflow-x-auto`}>
            <h2 className="text-base font-semibold text-slate-900 mb-3">Accounts Payable Bills</h2>
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="p-2">Bill No</th>
                  <th className="p-2">Vendor</th>
                  <th className="p-2">Due Date</th>
                  <th className="p-2 text-right">Total</th>
                  <th className="p-2 text-right">Balance</th>
                  <th className="p-2">Status</th>
                  <th className="p-2">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {apBills.map((b) => (
                  <tr key={b.id}>
                    <td className="p-2 font-mono text-xs">{b.bill_no}</td>
                    <td className="p-2">{b.vendor_name}</td>
                    <td className="p-2">{String(b.due_date).slice(0, 10)}</td>
                    <td className="p-2 text-right">{fmt(b.total_amount)}</td>
                    <td className="p-2 text-right font-medium">{fmt(b.balance_due)}</td>
                    <td className="p-2 text-xs">{b.status}</td>
                    <td className="p-2 space-x-2 text-xs">
                      {canApprove && b.status === 'pending_approval' && Number(b.created_by) !== Number(user?.id) && (
                        <button onClick={() => handleAction(() => financeService.approveApBill(b.id, 'Approved'), `Approved ${b.bill_no}`)} className="text-emerald-600 hover:underline">Approve</button>
                      )}
                      {canPayApBill && ['approved', 'partial'].includes(b.status) && (
                        <button
                          type="button"
                          onClick={() => {
                            const activeBanks = bankAccounts.filter((ba) => Number(ba.is_active) === 1 || ba.is_active === true);
                            setApPayModal({
                              bill: b,
                              amount: String(Number(b.balance_due || 0)),
                              method: 'bank',
                              bankAccountId: activeBanks[0]?.id ? String(activeBanks[0].id) : '',
                              referenceNo: '',
                            });
                          }}
                          className="text-sky-600 hover:underline font-medium"
                        >
                          Pay
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: BANK RECONCILIATION */}
      {activeTab === 'bank' && (
        <div className={`grid grid-cols-1 ${(canCreateBankAccount || canRecordReconciliation) ? 'lg:grid-cols-3' : ''} gap-6`}>
          {(canCreateBankAccount || canRecordReconciliation) && (
          <div className="space-y-4">
            {canCreateBankAccount && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleAction(
                  () => financeService.createBankAccount({ bank_name: bankName, account_number: bankAccNum, gl_account_id: Number(bankGlId), opening_balance: Number(bankOpenBal) }),
                  'Bank account created.'
                );
              }}
              className="bg-white rounded-xl border border-slate-200 p-4 space-y-3"
            >
              <h2 className="text-base font-semibold text-slate-900">Register Bank Account</h2>
              <input type="text" required placeholder="Bank Name" value={bankName} onChange={(e) => setBankName(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="text" required placeholder="Account Number" value={bankAccNum} onChange={(e) => setBankAccNum(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <select value={bankGlId} onChange={(e) => setBankGlId(e.target.value)} required className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
                <option value="">Linked Asset GL...</option>
                {accounts.filter((a) => a.account_type === 'asset').map((a) => <option key={a.id} value={a.id}>{a.account_code} {a.account_name}</option>)}
              </select>
              <input type="number" step="0.01" min="0" placeholder="Opening Balance" value={bankOpenBal} onChange={(e) => setBankOpenBal(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <button type="submit" className="w-full rounded-lg bg-slate-800 text-white py-2 text-sm font-medium">Add Bank Account</button>
            </form>
            )}

            {canRecordReconciliation && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleAction(
                  () => financeService.recordBankReconciliation({ bank_account_id: Number(recBankId), statement_closing_balance: Number(recStmtBal), notes: recNotes }),
                  'Bank reconciliation recorded.'
                );
              }}
              className="bg-white rounded-xl border border-slate-200 p-4 space-y-3"
            >
              <h2 className="text-base font-semibold text-slate-900">Reconcile Bank Statement</h2>
              <select value={recBankId} onChange={(e) => setRecBankId(e.target.value)} required className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
                <option value="">Select Bank Account...</option>
                {bankAccounts.map((b) => <option key={b.id} value={b.id}>{b.bank_name} ({b.account_number}) — Book: {fmt(b.current_balance)}</option>)}
              </select>
              <input type="number" step="0.01" required placeholder="Statement Closing Balance" value={recStmtBal} onChange={(e) => setRecStmtBal(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <input type="text" placeholder="Notes" value={recNotes} onChange={(e) => setRecNotes(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <button type="submit" className="w-full rounded-lg bg-sky-600 text-white py-2 text-sm font-medium">Record Reconciliation</button>
            </form>
            )}
          </div>
          )}

          <div className={`${(canCreateBankAccount || canRecordReconciliation) ? 'lg:col-span-2' : ''} bg-white rounded-xl border border-slate-200 p-4 overflow-x-auto`}>
            <h2 className="text-base font-semibold text-slate-900 mb-3">Bank Reconciliations</h2>
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50">
                <tr><th className="p-2">No</th><th className="p-2">Bank</th><th className="p-2 text-right">Book</th><th className="p-2 text-right">Statement</th><th className="p-2 text-right">Variance</th><th className="p-2">Status</th><th className="p-2">Action</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {reconciliations.map((r) => (
                  <tr key={r.id}>
                    <td className="p-2 font-mono text-xs">{r.reconciliation_no}</td>
                    <td className="p-2">{r.bank_name}</td>
                    <td className="p-2 text-right">{fmt(r.book_balance)}</td>
                    <td className="p-2 text-right">{fmt(r.statement_closing_balance)}</td>
                    <td className="p-2 text-right">{fmt(r.variance_amount)}</td>
                    <td className="p-2 text-xs">{r.status}</td>
                    <td className="p-2 text-xs">
                      {canApprove && r.status === 'reconciled' && Number(r.prepared_by) !== Number(user?.id) && (
                        <button onClick={() => handleAction(() => financeService.approveBankReconciliation(r.id), `Approved ${r.reconciliation_no}`)} className="text-emerald-600 hover:underline">Approve</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 5: FINANCIAL STATEMENTS & AGING */}
      {activeTab === 'reports' && (
        <div className="space-y-6">
          {incomeStmt && balanceSheet && (
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <div className="bg-white rounded-xl border border-slate-200 p-4">
                <div className="text-xs text-slate-500">Total Revenue</div>
                <div className="text-xl font-bold text-emerald-700">{fmt(incomeStmt.total_revenue)} RWF</div>
              </div>
              <div className="bg-white rounded-xl border border-slate-200 p-4">
                <div className="text-xs text-slate-500">Total Expenses</div>
                <div className="text-xl font-bold text-rose-700">{fmt(incomeStmt.total_expense)} RWF</div>
              </div>
              <div className="bg-white rounded-xl border border-slate-200 p-4">
                <div className="text-xs text-slate-500">Net Income</div>
                <div className="text-xl font-bold text-slate-900">{fmt(incomeStmt.net_income)} RWF</div>
              </div>
              <div className="bg-white rounded-xl border border-slate-200 p-4">
                <div className="text-xs text-slate-500">Balance Sheet Check</div>
                <div className="text-sm font-semibold text-slate-800">
                  Assets {fmt(balanceSheet.total_assets)} = L+E {fmt(balanceSheet.total_liabilities_and_equity)}
                </div>
              </div>
            </div>
          )}

          {trialBalance && (
            <div className="bg-white rounded-xl border border-slate-200 p-4 overflow-x-auto">
              <div className="flex justify-between items-center mb-3">
                <h2 className="text-base font-semibold text-slate-900">Trial Balance</h2>
                <span className={`text-xs px-2 py-1 rounded ${trialBalance.is_balanced ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'}`}>
                  {trialBalance.is_balanced ? 'BALANCED' : 'UNBALANCED'}
                </span>
              </div>
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50">
                  <tr><th className="p-2">Code</th><th className="p-2">Account</th><th className="p-2">Type</th><th className="p-2 text-right">Debit</th><th className="p-2 text-right">Credit</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {trialBalance.accounts.map((a) => (
                    <tr key={a.id}>
                      <td className="p-2 font-mono text-xs">{a.account_code}</td>
                      <td className="p-2">{a.account_name}</td>
                      <td className="p-2 uppercase text-xs text-slate-500">{a.account_type}</td>
                      <td className="p-2 text-right">{fmt(a.total_debit)}</td>
                      <td className="p-2 text-right">{fmt(a.total_credit)}</td>
                    </tr>
                  ))}
                  <tr className="font-bold bg-slate-50">
                    <td colSpan={3} className="p-2">Totals</td>
                    <td className="p-2 text-right">{fmt(trialBalance.total_debits)}</td>
                    <td className="p-2 text-right">{fmt(trialBalance.total_credits)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}

          {agingReport && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {[
                { title: 'Patient AR Aging', data: agingReport.patient_ar?.summary },
                { title: 'Insurance AR Aging', data: agingReport.insurance_ar?.summary },
                { title: 'Accounts Payable Aging', data: agingReport.accounts_payable?.summary },
              ].map((blk) => (
                <div key={blk.title} className="bg-white rounded-xl border border-slate-200 p-4 text-sm space-y-1">
                  <h3 className="font-semibold text-slate-900 mb-2">{blk.title}</h3>
                  <div className="flex justify-between"><span>0–30 days:</span><span>{fmt(blk.data?.current_0_30)}</span></div>
                  <div className="flex justify-between"><span>31–60 days:</span><span>{fmt(blk.data?.days_31_60)}</span></div>
                  <div className="flex justify-between"><span>61–90 days:</span><span>{fmt(blk.data?.days_61_90)}</span></div>
                  <div className="flex justify-between"><span>90+ days:</span><span>{fmt(blk.data?.over_90)}</span></div>
                  <div className="flex justify-between font-bold border-t pt-1"><span>Total:</span><span>{fmt(blk.data?.total)} RWF</span></div>
                </div>
              ))}
            </div>
          )}

          {glRecon && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="bg-white rounded-xl border border-slate-200 p-4 overflow-x-auto">
                <div className="flex justify-between items-center mb-3">
                  <h3 className="text-base font-semibold text-slate-900">GL vs Operational Sub-Ledger</h3>
                  <span className={`text-xs px-2 py-1 rounded ${glRecon.all_reconciled ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>
                    {glRecon.all_reconciled ? 'RECONCILED' : 'VARIANCE DETECTED'}
                  </span>
                </div>
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50">
                    <tr><th className="p-2">Control Account</th><th className="p-2 text-right">GL</th><th className="p-2 text-right">Sub-Ledger</th><th className="p-2 text-right">Variance</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(glRecon.checks || []).map((c) => (
                      <tr key={c.label}>
                        <td className="p-2">{c.label}</td>
                        <td className="p-2 text-right">{fmt(c.gl_balance)}</td>
                        <td className="p-2 text-right">{fmt(c.operational_balance)}</td>
                        <td className={`p-2 text-right font-medium ${c.in_sync ? 'text-emerald-700' : 'text-rose-700'}`}>{fmt(c.variance)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="bg-white rounded-xl border border-slate-200 p-4 overflow-x-auto">
                <h3 className="text-base font-semibold text-slate-900 mb-3">Department Revenue</h3>
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50">
                    <tr><th className="p-2">Department</th><th className="p-2 text-right">Invoices</th><th className="p-2 text-right">Revenue (RWF)</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(glRecon.department_revenue || []).map((d) => (
                      <tr key={d.department_name}>
                        <td className="p-2">{d.department_name}</td>
                        <td className="p-2 text-right">{d.invoice_count}</td>
                        <td className="p-2 text-right font-medium">{fmt(d.revenue_amount)}</td>
                      </tr>
                    ))}
                    {(glRecon.department_revenue || []).length === 0 && (
                      <tr><td colSpan={3} className="p-4 text-center text-slate-400">No billed department revenue yet.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 6: TARIFF GOVERNANCE */}
      {activeTab === 'tariffs' && (
        <div className={`grid grid-cols-1 ${canCreateTariffRequest ? 'lg:grid-cols-3' : ''} gap-6`}>
          {canCreateTariffRequest && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleAction(
                () =>
                  financeService.createTariffChangeRequest({
                    service_id: Number(tcrServiceId),
                    tariff_group_id: Number(tcrGroupId),
                    proposed_price_level1: Number(tcrPrice1),
                    reason: tcrReason,
                  }),
                'Tariff change request submitted for Director of Finance approval.'
              );
            }}
            className="bg-white rounded-xl border border-slate-200 p-4 space-y-3"
          >
            <h2 className="text-base font-semibold text-slate-900">Request Tariff Price Change</h2>
            <p className="text-xs text-slate-500">All tariff changes require Director of Finance TOTP-verified approval.</p>
            <input type="number" min="1" required placeholder="Service ID" value={tcrServiceId} onChange={(e) => setTcrServiceId(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input type="number" min="1" required placeholder="Tariff Group ID" value={tcrGroupId} onChange={(e) => setTcrGroupId(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input type="number" min="0" step="0.01" required placeholder="Proposed Level 1 Price (RWF)" value={tcrPrice1} onChange={(e) => setTcrPrice1(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <input type="text" required placeholder="Justification / Reason" value={tcrReason} onChange={(e) => setTcrReason(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            <button type="submit" className="w-full rounded-lg bg-sky-600 text-white py-2 text-sm font-medium">Submit Tariff Request</button>
          </form>
          )}

          <div className={`${canCreateTariffRequest ? 'lg:col-span-2' : ''} bg-white rounded-xl border border-slate-200 p-4 overflow-x-auto`}>
            <h2 className="text-base font-semibold text-slate-900 mb-3">Tariff Change Requests ({tariffs.length} active tariffs)</h2>
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50">
                <tr><th className="p-2">No</th><th className="p-2">Service</th><th className="p-2">Tariff Group</th><th className="p-2 text-right">Current</th><th className="p-2 text-right">Proposed</th><th className="p-2">Status</th><th className="p-2">Actions</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {tariffRequests.map((tr) => (
                  <tr key={tr.id}>
                    <td className="p-2 font-mono text-xs">{tr.request_no}</td>
                    <td className="p-2">{tr.service_name}</td>
                    <td className="p-2">{tr.tariff_group_name}</td>
                    <td className="p-2 text-right">{fmt(tr.current_price_level1)}</td>
                    <td className="p-2 text-right font-medium">{fmt(tr.proposed_price_level1)}</td>
                    <td className="p-2 text-xs">{tr.status}</td>
                    <td className="p-2 space-x-2 text-xs">
                      {isDirector && tr.status === 'pending_approval' && (
                        <>
                          <button
                            onClick={() => {
                              const totpCode = window.prompt('Enter Director of Finance TOTP code:');
                              if (totpCode) handleAction(() => financeService.approveTariffChangeRequest(tr.id, { totp_code: totpCode, decision_reason: 'Approved' }), `Tariff ${tr.request_no} approved & applied.`);
                            }}
                            className="text-emerald-600 hover:underline"
                          >
                            Approve
                          </button>
                          <button
                            onClick={() => {
                              const totpCode = window.prompt('Enter Director of Finance TOTP code:');
                              const reason = window.prompt('Rejection reason:');
                              if (totpCode && reason) handleAction(() => financeService.rejectTariffChangeRequest(tr.id, { totp_code: totpCode, decision_reason: reason }), `Tariff ${tr.request_no} rejected.`);
                            }}
                            className="text-rose-600 hover:underline"
                          >
                            Reject
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {/* TAB 7: PAYMENT GATES & EMERGENCIES */}
      {activeTab === 'gates' && (
        <div className="space-y-4">
          <div className="bg-white rounded-xl border border-slate-200 p-4 flex flex-wrap items-end gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">Visit ID</label>
              <input
                type="number"
                min="1"
                placeholder="Enter Visit ID"
                value={gateVisitId}
                onChange={(e) => setGateVisitId(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <button
              type="button"
              onClick={() =>
                handleAction(async () => {
                  const res = await financeService.getVisitPaymentGates(Number(gateVisitId));
                  setGateData(res);
                }, 'Loaded visit payment gate status.')
              }
              disabled={!gateVisitId}
              className="px-4 py-2 rounded-lg bg-sky-600 text-white text-sm font-medium disabled:opacity-50"
            >
              Inspect Visit Gates
            </button>
            {canSyncGates && gateData?.visit && (
              <button
                type="button"
                onClick={() =>
                  handleAction(async () => {
                    await financeService.syncVisitPaymentGates(gateData.visit.id);
                    const res = await financeService.getVisitPaymentGates(gateData.visit.id);
                    setGateData(res);
                  }, 'Payment gates synchronized with latest payments & insurance.')
                }
                className="px-4 py-2 rounded-lg border border-slate-300 text-slate-700 text-sm font-medium hover:bg-slate-50"
              >
                Re-Sync Gates
              </button>
            )}
          </div>

          {gateData?.visit && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-2 text-sm">
                <h3 className="font-semibold text-slate-900">Visit {gateData.visit.visit_no}</h3>
                <div>Payer: <strong>{gateData.visit.payer_type}</strong></div>
                <div>Tariff Group: <strong>{gateData.visit.tariff_group_name || gateData.visit.nationality_group}</strong></div>
                <div>Tariff Level: <strong>Level {gateData.visit.tariff_level}</strong></div>
                <div>Gate Enforced: <strong>{gateData.visit.payment_gate_enforced ? 'Yes' : 'Legacy Off'}</strong></div>
                <div>Emergency Exception: <strong>{gateData.visit.is_emergency_exception ? 'AUTHORIZED' : 'No'}</strong></div>

                {canAuthorizeEmergency && !gateData.visit.is_emergency_exception && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleAction(async () => {
                        await financeService.authorizeEmergencyException(gateData.visit.id, emergReason);
                        const res = await financeService.getVisitPaymentGates(gateData.visit.id);
                        setGateData(res);
                        setEmergReason('');
                      }, 'Emergency clinical exception authorized.');
                    }}
                    className="pt-3 border-t space-y-2"
                  >
                    <input
                      type="text"
                      required
                      minLength={5}
                      placeholder="Emergency clinical reason..."
                      value={emergReason}
                      onChange={(e) => setEmergReason(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                    />
                    <button type="submit" className="w-full rounded-lg bg-rose-600 text-white py-1.5 text-xs font-medium">
                      Authorize Emergency Exception
                    </button>
                  </form>
                )}
              </div>

              <div className="lg:col-span-2 space-y-4">
                {gateData.consultation_gate && (
                  <div className="bg-white rounded-xl border border-slate-200 p-4 text-xs space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="font-semibold text-slate-900">Doctor Consultation Gate</h3>
                      <PaymentGateBadge status={gateData.consultation_gate.payment_gate_status || gateData.consultation_gate.status} />
                    </div>
                    <div className="flex flex-wrap gap-4 text-slate-600">
                      <span>Patient Share: <strong>{fmt(gateData.consultation_gate.patient_responsibility)} RWF</strong></span>
                      <span>Insurer Share: <strong>{fmt(gateData.consultation_gate.insurer_responsibility)} RWF</strong></span>
                      <span>Paid: <strong>{fmt(gateData.consultation_gate.patient_paid ?? gateData.consultation_gate.patient_paid_allocated)} RWF</strong></span>
                      <span>Balance Due: <strong>{fmt(gateData.consultation_gate.balance_due)} RWF</strong></span>
                    </div>
                    {gateData.consultation_gate.block_reason && (
                      <div className="text-amber-800 font-medium">{gateData.consultation_gate.block_reason}</div>
                    )}
                  </div>
                )}

                <div className="bg-white rounded-xl border border-slate-200 p-4">
                  <h3 className="font-semibold text-slate-900 mb-2">Service Orders ({gateData.service_orders?.length || 0})</h3>
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50">
                      <tr>
                        <th className="p-2">Service</th>
                        <th className="p-2">Type</th>
                        <th className="p-2">Patient / Insurer</th>
                        <th className="p-2">Balance</th>
                        <th className="p-2">Payment Gate</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(gateData.service_orders || []).map((o) => (
                        <tr key={o.id}>
                          <td className="p-2">
                            <div className="font-medium text-slate-900">{o.service_name}</div>
                            {o.block_reason && <div className="text-[11px] text-amber-700">{o.block_reason}</div>}
                          </td>
                          <td className="p-2 uppercase">{o.service_type}</td>
                          <td className="p-2">{fmt(o.patient_responsibility)} / {fmt(o.insurer_responsibility)}</td>
                          <td className="p-2">{fmt(o.balance_due)}</td>
                          <td className="p-2"><PaymentGateBadge status={o.payment_gate_status} /></td>
                        </tr>
                      ))}
                      {(gateData.service_orders || []).length === 0 && (
                        <tr><td colSpan={5} className="p-3 text-center text-slate-400">No service orders on this visit.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>

                <div className="bg-white rounded-xl border border-slate-200 p-4">
                  <h3 className="font-semibold text-slate-900 mb-2">Prescriptions ({gateData.prescriptions?.length || 0})</h3>
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50">
                      <tr>
                        <th className="p-2">Medication</th>
                        <th className="p-2">Qty</th>
                        <th className="p-2">Patient / Insurer</th>
                        <th className="p-2">Balance</th>
                        <th className="p-2">Payment Gate</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(gateData.prescriptions || []).map((rx) => (
                        <tr key={rx.id}>
                          <td className="p-2">
                            <div className="font-medium text-slate-900">{rx.drug_name}</div>
                            {rx.block_reason && <div className="text-[11px] text-amber-700">{rx.block_reason}</div>}
                          </td>
                          <td className="p-2">{rx.dispensed_quantity}/{rx.quantity}</td>
                          <td className="p-2">{fmt(rx.patient_responsibility)} / {fmt(rx.insurer_responsibility)}</td>
                          <td className="p-2">{fmt(rx.balance_due)}</td>
                          <td className="p-2"><PaymentGateBadge status={rx.payment_gate_status} /></td>
                        </tr>
                      ))}
                      {(gateData.prescriptions || []).length === 0 && (
                        <tr><td colSpan={5} className="p-3 text-center text-slate-400">No prescriptions on this visit.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <h3 className="font-semibold text-slate-900 mb-2">
              Emergency Clinical Exceptions — Financial Follow-Up ({emergencyFollowups.length})
            </h3>
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50">
                <tr>
                  <th className="p-2">Visit</th>
                  <th className="p-2">Patient</th>
                  <th className="p-2">Authorized By</th>
                  <th className="p-2">Clinical Justification</th>
                  <th className="p-2">Unpaid Balance</th>
                  <th className="p-2">Follow-Up</th>
                  {canResolveEmergencyFollowup && <th className="p-2 text-right">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {emergencyFollowups.map((ef) => {
                  const totalPending =
                    ef.total_outstanding_amount !== undefined
                      ? Number(ef.total_outstanding_amount || 0)
                      : Number(ef.unbilled_events_amount || 0) + Number(ef.unpaid_invoice_patient_balance || 0);
                  const needsFollowup = !['reconciled', 'settled', 'waived'].includes(ef.followup_status);
                  return (
                    <tr key={ef.visit_id}>
                      <td className="p-2 font-mono">{ef.visit_no}</td>
                      <td className="p-2">{ef.patient_name} ({ef.patient_no})</td>
                      <td className="p-2">{ef.authorized_by_name || 'Clinician'}</td>
                      <td className="p-2">{ef.emergency_reason}</td>
                      <td className="p-2 font-semibold">{fmt(totalPending)} RWF</td>
                      <td className="p-2">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 font-semibold ${
                            needsFollowup
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-emerald-100 text-emerald-800'
                          }`}
                        >
                          {needsFollowup ? `Pending (${ef.followup_status})` : ef.followup_status === 'waived' ? 'Waived' : ef.followup_status === 'settled' ? 'Settled' : 'Reconciled'}
                        </span>
                      </td>
                      {canResolveEmergencyFollowup && (
                        <td className="p-2 text-right">
                          {needsFollowup && (
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await financeService.resolveEmergencyExceptionFollowup(ef.visit_id, {
                                    followup_status: totalPending > 0 ? 'invoiced' : 'settled',
                                    resolution_notes: 'Reviewed and reconciled in Finance emergency follow-up queue',
                                  });
                                  setNotice(`Emergency follow-up updated for ${ef.visit_no}.`);
                                  loadTabData();
                                } catch (err) {
                                  setError(err?.response?.data?.error?.message || 'Failed to update emergency follow-up.');
                                }
                              }}
                              className="rounded border border-emerald-300 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100"
                            >
                              Mark Follow-Up
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
                {emergencyFollowups.length === 0 && (
                  <tr>
                    <td colSpan={canResolveEmergencyFollowup ? 7 : 6} className="p-3 text-center text-slate-400">
                      No emergency clinical exceptions recorded.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeTab === 'cashflow' && <CashFlowPanel user={user} />}
      {activeTab === 'settlements' && <SettlementReconPanel user={user} />}
      {activeTab === 'notes' && <FinancialNotesPanel user={user} />}
      {activeTab === 'periods' && <AccountingPeriodsPanel user={user} />}
      {activeTab === 'subledgers' && <Stage4fSubledgerPanel user={user} />}

      {/* Expense Payment Modal */}
      {expPayModal?.expense && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const ex = expPayModal.expense;
              const ok = await handleAction(
                () => financeService.payExpense(ex.id, expPayModal.referenceNo.trim()),
                `Paid ${ex.expense_no} (${fmt(ex.amount)} RWF)`
              );
              if (ok !== false) setExpPayModal(null);
            }}
            className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl space-y-4"
          >
            <h3 className="text-base font-bold text-slate-900">Confirm Expense Payment — {expPayModal.expense.expense_no}</h3>
            <div className="rounded-lg bg-slate-50 p-3 text-xs space-y-1 text-slate-700">
              <div><span className="font-semibold">Description:</span> {expPayModal.expense.description}</div>
              <div><span className="font-semibold">Amount Due:</span> {fmt(expPayModal.expense.amount)} RWF</div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Payment Method</label>
              <select
                value={expPayModal.method}
                onChange={(e) => setExpPayModal({ ...expPayModal, method: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="cash">Cash</option>
                <option value="bank">Bank Transfer</option>
                <option value="momo">MTN MoMo</option>
                <option value="airtel">Airtel Money</option>
                <option value="card">Bank Card</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Transaction / Reference Number</label>
              <input
                type="text"
                required
                placeholder="e.g. EXP-REF-001"
                value={expPayModal.referenceNo}
                onChange={(e) => setExpPayModal({ ...expPayModal, referenceNo: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setExpPayModal(null)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700">Cancel</button>
              <button type="submit" className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-700">Confirm & Post Payment</button>
            </div>
          </form>
        </div>
      )}

      {/* AP Bill Payment Modal (Partial & Full) */}
      {apPayModal?.bill && (() => {
        const activeBankAccounts = bankAccounts.filter((ba) => Number(ba.is_active) === 1 || ba.is_active === true);
        const isBankTransfer = apPayModal.method === 'bank';
        const selectedBank = activeBankAccounts.find((ba) => String(ba.id) === String(apPayModal.bankAccountId));
        return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const b = apPayModal.bill;
              const amt = Number(apPayModal.amount);
              const bal = Number(b.balance_due || 0);
              if (!Number.isFinite(amt) || amt <= 0 || amt > bal) {
                setError(`Payment amount must be between 0.01 and ${fmt(bal)} RWF.`);
                return;
              }
              if (isBankTransfer && !apPayModal.bankAccountId) {
                setError('Please select an active bank account for Bank Transfer.');
                return;
              }
              const ok = await handleAction(
                () =>
                  financeService.payApBill(b.id, {
                    amount: amt,
                    method: apPayModal.method,
                    bank_account_id: isBankTransfer ? Number(apPayModal.bankAccountId) : null,
                    reference_no: apPayModal.referenceNo.trim() || null,
                  }),
                `Recorded ${fmt(amt)} RWF payment on ${b.bill_no}`
              );
              if (ok !== false) setApPayModal(null);
            }}
            className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl space-y-4"
          >
            <h3 className="text-base font-bold text-slate-900">Record AP Bill Payment — {apPayModal.bill.bill_no}</h3>
            <div className="rounded-lg bg-slate-50 p-3 text-xs space-y-1 text-slate-700">
              <div><span className="font-semibold">Vendor:</span> {apPayModal.bill.vendor_name}</div>
              <div><span className="font-semibold">Outstanding Balance:</span> {fmt(apPayModal.bill.balance_due)} RWF</div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Payment Amount (RWF)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  max={Number(apPayModal.bill.balance_due || 0)}
                  required
                  value={apPayModal.amount}
                  onChange={(e) => setApPayModal({ ...apPayModal, amount: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Payment Method</label>
                <select
                  value={apPayModal.method}
                  onChange={(e) =>
                    setApPayModal({
                      ...apPayModal,
                      method: e.target.value,
                      bankAccountId: e.target.value === 'bank' ? (apPayModal.bankAccountId || (activeBankAccounts[0]?.id ? String(activeBankAccounts[0].id) : '')) : '',
                    })
                  }
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                >
                  <option value="bank">Bank Transfer</option>
                  <option value="cash">Cash</option>
                  <option value="momo">MTN MoMo</option>
                  <option value="airtel">Airtel Money</option>
                </select>
              </div>
            </div>
            {isBankTransfer && (
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-700">Bank Account (Required)</label>
                {activeBankAccounts.length > 0 ? (
                  <>
                    <select
                      required
                      value={apPayModal.bankAccountId}
                      onChange={(e) => setApPayModal({ ...apPayModal, bankAccountId: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    >
                      <option value="">Select active bank account...</option>
                      {activeBankAccounts.map((ba) => (
                        <option key={ba.id} value={ba.id}>
                          {ba.bank_name} ({ba.account_number}) — GL {ba.gl_account_code} {ba.gl_account_name} — Bal: {fmt(ba.current_balance)}
                        </option>
                      ))}
                    </select>
                    {selectedBank && (
                      <div className="text-[11px] text-slate-600 bg-sky-50 border border-sky-100 rounded px-2.5 py-1.5">
                        Credits GL <span className="font-mono font-semibold">{selectedBank.gl_account_code}</span> ({selectedBank.gl_account_name}) • Available: {fmt(selectedBank.current_balance)} {selectedBank.currency || 'RWF'}
                      </div>
                    )}
                  </>
                ) : (
                  <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                    No active bank accounts configured. A Director of Finance must register an active bank account before posting a Bank Transfer payment.
                  </div>
                )}
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Transaction / Reference Number</label>
              <input
                type="text"
                required
                placeholder="e.g. AP-EFT-001"
                value={apPayModal.referenceNo}
                onChange={(e) => setApPayModal({ ...apPayModal, referenceNo: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setApPayModal(null)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700">Cancel</button>
              <button
                type="submit"
                disabled={isBankTransfer && (!apPayModal.bankAccountId || activeBankAccounts.length === 0)}
                className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-700 disabled:opacity-50"
              >
                Confirm & Post Payment
              </button>
            </div>
          </form>
        </div>
        );
      })()}
    </div>
  );
}
