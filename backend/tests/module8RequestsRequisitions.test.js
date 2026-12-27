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
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, json, text };
}

test('MEDLINK Module 8 — Internal Requests, Stock Fulfilment, Requisitions, PO & GRN (medlink_test)', async () => {
  const [[dbRow]] = await pool.execute('SELECT DATABASE() AS db');
  assert.equal(dbRow.db, 'medlink_test', 'Tests MUST run exclusively against medlink_test');

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const suffix = Date.now();
  const hash = bcrypt.hashSync('Password123!', 4);

  const createdFacilityIds = [];
  const createdDeptIds = [];
  const createdStoreIds = [];
  const createdServiceIds = [];
  const createdConsumableIds = [];
  const createdVendorIds = [];
  const createdUserIds = [];
  const createdRequestIds = [];
  const createdPrIds = [];
  const createdPoIds = [];
  const createdGrnIds = [];

  try {
    const [fA] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`M8A-${suffix}`, `M8 Facility A ${suffix}`]
    );
    const [fB] = await pool.execute(
      `INSERT INTO facilities (code, name, facility_type, is_active) VALUES (?, ?, 'hospital', 1)`,
      [`M8B-${suffix}`, `M8 Facility B ${suffix}`]
    );
    const facA = fA.insertId;
    const facB = fB.insertId;
    createdFacilityIds.push(facA, facB);

    const [dA] = await pool.execute(`INSERT INTO departments (name, facility_id, is_active) VALUES (?, ?, 1)`, [`M8 ICU A ${suffix}`, facA]);
    const deptA = dA.insertId;
    createdDeptIds.push(deptA);

    const [stA] = await pool.execute(`INSERT INTO stores (facility_id, code, name, store_type, is_active) VALUES (?, ?, ?, 'main', 1)`, [facA, `M8ST-${suffix}`, `M8 Main Store ${suffix}`]);
    const storeA = stA.insertId;
    createdStoreIds.push(storeA);

    const [srvRes] = await pool.execute(
      `INSERT INTO services (rhic_code, name, service_type, is_active, facility_id) VALUES (?, ?, 'consumable', 1, ?)`,
      [`M8-CON-${suffix}`, `M8 Sterile Gloves ${suffix}`, facA]
    );
    const srvId = srvRes.insertId;
    createdServiceIds.push(srvId);

    const [ciRes] = await pool.execute(
      `INSERT INTO consumable_items (store_id, service_id, item_code, name, unit_of_measure, stock_qty, reserved_qty, unit_cost, reorder_level, is_active)
       VALUES (?, ?, ?, ?, 'box', 10, 0, 5000.00, 5, 1)`,
      [storeA, srvId, `M8CI-${suffix}`, `Sterile Gloves Box ${suffix}`]
    );
    const ciId = ciRes.insertId;
    createdConsumableIds.push(ciId);

    const [roleRows] = await pool.execute(
      `SELECT id, name FROM roles WHERE name IN ('nurse', 'department_head', 'main_storekeeper', 'director_of_finance', 'procurement_officer', 'managing_director')`
    );
    const roleMap = Object.fromEntries(roleRows.map((r) => [r.name, r.id]));

    const createUser = async (tag, roleName, facId) => {
      const email = `m8_${tag}_${suffix}@medlink.test`;
      const [uRes] = await pool.execute(
        `INSERT INTO users (full_name, email, password_hash, primary_facility_id, is_active, account_status, user_type)
         VALUES (?, ?, ?, ?, 1, 'active', 'staff')`,
        [`M8 ${tag} ${suffix}`, email, hash, facId]
      );
      const uid = uRes.insertId;
      createdUserIds.push(uid);
      await pool.execute(
        `INSERT INTO user_roles (user_id, role_id, facility_id, scope_type, is_active)
         VALUES (?, ?, ?, 'facility', 1)`,
        [uid, roleMap[roleName], facId]
      );
      const jti = crypto.randomUUID();
      await pool.execute(
        `INSERT INTO user_sessions (jti, user_id, last_activity_at, idle_expires_at, absolute_expires_at, status)
         VALUES (?, ?, NOW(), DATE_ADD(NOW(), INTERVAL 2 HOUR), DATE_ADD(NOW(), INTERVAL 8 HOUR), 'active')`,
        [jti, uid]
      );
      return { id: uid, email, token: makeToken(uid, email, roleName, jti) };
    };

    const nurseA = await createUser('nurseA', 'nurse', facA);
    const hodA = await createUser('hodA', 'department_head', facA);
    const hodB = await createUser('hodB', 'department_head', facB);
    const storeAUser = await createUser('storeA', 'main_storekeeper', facA);
    const dofA = await createUser('dofA', 'director_of_finance', facA);
    const procA = await createUser('procA', 'procurement_officer', facA);
    const mdA = await createUser('mdA', 'managing_director', facA);

    const [vRes] = await pool.execute(
      `INSERT INTO ap_vendors (vendor_code, name, is_active, status, created_by) VALUES (?, ?, 1, 'active', ?)`,
      [`M8V-${suffix}`, `M8 Medical Supplier ${suffix}`, procA.id]
    );
    const vendorId = vRes.insertId;
    createdVendorIds.push(vendorId);

    // 1. Draft multi-item request -> submit -> HoD self-approval blocked -> cross-facility blocked -> HoD approves
    const draftRes = await request(baseUrl, 'POST', '/api/requests-requisitions/requests', {
      token: hodA.token,
      body: {
        facility_id: facA,
        department_id: deptA,
        purpose: 'Monthly ICU gloves & gauze restock',
        submit_immediately: false,
        items: [
          { item_name: `Sterile Gloves Box ${suffix}`, item_category: 'medical_supply', consumable_item_id: ciId, unit_of_measure: 'box', quantity_requested: 25 },
          { item_name: 'Gauze Pack', item_category: 'medical_supply', unit_of_measure: 'pack', quantity_requested: 10 },
        ],
      },
    });
    assert.equal(draftRes.status, 201, draftRes.text);
    const reqId = draftRes.json.data.id;
    createdRequestIds.push(reqId);
    assert.equal(draftRes.json.data.status, 'draft');

    // Submit by owner
    const subRes = await request(baseUrl, 'POST', `/api/requests-requisitions/requests/${reqId}/submit`, { token: hodA.token });
    assert.equal(subRes.status, 200);
    assert.equal(subRes.json.data.status, 'pending_approval');

    // Self-approval rejected (403 SELF_APPROVAL_FORBIDDEN)
    const selfApp = await request(baseUrl, 'POST', `/api/requests-requisitions/requests/${reqId}/review`, {
      token: hodA.token,
      body: { action: 'approve' },
    });
    assert.equal(selfApp.status, 403);
    assert.equal(selfApp.json.error.code, 'SELF_APPROVAL_FORBIDDEN');

    // Cross-facility approval rejected (403)
    assert.equal((await request(baseUrl, 'POST', `/api/requests-requisitions/requests/${reqId}/review`, {
      token: hodB.token,
      body: { action: 'approve' },
    })).status, 403);

    // Nurse cannot approve (403)
    assert.equal((await request(baseUrl, 'POST', `/api/requests-requisitions/requests/${reqId}/review`, {
      token: nurseA.token,
      body: { action: 'approve' },
    })).status, 403);

    // MD approves request
    const appRes = await request(baseUrl, 'POST', `/api/requests-requisitions/requests/${reqId}/review`, {
      token: mdA.token,
      body: { action: 'approve', reason: 'Approved for ICU' },
    });
    assert.equal(appRes.status, 200);
    assert.equal(appRes.json.data.status, 'approved');

    const glovesItem = appRes.json.data.items.find((i) => i.consumable_item_id === ciId);
    const gauzeItem = appRes.json.data.items.find((i) => !i.consumable_item_id);

    // 2. Storekeeper stock fulfilment: cannot over-issue (>10 in stock -> 409 INSUFFICIENT_STOCK), partial issue (10 boxes) succeeds, duplicate idempotency key rejected (409)
    const overIssue = await request(baseUrl, 'POST', `/api/requests-requisitions/requests/${reqId}/fulfill`, {
      token: storeAUser.token,
      body: {
        idempotency_key: `ful-over-${suffix}`,
        lines: [{ request_item_id: glovesItem.id, issue_qty: 15, store_id: storeA }],
      },
    });
    assert.equal(overIssue.status, 409);

    const partialFul = await request(baseUrl, 'POST', `/api/requests-requisitions/requests/${reqId}/fulfill`, {
      token: storeAUser.token,
      body: {
        idempotency_key: `ful-1-${suffix}`,
        notes: 'Issued all 10 available boxes; 15 boxes short',
        lines: [
          { request_item_id: glovesItem.id, issue_qty: 10, store_id: storeA },
          { request_item_id: gauzeItem.id, issue_qty: 0 },
        ],
      },
    });
    assert.equal(partialFul.status, 200, partialFul.text);
    assert.equal(partialFul.json.data.status, 'partially_fulfilled');
    const updatedGloves = partialFul.json.data.items.find((i) => i.id === glovesItem.id);
    assert.equal(updatedGloves.quantity_issued, 10);
    assert.equal(updatedGloves.quantity_shortage, 15);

    // Duplicate fulfilment rejected (409)
    assert.equal((await request(baseUrl, 'POST', `/api/requests-requisitions/requests/${reqId}/fulfill`, {
      token: storeAUser.token,
      body: { idempotency_key: `ful-1-${suffix}`, lines: [{ request_item_id: glovesItem.id, issue_qty: 0 }] },
    })).status, 409);

    // 3. Create shortage requisition -> duplicate requisition prevented -> Finance review -> Procurement review -> MD approval
    const prRes = await request(baseUrl, 'POST', `/api/requests-requisitions/requests/${reqId}/requisition`, {
      token: storeAUser.token,
      body: { priority: 'high', justification: 'ICU gloves shortage' },
    });
    assert.equal(prRes.status, 201, prRes.text);
    const prId = prRes.json.data.id;
    createdPrIds.push(prId);

    assert.equal((await request(baseUrl, 'POST', `/api/requests-requisitions/requests/${reqId}/requisition`, {
      token: storeAUser.token,
      body: { justification: 'Duplicate' },
    })).status, 409);

    // Finance review (budget_unavailable blocks MD approval -> then reviewed allows MD approval)
    await request(baseUrl, 'POST', `/api/requests-requisitions/requisitions/${prId}/finance-review`, {
      token: dofA.token,
      body: { status: 'budget_unavailable', notes: 'Pending budget reallocation' },
    });
    assert.equal((await request(baseUrl, 'POST', `/api/requests-requisitions/requisitions/${prId}/approve`, {
      token: mdA.token,
      body: { decision: 'approved' },
    })).status, 409);

    await request(baseUrl, 'POST', `/api/requests-requisitions/requisitions/${prId}/finance-review`, {
      token: dofA.token,
      body: { status: 'reviewed', notes: 'Budget confirmed' },
    });
    await request(baseUrl, 'POST', `/api/requests-requisitions/requisitions/${prId}/procurement-review`, {
      token: procA.token,
      body: { notes: 'Vendor quotes verified' },
    });
    const mdPrApp = await request(baseUrl, 'POST', `/api/requests-requisitions/requisitions/${prId}/approve`, {
      token: mdA.token,
      body: { decision: 'approved', reason: 'MD approved shortage requisition' },
    });
    assert.equal(mdPrApp.status, 200);
    assert.equal(mdPrApp.json.data.status, 'approved');

    // 4. PO preparation, MD authorization, supplier tracking & GRN receipt
    const poRes = await request(baseUrl, 'POST', '/api/procurement/purchase-orders', {
      token: procA.token,
      body: {
        pr_id: prId,
        vendor_id: vendorId,
        facility_id: facA,
        store_id: storeA,
        order_date: new Date().toISOString().slice(0, 10),
        expected_delivery_date: new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10),
        items: [{ item_category: 'consumable', consumable_item_id: ciId, item_description: `Sterile Gloves Box ${suffix}`, ordered_qty: 15, unit_cost: 5000 }],
      },
    });
    assert.equal(poRes.status, 201, poRes.text);
    const poId = poRes.json.data.id;
    createdPoIds.push(poId);
    const poItemId = poRes.json.data.items[0].id;

    // Cannot send PO before approval (409)
    assert.equal((await request(baseUrl, 'PATCH', `/api/requests-requisitions/purchase-orders/${poId}/supplier-status`, {
      token: procA.token,
      body: { supplier_status: 'sent' },
    })).status, 409);

    await request(baseUrl, 'POST', `/api/procurement/purchase-orders/${poId}/approve`, { token: mdA.token, body: {} });
    const sentPo = await request(baseUrl, 'PATCH', `/api/requests-requisitions/purchase-orders/${poId}/supplier-status`, {
      token: procA.token,
      body: { supplier_status: 'sent', supplier_notes: 'Emailed to supplier' },
    });
    assert.equal(sentPo.status, 200);
    assert.equal(sentPo.json.data.supplier_status, 'sent');

    // Record GRN -> stock updates from 0 to 15
    const grnRes = await request(baseUrl, 'POST', '/api/procurement/grns', {
      token: storeAUser.token,
      body: {
        po_id: poId,
        received_date: new Date().toISOString().slice(0, 10),
        reference_no: `GRN-M8-${suffix}`,
        items: [{ po_item_id: poItemId, received_qty: 15, unit_cost: 5000 }],
      },
    });
    assert.equal(grnRes.status, 201, grnRes.text);
    createdGrnIds.push(grnRes.json.data.id);

    const [[ciAfter]] = await pool.execute(`SELECT stock_qty FROM consumable_items WHERE id = ?`, [ciId]);
    assert.equal(Number(ciAfter.stock_qty), 15);

    // 5. Centralized Dashboard
    const dashRes = await request(baseUrl, 'GET', `/api/requests-requisitions/dashboard?facility_id=${facA}`, { token: mdA.token });
    assert.equal(dashRes.status, 200);
    assert.ok(dashRes.json.data.internal_requests_by_status.length >= 1);
    assert.ok(dashRes.json.data.stock_shortages.length >= 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));

    if (createdGrnIds.length) {
      const gph = createdGrnIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM procurement_grn_items WHERE grn_id IN (${gph})`, createdGrnIds);
      await pool.execute(`DELETE FROM procurement_grns WHERE id IN (${gph})`, createdGrnIds);
    }
    if (createdPoIds.length) {
      const poph = createdPoIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM procurement_purchase_order_items WHERE po_id IN (${poph})`, createdPoIds);
      await pool.execute(`DELETE FROM procurement_purchase_orders WHERE id IN (${poph})`, createdPoIds);
    }
    if (createdPrIds.length) {
      const prph = createdPrIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM procurement_purchase_request_items WHERE pr_id IN (${prph})`, createdPrIds);
      await pool.execute(`DELETE FROM procurement_purchase_requests WHERE id IN (${prph})`, createdPrIds);
    }
    if (createdRequestIds.length) {
      const rph = createdRequestIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM internal_request_events WHERE request_id IN (${rph})`, createdRequestIds);
      await pool.execute(`DELETE FROM internal_supply_fulfillments WHERE request_id IN (${rph})`, createdRequestIds);
      await pool.execute(`DELETE FROM internal_supply_request_items WHERE request_id IN (${rph})`, createdRequestIds);
      await pool.execute(`DELETE FROM internal_supply_requests WHERE id IN (${rph})`, createdRequestIds);
    }
    if (createdConsumableIds.length) {
      const cph = createdConsumableIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM inventory_valuation_events WHERE consumable_item_id IN (${cph})`, createdConsumableIds);
      await pool.execute(`DELETE FROM consumable_stock_movements WHERE consumable_item_id IN (${cph})`, createdConsumableIds);
      await pool.execute(`DELETE FROM consumable_items WHERE id IN (${cph})`, createdConsumableIds);
    }
    if (createdServiceIds.length) {
      await pool.execute(`DELETE FROM services WHERE id IN (${createdServiceIds.map(() => '?').join(',')})`, createdServiceIds);
    }
    if (createdStoreIds.length) {
      await pool.execute(`DELETE FROM stores WHERE id IN (${createdStoreIds.map(() => '?').join(',')})`, createdStoreIds);
    }
    if (createdVendorIds.length) {
      await pool.execute(`DELETE FROM ap_vendors WHERE id IN (${createdVendorIds.map(() => '?').join(',')})`, createdVendorIds);
    }
    if (createdUserIds.length) {
      const uph = createdUserIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM notifications WHERE recipient_user_id IN (${uph})`, createdUserIds);
      await pool.execute(`DELETE FROM audit_logs WHERE user_id IN (${uph})`, createdUserIds);
      await pool.execute(`DELETE FROM user_sessions WHERE user_id IN (${uph})`, createdUserIds);
      await pool.execute(`DELETE FROM user_roles WHERE user_id IN (${uph})`, createdUserIds);
      await pool.execute(`DELETE FROM users WHERE id IN (${uph})`, createdUserIds);
    }
    if (createdDeptIds.length) {
      await pool.execute(`DELETE FROM departments WHERE id IN (${createdDeptIds.map(() => '?').join(',')})`, createdDeptIds);
    }
    if (createdFacilityIds.length) {
      const fph = createdFacilityIds.map(() => '?').join(',');
      await pool.execute(`DELETE FROM notifications WHERE facility_id IN (${fph})`, createdFacilityIds);
      await pool.execute(`DELETE FROM facilities WHERE id IN (${fph})`, createdFacilityIds);
    }
  }
});
