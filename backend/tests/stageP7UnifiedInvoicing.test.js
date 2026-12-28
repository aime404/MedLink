const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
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
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

test('MEDLINK Stage P7 — Unified Consolidated Invoicing & Per-Service Payment Authorization (medlink_test)', async () => {
  const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
  assert.equal(dbRow.db, 'medlink_test', 'Tests MUST run exclusively against medlink_test');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const suffix = Date.now();
  const shortSuffix = String(suffix).slice(-8);
  const hash = bcrypt.hashSync('Password123!', 4);

  const createdFacilityIds = [];
  const createdDeptIds = [];
  const createdServiceIds = [];
  const createdPolicyIds = [];
  const createdUserIds = [];
  const createdPatientIds = [];
  const createdVisitIds = [];
  const createdInvoiceIds = [];
  const createdOrderIds = [];

  try {
    // 1. Facilities A & B, Dept, Services, Prices
    const [fA] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`P7-A-${suffix}`, `StageP7 Facility A ${suffix}`]
    );
    const facA = fA.insertId;
    createdFacilityIds.push(facA);

    const [dA] = await pool.execute(
      `INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`,
      [`P7 Dept A ${suffix}`, facA]
    );
    const deptA = dA.insertId;
    createdDeptIds.push(deptA);

    const [sCon] = await pool.execute(
      `INSERT INTO services (rhic_code, name, service_type, is_active, facility_id) VALUES (?, ?, 'consultation', 1, ?)`,
      [`P7-CON-${suffix}`, `P7 Consult ${suffix}`, facA]
    );
    const [sLab] = await pool.execute(
      `INSERT INTO services (rhic_code, name, service_type, is_active, facility_id) VALUES (?, ?, 'lab', 1, ?)`,
      [`P7-LAB-${suffix}`, `P7 Lab ${suffix}`, facA]
    );
    const [sImg] = await pool.execute(
      `INSERT INTO services (rhic_code, name, service_type, is_active, facility_id) VALUES (?, ?, 'imaging', 1, ?)`,
      [`P7-IMG-${suffix}`, `P7 Imaging ${suffix}`, facA]
    );
    const svcCon = sCon.insertId;
    const svcLab = sLab.insertId;
    const svcImg = sImg.insertId;
    createdServiceIds.push(svcCon, svcLab, svcImg);

    await pool.execute(
      `INSERT INTO service_prices (service_id, tariff_group_id, price_level1, price_level2, price_level3, facility_id, is_active)
       VALUES (?, 1, 3000.00, 3000.00, 3000.00, ?, 1),
              (?, 1, 10000.00, 10000.00, 10000.00, ?, 1),
              (?, 1, 20000.00, 20000.00, 20000.00, ?, 1)`,
      [svcCon, facA, svcLab, facA, svcImg, facA]
    );

    // 2. Users (Cashier, Finance Manager, Doctor, Lab Tech, Receptionist)
    const [roleRows] = await pool.execute(
      `SELECT id, name FROM roles WHERE name IN ('cashier', 'director_of_finance', 'doctor', 'lab', 'receptionist')`
    );
    const roleMap = Object.fromEntries(roleRows.map((r) => [r.name, r.id]));

    async function createUser(prefix, roleName, assignments) {
      const email = `${prefix}_${suffix}@medlink.test`;
      const primaryFac = assignments[0]?.facilityId || null;
      const [uRes] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, primary_facility_id, is_active, account_status, user_type)
         VALUES (?, ?, ?, ?, 1, 'active', 'staff')`,
        [`${prefix} ${suffix}`, email, hash, primaryFac]
      );
      const uid = uRes.insertId;
      createdUserIds.push(uid);
      for (const a of assignments) {
        await pool.execute(
          `INSERT INTO user_roles (user_id, role_id, facility_id, scope_type, is_active)
           VALUES (?, ?, ?, ?, 1)`,
          [uid, roleMap[roleName], a.facilityId ?? null, a.scopeType]
        );
      }
      const jti = crypto.randomUUID();
      await pool.execute(
        `INSERT INTO user_sessions (jti, user_id, last_activity_at, idle_expires_at, absolute_expires_at, status)
         VALUES (?, ?, NOW(), DATE_ADD(NOW(), INTERVAL 2 HOUR), DATE_ADD(NOW(), INTERVAL 8 HOUR), 'active')`,
        [jti, uid]
      );
      return { id: uid, email, token: makeToken(uid, email, roleName, jti) };
    }

    const recA = await createUser('p7_rec', 'receptionist', [{ facilityId: facA, scopeType: 'facility' }]);
    const cashA = await createUser('p7_cash', 'cashier', [{ facilityId: facA, scopeType: 'facility' }]);
    const fmA = await createUser('p7_fm', 'director_of_finance', [{ facilityId: facA, scopeType: 'facility' }]);
    const docA = await createUser('p7_doc', 'doctor', [{ facilityId: facA, scopeType: 'facility' }]);
    const labA = await createUser('p7_lab', 'lab', [{ facilityId: facA, scopeType: 'facility' }]);

    // 3. Configure 50% partial-release authorization policy for svcLab
    const polRes = await request(baseUrl, 'POST', '/api/billing/authorization-policies', {
      token: fmA.token,
      body: {
        facility_id: facA,
        service_id: svcLab,
        payer_type: 'self_pay',
        required_deposit_percent: 50,
        allow_partial_release: true,
      },
    });
    assert.equal(polRes.status, 201, `Create policy failed: ${polRes.text}`);
    createdPolicyIds.push(polRes.json.data.policy.id);

    // 4. Create Patient & Visit
    const [pRes] = await pool.execute(
      `INSERT INTO patients (patient_no, full_name, date_of_birth, sex, phone, registered_facility_id)
       VALUES (?, ?, '1991-04-12', 'M', '0788700001', ?)`,
      [`P7-${shortSuffix}`, `StageP7 Patient ${suffix}`, facA]
    );
    const patId = pRes.insertId;
    createdPatientIds.push(patId);

    const openVis = await request(baseUrl, 'POST', '/api/visits', {
      token: recA.token,
      body: {
        patient_id: patId,
        facility_id: facA,
        department_id: deptA,
        service_id: svcCon,
        payer_type: 'self_pay',
        visit_type: 'OPD',
        visit_source: 'walk_in',
      },
    });
    assert.equal(openVis.status, 201, `Open visit failed: ${openVis.text}`);
    const visitId = openVis.json.data.visit.id;
    createdVisitIds.push(visitId);

    // ==================== TEST A: Full consultation payment releases consultation ====================
    // Before payment, doctor consultation is blocked
    const conBlocked = await request(baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, {
      token: docA.token,
      body: { complaints: 'Headache', status: 'draft' },
    });
    assert.equal(conBlocked.status, 402, 'Consultation must be blocked before payment');

    // Create consolidated visit invoice with consultation line
    const cons1 = await request(baseUrl, 'POST', `/api/billing/visits/${visitId}/consolidate-invoice`, {
      token: cashA.token,
      body: {
        payer_type: 'self_pay',
        items: [{ source_type: 'visit_consultation', source_id: visitId }],
      },
    });
    assert.equal(cons1.status, 200, `Consolidate 1 failed: ${cons1.text}`);
    const invoiceId = cons1.json.data.invoice.id;
    const invoiceNo = cons1.json.data.invoice.invoice_no;
    createdInvoiceIds.push(invoiceId);
    assert.equal(Number(cons1.json.data.invoice.total_amount), 3000);

    // Pay consultation via mtn_momo_code & approve by Finance Manager (SoD: cashier != approver)
    const pay1 = await request(baseUrl, 'POST', `/api/billing/invoices/${invoiceId}/payments`, {
      token: cashA.token,
      body: { amount: 3000, method: 'mtn_momo_code', payment_type: 'patient', client_request_id: `P7-PAY1-${shortSuffix}` },
    });
    assert.equal(pay1.status, 201, `mtn_momo_code payment failed: ${pay1.text}`);
    const pay1Id = pay1.json.data.payment.id;

    // Cashier cannot self-approve their own collection (SoD)
    const selfApp = await request(baseUrl, 'POST', `/api/finance/payments/${pay1Id}/approve`, {
      token: cashA.token,
      body: {},
    });
    assert.equal(selfApp.status, 403, 'Cashier must not self-approve own payment');

    assert.equal((await request(baseUrl, 'POST', `/api/finance/payments/${pay1Id}/approve`, {
      token: fmA.token,
      body: {},
    })).status, 200);

    // Now doctor can create consultation
    const conPass = await request(baseUrl, 'POST', `/api/clinical/visits/${visitId}/consultations`, {
      token: docA.token,
      body: { complaints: 'Fever and headache', status: 'draft' },
    });
    assert.equal(conPass.status, 201, `Consultation after payment failed: ${conPass.text}`);

    // ==================== TEST D: Consolidate Lab & Imaging onto the SAME invoice ====================
    const labOrdRes = await request(baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
      token: docA.token,
      body: { service_id: svcLab, quantity: 1, priority: 'routine' },
    });
    assert.equal(labOrdRes.status, 201);
    const labOrderId = labOrdRes.json.data.service_order.id;
    createdOrderIds.push(labOrderId);

    const imgOrdRes = await request(baseUrl, 'POST', `/api/clinical/visits/${visitId}/service-orders`, {
      token: docA.token,
      body: { service_id: svcImg, quantity: 1, priority: 'routine' },
    });
    assert.equal(imgOrdRes.status, 201);
    const imgOrderId = imgOrdRes.json.data.service_order.id;
    createdOrderIds.push(imgOrderId);

    const cons2 = await request(baseUrl, 'POST', `/api/billing/visits/${visitId}/consolidate-invoice`, {
      token: cashA.token,
      body: {
        items: [
          { source_type: 'service_order', source_id: labOrderId },
          { source_type: 'service_order', source_id: imgOrderId },
        ],
      },
    });
    assert.equal(cons2.status, 200, `Consolidate 2 failed: ${cons2.text}`);
    assert.equal(cons2.json.data.invoice.id, invoiceId, 'Must reuse ONE consolidated invoice per visit');
    assert.equal(cons2.json.data.invoice.invoice_no, invoiceNo);
    assert.equal(cons2.json.data.items.length, 3, 'Consolidated invoice must have 3 separate lines');
    assert.equal(Number(cons2.json.data.invoice.total_amount), 33000);
    assert.equal(Number(cons2.json.data.invoice.outstanding_balance), 30000);

    // ==================== TEST K: Duplicate invoice line rejected (409) ====================
    const dupLine = await request(baseUrl, 'POST', `/api/billing/visits/${visitId}/consolidate-invoice`, {
      token: cashA.token,
      body: { items: [{ source_type: 'service_order', source_id: labOrderId }] },
    });
    assert.equal(dupLine.status, 409, 'Duplicate line item must return 409');

    // ==================== TEST B & C: Partial payment below 50% threshold blocked; >= 50% released ====================
    const labItemRow = cons2.json.data.items.find((i) => Number(i.service_order_id) === labOrderId);
    assert.ok(labItemRow);

    // Pay 4,000 (40% of 10,000 lab fee) allocated to labItemRow -> below 50% threshold -> must stay BLOCKED
    const payLab40 = await request(baseUrl, 'POST', `/api/billing/invoices/${invoiceId}/payments`, {
      token: cashA.token,
      body: {
        amount: 4000,
        method: 'cash',
        payment_type: 'patient',
        item_allocations: [{ invoice_item_id: labItemRow.id, amount: 4000 }],
      },
    });
    assert.equal(payLab40.status, 201, `payLab40 failed: ${payLab40.text}`);
    assert.equal((await request(baseUrl, 'POST', `/api/finance/payments/${payLab40.json.data.payment.id}/approve`, { token: fmA.token, body: {} })).status, 200);

    const labBlocked40 = await request(baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/specimens`, {
      token: labA.token,
      body: { specimen_type: 'blood' },
    });
    assert.equal(labBlocked40.status, 402, '40% payment below 50% deposit threshold must NOT release lab service');

    // Pay another 1,000 (now 5,000 = 50% of 10,000) -> satisfies 50% policy -> lab service RELEASED!
    const payLab10 = await request(baseUrl, 'POST', `/api/billing/invoices/${invoiceId}/payments`, {
      token: cashA.token,
      body: {
        amount: 1000,
        method: 'momo',
        payment_type: 'patient',
        item_allocations: [{ invoice_item_id: labItemRow.id, amount: 1000 }],
      },
    });
    assert.equal(payLab10.status, 201, `payLab10 failed: ${payLab10.text}`);
    assert.equal((await request(baseUrl, 'POST', `/api/finance/payments/${payLab10.json.data.payment.id}/approve`, { token: fmA.token, body: {} })).status, 200);

    const labPass50 = await request(baseUrl, 'POST', `/api/diagnostics/lab/orders/${labOrderId}/specimens`, {
      token: labA.token,
      body: { specimen_type: 'blood' },
    });
    assert.equal(labPass50.status, 201, `50% deposit threshold must release lab service, got ${labPass50.text}`);

    // Verify consolidated invoice balance after instalments: 33,000 - (3,000 + 4,000 + 1,000) = 25,000
    const invCheck = await request(baseUrl, 'GET', `/api/billing/invoices/${invoiceId}`, { token: cashA.token });
    assert.equal(invCheck.status, 200);
    assert.equal(Number(invCheck.json.data.invoice.outstanding_balance), 25000);
  } finally {
    if (createdInvoiceIds.length) {
      const ph = createdInvoiceIds.map(() => '?').join(',');
      const [jeRows] = await pool.execute(
        `SELECT id FROM journal_entries
         WHERE source_id IN (${ph})
            OR source_id IN (SELECT id FROM payments WHERE invoice_id IN (${ph}))
            OR id IN (SELECT gl_journal_entry_id FROM payments WHERE invoice_id IN (${ph}) AND gl_journal_entry_id IS NOT NULL)`,
        [...createdInvoiceIds, ...createdInvoiceIds, ...createdInvoiceIds]
      );
      const jeIds = jeRows.map((r) => r.id);
      await pool.execute(`DELETE FROM invoice_item_payment_allocations WHERE invoice_item_id IN (SELECT id FROM invoice_items WHERE invoice_id IN (${ph}))`, createdInvoiceIds);
      await pool.execute(`DELETE FROM payments WHERE invoice_id IN (${ph})`, createdInvoiceIds);
      await pool.execute(`DELETE FROM billing_events WHERE invoice_id IN (${ph})`, createdInvoiceIds);
      await pool.execute(`DELETE FROM invoice_items WHERE invoice_id IN (${ph})`, createdInvoiceIds);
      await pool.execute(`DELETE FROM invoices WHERE id IN (${ph})`, createdInvoiceIds);
      if (jeIds.length) {
        const jph = jeIds.map(() => '?').join(',');
        await pool.execute(`DELETE FROM journal_entry_lines WHERE journal_entry_id IN (${jph})`, jeIds);
        await pool.execute(`DELETE FROM journal_entries WHERE id IN (${jph})`, jeIds);
      }
    }
    if (createdVisitIds.length) {
      await pool.execute(`DELETE FROM lab_specimens WHERE service_order_id IN (SELECT id FROM service_orders WHERE visit_id IN (${createdVisitIds.map(() => '?').join(',')}))`, createdVisitIds);
      await pool.execute(`DELETE FROM service_orders WHERE visit_id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
      await pool.execute(`DELETE FROM consultation_lifecycle_events WHERE consultation_id IN (SELECT id FROM consultations WHERE visit_id IN (${createdVisitIds.map(() => '?').join(',')}))`, createdVisitIds);
      await pool.execute(`DELETE FROM consultations WHERE visit_id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
      await pool.execute(`DELETE FROM billing_events WHERE visit_id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
      await pool.execute(`DELETE FROM visit_queues WHERE visit_id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
      await pool.execute(`DELETE FROM visits WHERE id IN (${createdVisitIds.map(() => '?').join(',')})`, createdVisitIds);
    }
    if (createdPolicyIds.length) {
      await pool.execute(`DELETE FROM payment_authorization_policies WHERE id IN (${createdPolicyIds.map(() => '?').join(',')})`, createdPolicyIds);
    }
    if (createdPatientIds.length) {
      await pool.execute(`DELETE FROM patients WHERE id IN (${createdPatientIds.map(() => '?').join(',')})`, createdPatientIds);
    }
    if (createdUserIds.length) {
      await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
      await pool.execute(`DELETE FROM user_sessions WHERE user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
      await pool.execute(`DELETE FROM user_roles WHERE user_id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
      await pool.execute(`DELETE FROM users WHERE id IN (${createdUserIds.map(() => '?').join(',')})`, createdUserIds);
    }
    if (createdServiceIds.length) {
      await pool.execute(`DELETE FROM service_prices WHERE service_id IN (${createdServiceIds.map(() => '?').join(',')})`, createdServiceIds);
      await pool.execute(`DELETE FROM services WHERE id IN (${createdServiceIds.map(() => '?').join(',')})`, createdServiceIds);
    }
    if (createdDeptIds.length) {
      await pool.execute(`DELETE FROM departments WHERE id IN (${createdDeptIds.map(() => '?').join(',')})`, createdDeptIds);
    }
    if (createdFacilityIds.length) {
      await pool.execute(`DELETE FROM facilities WHERE id IN (${createdFacilityIds.map(() => '?').join(',')})`, createdFacilityIds);
    }
    await new Promise((resolve) => server.close(resolve));
  }
});
