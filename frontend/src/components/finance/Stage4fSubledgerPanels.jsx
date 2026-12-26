import React, { useEffect, useState, useCallback } from 'react';
import * as financeService from '../../services/financeService';
import { hasPermission } from '../../utils/permissions';

function fmt(val) {
  return Number(val || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function Stage4fSubledgerPanel({ user }) {
  const [subTab, setSubTab] = useState('reconciliation');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [recon, setRecon] = useState(null);
  const [policy, setPolicy] = useState(null);
  const [assets, setAssets] = useState([]);
  const [inventory, setInventory] = useState(null);
  const [borrowings, setBorrowings] = useState([]);
  const [related, setRelated] = useState({ parties: [], transactions: [] });

  const canApproveFinance = hasPermission(user, 'finance.approve');
  const canManageAssets = hasPermission(user, 'assets.manage') || hasPermission(user, 'finance.expenses.manage');

  // Policy form
  const [capThreshold, setCapThreshold] = useState('');
  const [depMethod, setDepMethod] = useState('');
  const [costMethod, setCostMethod] = useState('');
  const [interestCf, setInterestCf] = useState('operating');

  // Asset form
  const [assetName, setAssetName] = useState('');
  const [assetClass, setAssetClass] = useState('Medical Equipment');
  const [assetCost, setAssetCost] = useState('');
  const [assetLife, setAssetLife] = useState('60');

  // Borrowing form
  const [lenderName, setLenderName] = useState('');
  const [loanPrincipal, setLoanPrincipal] = useState('');
  const [loanAgreementDate, setLoanAgreementDate] = useState(new Date().toISOString().slice(0, 10));

  // Related party form
  const [partyName, setPartyName] = useState('');
  const [relType, setRelType] = useState('owner_shareholder');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [rc, pol, ast, inv, bor, rp] = await Promise.all([
        financeService.getSubledgerGlReconciliation().catch(() => null),
        financeService.getAccountingPolicy().catch(() => null),
        financeService.listFixedAssets().catch(() => []),
        financeService.getInventoryValuationSummary().catch(() => null),
        financeService.listBorrowings().catch(() => []),
        financeService.listRelatedParties().catch(() => ({ parties: [], transactions: [] })),
      ]);
      setRecon(rc);
      setPolicy(pol);
      if (pol) {
        setCapThreshold(pol.capitalization_threshold ?? '');
        setDepMethod(pol.default_depreciation_method || '');
        setCostMethod(pol.inventory_costing_method || '');
        setInterestCf(pol.interest_cash_flow_classification || 'operating');
      }
      setAssets(ast || []);
      setInventory(inv);
      setBorrowings(bor || []);
      setRelated(rp || { parties: [], transactions: [] });
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Failed to load subledger data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function runAction(fn, msg) {
    setError('');
    setNotice('');
    try {
      await fn();
      setNotice(msg);
      await loadData();
    } catch (err) {
      setError(err?.response?.data?.error?.message || err.message || 'Operation failed.');
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        {[
          { id: 'reconciliation', label: 'Subledger-to-GL Reconciliation & Policy' },
          { id: 'assets', label: `Fixed Assets (${assets.length})` },
          { id: 'inventory', label: 'Inventory Valuation' },
          { id: 'borrowings', label: `Borrowings (${borrowings.length})` },
          { id: 'related', label: `Related Parties (${related.parties?.length || 0})` },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSubTab(t.id)}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
              subTab === t.id ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">{error}</div>}
      {notice && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">{notice}</div>}
      {loading && <div className="text-xs text-slate-500">Loading financial subledgers...</div>}

      {subTab === 'reconciliation' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <h3 className="text-sm font-semibold text-slate-900">Subledger-to-GL Reconciliation</h3>
            {!recon ? (
              <div className="text-xs text-slate-400">No reconciliation summary available.</div>
            ) : (
              <div className="space-y-2 text-xs">
                <div className="flex justify-between border-b pb-1.5">
                  <span>Fixed Assets Gross (Subledger vs GL 1500)</span>
                  <span className={recon.fixed_assets?.is_reconciled ? 'text-emerald-700 font-semibold' : 'text-rose-700 font-semibold'}>
                    {fmt(recon.fixed_assets?.subledger_gross_cost)} / {fmt(recon.fixed_assets?.gl_1500_gross_cost)} (Var: {fmt(recon.fixed_assets?.gross_variance)})
                  </span>
                </div>
                <div className="flex justify-between border-b pb-1.5">
                  <span>Inventory Valued (Subledger vs GL 1200)</span>
                  <span className="font-semibold">
                    {fmt(recon.inventory?.subledger_valued_total)} / {fmt(recon.inventory?.gl_1200_inventory)} (Var: {fmt(recon.inventory?.valuation_variance)})
                  </span>
                </div>
                <div className="flex justify-between border-b pb-1.5">
                  <span>Borrowings Principal (Subledger vs GL 2200+2500)</span>
                  <span className={recon.borrowings?.is_reconciled ? 'text-emerald-700 font-semibold' : 'text-rose-700 font-semibold'}>
                    {fmt(recon.borrowings?.subledger_outstanding_principal)} / {fmt(recon.borrowings?.gl_2200_2500_principal)} (Var: {fmt(recon.borrowings?.principal_variance)})
                  </span>
                </div>
                {recon.inventory?.unvalued_sku_count > 0 && (
                  <div className="rounded bg-amber-50 border border-amber-200 p-2 text-amber-800">
                    {recon.inventory.unvalued_sku_count} active stock SKU(s) lack unit cost; physical quantities are preserved without fabricated valuation.
                  </div>
                )}
              </div>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              runAction(
                () =>
                  financeService.upsertAccountingPolicy({
                    facility_id: user?.facility_id || null,
                    capitalization_threshold: capThreshold === '' ? null : Number(capThreshold),
                    default_depreciation_method: depMethod || null,
                    inventory_costing_method: costMethod || null,
                    interest_cash_flow_classification: interestCf,
                  }),
                'Facility accounting policy updated.'
              );
            }}
            className="rounded-xl border border-slate-200 bg-white p-4 space-y-3"
          >
            <h3 className="text-sm font-semibold text-slate-900">Facility Accounting Policy</h3>
            {!policy?.capitalization_threshold && (
              <div className="rounded bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-[11px] text-amber-800">
                Capitalization threshold and costing policy are not yet configured by Finance.
              </div>
            )}
            <div className="grid grid-cols-2 gap-2 text-xs">
              <label className="space-y-1">
                <span className="text-slate-600">Capitalization Threshold (RWF)</span>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={capThreshold}
                  onChange={(e) => setCapThreshold(e.target.value)}
                  disabled={!canApproveFinance}
                  className="w-full rounded border border-slate-300 px-2 py-1.5"
                />
              </label>
              <label className="space-y-1">
                <span className="text-slate-600">Inventory Costing Policy</span>
                <select
                  value={costMethod}
                  onChange={(e) => setCostMethod(e.target.value)}
                  disabled={!canApproveFinance}
                  className="w-full rounded border border-slate-300 px-2 py-1.5"
                >
                  <option value="">Unconfigured</option>
                  <option value="weighted_average">Weighted Average</option>
                  <option value="fifo">FIFO</option>
                  <option value="specific_identification">Specific Identification</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-slate-600">Default Depreciation Method</span>
                <select
                  value={depMethod}
                  onChange={(e) => setDepMethod(e.target.value)}
                  disabled={!canApproveFinance}
                  className="w-full rounded border border-slate-300 px-2 py-1.5"
                >
                  <option value="">Unconfigured</option>
                  <option value="straight_line">Straight Line</option>
                  <option value="declining_balance">Declining Balance</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-slate-600">Interest Cash Flow Class</span>
                <select
                  value={interestCf}
                  onChange={(e) => setInterestCf(e.target.value)}
                  disabled={!canApproveFinance}
                  className="w-full rounded border border-slate-300 px-2 py-1.5"
                >
                  <option value="operating">Operating</option>
                  <option value="financing">Financing</option>
                </select>
              </label>
            </div>
            {canApproveFinance && (
              <button type="submit" className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800">
                Save Accounting Policy
              </button>
            )}
          </form>
        </div>
      )}

      {subTab === 'assets' && (
        <div className="space-y-4">
          {canManageAssets && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                runAction(
                  () =>
                    financeService.registerFixedAsset({
                      asset_name: assetName,
                      asset_classification: assetClass,
                      acquisition_cost: Number(assetCost),
                      useful_life_months: Number(assetLife),
                      purchase_date: new Date().toISOString().slice(0, 10),
                      facility_id: user?.facility_id || 1,
                    }),
                  'Fixed asset registered as draft.'
                );
                setAssetName('');
                setAssetCost('');
              }}
              className="rounded-xl border border-slate-200 bg-white p-4 grid gap-2 sm:grid-cols-5 items-end text-xs"
            >
              <input required placeholder="Asset name" value={assetName} onChange={(e) => setAssetName(e.target.value)} className="rounded border border-slate-300 px-2.5 py-1.5" />
              <input required placeholder="Classification" value={assetClass} onChange={(e) => setAssetClass(e.target.value)} className="rounded border border-slate-300 px-2.5 py-1.5" />
              <input required type="number" min="1" placeholder="Cost (RWF)" value={assetCost} onChange={(e) => setAssetCost(e.target.value)} className="rounded border border-slate-300 px-2.5 py-1.5" />
              <input required type="number" min="1" placeholder="Life (months)" value={assetLife} onChange={(e) => setAssetLife(e.target.value)} className="rounded border border-slate-300 px-2.5 py-1.5" />
              <button type="submit" className="rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-700">Register Asset</button>
            </form>
          )}
          <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="p-2.5 text-left">Code</th>
                  <th className="p-2.5 text-left">Name</th>
                  <th className="p-2.5 text-left">Status</th>
                  <th className="p-2.5 text-right">Cost</th>
                  <th className="p-2.5 text-right">Accum Dep</th>
                  <th className="p-2.5 text-right">NBV</th>
                  <th className="p-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {assets.map((a) => (
                  <tr key={a.id}>
                    <td className="p-2.5 font-mono">{a.asset_code}</td>
                    <td className="p-2.5">{a.asset_name}</td>
                    <td className="p-2.5">{a.status}</td>
                    <td className="p-2.5 text-right">{fmt(a.acquisition_cost)}</td>
                    <td className="p-2.5 text-right">{fmt(a.accumulated_depreciation)}</td>
                    <td className="p-2.5 text-right font-semibold">{fmt(a.net_book_value)}</td>
                    <td className="p-2.5 text-right space-x-1">
                      {canApproveFinance && a.status === 'draft' && (
                        <button
                          type="button"
                          onClick={() => runAction(() => financeService.capitalizeFixedAsset(a.id, {}), `Capitalized ${a.asset_code}`)}
                          className="rounded bg-emerald-600 px-2 py-1 text-[11px] text-white"
                        >
                          Capitalize
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {assets.length === 0 && (
                  <tr>
                    <td colSpan={7} className="p-4 text-center text-slate-400">No fixed assets registered.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'inventory' && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3 text-xs">
          <h3 className="text-sm font-semibold text-slate-900">Inventory Valuation & Missing-Cost Disclosure</h3>
          {!inventory ? (
            <div className="text-slate-400">No inventory valuation data available.</div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded-lg border p-3">
                <div className="text-slate-500">Pharmacy Drugs</div>
                <div className="text-base font-semibold">{inventory.drugs?.total_units || 0} units ({inventory.drugs?.sku_count || 0} SKUs)</div>
                <div className="text-slate-600">Valued: {fmt(inventory.drugs?.valued_amount)} RWF • Unvalued SKUs: {inventory.drugs?.unvalued_skus || 0}</div>
              </div>
              <div className="rounded-lg border p-3">
                <div className="text-slate-500">Consumables & Supplies</div>
                <div className="text-base font-semibold">{inventory.consumables?.total_units || 0} units ({inventory.consumables?.sku_count || 0} SKUs)</div>
                <div className="text-slate-600">Valued: {fmt(inventory.consumables?.valued_amount)} RWF • Unvalued SKUs: {inventory.consumables?.unvalued_skus || 0}</div>
              </div>
              <div className="rounded-lg border p-3">
                <div className="text-slate-500">GL 1200 Reconciliation</div>
                <div className="text-base font-semibold">GL: {fmt(inventory.gl_1200_inventory)} RWF</div>
                <div className="text-slate-600">Variance: {fmt(inventory.valuation_variance)} RWF</div>
              </div>
            </div>
          )}
          {inventory?.missing_cost_disclosure && (
            <div className="rounded bg-amber-50 border border-amber-200 p-2.5 text-amber-800">{inventory.missing_cost_disclosure}</div>
          )}
        </div>
      )}

      {subTab === 'borrowings' && (
        <div className="space-y-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              runAction(
                () =>
                  financeService.createBorrowing({
                    lender_name: lenderName,
                    original_principal: Number(loanPrincipal),
                    agreement_date: loanAgreementDate,
                    facility_id: user?.facility_id || 1,
                  }),
                'Borrowing recorded as draft.'
              );
              setLenderName('');
              setLoanPrincipal('');
            }}
            className="rounded-xl border border-slate-200 bg-white p-4 grid gap-2 sm:grid-cols-4 items-end text-xs"
          >
            <input required placeholder="Lender name" value={lenderName} onChange={(e) => setLenderName(e.target.value)} className="rounded border border-slate-300 px-2.5 py-1.5" />
            <input required type="number" min="1" placeholder="Principal (RWF)" value={loanPrincipal} onChange={(e) => setLoanPrincipal(e.target.value)} className="rounded border border-slate-300 px-2.5 py-1.5" />
            <input required type="date" value={loanAgreementDate} onChange={(e) => setLoanAgreementDate(e.target.value)} className="rounded border border-slate-300 px-2.5 py-1.5" />
            <button type="submit" className="rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-700">Record Borrowing</button>
          </form>
          <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="p-2.5 text-left">Loan No</th>
                  <th className="p-2.5 text-left">Lender</th>
                  <th className="p-2.5 text-left">Status</th>
                  <th className="p-2.5 text-right">Original</th>
                  <th className="p-2.5 text-right">Outstanding</th>
                  <th className="p-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {borrowings.map((b) => (
                  <tr key={b.id}>
                    <td className="p-2.5 font-mono">{b.loan_no}</td>
                    <td className="p-2.5">{b.lender_name}</td>
                    <td className="p-2.5">{b.status}</td>
                    <td className="p-2.5 text-right">{fmt(b.original_principal)}</td>
                    <td className="p-2.5 text-right font-semibold">{fmt(b.outstanding_principal)}</td>
                    <td className="p-2.5 text-right">
                      {canApproveFinance && b.status === 'draft' && (
                        <button
                          type="button"
                          onClick={() => runAction(() => financeService.approveAndDisburseBorrowing(b.id), `Disbursed ${b.loan_no}`)}
                          className="rounded bg-emerald-600 px-2 py-1 text-[11px] text-white"
                        >
                          Approve & Disburse
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {borrowings.length === 0 && (
                  <tr>
                    <td colSpan={6} className="p-4 text-center text-slate-400">No borrowings recorded.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'related' && (
        <div className="space-y-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              runAction(
                () =>
                  financeService.createRelatedParty({
                    party_name: partyName,
                    relationship_type: relType,
                    facility_id: user?.facility_id || 1,
                  }),
                'Related party submitted for approval.'
              );
              setPartyName('');
            }}
            className="rounded-xl border border-slate-200 bg-white p-4 grid gap-2 sm:grid-cols-3 items-end text-xs"
          >
            <input required placeholder="Related party name" value={partyName} onChange={(e) => setPartyName(e.target.value)} className="rounded border border-slate-300 px-2.5 py-1.5" />
            <select value={relType} onChange={(e) => setRelType(e.target.value)} className="rounded border border-slate-300 px-2.5 py-1.5">
              <option value="owner_shareholder">Owner / Shareholder</option>
              <option value="director_key_management">Director / Key Management</option>
              <option value="affiliate_entity">Affiliate Entity</option>
              <option value="parent_subsidiary">Parent / Subsidiary</option>
              <option value="family_member">Family Member</option>
              <option value="other">Other</option>
            </select>
            <button type="submit" className="rounded-lg bg-sky-600 px-3 py-1.5 font-medium text-white hover:bg-sky-700">Register Related Party</button>
          </form>
          <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="p-2.5 text-left">Party Name</th>
                  <th className="p-2.5 text-left">Relationship</th>
                  <th className="p-2.5 text-left">Status</th>
                  <th className="p-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(related.parties || []).map((p) => (
                  <tr key={p.id}>
                    <td className="p-2.5">{p.party_name}</td>
                    <td className="p-2.5">{p.relationship_type}</td>
                    <td className="p-2.5">{p.status}</td>
                    <td className="p-2.5 text-right">
                      {canApproveFinance && p.status === 'pending_approval' && (
                        <button
                          type="button"
                          onClick={() => runAction(() => financeService.approveRelatedParty(p.id, {}), `Approved ${p.party_name}`)}
                          className="rounded bg-emerald-600 px-2 py-1 text-[11px] text-white"
                        >
                          Approve
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {(related.parties || []).length === 0 && (
                  <tr>
                    <td colSpan={4} className="p-4 text-center text-slate-400">No related parties registered.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
