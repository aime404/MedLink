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

describe('MEDLINK Stage P10 — Pharmacy Completeness & Clinical Supply Controls', () => {
  let server;
  let adminToken;
  let pharmToken;
  let secondPharmToken;
  let nurseToken;
  let facilityId;
  let otherFacilityId;
  let store1Id;
  let store2Id;
  let pharmUserId;
  let secondPharmUserId;
  let otcDrugId;
  let rxDrugId;
  let ctrlDrugId;
  const createdIds = { posSales: [], invoices: [], drugs: [], batches: [], transfers: [], proposals: [], prs: [], stores: [] };

  before(async () => {
    server = app.listen(0);
    const [[fac]] = await pool.execute(`SELECT id FROM facilities ORDER BY id ASC LIMIT 1`);
    facilityId = fac.id;
    const [[otherFac]] = await pool.execute(`SELECT id FROM facilities WHERE id <> ? ORDER BY id ASC LIMIT 1`, [facilityId]);
    otherFacilityId = otherFac ? otherFac.id : null;

    const [[admin]] = await pool.execute(`SELECT id, email FROM users WHERE is_active = 1 ORDER BY id ASC LIMIT 1`);
    adminToken = await generateAccessToken({ sub: admin.id, id: admin.id, email: admin.email, role: 'admin', facility_id: facilityId });

    const [[pharmRole]] = await pool.execute(`SELECT id FROM roles WHERE name = 'pharmacist' LIMIT 1`);
    const [[nurseRole]] = await pool.execute(`SELECT id FROM roles WHERE name = 'nurse' LIMIT 1`);

    // Create two synthetic pharmacists for SoD & controlled witness tests
    const suffix = Date.now().toString(36);
    const [u1] = await pool.execute(
      `INSERT INTO users (full_name, email, password_hash, primary_facility_id, user_type, account_status, is_active) VALUES (?, ?, 'hash', ?, 'staff', 'active', 1)`,
      [`P10 Pharm 1 ${suffix}`, `p10_pharm1_${suffix}@medlink.test`, facilityId]
    );
    const [u2] = await pool.execute(
      `INSERT INTO users (full_name, email, password_hash, primary_facility_id, user_type, account_status, is_active) VALUES (?, ?, 'hash', ?, 'staff', 'active', 1)`,
      [`P10 Pharm 2 ${suffix}`, `p10_pharm2_${suffix}@medlink.test`, facilityId]
    );
    const [u3] = await pool.execute(
      `INSERT INTO users (full_name, email, password_hash, primary_facility_id, user_type, account_status, is_active) VALUES (?, ?, 'hash', ?, 'staff', 'active', 1)`,
      [`P10 Nurse ${suffix}`, `p10_nurse_${suffix}@medlink.test`, facilityId]
    );
    pharmUserId = u1.insertId;
    secondPharmUserId = u2.insertId;
    await pool.execute(`INSERT INTO user_roles (user_id, role_id, facility_id, is_active) VALUES (?, ?, ?, 1), (?, ?, ?, 1)`, [pharmUserId, pharmRole.id, facilityId, secondPharmUserId, pharmRole.id, facilityId]);
    await pool.execute(`INSERT INTO user_roles (user_id, role_id, facility_id, is_active) VALUES (?, ?, ?, 1)`, [u3.insertId, nurseRole.id, facilityId]);

    pharmToken = await generateAccessToken({ sub: pharmUserId, id: pharmUserId, email: `p10_pharm1_${suffix}@medlink.test`, role: 'pharmacist', facility_id: facilityId });
    secondPharmToken = await generateAccessToken({ sub: secondPharmUserId, id: secondPharmUserId, email: `p10_pharm2_${suffix}@medlink.test`, role: 'pharmacist', facility_id: facilityId });
    nurseToken = await generateAccessToken({ sub: u3.insertId, id: u3.insertId, email: `p10_nurse_${suffix}@medlink.test`, role: 'nurse', facility_id: facilityId });

    // Create synthetic drugs: OTC, Rx-only, and Controlled
    const [d1] = await pool.execute(
      `INSERT INTO drugs (code, name, unit, unit_price, unit_cost, stock_qty, reorder_level, is_active, is_controlled, requires_prescription)
       VALUES (?, ?, 'box', 1500.00, 900.00, 0, 5, 1, 0, 0)`,
      [`P10OTC${suffix}`, `P10 OTC Paracetamol ${suffix}`]
    );
    otcDrugId = d1.insertId;
    const [d2] = await pool.execute(
      `INSERT INTO drugs (code, name, unit, unit_price, unit_cost, stock_qty, reorder_level, is_active, is_controlled, requires_prescription)
       VALUES (?, ?, 'pack', 3000.00, 1800.00, 10, 5, 1, 0, 1)`,
      [`P10RX${suffix}`, `P10 Rx Amoxicillin ${suffix}`]
    );
    rxDrugId = d2.insertId;
    const [d3] = await pool.execute(
      `INSERT INTO drugs (code, name, unit, unit_price, unit_cost, stock_qty, reorder_level, is_active, is_controlled, requires_prescription)
       VALUES (?, ?, 'vial', 5000.00, 3000.00, 0, 5, 1, 1, 0)`,
      [`P10CTRL${suffix}`, `P10 Controlled Morphine ${suffix}`]
    );
    ctrlDrugId = d3.insertId;
    createdIds.drugs.push(otcDrugId, rxDrugId, ctrlDrugId);

    // Ensure 2 stores in facilityId
    const [s1] = await pool.execute(`INSERT INTO stores (facility_id, code, name, store_type, is_active) VALUES (?, ?, ?, 'main', 1)`, [facilityId, `S1${suffix}`, `P10 Main Store ${suffix}`]);
    const [s2] = await pool.execute(`INSERT INTO stores (facility_id, code, name, store_type, is_active) VALUES (?, ?, ?, 'pharmacy', 1)`, [facilityId, `S2${suffix}`, `P10 Pharm Store ${suffix}`]);
    store1Id = s1.insertId;
    store2Id = s2.insertId;
    createdIds.stores.push(store1Id, store2Id);
  });

  after(async () => {
    if (server) server.close();
    try {
      await pool.execute(`DELETE FROM controlled_drug_logs WHERE drug_id IN (?, ?, ?)`, [otcDrugId, rxDrugId, ctrlDrugId]);
      await pool.execute(`DELETE FROM drug_recalls WHERE drug_id IN (?, ?, ?)`, [otcDrugId, rxDrugId, ctrlDrugId]);
      await pool.execute(`DELETE FROM drug_stock_movements WHERE drug_id IN (?, ?, ?)`, [otcDrugId, rxDrugId, ctrlDrugId]);
      if (createdIds.posSales.length > 0) {
        const ph = createdIds.posSales.map(() => '?').join(',');
        await pool.execute(`DELETE FROM pharmacy_pos_sale_items WHERE pos_sale_id IN (${ph})`, createdIds.posSales);
        await pool.execute(`DELETE FROM pharmacy_pos_sales WHERE id IN (${ph})`, createdIds.posSales);
      }
      if (createdIds.invoices.length > 0) {
        const ph = createdIds.invoices.map(() => '?').join(',');
        await pool.execute(`DELETE FROM payments WHERE invoice_id IN (${ph})`, createdIds.invoices);
        await pool.execute(`DELETE FROM invoice_items WHERE invoice_id IN (${ph})`, createdIds.invoices);
        await pool.execute(`DELETE FROM invoices WHERE id IN (${ph})`, createdIds.invoices);
      }
      if (createdIds.transfers.length > 0) {
        const ph = createdIds.transfers.map(() => '?').join(',');
        await pool.execute(`DELETE FROM stock_transfer_items WHERE transfer_id IN (${ph})`, createdIds.transfers);
        await pool.execute(`DELETE FROM stock_transfers WHERE id IN (${ph})`, createdIds.transfers);
      }
      await pool.execute(`DELETE FROM auto_reorder_proposals WHERE drug_id IN (?, ?, ?)`, [otcDrugId, rxDrugId, ctrlDrugId]);
      if (createdIds.prs.length > 0) {
        const ph = createdIds.prs.map(() => '?').join(',');
        await pool.execute(`DELETE FROM procurement_purchase_request_items WHERE pr_id IN (${ph})`, createdIds.prs);
        await pool.execute(`DELETE FROM procurement_purchase_requests WHERE id IN (${ph})`, createdIds.prs);
      }
      await pool.execute(`DELETE FROM drug_batches WHERE drug_id IN (?, ?, ?)`, [otcDrugId, rxDrugId, ctrlDrugId]);
      await pool.execute(`DELETE FROM drugs WHERE id IN (?, ?, ?)`, [otcDrugId, rxDrugId, ctrlDrugId]);
      await pool.execute(`DELETE FROM stores WHERE id IN (?, ?)`, [store1Id, store2Id]);
      await pool.execute(`DELETE FROM user_sessions WHERE user_id IN (?, ?)`, [pharmUserId, secondPharmUserId]);
      await pool.execute(`DELETE FROM user_roles WHERE user_id IN (?, ?)`, [pharmUserId, secondPharmUserId]);
      await pool.execute(`DELETE FROM users WHERE email LIKE 'p10_%@medlink.test'`);
    } catch {
      // ignore cleanup errors
    }
  });

  it('enforces FEFO multi-batch deduction, skips expired/recalled batches, and blocks unauthorized roles', async () => {
    // Unauthorized nurse cannot create batch
    const unauthRes = await requestJson(server, 'POST', '/api/pharmacy/batches', nurseToken, {
      drug_id: otcDrugId, batch_number: 'UNAUTH', expiry_date: '2028-01-01', quantity: 5,
    });
    assert.equal(unauthRes.status, 403);

    // Create expired batch (qty 5), near-expiry batch (qty 4), later-expiry batch (qty 10)
    const expRes = await requestJson(server, 'POST', '/api/pharmacy/batches', pharmToken, {
      drug_id: otcDrugId, batch_number: 'BATCH-EXP', expiry_date: '2020-01-01', quantity: 5,
    });
    assert.equal(expRes.status, 201);
    const b1Res = await requestJson(server, 'POST', '/api/pharmacy/batches', pharmToken, {
      drug_id: otcDrugId, batch_number: 'BATCH-FEFO-1', expiry_date: '2027-02-01', quantity: 4,
    });
    assert.equal(b1Res.status, 201);
    const b2Res = await requestJson(server, 'POST', '/api/pharmacy/batches', pharmToken, {
      drug_id: otcDrugId, batch_number: 'BATCH-FEFO-2', expiry_date: '2028-06-01', quantity: 10,
    });
    assert.equal(b2Res.status, 201);

    // OTC sale of qty 6 must take 4 from BATCH-FEFO-1 and 2 from BATCH-FEFO-2 (skipping BATCH-EXP)
    const clientReqId = `P10-FEFO-${Date.now()}`;
    const saleRes = await requestJson(server, 'POST', '/api/pharmacy/pos/sales', pharmToken, {
      facility_id: facilityId,
      customer_name: 'Synthetic Walk-In',
      payment_method: 'cash',
      discount_amount: 500,
      client_request_id: clientReqId,
      items: [{ drug_id: otcDrugId, quantity: 6 }],
    });
    assert.equal(saleRes.status, 201);
    createdIds.posSales.push(saleRes.body.data.id);
    createdIds.invoices.push(saleRes.body.data.invoice_id);
    assert.equal(Number(saleRes.body.data.total_amount), 8500);
    assert.equal(saleRes.body.data.items.length, 2);
    assert.equal(saleRes.body.data.items[0].batch_number, 'BATCH-FEFO-1');
    assert.equal(saleRes.body.data.items[0].quantity, 4);
    assert.equal(saleRes.body.data.items[1].batch_number, 'BATCH-FEFO-2');
    assert.equal(saleRes.body.data.items[1].quantity, 2);

    // Duplicate client_request_id rejected
    const dupRes = await requestJson(server, 'POST', '/api/pharmacy/pos/sales', pharmToken, {
      facility_id: facilityId,
      payment_method: 'cash',
      client_request_id: clientReqId,
      items: [{ drug_id: otcDrugId, quantity: 1 }],
    });
    assert.equal(dupRes.status, 409);

    // Quarantine BATCH-FEFO-2 -> remaining active stock becomes 0 -> next sale fails
    const qRes = await requestJson(server, 'POST', `/api/pharmacy/batches/${b2Res.body.data.id}/quarantine`, pharmToken, {
      recall_type: 'manufacturer_recall',
      reason: 'P10 Recall Test',
    });
    assert.equal(qRes.status, 201);

    const blockedSale = await requestJson(server, 'POST', '/api/pharmacy/pos/sales', pharmToken, {
      facility_id: facilityId,
      payment_method: 'cash',
      items: [{ drug_id: otcDrugId, quantity: 1 }],
    });
    assert.equal(blockedSale.status, 409);
  });

  it('blocks Rx-only OTC POS, enforces controlled witness & SoD on POS returns, and prevents concurrent overselling', async () => {
    const rxBlocked = await requestJson(server, 'POST', '/api/pharmacy/pos/sales', pharmToken, {
      facility_id: facilityId,
      payment_method: 'cash',
      items: [{ drug_id: rxDrugId, quantity: 1 }],
    });
    assert.equal(rxBlocked.status, 409);
    assert.equal(rxBlocked.body.code || rxBlocked.body.error?.code, 'PRESCRIPTION_REQUIRED');

    // Controlled drug batch + witness check
    await requestJson(server, 'POST', '/api/pharmacy/batches', pharmToken, {
      drug_id: ctrlDrugId, batch_number: 'CTRL-B1', expiry_date: '2028-01-01', quantity: 3,
    });
    const noWitness = await requestJson(server, 'POST', '/api/pharmacy/pos/sales', pharmToken, {
      facility_id: facilityId,
      payment_method: 'momo',
      items: [{ drug_id: ctrlDrugId, quantity: 2 }],
    });
    assert.equal(noWitness.status, 400);

    // Concurrent sales for 2 units each when only 3 exist -> 1 succeeds, 1 fails 409
    const [r1, r2] = await Promise.all([
      requestJson(server, 'POST', '/api/pharmacy/pos/sales', pharmToken, {
        facility_id: facilityId, payment_method: 'momo', witnessed_by: secondPharmUserId, items: [{ drug_id: ctrlDrugId, quantity: 2 }],
      }),
      requestJson(server, 'POST', '/api/pharmacy/pos/sales', pharmToken, {
        facility_id: facilityId, payment_method: 'momo', witnessed_by: secondPharmUserId, items: [{ drug_id: ctrlDrugId, quantity: 2 }],
      }),
    ]);
    const successes = [r1, r2].filter((r) => r.status === 201);
    const failures = [r1, r2].filter((r) => r.status === 409);
    assert.equal(successes.length, 1);
    assert.equal(failures.length, 1);
    const winSale = successes[0].body.data;
    createdIds.posSales.push(winSale.id);
    createdIds.invoices.push(winSale.invoice_id);

    // SoD: cashier cannot refund own POS sale
    const selfRet = await requestJson(server, 'POST', `/api/pharmacy/pos/sales/${winSale.id}/return`, pharmToken, {
      return_reason: 'Self return test',
    });
    assert.equal(selfRet.status, 403);

    // Second pharmacist/admin refunds POS sale
    const okRet = await requestJson(server, 'POST', `/api/pharmacy/pos/sales/${winSale.id}/return`, secondPharmToken, {
      return_reason: 'Damaged seal',
    });
    assert.equal(okRet.status, 200);
    assert.equal(okRet.body.data.status, 'refunded');

    if (otherFacilityId) {
      const crossFac = await requestJson(server, 'POST', '/api/pharmacy/pos/sales', pharmToken, {
        facility_id: otherFacilityId, payment_method: 'cash', items: [{ drug_id: ctrlDrugId, quantity: 1 }],
      });
      assert.equal(crossFac.status, 403);
    }
  });

  it('executes inter-store stock transfer lifecycle with SoD and generates human-approved auto-reorder PR', async () => {
    await requestJson(server, 'POST', '/api/pharmacy/batches', pharmToken, {
      drug_id: otcDrugId, store_id: store1Id, batch_number: 'TRF-B1', expiry_date: '2028-09-01', quantity: 4,
    });

    const trfCreate = await requestJson(server, 'POST', '/api/requests-requisitions/transfers', pharmToken, {
      facility_id: facilityId, from_store_id: store1Id, to_store_id: store2Id, items: [{ item_category: 'drug', drug_id: otcDrugId, requested_qty: 2 }],
    });
    assert.equal(trfCreate.status, 201);
    const trfId = trfCreate.body.data.id;
    createdIds.transfers.push(trfId);

    // SoD: requester cannot approve own transfer
    const selfApp = await requestJson(server, 'POST', `/api/requests-requisitions/transfers/${trfId}/approve`, pharmToken, {});
    assert.equal(selfApp.status, 403);

    const appRes = await requestJson(server, 'POST', `/api/requests-requisitions/transfers/${trfId}/approve`, adminToken, {});
    assert.equal(appRes.status, 200);
    const dispRes = await requestJson(server, 'POST', `/api/requests-requisitions/transfers/${trfId}/dispatch`, pharmToken, {});
    assert.equal(dispRes.status, 200);
    const recRes = await requestJson(server, 'POST', `/api/requests-requisitions/transfers/${trfId}/receive`, secondPharmToken, {});
    assert.equal(recRes.status, 200);
    assert.equal(recRes.body.data.status, 'received');

    // Auto-reorder scan & approval to PR
    const genRes = await requestJson(server, 'POST', '/api/requests-requisitions/reorder-proposals/generate', pharmToken, { facility_id: facilityId });
    assert.equal(genRes.status, 201);
    const propList = await requestJson(server, 'GET', '/api/requests-requisitions/reorder-proposals?status=pending', pharmToken);
    const prop = propList.body.data.find((p) => Number(p.drug_id) === otcDrugId);
    assert.ok(prop);
    const revRes = await requestJson(server, 'POST', `/api/requests-requisitions/reorder-proposals/${prop.id}/review`, adminToken, { decision: 'approve_to_pr' });
    assert.equal(revRes.status, 200);
    assert.equal(revRes.body.data.status, 'approved_to_pr');
    assert.ok(revRes.body.data.pr_id);
    createdIds.prs.push(revRes.body.data.pr_id);
  });
});
