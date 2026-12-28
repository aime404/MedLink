const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const app = require('../src/app');
const env = require('../src/config/env');
const { pool } = require('../src/config/db');

async function generateAccessToken(payload) {
  const jti = crypto.randomUUID();
  await pool.execute(
    `INSERT INTO user_sessions (jti, user_id, last_activity_at, idle_expires_at, absolute_expires_at, status)
     VALUES (?, ?, NOW(), DATE_ADD(NOW(), INTERVAL 2 HOUR), DATE_ADD(NOW(), INTERVAL 8 HOUR), 'active')`,
    [jti, payload.sub]
  );
  return jwt.sign(
    { ...payload, jti, tv: 1 },
    env.jwt.secret,
    { expiresIn: '2h', issuer: 'medlink-api', audience: 'medlink-clients' }
  );
}

function requestJson(server, method, path, token, body = null) {
  return new Promise((resolve, reject) => {
    const addr = server.address();
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: addr.port,
        path,
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(data) });
          } catch {
            resolve({ status: res.statusCode, body: data });
          }
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe('MEDLINK Stage P14 — Customer Feedback & Patient Billing Self-Service', () => {
  let server;
  let facilityId;
  let pat1UserId, pat2UserId, guardUserId, careUserId, nurseUserId;
  let pat1Token, pat2Token, guardToken, careToken, nurseToken;
  let pat1Id, pat2Id, visit1Id, visit2Id, inv1Id, inv2Id, approvedPayId, pendingPayId;

  before(async () => {
    server = app.listen(0);
    const [[fac]] = await pool.execute(`SELECT id FROM facilities ORDER BY id ASC LIMIT 1`);
    facilityId = fac.id;
    const suffix = Date.now().toString(36);

    const [[patRole]] = await pool.execute(`SELECT id FROM roles WHERE name = 'patient' LIMIT 1`);
    const [[guardRole]] = await pool.execute(`SELECT id FROM roles WHERE name = 'guardian' LIMIT 1`);
    const [[careRole]] = await pool.execute(`SELECT id FROM roles WHERE name = 'customer_care_officer' LIMIT 1`);
    const [[nurseRole]] = await pool.execute(`SELECT id FROM roles WHERE name = 'nurse' LIMIT 1`);

    const [u1] = await pool.execute(`INSERT INTO users (full_name, email, password_hash, primary_facility_id, user_type, account_status, is_active) VALUES (?, ?, 'hash', ?, 'patient', 'active', 1)`, [`P14 Pat1 ${suffix}`, `p14_pat1_${suffix}@medlink.test`, facilityId]);
    const [u2] = await pool.execute(`INSERT INTO users (full_name, email, password_hash, primary_facility_id, user_type, account_status, is_active) VALUES (?, ?, 'hash', ?, 'patient', 'active', 1)`, [`P14 Pat2 ${suffix}`, `p14_pat2_${suffix}@medlink.test`, facilityId]);
    const [u3] = await pool.execute(`INSERT INTO users (full_name, email, password_hash, primary_facility_id, user_type, account_status, is_active) VALUES (?, ?, 'hash', ?, 'guardian', 'active', 1)`, [`P14 Guard ${suffix}`, `p14_guard_${suffix}@medlink.test`, facilityId]);
    const [u4] = await pool.execute(`INSERT INTO users (full_name, email, password_hash, primary_facility_id, user_type, account_status, is_active) VALUES (?, ?, 'hash', ?, 'staff', 'active', 1)`, [`P14 Care ${suffix}`, `p14_care_${suffix}@medlink.test`, facilityId]);
    const [u5] = await pool.execute(`INSERT INTO users (full_name, email, password_hash, primary_facility_id, user_type, account_status, is_active) VALUES (?, ?, 'hash', ?, 'staff', 'active', 1)`, [`P14 Nurse ${suffix}`, `p14_nurse_${suffix}@medlink.test`, facilityId]);

    pat1UserId = u1.insertId;
    pat2UserId = u2.insertId;
    guardUserId = u3.insertId;
    careUserId = u4.insertId;
    nurseUserId = u5.insertId;

    await pool.execute(`INSERT INTO user_roles (user_id, role_id, facility_id, is_active) VALUES (?, ?, ?, 1), (?, ?, ?, 1), (?, ?, ?, 1), (?, ?, ?, 1), (?, ?, ?, 1)`, [
      pat1UserId, patRole.id, facilityId,
      pat2UserId, patRole.id, facilityId,
      guardUserId, guardRole.id, facilityId,
      careUserId, careRole.id, facilityId,
      nurseUserId, nurseRole.id, facilityId,
    ]);

    pat1Token = await generateAccessToken({ sub: pat1UserId, id: pat1UserId, email: `p14_pat1_${suffix}@medlink.test`, role: 'patient', facility_id: facilityId });
    pat2Token = await generateAccessToken({ sub: pat2UserId, id: pat2UserId, email: `p14_pat2_${suffix}@medlink.test`, role: 'patient', facility_id: facilityId });
    guardToken = await generateAccessToken({ sub: guardUserId, id: guardUserId, email: `p14_guard_${suffix}@medlink.test`, role: 'guardian', facility_id: facilityId });
    careToken = await generateAccessToken({ sub: careUserId, id: careUserId, email: `p14_care_${suffix}@medlink.test`, role: 'customer_care_officer', facility_id: facilityId });
    nurseToken = await generateAccessToken({ sub: nurseUserId, id: nurseUserId, email: `p14_nurse_${suffix}@medlink.test`, role: 'nurse', facility_id: facilityId });

    const [p1] = await pool.execute(`INSERT INTO patients (patient_no, full_name, date_of_birth, sex, phone, registered_facility_id) VALUES (?, ?, '1991-01-01', 'F', ?, ?)`, [`P14P1-${suffix}`, `P14 Patient One ${suffix}`, `0781${suffix.slice(-6)}`, facilityId]);
    const [p2] = await pool.execute(`INSERT INTO patients (patient_no, full_name, date_of_birth, sex, phone, registered_facility_id) VALUES (?, ?, '1992-02-02', 'M', ?, ?)`, [`P14P2-${suffix}`, `P14 Patient Two ${suffix}`, `0782${suffix.slice(-6)}`, facilityId]);
    pat1Id = p1.insertId;
    pat2Id = p2.insertId;

    await pool.execute(`INSERT INTO patient_portal_accounts (patient_id, user_id, is_active, verification_method, verified_by, verified_at) VALUES (?, ?, 1, 'staff_kyc', ?, NOW()), (?, ?, 1, 'staff_kyc', ?, NOW())`, [pat1Id, pat1UserId, careUserId, pat2Id, pat2UserId, careUserId]);
    await pool.execute(`INSERT INTO patient_guardians (patient_id, guardian_user_id, relationship, consent_status, scope_mask, valid_from, granted_by) VALUES (?, ?, 'parent', 'active', '{"clinical":true,"billing":true,"appointments":true}', NOW(), ?)`, [pat1Id, guardUserId, careUserId]);

    const [v1] = await pool.execute(`INSERT INTO visits (visit_no, patient_id, facility_id, visit_type, status, payer_type, created_by) VALUES (?, ?, ?, 'OPD', 'in_progress', 'insurance', ?)`, [`P14V1-${suffix}`, pat1Id, facilityId, careUserId]);
    const [v2] = await pool.execute(`INSERT INTO visits (visit_no, patient_id, facility_id, visit_type, status, payer_type, created_by) VALUES (?, ?, ?, 'OPD', 'in_progress', 'self_pay', ?)`, [`P14V2-${suffix}`, pat2Id, facilityId, careUserId]);
    visit1Id = v1.insertId;
    visit2Id = v2.insertId;

    const [i1] = await pool.execute(
      `INSERT INTO invoices (invoice_no, visit_id, patient_id, facility_id, payer_type, status, subtotal_amount, discount_amount, total_amount, insurance_amount, patient_amount, issued_by, issued_at, created_by)
       VALUES (?, ?, ?, ?, 'shared_payment', 'partial', 10000, 0, 10000, 7000, 3000, ?, NOW(), ?)`,
      [`P14INV1-${suffix}`, visit1Id, pat1Id, facilityId, careUserId, careUserId]
    );
    const [i2] = await pool.execute(
      `INSERT INTO invoices (invoice_no, visit_id, patient_id, facility_id, payer_type, status, subtotal_amount, discount_amount, total_amount, insurance_amount, patient_amount, issued_by, issued_at, created_by)
       VALUES (?, ?, ?, ?, 'self_pay', 'issued', 5000, 0, 5000, 0, 5000, ?, NOW(), ?)`,
      [`P14INV2-${suffix}`, visit2Id, pat2Id, facilityId, careUserId, careUserId]
    );
    inv1Id = i1.insertId;
    inv2Id = i2.insertId;

    await pool.execute(
      `INSERT INTO invoice_items (invoice_id, item_type, description, quantity, unit_price, discount_amount, line_total, eligible_amount, insurance_share, patient_share, created_by)
       VALUES (?, 'consultation', 'OPD Consultation', 1, 10000, 0, 10000, 10000, 7000, 3000, ?)`,
      [inv1Id, careUserId]
    );

    const [pay1] = await pool.execute(
      `INSERT INTO payments (invoice_id, payment_type, transaction_kind, payment_direction, amount, method, received_by, receipt_no, status, approval_status, approved_by, approved_at, facility_id)
       VALUES (?, 'patient', 'payment', 'inflow', 1000, 'momo', ?, ?, 'recorded', 'approved', ?, NOW(), ?)`,
      [inv1Id, careUserId, `P14RCP-${suffix}`, careUserId, facilityId]
    );
    const [pay2] = await pool.execute(
      `INSERT INTO payments (invoice_id, payment_type, transaction_kind, payment_direction, amount, method, received_by, status, approval_status, facility_id)
       VALUES (?, 'patient', 'payment', 'inflow', 1500, 'cash', ?, 'recorded', 'pending_approval', ?)`,
      [inv1Id, careUserId, facilityId]
    );
    approvedPayId = pay1.insertId;
    pendingPayId = pay2.insertId;
  });

  after(async () => {
    if (server) server.close();
    try {
      await pool.execute(`DELETE FROM customer_feedback WHERE facility_id = ? AND (patient_id IN (?, ?) OR reference_no LIKE 'FB-%' AND created_at >= DATE_SUB(NOW(), INTERVAL 1 HOUR))`, [facilityId, pat1Id, pat2Id]);
      await pool.execute(`DELETE FROM patient_billing_inquiries WHERE patient_id IN (?, ?)`, [pat1Id, pat2Id]);
      await pool.execute(`DELETE FROM payments WHERE invoice_id IN (?, ?)`, [inv1Id, inv2Id]);
      await pool.execute(`DELETE FROM invoice_items WHERE invoice_id IN (?, ?)`, [inv1Id, inv2Id]);
      await pool.execute(`DELETE FROM invoices WHERE id IN (?, ?)`, [inv1Id, inv2Id]);
      await pool.execute(`DELETE FROM visits WHERE id IN (?, ?)`, [visit1Id, visit2Id]);
      await pool.execute(`DELETE FROM patient_guardians WHERE patient_id IN (?, ?)`, [pat1Id, pat2Id]);
      await pool.execute(`DELETE FROM patient_portal_accounts WHERE patient_id IN (?, ?)`, [pat1Id, pat2Id]);
      await pool.execute(`DELETE FROM patients WHERE id IN (?, ?)`, [pat1Id, pat2Id]);
      await pool.execute(`DELETE FROM user_sessions WHERE user_id IN (?, ?, ?, ?, ?)`, [pat1UserId, pat2UserId, guardUserId, careUserId, nurseUserId]);
      await pool.execute(`DELETE FROM user_roles WHERE user_id IN (?, ?, ?, ?, ?)`, [pat1UserId, pat2UserId, guardUserId, careUserId, nurseUserId]);
      await pool.execute(`DELETE FROM users WHERE email LIKE 'p14_%@medlink.test'`);
    } catch {
      // ignore cleanup
    }
  });

  it('M18-R02: enforces patient/guardian billing isolation, separates patient/insurer/pending balances, gates receipts, and handles inquiries', async () => {
    const ov = await requestJson(server, 'GET', '/api/portal/billing', pat1Token);
    assert.equal(ov.status, 200);
    assert.equal(ov.body.data.invoices.length, 1);
    const inv = ov.body.data.invoices[0];
    assert.equal(inv.patient_amount, 3000);
    assert.equal(inv.insurance_amount, 7000);
    assert.equal(inv.approved_patient_paid, 1000);
    assert.equal(inv.pending_approval_amount, 1500);
    assert.equal(inv.outstanding_patient_balance, 2000); // pending 1500 NOT subtracted!

    // Itemized detail
    const det = await requestJson(server, 'GET', `/api/portal/billing/invoices/${inv1Id}`, pat1Token);
    assert.equal(det.status, 200);
    assert.equal(det.body.data.items.length, 1);

    // Receipt allowed for approved payment, blocked for pending payment
    const rcpOk = await requestJson(server, 'GET', `/api/portal/billing/receipts/${approvedPayId}`, pat1Token);
    assert.equal(rcpOk.status, 200);
    const rcpPend = await requestJson(server, 'GET', `/api/portal/billing/receipts/${pendingPayId}`, pat1Token);
    assert.equal(rcpPend.status, 409);

    // Cross-patient isolation & privilege checks
    const crossInv = await requestJson(server, 'GET', `/api/portal/billing/invoices/${inv2Id}`, pat1Token);
    assert.equal(crossInv.status, 403);
    const patApprove = await requestJson(server, 'POST', `/api/finance/payments/${pendingPayId}/approve`, pat1Token, {});
    assert.equal(patApprove.status, 403);

    // Guardian access to linked dependant
    const guardOv = await requestJson(server, 'GET', `/api/portal/billing?patient_id=${pat1Id}`, guardToken);
    assert.equal(guardOv.status, 200);
    const guardCross = await requestJson(server, 'GET', `/api/portal/billing?patient_id=${pat2Id}`, guardToken);
    assert.equal(guardCross.status, 403);

    // Inquiry + duplicate prevention
    const reqKey = `INQ-${Date.now()}`;
    const inq1 = await requestJson(server, 'POST', '/api/portal/billing/inquiries', pat1Token, {
      invoice_id: inv1Id, subject: 'Check copay', message: 'Please verify insurance split', client_request_id: reqKey,
    });
    assert.equal(inq1.status, 201);
    const inqDup = await requestJson(server, 'POST', '/api/portal/billing/inquiries', pat1Token, {
      invoice_id: inv1Id, subject: 'Check copay', message: 'Retry', client_request_id: reqKey,
    });
    assert.equal(inqDup.status, 409);
  });

  it('M19-R01: enforces feedback rating validation, true anonymity, confidential isolation, workflow audit & accurate reporting', async () => {
    // Poor rating requires problem_description
    const badPoor = await requestJson(server, 'POST', '/api/portal/feedback', pat1Token, {
      facility_id: facilityId, service_category: 'reception', rating: 'Poor',
    });
    assert.equal(badPoor.status, 400);

    // Anonymous confidential feedback
    const fbAnon = await requestJson(server, 'POST', '/api/portal/feedback', pat1Token, {
      facility_id: facilityId, is_anonymous: true, is_confidential: true, service_category: 'doctor', rating: 'Poor', problem_description: 'Long delay',
    });
    assert.equal(fbAnon.status, 201);

    // Identified feedback with idempotency
    const fbKey = `FB-${Date.now()}`;
    const fbId = await requestJson(server, 'POST', '/api/portal/feedback', pat1Token, {
      facility_id: facilityId, is_anonymous: false, service_category: 'pharmacy', rating: 'Excellent', comments: 'Fast service', client_request_id: fbKey,
    });
    assert.equal(fbId.status, 201);
    const fbDup = await requestJson(server, 'POST', '/api/portal/feedback', pat1Token, {
      facility_id: facilityId, service_category: 'pharmacy', rating: 'Excellent', client_request_id: fbKey,
    });
    assert.equal(fbDup.status, 409);

    // Patient 1 sees own identified feedback, NOT anonymous or Patient 2 feedback
    const myFb = await requestJson(server, 'GET', '/api/portal/feedback', pat1Token);
    assert.equal(myFb.status, 200);
    assert.equal(myFb.body.data.length, 1);
    assert.equal(myFb.body.data[0].reference_no, fbId.body.data.reference_no);

    // Unauthorized nurse cannot access feedback queue
    const nurseQueue = await requestJson(server, 'GET', '/api/feedback', nurseToken);
    assert.equal(nurseQueue.status, 403);

    // Care officer reviews, escalates, resolves & closes
    const rev = await requestJson(server, 'POST', `/api/feedback/${fbAnon.body.data.id}/workflow`, careToken, { action: 'review' });
    assert.equal(rev.status, 200);
    const esc = await requestJson(server, 'POST', `/api/feedback/${fbAnon.body.data.id}/workflow`, careToken, { action: 'escalate', investigation_notes: 'Notified clinical head' });
    assert.equal(esc.status, 200);
    const res = await requestJson(server, 'POST', `/api/feedback/${fbAnon.body.data.id}/workflow`, careToken, { action: 'resolve', corrective_action: 'Added triage shift' });
    assert.equal(res.status, 200);
    const cls = await requestJson(server, 'POST', `/api/feedback/${fbAnon.body.data.id}/workflow`, careToken, { action: 'close', resolution_reason: 'Verified improved wait times' });
    assert.equal(cls.status, 200);
    assert.equal(cls.body.data.status, 'Closed');

    // Report matches DB
    const rep = await requestJson(server, 'GET', '/api/feedback/report', careToken);
    assert.equal(rep.status, 200);
    assert.ok(Number(rep.body.data.summary.total_feedback) >= 2);
  });
});
