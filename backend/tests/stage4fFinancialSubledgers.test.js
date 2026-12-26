const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const app = require('../src/app');
const env = require('../src/config/env');
const { pool } = require('../src/config/db');

function makeToken(userId, email, roleName, jti) {
  return jwt.sign(
    { sub: userId, email, role: roleName, jti, tv: 1 },
    env.jwt.secret,
    { expiresIn: '2h', issuer: 'medlink-api', audience: 'medlink-clients' }
  );
}

async function request(baseUrl, method, pathUrl, { token = null, body = null } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== null) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${pathUrl}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, json, text };
}

test('MEDLINK Stage 4F — Financial Subledgers (Assets, Inventory, Borrowings, Related Parties, Notes & Cash Flow) (medlink_test)', async (t) => {
  const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
  assert.equal(dbRow.db, 'medlink_test', 'Tests MUST run exclusively against medlink_test');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const suffix = Date.now();
  const hash = bcrypt.hashSync('Password123!', 4);

  const createdFacilityIds = [];
  const createdUserIds = [];
  const createdAssetIds = [];
  const createdDepRunIds = [];
  const createdDisposalIds = [];
  const createdInvValIds = [];
  const createdBorrowingIds = [];
  const createdBorrowingTxIds = [];
  const createdRpIds = [];
  const createdRpTxIds = [];
  const createdPeriodIds = [];
  const createdJeIds = [];

  try {
    const [fA] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`[TEMP 4F] Fac A ${suffix}`, `F4FA${String(suffix).slice(-6)}`]
    );
    const [fB] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, is_active) VALUES (?, ?, 'clinic', 1)`,
      [`[TEMP 4F] Fac B ${suffix}`, `F4FB${String(suffix).slice(-6)}`]
    );
    const facA = fA.insertId;
    const facB = fB.insertId;
    createdFacilityIds.push(facA, facB);

    const [roleRows] = await pool.execute(
      `SELECT id, name FROM roles WHERE name IN ('director_of_finance', 'accountant', 'asset_officer', 'admin')`
    );
    const rolesByName = Object.fromEntries(roleRows.map((r) => [r.name, r.id]));

    async function makeUser(prefix, roleName, facId) {
      const email = `${prefix}_${suffix}@medlink.test`;
      const [u] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, is_active, account_status, token_version) VALUES (?, ?, ?, 1, 'active', 1)`,
        [prefix, email, hash]
      );
      createdUserIds.push(u.insertId);
      await pool.execute(
        `INSERT INTO user_roles (user_id, role_id, facility_id, scope_type, is_active) VALUES (?, ?, ?, 'facility', 1)`,
        [u.insertId, rolesByName[roleName], facId]
      );
      const login = await request(baseUrl, 'POST', '/api/auth/login', { body: { email, password: 'Password123!' } });
      assert.equal(login.status, 200);
      return { userId: u.insertId, token: login.json.data.token };
    }

    const dofA = await makeUser('4f_dof_a', 'director_of_finance', facA);
    const acctA = await makeUser('4f_acct_a', 'accountant', facA);
    const assetOffA = await makeUser('4f_ast_a', 'asset_officer', facA);
    const adminA = await makeUser('4f_adm_a', 'admin', facA);

    const [coaRows] = await pool.execute(`SELECT id, account_code FROM chart_of_accounts WHERE account_code IN ('1020','1200','1500','1590','2010','2500','4080','5040','5050','5080')`);
    const coa = Object.fromEntries(coaRows.map((r) => [r.account_code, r.id]));
    assert.ok(coa['1200'] && coa['1500'] && coa['1590'] && coa['2500'] && coa['5040'] && coa['5050']);

    await t.test('1. Policy, Fixed Asset capitalization threshold, depreciation, duplicate guard & disposal gain/loss', async () => {
      // Admin without finance.approve blocked from setting accounting policy
      assert.equal((await request(baseUrl, 'PUT', '/api/finance/accounting-policies', {
        token: adminA.token,
        body: { facility_id: facA, capitalization_threshold: 50000 },
      })).status, 403);

      // DoF configures capitalization threshold = 50,000 RWF
      const polRes = await request(baseUrl, 'PUT', '/api/finance/accounting-policies', {
        token: dofA.token,
        body: {
          facility_id: facA,
          capitalization_threshold: 50000,
          default_depreciation_method: 'straight_line',
          inventory_costing_method: 'weighted_average',
          interest_cash_flow_classification: 'operating',
        },
      });
      assert.equal(polRes.status, 200);

      // Asset below threshold (40,000) cannot be capitalized
      const smallAst = await request(baseUrl, 'POST', '/api/finance/fixed-assets', {
        token: assetOffA.token,
        body: {
          asset_name: 'Small Monitor',
          asset_classification: 'Equipment',
          purchase_date: '2026-12-01',
          acquisition_cost: 40000,
          useful_life_months: 12,
          facility_id: facA,
        },
      });
      assert.equal(smallAst.status, 201);
      createdAssetIds.push(smallAst.json.data.id);
      assert.equal((await request(baseUrl, 'POST', `/api/finance/fixed-assets/${smallAst.json.data.id}/capitalize`, {
        token: dofA.token,
        body: {},
      })).status, 409);

      // Asset above threshold (120,000, 12 months straight-line)
      const bigAst = await request(baseUrl, 'POST', '/api/finance/fixed-assets', {
        token: assetOffA.token,
        body: {
          asset_name: 'Ultrasound Scanner',
          asset_classification: 'Medical Equipment',
          purchase_date: '2026-12-01',
          acquisition_cost: 120000,
          useful_life_months: 12,
          residual_value: 0,
          facility_id: facA,
        },
      });
      assert.equal(bigAst.status, 201);
      const assetId = bigAst.json.data.id;
      createdAssetIds.push(assetId);

      const capRes = await request(baseUrl, 'POST', `/api/finance/fixed-assets/${assetId}/capitalize`, {
        token: dofA.token,
        body: { capitalization_date: '2026-12-01', credit_account_code: '2010' },
      });
      assert.equal(capRes.status, 200);
      assert.equal(capRes.json.data.status, 'capitalized');
      createdJeIds.push(capRes.json.data.capitalization_je_id);

      // Depreciation run (120,000 / 12 = 10,000)
      const depRun = await request(baseUrl, 'POST', `/api/finance/fixed-assets/${assetId}/depreciation-runs`, {
        token: acctA.token,
        body: { period_key: '2026-12', period_start: '2026-12-01', period_end: '2026-12-31' },
      });
      assert.equal(depRun.status, 201);
      assert.equal(Number(depRun.json.data.depreciation_amount), 10000);
      const runId = depRun.json.data.id;
      createdDepRunIds.push(runId);

      // Duplicate period blocked (409) & self-approval blocked (403)
      assert.equal((await request(baseUrl, 'POST', `/api/finance/fixed-assets/${assetId}/depreciation-runs`, {
        token: acctA.token,
        body: { period_key: '2026-12', period_start: '2026-12-01', period_end: '2026-12-31' },
      })).status, 409);
      assert.equal((await request(baseUrl, 'POST', `/api/finance/fixed-assets/depreciation-runs/${runId}/approve`, {
        token: acctA.token,
      })).status, 403);

      const depApp = await request(baseUrl, 'POST', `/api/finance/fixed-assets/depreciation-runs/${runId}/approve`, {
        token: dofA.token,
      });
      assert.equal(depApp.status, 200);
      createdJeIds.push(depApp.json.data.journal_entry_id);

      // Disposal for 115,000 (NBV = 110,000 -> Gain = 5,000)
      const dispReq = await request(baseUrl, 'POST', `/api/finance/fixed-assets/${assetId}/disposals`, {
        token: assetOffA.token,
        body: {
          disposal_type: 'sale',
          disposal_date: '2026-12-31',
          reason: 'Upgraded unit',
          proceeds_amount: 115000,
          proceeds_account_id: coa['1020'],
        },
      });
      assert.equal(dispReq.status, 201);
      assert.equal(Number(dispReq.json.data.gain_loss_amount), 5000);
      const dispId = dispReq.json.data.id;
      createdDisposalIds.push(dispId);

      const dispApp = await request(baseUrl, 'POST', `/api/finance/fixed-assets/disposals/${dispId}/approve`, {
        token: dofA.token,
        body: { decision_reason: 'Sale verified' },
      });
      assert.equal(dispApp.status, 200);
      createdJeIds.push(dispApp.json.data.journal_entry_id);
    });

    await t.test('2. Inventory valuation events, unvalued stock disclosure & duplicate guard', async () => {
      // Unvalued event (no unit_cost) stays unvalued without fabricating GL entry
      const unv = await request(baseUrl, 'POST', '/api/finance/inventory-valuation/events', {
        token: acctA.token,
        body: {
          facility_id: facA,
          item_category: 'consumable',
          event_type: 'opening',
          reference_type: 'test_unv',
          reference_id: suffix,
          quantity_delta: 5,
          reason: 'Unvalued opening stock',
        },
      });
      assert.equal(unv.status, 201);
      assert.equal(unv.json.data.status, 'unvalued');
      assert.equal(unv.json.data.journal_entry_id, null);
      createdInvValIds.push(unv.json.data.id);

      // Valued receipt (10 * 500 = 5,000) -> approve -> Dr 1200 / Cr 2010
      const rec = await request(baseUrl, 'POST', '/api/finance/inventory-valuation/events', {
        token: acctA.token,
        body: {
          facility_id: facA,
          item_category: 'lab_reagent',
          event_type: 'purchase_receipt',
          reference_type: 'test_grn',
          reference_id: suffix,
          quantity_delta: 10,
          unit_cost: 500,
          reason: 'Reagent GRN',
        },
      });
      assert.equal(rec.status, 201);
      createdInvValIds.push(rec.json.data.id);
      assert.equal((await request(baseUrl, 'POST', '/api/finance/inventory-valuation/events', {
        token: acctA.token,
        body: {
          facility_id: facA,
          item_category: 'lab_reagent',
          event_type: 'purchase_receipt',
          reference_type: 'test_grn',
          reference_id: suffix,
          quantity_delta: 10,
          unit_cost: 500,
        },
      })).status, 409);

      const recApp = await request(baseUrl, 'POST', `/api/finance/inventory-valuation/events/${rec.json.data.id}/approve`, {
        token: dofA.token,
        body: {},
      });
      assert.equal(recApp.status, 200);
      createdJeIds.push(recApp.json.data.journal_entry_id);
    });

    await t.test('3. Borrowings disbursement, principal vs interest repayment, Cash Flow & reconciliation', async () => {
      const bor = await request(baseUrl, 'POST', '/api/finance/borrowings', {
        token: acctA.token,
        body: {
          lender_name: 'Rwanda Dev Bank',
          facility_id: facA,
          original_principal: 100000,
          agreement_date: '2026-12-01',
          disbursement_date: '2026-12-01',
          maturity_date: '2028-12-01',
          interest_rate_annual: 12,
          liability_classification: 'non_current',
          schedules: [{ installment_no: 1, due_date: '2026-12-31', principal_due: 25000, interest_due: 2000 }],
        },
      });
      assert.equal(bor.status, 201);
      const loanId = bor.json.data.id;
      createdBorrowingIds.push(loanId);

      // Self-disbursement blocked (403)
      assert.equal((await request(baseUrl, 'POST', `/api/finance/borrowings/${loanId}/approve-disburse`, { token: acctA.token })).status, 403);
      const disb = await request(baseUrl, 'POST', `/api/finance/borrowings/${loanId}/approve-disburse`, { token: dofA.token });
      assert.equal(disb.status, 200);
      createdJeIds.push(disb.json.data.disbursement_je_id);

      // Record principal (25,000) + interest (2,000)
      const rep = await request(baseUrl, 'POST', `/api/finance/borrowings/${loanId}/transactions`, {
        token: acctA.token,
        body: {
          transaction_type: 'principal_repayment',
          transaction_date: '2026-12-31',
          principal_amount: 25000,
          interest_amount: 2000,
          reference_no: `LOANPAY-${suffix}`,
        },
      });
      assert.equal(rep.status, 201);
      createdBorrowingTxIds.push(rep.json.data.id);

      const repApp = await request(baseUrl, 'POST', `/api/finance/borrowings/transactions/${rep.json.data.id}/approve`, { token: dofA.token });
      assert.equal(repApp.status, 200);
      createdJeIds.push(repApp.json.data.journal_entry_id);

      // Verify Cash Flow classifies disposal proceeds (+115,000) as investing and loan (+100,000 / -25,000) as financing
      const cf = await request(baseUrl, 'GET', `/api/finance/reports/cash-flow?facility_id=${facA}`, { token: dofA.token });
      assert.equal(cf.status, 200);
      assert.equal(cf.json.data.investing_activities.asset_disposal_proceeds, 115000);
      assert.equal(cf.json.data.financing_activities.loans_received, 100000);
      assert.equal(cf.json.data.financing_activities.loan_principal_repayments, -25000);
      assert.equal(cf.json.data.gl_reconciliation.is_reconciled, true);

      // Verify subledger-to-GL reconciliation
      const recon = await request(baseUrl, 'GET', `/api/finance/subledger-reconciliation?facility_id=${facA}`, { token: dofA.token });
      assert.equal(recon.status, 200);
      assert.equal(recon.json.data.fixed_assets.is_reconciled, true);
      assert.equal(recon.json.data.borrowings.is_reconciled, true);
      assert.equal(recon.json.data.borrowings.subledger_outstanding_principal, 75000);
    });

    await t.test('4. Related-party disclosures, Financial Notes integration, facility scope & closed period lock', async () => {
      const rp = await request(baseUrl, 'POST', '/api/finance/related-parties', {
        token: acctA.token,
        body: { party_name: 'Kigali Holdings Ltd', relationship_type: 'affiliate_entity', facility_id: facA },
      });
      assert.equal(rp.status, 201);
      createdRpIds.push(rp.json.data.id);

      assert.equal((await request(baseUrl, 'POST', `/api/finance/related-parties/${rp.json.data.id}/approve`, { token: acctA.token })).status, 403);
      assert.equal((await request(baseUrl, 'POST', `/api/finance/related-parties/${rp.json.data.id}/approve`, { token: dofA.token })).status, 200);

      const rpt = await request(baseUrl, 'POST', `/api/finance/related-parties/${rp.json.data.id}/transactions`, {
        token: acctA.token,
        body: { facility_id: facA, transaction_date: '2026-12-15', transaction_ref: `RP-${suffix}`, transaction_type: 'service_fee', amount: 15000, outstanding_balance: 5000 },
      });
      assert.equal(rpt.status, 201);
      createdRpTxIds.push(rpt.json.data.id);
      assert.equal((await request(baseUrl, 'POST', `/api/finance/related-parties/transactions/${rpt.json.data.id}/approve`, { token: dofA.token })).status, 200);

      // Financial notes reflect live borrowings & related parties
      const notes = await request(baseUrl, 'GET', `/api/finance/notes?facility_id=${facA}`, { token: dofA.token });
      assert.equal(notes.status, 200);
      assert.equal(notes.json.data.system_figures.borrowings.outstanding_principal, 75000);
      assert.equal(notes.json.data.system_figures.related_parties_contingencies.approved_related_parties, 1);

      // Cross-facility access blocked (403)
      assert.equal((await request(baseUrl, 'GET', `/api/finance/fixed-assets?facility_id=${facB}`, { token: dofA.token })).status, 403);

      // Closed accounting period blocks backdated asset capitalization (409 ACCOUNTING_PERIOD_CLOSED)
      const [perIns] = await pool.execute(
        `INSERT INTO accounting_periods (period_code, period_name, facility_id, start_date, end_date, status, opened_by, closed_by, closed_at)
         VALUES (?, '4F Closed Nov', ?, '2026-11-01', '2026-11-30', 'closed', ?, ?, NOW())`,
        [`P4F-${String(suffix).slice(-6)}`, facA, acctA.userId, dofA.userId]
      );
      createdPeriodIds.push(perIns.insertId);
      const novAst = await request(baseUrl, 'POST', '/api/finance/fixed-assets', {
        token: assetOffA.token,
        body: {
          asset_name: 'Backdated Asset',
          asset_classification: 'Equipment',
          purchase_date: '2026-11-15',
          acquisition_cost: 60000,
          useful_life_months: 12,
          facility_id: facA,
        },
      });
      createdAssetIds.push(novAst.json.data.id);
      assert.equal((await request(baseUrl, 'POST', `/api/finance/fixed-assets/${novAst.json.data.id}/capitalize`, {
        token: dofA.token,
        body: { capitalization_date: '2026-11-15' },
      })).status, 409);
    });
  } finally {
    if (createdRpTxIds.length) await pool.execute(`DELETE FROM related_party_transactions WHERE id IN (${createdRpTxIds.map(() => '?').join(',')})`, createdRpTxIds).catch(() => {});
    if (createdRpIds.length) await pool.execute(`DELETE FROM related_parties WHERE id IN (${createdRpIds.map(() => '?').join(',')})`, createdRpIds).catch(() => {});
    if (createdBorrowingTxIds.length) await pool.execute(`DELETE FROM borrowing_transactions WHERE id IN (${createdBorrowingTxIds.map(() => '?').join(',')})`, createdBorrowingTxIds).catch(() => {});
    if (createdBorrowingIds.length) {
      const ph = createdBorrowingIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM borrowing_repayment_schedules WHERE borrowing_id IN (${ph})`, createdBorrowingIds).catch(() => {});
      await pool.execute(`DELETE FROM borrowings WHERE id IN (${ph})`, createdBorrowingIds).catch(() => {});
    }
    if (createdInvValIds.length) await pool.execute(`DELETE FROM inventory_valuation_events WHERE id IN (${createdInvValIds.map(() => '?').join(',')})`, createdInvValIds).catch(() => {});
    if (createdDisposalIds.length) await pool.execute(`DELETE FROM fixed_asset_disposals WHERE id IN (${createdDisposalIds.map(() => '?').join(',')})`, createdDisposalIds).catch(() => {});
    if (createdDepRunIds.length) await pool.execute(`DELETE FROM fixed_asset_depreciation_runs WHERE id IN (${createdDepRunIds.map(() => '?').join(',')})`, createdDepRunIds).catch(() => {});
    if (createdAssetIds.length) await pool.execute(`DELETE FROM fixed_assets WHERE id IN (${createdAssetIds.map(() => '?').join(',')})`, createdAssetIds).catch(() => {});
    if (createdFacilityIds.length) await pool.execute(`DELETE FROM facility_accounting_policies WHERE facility_id IN (${createdFacilityIds.map(() => '?').join(',')})`, createdFacilityIds).catch(() => {});
    if (createdPeriodIds.length) await pool.execute(`DELETE FROM accounting_periods WHERE id IN (${createdPeriodIds.map(() => '?').join(',')})`, createdPeriodIds).catch(() => {});
    if (createdJeIds.length) {
      const ph = createdJeIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (${ph})`, createdJeIds).catch(() => {});
      await pool.execute(`DELETE FROM journal_entries WHERE id IN (${ph})`, createdJeIds).catch(() => {});
    }
    if (createdUserIds.length) {
      const ph = createdUserIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${ph})`, createdUserIds).catch(() => {});
      await pool.execute(`DELETE FROM user_roles WHERE user_id IN (${ph})`, createdUserIds).catch(() => {});
      await pool.execute(`DELETE FROM users WHERE id IN (${ph})`, createdUserIds).catch(() => {});
    }
    if (createdFacilityIds.length) await pool.execute(`DELETE FROM facilities WHERE id IN (${createdFacilityIds.map(() => '?').join(',')})`, createdFacilityIds).catch(() => {});
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
});
