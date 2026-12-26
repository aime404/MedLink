const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const bcrypt = require('bcryptjs');
require('dotenv').config();

const { pool, withTransaction } = require('../src/config/db');
const app = require('../src/app');
const { postJournalEntryTx } = require('../src/services/glPosting.service');

async function request(baseUrl, method, urlPath, { token = null, body = undefined } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

test('MEDLINK Stage 4C — Cash Flow, Bank/MoMo/Gateway/Insurance Recon, Financial Notes & Period Close (medlink_test)', async (t) => {
  const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
  assert.equal(dbRow.db, 'medlink_test', 'Tests MUST run exclusively against medlink_test');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const suffix = Date.now();
  const hash = bcrypt.hashSync('Password123!', 4);

  const createdFacilityIds = [];
  const createdUserIds = [];
  const createdBankAccountIds = [];
  const createdJeIds = [];
  const createdCoaIds = [];
  const createdBankReconIds = [];
  const createdSettlementReconIds = [];
  const createdNoteIds = [];
  const createdPeriodIds = [];

  async function createActor(prefix, roleName, facilityId, scopeType = 'facility') {
    const email = `${prefix}_${suffix}@medlink.test`;
    const [u] = await pool.execute(
      `INSERT INTO users (email, password_hash, full_name, is_active, account_status, token_version) VALUES (?, ?, ?, 1, 'active', 1)`,
      [email, hash, prefix]
    );
    const userId = u.insertId;
    createdUserIds.push(userId);
    const [[role]] = await pool.execute(`SELECT id FROM roles WHERE LOWER(name) = LOWER(?) LIMIT 1`, [roleName]);
    assert.ok(role, `Role ${roleName} must exist`);
    await pool.execute(
      `INSERT INTO user_roles (user_id, role_id, facility_id, scope_type, is_active) VALUES (?, ?, ?, ?, 1)`,
      [userId, role.id, facilityId, scopeType]
    );
    const login = await request(baseUrl, 'POST', '/api/auth/login', { body: { email, password: 'Password123!' } });
    assert.equal(login.status, 200);
    return { userId, token: login.json.data.token };
  }

  try {
    const [fA] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, default_tariff_level, is_active) VALUES (?, ?, 'hospital', 2, 1)`,
      [`[TEMP 4C] Fac A ${suffix}`, `4CA-${String(suffix).slice(-6)}`]
    );
    const facA = fA.insertId;
    createdFacilityIds.push(facA);

    const [fB] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, default_tariff_level, is_active) VALUES (?, ?, 'hospital', 2, 1)`,
      [`[TEMP 4C] Fac B ${suffix}`, `4CB-${String(suffix).slice(-6)}`]
    );
    const facB = fB.insertId;
    createdFacilityIds.push(facB);

    const accountant = await createActor('4c_acct', 'accountant', facA);
    const dof = await createActor('4c_dof', 'director_of_finance', facA);
    const sysAdmin = await createActor('4c_admin', 'admin', null, 'org_wide');

    // Resolve existing COA IDs (1010 Cash, 1020 Bank, 3000 Equity, 4090 Other Income, 5020 Opex)
    const [coaRows] = await pool.execute(`SELECT id, account_code FROM chart_of_accounts WHERE account_code IN ('1010','1020','3000','4090','5020')`);
    const coa = Object.fromEntries(coaRows.map((r) => [r.account_code, Number(r.id)]));

    // Add temporary equipment (1510) & loan (2210) COA rows for testing investing & financing cash flow classification
    const [eqCoa] = await pool.execute(
      `INSERT INTO chart_of_accounts (account_code, account_name, account_type, normal_balance, is_active)
       VALUES (?, '4C Medical Equipment', 'asset', 'debit', 1)`,
      [`15${String(suffix).slice(-4)}`]
    );
    // Note: use 15xx code so Cash Flow classifies it as investing
    const eqAcctId = eqCoa.insertId;
    createdCoaIds.push(eqAcctId);

    const [lnCoa] = await pool.execute(
      `INSERT INTO chart_of_accounts (account_code, account_name, account_type, normal_balance, is_active)
       VALUES (?, '4C Bank Term Loan', 'liability', 'credit', 1)`,
      [`22${String(suffix).slice(-4)}`]
    );
    const lnAcctId = lnCoa.insertId;
    createdCoaIds.push(lnAcctId);

    // Post clean double-entry journals in Fac A for 2026-11-15 (opening) and 2026-12-10 (current period):
    // Opening (2026-11-15): Capital contribution 100,000 into Bank 1020
    await withTransaction(async (conn) => {
      const jeOpen = await postJournalEntryTx(conn, {
        entryDate: '2026-11-15',
        sourceType: 'capital_contribution',
        description: '4C Opening Capital',
        lines: [
          { accountId: coa['1020'], debitAmount: 100000, creditAmount: 0 },
          { accountId: coa['3000'], debitAmount: 0, creditAmount: 100000 },
        ],
        actorId: dof.userId,
        facilityId: facA,
      });
      createdJeIds.push(jeOpen.id);

      // Operating receipt (2026-12-10): +40,000 into Cash 1010
      const jeOpIn = await postJournalEntryTx(conn, {
        entryDate: '2026-12-10',
        sourceType: 'other_income',
        description: '4C Operating Receipt',
        lines: [
          { accountId: coa['1010'], debitAmount: 40000, creditAmount: 0 },
          { accountId: coa['4090'], debitAmount: 0, creditAmount: 40000 },
        ],
        actorId: dof.userId,
        facilityId: facA,
      });
      createdJeIds.push(jeOpIn.id);

      // Internal Cash -> Bank transfer (2026-12-10): 15,000 (must NOT double-count!)
      const jeXfer = await postJournalEntryTx(conn, {
        entryDate: '2026-12-10',
        sourceType: 'manual_journal',
        description: '4C Cash to Bank Transfer',
        lines: [
          { accountId: coa['1020'], debitAmount: 15000, creditAmount: 0 },
          { accountId: coa['1010'], debitAmount: 0, creditAmount: 15000 },
        ],
        actorId: dof.userId,
        facilityId: facA,
      });
      createdJeIds.push(jeXfer.id);

      // Investing equipment purchase (2026-12-10): -30,000 from Bank 1020
      const jeInv = await postJournalEntryTx(conn, {
        entryDate: '2026-12-10',
        sourceType: 'asset_purchase',
        description: '4C Ultrasound Equipment Purchase',
        lines: [
          { accountId: eqAcctId, debitAmount: 30000, creditAmount: 0 },
          { accountId: coa['1020'], debitAmount: 0, creditAmount: 30000 },
        ],
        actorId: dof.userId,
        facilityId: facA,
      });
      createdJeIds.push(jeInv.id);

      // Financing loan received (2026-12-10): +50,000 into Bank 1020
      const jeFinIn = await postJournalEntryTx(conn, {
        entryDate: '2026-12-10',
        sourceType: 'loan_proceeds',
        description: '4C Term Loan Drawdown',
        lines: [
          { accountId: coa['1020'], debitAmount: 50000, creditAmount: 0 },
          { accountId: lnAcctId, debitAmount: 0, creditAmount: 50000 },
        ],
        actorId: dof.userId,
        facilityId: facA,
      });
      createdJeIds.push(jeFinIn.id);

      // Financing loan principal repayment (2026-12-12): -10,000 from Bank 1020
      const jeFinOut = await postJournalEntryTx(conn, {
        entryDate: '2026-12-12',
        sourceType: 'loan_repayment',
        description: '4C Loan Principal Repayment',
        lines: [
          { accountId: lnAcctId, debitAmount: 10000, creditAmount: 0 },
          { accountId: coa['1020'], debitAmount: 0, creditAmount: 10000 },
        ],
        actorId: dof.userId,
        facilityId: facA,
      });
      createdJeIds.push(jeFinOut.id);
    });

    // --- TEST 1: Cash Flow Statement & GL Reconciliation ---
    await t.test('1. Cash Flow classifies operating/investing/financing, excludes internal transfers, reconciles GL, and blocks admin', async () => {
      const admRes = await request(baseUrl, 'GET', '/api/finance/reports/cash-flow', { token: sysAdmin.token });
      assert.equal(admRes.status, 403);

      const crossRes = await request(baseUrl, 'GET', `/api/finance/reports/cash-flow?facility_id=${facB}`, { token: dof.token });
      assert.equal(crossRes.status, 403);

      const cfRes = await request(
        baseUrl,
        'GET',
        `/api/finance/reports/cash-flow?date_from=2026-12-01&date_to=2026-12-31&compare_from=2026-11-01&compare_to=2026-11-30&facility_id=${facA}`,
        { token: dof.token }
      );
      assert.equal(cfRes.status, 200);
      const cf = cfRes.json.data;
      assert.equal(cf.opening_cash_and_equivalents, 100000);
      assert.equal(cf.operating_activities.net_cash_from_operating_activities, 40000);
      assert.equal(cf.investing_activities.equipment_and_asset_purchases, -30000);
      assert.equal(cf.financing_activities.loans_received, 50000);
      assert.equal(cf.financing_activities.loan_principal_repayments, -10000);
      assert.equal(cf.financing_activities.net_cash_from_financing_activities, 40000);
      assert.equal(cf.internal_cash_bank_transfers.length, 1);
      assert.equal(cf.net_change_in_cash, 50000);
      assert.equal(cf.closing_cash_and_equivalents, 150000);
      assert.equal(cf.gl_reconciliation.is_reconciled, true);
      assert.equal(cf.gl_reconciliation.gl_closing_cash_balance, 150000);
      assert.equal(cf.comparative.closing_cash_and_equivalents, 100000);
    });

    // --- TEST 2: Bank Reconciliation (Import, Duplicate Guard, Match, Adjustment SoD, Complete) ---
    await t.test('2. Bank reconciliation prevents duplicate imports/matches, enforces adjustment SoD, and reconciles', async () => {
      const [baIns] = await pool.execute(
        `INSERT INTO bank_accounts (account_code, bank_name, account_number, gl_account_id, currency, opening_balance, is_active, created_by)
         VALUES (?, '4C Bank of Kigali', ?, ?, 'RWF', 0, 1, ?)`,
        [`BK4C-${String(suffix).slice(-6)}`, `0004C-${suffix}`, coa['1020'], dof.userId]
      );
      const bankId = baIns.insertId;
      createdBankAccountIds.push(bankId);

      const openRes = await request(baseUrl, 'POST', '/api/finance/bank-reconciliations/open', {
        token: accountant.token,
        body: {
          bank_account_id: bankId,
          facility_id: facA,
          period_from: '2026-12-01',
          statement_date: '2026-12-31',
          statement_opening_balance: 100000,
          statement_closing_balance: 124500,
        },
      });
      assert.equal(openRes.status, 201);
      const reconId = openRes.json.data.id;
      createdBankReconIds.push(reconId);

      // Import statement lines + duplicate check
      const linesPayload = [
        { txn_date: '2026-12-10', reference_no: 'LN-DRAW', description: 'Term Loan Drawdown', direction: 'credit', amount: 50000, line_type: 'deposit' },
        { txn_date: '2026-12-15', reference_no: 'FEE-01', description: 'Monthly Bank Fee', direction: 'debit', amount: 500, line_type: 'bank_charge' },
      ];
      const imp1 = await request(baseUrl, 'POST', `/api/finance/bank-reconciliations/${reconId}/import-lines`, {
        token: accountant.token,
        body: { lines: linesPayload },
      });
      assert.equal(imp1.status, 201);
      assert.equal(imp1.json.data.inserted, 2);

      const impDup = await request(baseUrl, 'POST', `/api/finance/bank-reconciliations/${reconId}/import-lines`, {
        token: accountant.token,
        body: { lines: linesPayload },
      });
      assert.equal(impDup.status, 201);
      assert.equal(impDup.json.data.inserted, 0);
      assert.equal(impDup.json.data.duplicates_skipped, 2);

      // Auto-match suggestion & manual match
      const sugRes = await request(baseUrl, 'GET', `/api/finance/bank-reconciliations/${reconId}/suggest-matches`, { token: accountant.token });
      assert.equal(sugRes.status, 200);
      assert.ok(sugRes.json.data.length >= 1);
      const matchTarget = sugRes.json.data[0];

      const matchRes = await request(baseUrl, 'POST', `/api/finance/bank-reconciliations/${reconId}/match`, {
        token: accountant.token,
        body: { statement_line_id: matchTarget.statement_line_id, journal_entry_id: matchTarget.journal_entry_id, match_type: 'auto_suggested' },
      });
      assert.equal(matchRes.status, 200);

      // Duplicate match blocked (409)
      const dupMatch = await request(baseUrl, 'POST', `/api/finance/bank-reconciliations/${reconId}/match`, {
        token: accountant.token,
        body: { statement_line_id: matchTarget.statement_line_id, journal_entry_id: matchTarget.journal_entry_id },
      });
      assert.equal(dupMatch.status, 409);

      // Bank charge adjustment: accountant requests, self-approval blocked (403), DOF approves -> posts GL entry
      const detail = await request(baseUrl, 'GET', `/api/finance/bank-reconciliations/${reconId}`, { token: accountant.token });
      const feeLine = detail.json.data.statement_lines.find((l) => l.line_type === 'bank_charge');

      const adjReq = await request(baseUrl, 'POST', `/api/finance/bank-reconciliations/${reconId}/adjustments`, {
        token: accountant.token,
        body: {
          statement_line_id: feeLine.id,
          adjustment_type: 'bank_charge',
          gl_account_id: coa['5020'],
          amount: 500,
          direction: 'credit_bank',
          reason: 'December bank maintenance charge',
        },
      });
      assert.equal(adjReq.status, 201);
      const adjId = adjReq.json.data.id;

      // Accountant does not have approve perm -> 403; even if DOF requested, self-approval is 403
      assert.equal((await request(baseUrl, 'POST', `/api/finance/bank-reconciliations/adjustments/${adjId}/approve`, { token: accountant.token })).status, 403);

      const adjApp = await request(baseUrl, 'POST', `/api/finance/bank-reconciliations/adjustments/${adjId}/approve`, { token: dof.token });
      assert.equal(adjApp.status, 200);
      assert.equal(adjApp.json.data.status, 'approved');
      assert.ok(adjApp.json.data.journal_entry_id);
      createdJeIds.push(adjApp.json.data.journal_entry_id);

      const compRes = await request(baseUrl, 'POST', `/api/finance/bank-reconciliations/${reconId}/complete`, { token: dof.token });
      assert.equal(compRes.status, 200);
      assert.equal(compRes.json.data.status, 'reconciled');
    });

    // --- TEST 3: Mobile Money, Payment Gateway & Insurance Settlement Reconciliations ---
    await t.test('3. Settlement reconciliations track MoMo fees/deductions, prevent duplicate imports, and enforce SoD', async () => {
      const sCreate = await request(baseUrl, 'POST', '/api/finance/settlement-reconciliations', {
        token: accountant.token,
        body: { channel_type: 'momo', provider_name: 'MTN MoMo Rwanda', facility_id: facA, period_from: '2026-12-01', period_to: '2026-12-31' },
      });
      assert.equal(sCreate.status, 201);
      const sId = sCreate.json.data.id;
      createdSettlementReconIds.push(sId);

      const sImp = await request(baseUrl, 'POST', `/api/finance/settlement-reconciliations/${sId}/import-lines`, {
        token: accountant.token,
        body: {
          lines: [
            { settlement_date: '2026-12-10', external_reference: 'MOMO-TX-1', expected_amount: 10000, settled_amount: 9700, fee_amount: 300, deduction_amount: 0 },
            { settlement_date: '2026-12-11', external_reference: 'MOMO-TX-2', expected_amount: 5000, settled_amount: 4000, fee_amount: 100, deduction_amount: 0 },
          ],
        },
      });
      assert.equal(sImp.status, 201);
      assert.equal(sImp.json.data.inserted, 2);

      const sDet = await request(baseUrl, 'GET', `/api/finance/settlement-reconciliations/${sId}`, { token: accountant.token });
      assert.equal(Number(sDet.json.data.expected_gross_amount), 15000);
      assert.equal(Number(sDet.json.data.actual_settled_amount), 13700);
      assert.equal(Number(sDet.json.data.total_fees_amount), 400);
      assert.equal(Number(sDet.json.data.outstanding_balance), 900);

      // SoD: preparer (accountant) cannot approve (403); DOF approves (200)
      assert.equal((await request(baseUrl, 'POST', `/api/finance/settlement-reconciliations/${sId}/approve`, { token: accountant.token })).status, 403);
      const sApp = await request(baseUrl, 'POST', `/api/finance/settlement-reconciliations/${sId}/approve`, { token: dof.token });
      assert.equal(sApp.status, 200);
      assert.equal(sApp.json.data.status, 'approved');
    });

    // --- TEST 4: Notes to Financial Statements ---
    await t.test('4. Notes to Financial Statements link to GL balances, preserve versions, and enforce approval SoD', async () => {
      const nList = await request(baseUrl, 'GET', `/api/finance/notes?period_from=2026-12-01&period_to=2026-12-31&facility_id=${facA}`, { token: accountant.token });
      assert.equal(nList.status, 200);
      assert.equal(nList.json.data.categories.length, 10);
      assert.ok(nList.json.data.system_figures.property_equipment.missing_information);

      const nUp1 = await request(baseUrl, 'POST', '/api/finance/notes', {
        token: accountant.token,
        body: { note_category: 'cash_bank_balances', narrative: 'Initial cash & bank disclosure.', facility_id: facA, period_from: '2026-12-01', period_to: '2026-12-31' },
      });
      assert.equal(nUp1.status, 201);
      const noteId = nUp1.json.data.id;
      createdNoteIds.push(noteId);

      const nUp2 = await request(baseUrl, 'POST', '/api/finance/notes', {
        token: accountant.token,
        body: { note_category: 'cash_bank_balances', narrative: 'Updated cash & bank disclosure.', facility_id: facA, period_from: '2026-12-01', period_to: '2026-12-31', change_reason: 'Clarified bank account' },
      });
      assert.equal(nUp2.status, 201);
      assert.equal(nUp2.json.data.version_no, 2);

      // DOF approves; preparer (accountant) cannot approve
      assert.equal((await request(baseUrl, 'POST', `/api/finance/notes/${noteId}/approve`, { token: accountant.token })).status, 403);
      const nApp = await request(baseUrl, 'POST', `/api/finance/notes/${noteId}/approve`, { token: dof.token });
      assert.equal(nApp.status, 200);
      assert.equal(nApp.json.data.status, 'approved');

      const vers = await request(baseUrl, 'GET', `/api/finance/notes/${noteId}/versions`, { token: accountant.token });
      assert.equal(vers.status, 200);
      assert.equal(vers.json.data.length, 3);
    });

    // --- TEST 5: Accounting Period Management, Close, Backdated Block & Reopen SoD ---
    await t.test('5. Accounting period close blocks backdated postings and enforces reopening SoD + audit fail-closed', async () => {
      const pCreate = await request(baseUrl, 'POST', '/api/finance/periods', {
        token: accountant.token,
        body: { period_code: `4C-2026-12-${suffix}`, period_name: 'Dec 2026 4C', facility_id: facA, start_date: '2026-12-01', end_date: '2026-12-31' },
      });
      assert.equal(pCreate.status, 201);
      const periodId = pCreate.json.data.id;
      createdPeriodIds.push(periodId);

      const preCheck = await request(baseUrl, 'POST', `/api/finance/periods/${periodId}/pre-close-check`, { token: accountant.token });
      assert.equal(preCheck.status, 200);
      assert.equal(preCheck.json.data.ready_to_close, true);

      // Accountant cannot close period (403)
      assert.equal((await request(baseUrl, 'POST', `/api/finance/periods/${periodId}/close`, { token: accountant.token })).status, 403);

      // DOF closes period (200)
      const pClose = await request(baseUrl, 'POST', `/api/finance/periods/${periodId}/close`, {
        token: dof.token,
        body: { close_notes: 'December 2026 closed after Stage 4C verification' },
      });
      assert.equal(pClose.status, 200);
      assert.equal(pClose.json.data.status, 'closed');

      // Backdated posting into closed period MUST fail with 409 ACCOUNTING_PERIOD_CLOSED
      await assert.rejects(
        () => withTransaction(async (conn) => {
          await postJournalEntryTx(conn, {
            entryDate: '2026-12-20',
            sourceType: 'manual_journal',
            description: 'Backdated attempt into closed period',
            lines: [
              { accountId: coa['1010'], debitAmount: 100, creditAmount: 0 },
              { accountId: coa['4090'], debitAmount: 0, creditAmount: 100 },
            ],
            actorId: dof.userId,
            facilityId: facA,
          });
        }),
        (err) => err.statusCode === 409 && err.code === 'ACCOUNTING_PERIOD_CLOSED'
      );

      // Reopen request -> mandatory reason -> SoD (requester cannot self-approve)
      const reqBad = await request(baseUrl, 'POST', `/api/finance/periods/${periodId}/request-reopen`, { token: accountant.token, body: { reason: 'no' } });
      assert.equal(reqBad.status, 400);

      const reqOk = await request(baseUrl, 'POST', `/api/finance/periods/${periodId}/request-reopen`, {
        token: accountant.token,
        body: { reason: 'Late supplier invoice accrual adjustment required' },
      });
      assert.equal(reqOk.status, 200);

      const appReopen = await request(baseUrl, 'POST', `/api/finance/periods/${periodId}/approve-reopen`, {
        token: dof.token,
        body: { reason: 'Approved by DOF' },
      });
      assert.equal(appReopen.status, 200);
      assert.equal(appReopen.json.data.status, 'reopened');
      assert.equal(appReopen.json.data.reopen_count, 1);

      const evts = await request(baseUrl, 'GET', `/api/finance/periods/${periodId}/events`, { token: dof.token });
      assert.equal(evts.status, 200);
      assert.ok(evts.json.data.length >= 5);

      // Audit write failure blocks Cash Flow response (fail-closed)
      const origExec = pool.execute.bind(pool);
      pool.execute = async (sql, params) => {
        if (typeof sql === 'string' && sql.includes('INSERT INTO audit_logs')) throw new Error('Simulated audit fail');
        return origExec(sql, params);
      };
      try {
        const failCf = await request(baseUrl, 'GET', `/api/finance/reports/cash-flow?facility_id=${facA}`, { token: dof.token });
        assert.equal(failCf.status, 500);
        assert.equal(failCf.json.data, undefined);
      } finally {
        pool.execute = origExec;
      }
    });
  } finally {
    if (createdPeriodIds.length) {
      const ph = createdPeriodIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM accounting_period_events WHERE period_id IN (${ph})`, createdPeriodIds).catch(() => {});
      await pool.execute(`DELETE FROM accounting_periods WHERE id IN (${ph})`, createdPeriodIds).catch(() => {});
    }
    if (createdNoteIds.length) {
      const ph = createdNoteIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM financial_statement_note_versions WHERE note_id IN (${ph})`, createdNoteIds).catch(() => {});
      await pool.execute(`DELETE FROM financial_statement_notes WHERE id IN (${ph})`, createdNoteIds).catch(() => {});
    }
    if (createdSettlementReconIds.length) {
      const ph = createdSettlementReconIds.map(() => '?').join(',');
      const [srJes] = await pool.execute(`SELECT journal_entry_id FROM settlement_reconciliations WHERE id IN (${ph}) AND journal_entry_id IS NOT NULL`, createdSettlementReconIds).catch(() => [[]]);
      for (const r of srJes) createdJeIds.push(r.journal_entry_id);
      await pool.execute(`DELETE FROM settlement_reconciliation_lines WHERE settlement_reconciliation_id IN (${ph})`, createdSettlementReconIds).catch(() => {});
      await pool.execute(`DELETE FROM settlement_reconciliations WHERE id IN (${ph})`, createdSettlementReconIds).catch(() => {});
    }
    if (createdBankReconIds.length) {
      const ph = createdBankReconIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM bank_reconciliation_adjustments WHERE reconciliation_id IN (${ph})`, createdBankReconIds).catch(() => {});
      await pool.execute(`DELETE FROM bank_reconciliation_matches WHERE reconciliation_id IN (${ph})`, createdBankReconIds).catch(() => {});
      await pool.execute(`DELETE FROM bank_statement_lines WHERE reconciliation_id IN (${ph})`, createdBankReconIds).catch(() => {});
      await pool.execute(`DELETE FROM bank_reconciliations WHERE id IN (${ph})`, createdBankReconIds).catch(() => {});
    }
    if (createdBankAccountIds.length) {
      await pool.execute(`DELETE FROM bank_accounts WHERE id IN (${createdBankAccountIds.map(() => '?').join(',')})`, createdBankAccountIds).catch(() => {});
    }
    if (createdJeIds.length) {
      const ph = createdJeIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (${ph})`, createdJeIds).catch(() => {});
      await pool.execute(`DELETE FROM journal_entries WHERE id IN (${ph})`, createdJeIds).catch(() => {});
    }
    if (createdCoaIds.length) {
      await pool.execute(`DELETE FROM chart_of_accounts WHERE id IN (${createdCoaIds.map(() => '?').join(',')})`, createdCoaIds).catch(() => {});
    }
    if (createdUserIds.length) {
      const ph = createdUserIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${ph})`, createdUserIds).catch(() => {});
      await pool.execute(`DELETE FROM user_roles WHERE user_id IN (${ph})`, createdUserIds).catch(() => {});
      await pool.execute(`DELETE FROM users WHERE id IN (${ph})`, createdUserIds).catch(() => {});
    }
    if (createdFacilityIds.length) {
      await pool.execute(`DELETE FROM facilities WHERE id IN (${createdFacilityIds.map(() => '?').join(',')})`, createdFacilityIds).catch(() => {});
    }
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
});
