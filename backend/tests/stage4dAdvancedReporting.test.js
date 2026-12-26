const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const bcrypt = require('bcryptjs');
require('dotenv').config();

const { pool } = require('../src/config/db');
const app = require('../src/app');

async function request(baseUrl, method, urlPath, { token = null, body = undefined } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text, headers: res.headers };
}

test('MEDLINK Stage 4D — Doctor Attribution, Consolidated Dashboard, Drilldowns, Saved Reports, Export/Print & Stage 4C Follow-ups (medlink_test)', async (t) => {
  const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
  assert.equal(dbRow.db, 'medlink_test', 'Tests MUST run exclusively against medlink_test');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const suffix = Date.now();
  const hash = bcrypt.hashSync('Password123!', 4);

  const createdFacilityIds = [];
  const createdDepartmentIds = [];
  const createdUserIds = [];
  const createdPatientIds = [];
  const createdVisitIds = [];
  const createdInvoiceIds = [];
  const createdInvoiceItemIds = [];
  const createdPaymentIds = [];
  const createdClaimIds = [];
  const createdSettlementReconIds = [];
  const createdSavedReportIds = [];

  async function createActor(prefix, roleName, facilityId, scopeType = 'facility', departmentId = null) {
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
      `INSERT INTO user_roles (user_id, role_id, facility_id, department_id, scope_type, is_active) VALUES (?, ?, ?, ?, ?, 1)`,
      [userId, role.id, facilityId, departmentId, scopeType]
    );
    const login = await request(baseUrl, 'POST', '/api/auth/login', { body: { email, password: 'Password123!' } });
    assert.equal(login.status, 200);
    return { userId, token: login.json.data.token };
  }

  try {
    const [fA] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, default_tariff_level, is_active) VALUES (?, ?, 'hospital', 2, 1)`,
      [`[TEMP 4D] Fac A ${suffix}`, `4DA-${String(suffix).slice(-6)}`]
    );
    const facA = fA.insertId;
    createdFacilityIds.push(facA);

    const [fB] = await pool.execute(
      `INSERT INTO facilities (name, code, facility_type, default_tariff_level, is_active) VALUES (?, ?, 'hospital', 2, 1)`,
      [`[TEMP 4D] Fac B ${suffix}`, `4DB-${String(suffix).slice(-6)}`]
    );
    const facB = fB.insertId;
    createdFacilityIds.push(facB);

    const [d1] = await pool.execute(`INSERT INTO departments (name, is_active) VALUES (?, 1)`, [`[TEMP 4D] Dept 1 ${suffix}`]);
    const dept1 = d1.insertId;
    createdDepartmentIds.push(dept1);

    const dofA = await createActor('4d_dof_a', 'director_of_finance', facA);
    const accountantA = await createActor('4d_acct_a', 'accountant', facA);
    const doc1 = await createActor('4d_doc1', 'doctor', facA, 'facility');
    const doc2 = await createActor('4d_doc2', 'doctor', facA, 'facility');
    const recep = await createActor('4d_recep', 'receptionist', facA, 'facility');
    const board = await createActor('4d_board', 'board_member', null, 'org_wide');
    const sysAdmin = await createActor('4d_admin', 'admin', null, 'org_wide');
    const cashierA = await createActor('4d_cashier', 'cashier', facA, 'facility');

    const [pIns] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, sex, date_of_birth, phone, nationality_group) VALUES (?, 'Stage4D Patient', 'F', '1991-07-20', '0788004499', 'RWANDAN')`,
      [`4D-${suffix}`]
    );
    const patientId = pIns.insertId;
    createdPatientIds.push(patientId);

    const [[svcRow]] = await pool.execute(`SELECT id FROM services LIMIT 1`);
    const [[insRow]] = await pool.execute(`SELECT id FROM insurers WHERE is_active = 1 LIMIT 1`);

    const [vA] = await pool.execute(
      `INSERT INTO visits (visit_no, patient_id, facility_id, visit_type, status, payer_type, payment_gate_enforced, created_by)
       VALUES (?, ?, ?, 'OPD', 'in_progress', 'shared_payment', 1, ?)`,
      [`V4DA-${String(suffix).slice(-8)}`, patientId, facA, recep.userId]
    );
    const visitA = vA.insertId;
    createdVisitIds.push(visitA);

    // One invoice created by receptionist (must NOT get attributed!), with 2 items: doc1 (8000) + doc2 (4000) -> zero duplicate attribution!
    const [invA] = await pool.execute(
      `INSERT INTO invoices (invoice_no, patient_id, visit_id, facility_id, insurer_id, payer_type, status, subtotal_amount, total_amount, insurance_amount, patient_amount, created_by)
       VALUES (?, ?, ?, ?, ?, 'shared_payment', 'partial', 12000, 12000, 6000, 6000, ?)`,
      [`INV4DA-${suffix}`, patientId, visitA, facA, insRow.id, recep.userId]
    );
    const invoiceA = invA.insertId;
    createdInvoiceIds.push(invoiceA);

    const [ii1] = await pool.execute(
      `INSERT INTO invoice_items (invoice_id, service_id, department_id, provider_user_id, item_type, description, quantity, unit_price, line_total, eligible_amount, insurance_share, patient_share)
       VALUES (?, ?, ?, ?, 'consultation', '4D Doc1 Consultation', 1, 8000, 8000, 8000, 4000, 4000)`,
      [invoiceA, svcRow.id, dept1, doc1.userId]
    );
    createdInvoiceItemIds.push(ii1.insertId);

    const [ii2] = await pool.execute(
      `INSERT INTO invoice_items (invoice_id, service_id, department_id, provider_user_id, item_type, description, quantity, unit_price, line_total, eligible_amount, insurance_share, patient_share)
       VALUES (?, ?, ?, ?, 'procedure', '4D Doc2 Procedure', 1, 4000, 4000, 4000, 2000, 2000)`,
      [invoiceA, svcRow.id, dept1, doc2.userId]
    );
    createdInvoiceItemIds.push(ii2.insertId);

    const [p1] = await pool.execute(
      `INSERT INTO payments (receipt_no, invoice_id, facility_id, amount, method, payment_type, payment_direction, status, approval_status, received_by, paid_at)
       VALUES (?, ?, ?, 6000, 'card', 'patient', 'inflow', 'recorded', 'approved', ?, NOW())`,
      [`RCP4D1-${suffix}`, invoiceA, facA, cashierA.userId]
    );
    createdPaymentIds.push(p1.insertId);

    const [clm] = await pool.execute(
      `INSERT INTO insurance_claims (claim_no, invoice_id, visit_id, patient_id, insurer_id, facility_id, claimed_amount, approved_amount, paid_amount, status, submitted_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, 6000, 6000, 3000, 'partially_settled', NOW(), ?)`,
      [`CLM4D-${String(suffix).slice(-6)}`, invoiceA, visitA, patientId, insRow.id, facA, accountantA.userId]
    );
    createdClaimIds.push(clm.insertId);

    // --- TEST 1: Doctor Revenue Attribution & Performance Comparisons ---
    await t.test('1. Doctor attribution assigns line items without duplication, excludes invoice creator, and protects clinical quality', async () => {
      const res = await request(baseUrl, 'GET', `/api/finance/management/doctor-attribution?facility_id=${facA}`, { token: dofA.token });
      assert.equal(res.status, 200);
      const data = res.json.data;
      assert.equal(data.summary.total_attributed_revenue, 12000);
      assert.equal(data.summary.amount_collected, 6000);
      assert.ok(data.attribution_policy.includes('not salary, commission, or personal earnings'));

      const d1Row = data.by_doctor.find((x) => x.doctor_id === doc1.userId);
      const d2Row = data.by_doctor.find((x) => x.doctor_id === doc2.userId);
      const recepRow = data.by_doctor.find((x) => x.doctor_id === recep.userId);
      assert.equal(d1Row.attributed_revenue, 8000);
      assert.equal(d2Row.attributed_revenue, 4000);
      assert.equal(recepRow, undefined, 'Invoice creator (receptionist) must NEVER receive doctor attribution');

      const comp = await request(baseUrl, 'GET', `/api/finance/management/doctor-comparisons?facility_id=${facA}`, { token: dofA.token });
      assert.equal(comp.status, 200);
      assert.ok(comp.json.data.quality_disclaimer.includes('never a measure of clinical quality'));
    });

    // --- TEST 2: Consolidated Management Dashboard & Drilldown PII Protection ---
    await t.test('2. Consolidated dashboard & drilldowns enforce facility scope and redact PII for unauthorized roles', async () => {
      const dash = await request(baseUrl, 'GET', `/api/finance/management/consolidated-dashboard?facility_id=${facA}`, { token: dofA.token });
      assert.equal(dash.status, 200);
      assert.equal(dash.json.data.summary.total_invoiced_active, 12000);
      assert.equal(dash.json.data.summary.cash_collected_net, 6000);

      // Cross-facility blocked
      assert.equal((await request(baseUrl, 'GET', `/api/finance/management/consolidated-dashboard?facility_id=${facB}`, { token: dofA.token })).status, 403);

      // Drilldown: DOF sees patient PII; board_member sees 'Restricted'
      const ddDof = await request(baseUrl, 'GET', `/api/finance/management/drilldown?dimension=doctor&key=${doc1.userId}&facility_id=${facA}`, { token: dofA.token });
      assert.equal(ddDof.status, 200);
      assert.equal(ddDof.json.data.count, 1);
      assert.equal(ddDof.json.data.rows[0].patient_no, `4D-${suffix}`);

      const ddBoard = await request(baseUrl, 'GET', `/api/finance/management/drilldown?dimension=doctor&key=${doc1.userId}`, { token: board.token });
      assert.equal(ddBoard.status, 200);
      const boardItem = ddBoard.json.data.rows.find((r) => r.invoice_no === `INV4DA-${suffix}`);
      assert.equal(boardItem.patient_no, 'Restricted');
      assert.equal(boardItem.patient_name, 'Restricted');
    });

    // --- TEST 3: Saved Reports Security Revalidation ---
    await t.test('3. Saved reports revalidate caller permissions & facility scope on every execution', async () => {
      // Create a shared patient_ar saved report for facB
      const srRes = await request(baseUrl, 'POST', '/api/finance/saved-reports', {
        token: board.token,
        body: { name: '4D Shared Patient AR FacB', report_type: 'patient_ar', facility_id: facB, is_shared: true },
      });
      // board_member does not have finance.saved_reports.manage -> 403!
      assert.equal(srRes.status, 403);

      // Accountant in facA creates a shared report in facA for patient_ar; then a clinical_director/board_member or facB user cannot bypass!
      const srOk = await request(baseUrl, 'POST', '/api/finance/saved-reports', {
        token: accountantA.token,
        body: { name: '4D FacA Doctor Attribution', report_type: 'doctor_attribution', facility_id: facA, is_shared: true },
      });
      assert.equal(srOk.status, 201);
      const srId = srOk.json.data.id;
      createdSavedReportIds.push(srId);

      // Owner executes -> 200
      const exOk = await request(baseUrl, 'POST', `/api/finance/saved-reports/${srId}/execute`, { token: accountantA.token });
      assert.equal(exOk.status, 200);
      assert.equal(exOk.json.data.summary.total_attributed_revenue, 12000);

      // Admin & Cashier blocked -> 403
      assert.equal((await request(baseUrl, 'POST', `/api/finance/saved-reports/${srId}/execute`, { token: sysAdmin.token })).status, 403);
      assert.equal((await request(baseUrl, 'POST', `/api/finance/saved-reports/${srId}/execute`, { token: cashierA.token })).status, 403);
    });

    // --- TEST 4: Exports (CSV, Excel, PDF) & Print Workflow + Audit Actions ---
    await t.test('4. Exports (CSV, Excel, PDF) and Print log accurate export vs print audit actions', async () => {
      await pool.execute(`DELETE FROM audit_logs WHERE user_id = ?`, [dofA.userId]);

      const csvRes = await request(baseUrl, 'GET', `/api/finance/reports/export-print?report_type=doctor_attribution&format=csv&facility_id=${facA}`, { token: dofA.token });
      assert.equal(csvRes.status, 200);
      assert.ok(csvRes.text.includes('Attributed_Revenue_RWF'));

      const xlsRes = await request(baseUrl, 'GET', `/api/finance/reports/export-print?report_type=doctor_attribution&format=excel&facility_id=${facA}`, { token: dofA.token });
      assert.equal(xlsRes.status, 200);
      assert.ok(xlsRes.text.includes('urn:schemas-microsoft-com:office:spreadsheet'));

      const pdfRes = await request(baseUrl, 'GET', `/api/finance/reports/export-print?report_type=doctor_attribution&format=pdf&facility_id=${facA}`, { token: dofA.token });
      assert.equal(pdfRes.status, 200);
      assert.ok(pdfRes.text.startsWith('%PDF-1.4'));

      const prtRes = await request(baseUrl, 'GET', `/api/finance/reports/export-print?report_type=doctor_attribution&format=print&facility_id=${facA}`, { token: dofA.token });
      assert.equal(prtRes.status, 200);
      assert.ok(prtRes.text.includes('CONFIDENTIAL'));

      const [auds] = await pool.execute(
        `SELECT action, COUNT(*) AS cnt FROM audit_logs WHERE user_id = ? AND action IN ('export','print') GROUP BY action`,
        [dofA.userId]
      );
      const map = Object.fromEntries(auds.map((a) => [a.action, Number(a.cnt)]));
      assert.equal(map.export, 3, 'CSV, Excel, and PDF must each log action=export');
      assert.equal(map.print, 1, 'Print view must log action=print');

      // Unauthorized export/print (admin & cashier) -> 403
      assert.equal((await request(baseUrl, 'GET', `/api/finance/reports/export-print?report_type=patient_ar&format=csv`, { token: sysAdmin.token })).status, 403);
      assert.equal((await request(baseUrl, 'GET', `/api/finance/reports/export-print?report_type=patient_ar&format=print`, { token: board.token })).status, 403);
    });

    // --- TEST 5: Stage 4C Follow-ups (Payment Gateway, Insurance Partial Settlement & Inventory Note) ---
    await t.test('5. Stage 4C follow-ups: card gateway & insurance partial settlement reconciliations + consumable inventory note', async () => {
      // Card gateway reconciliation
      const gw = await request(baseUrl, 'POST', '/api/finance/settlement-reconciliations', {
        token: accountantA.token,
        body: { channel_type: 'card_gateway', provider_name: 'RSwitch Card Gateway', facility_id: facA, period_from: '2026-12-01', period_to: '2026-12-31' },
      });
      assert.equal(gw.status, 201);
      createdSettlementReconIds.push(gw.json.data.id);
      const gwImp = await request(baseUrl, 'POST', `/api/finance/settlement-reconciliations/${gw.json.data.id}/import-lines`, {
        token: accountantA.token,
        body: { lines: [{ settlement_date: '2026-12-23', external_reference: 'CARD-1', expected_amount: 6000, settled_amount: 5850, fee_amount: 150, payment_id: p1.insertId }] },
      });
      assert.equal(gwImp.status, 201);

      // Insurance partial settlement reconciliation
      const insRec = await request(baseUrl, 'POST', '/api/finance/settlement-reconciliations', {
        token: accountantA.token,
        body: { channel_type: 'insurance', provider_name: 'RSSB / RAMA', insurer_id: insRow.id, facility_id: facA, period_from: '2026-12-01', period_to: '2026-12-31' },
      });
      assert.equal(insRec.status, 201);
      createdSettlementReconIds.push(insRec.json.data.id);
      await request(baseUrl, 'POST', `/api/finance/settlement-reconciliations/${insRec.json.data.id}/import-lines`, {
        token: accountantA.token,
        body: { lines: [{ settlement_date: '2026-12-23', external_reference: 'INS-REM-1', expected_amount: 6000, settled_amount: 3000, fee_amount: 0, deduction_amount: 500, claim_id: clm.insertId }] },
      });
      const insApp = await request(baseUrl, 'POST', `/api/finance/settlement-reconciliations/${insRec.json.data.id}/approve`, { token: dofA.token });
      assert.equal(insApp.status, 200);
      assert.equal(Number(insApp.json.data.outstanding_balance), 2500);

      // Inventory note includes consumable_items metrics + explicit missing_information
      const notesRes = await request(baseUrl, 'GET', `/api/finance/notes?facility_id=${facA}`, { token: accountantA.token });
      assert.equal(notesRes.status, 200);
      assert.ok('active_consumable_skus' in notesRes.json.data.system_figures.inventory);
      assert.ok(notesRes.json.data.system_figures.inventory.missing_information);
    });
  } finally {
    if (createdSavedReportIds.length) {
      const ph = createdSavedReportIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM saved_report_executions WHERE saved_report_id IN (${ph})`, createdSavedReportIds).catch(() => {});
      await pool.execute(`DELETE FROM saved_reports WHERE id IN (${ph})`, createdSavedReportIds).catch(() => {});
    }
    if (createdSettlementReconIds.length) {
      const ph = createdSettlementReconIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM settlement_reconciliation_lines WHERE settlement_reconciliation_id IN (${ph})`, createdSettlementReconIds).catch(() => {});
      await pool.execute(`DELETE FROM settlement_reconciliations WHERE id IN (${ph})`, createdSettlementReconIds).catch(() => {});
    }
    if (createdClaimIds.length) {
      await pool.execute(`DELETE FROM insurance_claims WHERE id IN (${createdClaimIds.map(() => '?').join(',')})`, createdClaimIds).catch(() => {});
    }
    if (createdPaymentIds.length) {
      await pool.execute(`DELETE FROM payments WHERE id IN (${createdPaymentIds.map(() => '?').join(',')})`, createdPaymentIds).catch(() => {});
    }
    if (createdInvoiceItemIds.length) {
      await pool.execute(`DELETE FROM invoice_items WHERE id IN (${createdInvoiceItemIds.map(() => '?').join(',')})`, createdInvoiceItemIds).catch(() => {});
    }
    if (createdInvoiceIds.length) {
      await pool.execute(`DELETE FROM invoices WHERE id IN (${createdInvoiceIds.map(() => '?').join(',')})`, createdInvoiceIds).catch(() => {});
    }
    if (createdVisitIds.length) {
      await pool.execute(`DELETE FROM visits WHERE id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds).catch(() => {});
    }
    if (createdPatientIds.length) {
      await pool.execute(`DELETE FROM patients WHERE id IN (${createdPatientIds.map(() => '?').join(',')})`, createdPatientIds).catch(() => {});
    }
    if (createdUserIds.length) {
      const ph = createdUserIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${ph})`, createdUserIds).catch(() => {});
      await pool.execute(`DELETE FROM user_roles WHERE user_id IN (${ph})`, createdUserIds).catch(() => {});
      await pool.execute(`DELETE FROM users WHERE id IN (${ph})`, createdUserIds).catch(() => {});
    }
    if (createdDepartmentIds.length) {
      await pool.execute(`DELETE FROM departments WHERE id IN (${createdDepartmentIds.map(() => '?').join(',')})`, createdDepartmentIds).catch(() => {});
    }
    if (createdFacilityIds.length) {
      await pool.execute(`DELETE FROM facilities WHERE id IN (${createdFacilityIds.map(() => '?').join(',')})`, createdFacilityIds).catch(() => {});
    }
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
});
