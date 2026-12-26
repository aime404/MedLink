const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const { toCents, fromCents, generateCode, formatDateOnly } = require('../utils/money');
const { resolveAccountIdsByCodeTx } = require('./glPosting.service');

function resolveEffFacIds(facilityId = null, facilityIds = null) {
  if (Array.isArray(facilityIds)) return facilityIds.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  if (facilityId) {
    const n = Number(facilityId);
    return Number.isInteger(n) && n > 0 ? [n] : [];
  }
  return null;
}

function facInSql(col, effFacIds, params) {
  if (!Array.isArray(effFacIds)) return '';
  if (effFacIds.length === 0) return ' AND 1=0';
  params.push(...effFacIds);
  return ` AND ${col} IN (${effFacIds.map(() => '?').join(',')})`;
}

// ============================================================================
// 1. SUPPLIER MANAGEMENT (REUSING ap_vendors)
// ============================================================================

async function listSuppliers({ status = null, category = null } = {}) {
  const conds = [];
  const params = [];
  if (status) {
    conds.push('v.status = ?');
    params.push(status);
  }
  if (category) {
    conds.push('v.supplier_category = ?');
    params.push(category);
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const [rows] = await pool.execute(
    `SELECT v.*,
            (SELECT COUNT(*) FROM procurement_purchase_orders po WHERE po.vendor_id = v.id) AS po_count,
            (SELECT COALESCE(SUM(b.total_amount - b.paid_amount), 0) FROM ap_bills b WHERE b.vendor_id = v.id AND b.status IN ('approved','partial')) AS open_ap_balance
     FROM ap_vendors v
     ${where}
     ORDER BY v.name ASC`,
    params
  );
  return rows;
}

async function registerSupplier({ vendorCode = null, name, phone = null, email = null, taxId = null, supplierCategory = null, supportingDocRef = null, actorId, requestMeta = {} }) {
  const cleanName = String(name || '').trim();
  if (!cleanName) throw new AppError(400, 'Supplier name is required.', 'VALIDATION_ERROR');
  const code = String(vendorCode || generateCode('SUP')).trim().slice(0, 32);

  return withTransaction(async (conn) => {
    const [dup] = await conn.execute(`SELECT id FROM ap_vendors WHERE vendor_code = ? OR LOWER(name) = LOWER(?) LIMIT 1`, [code, cleanName]);
    if (dup.length > 0) throw new AppError(409, 'Supplier with this code or name already exists.', 'DUPLICATE_SUPPLIER');

    const [ins] = await conn.execute(
      `INSERT INTO ap_vendors (vendor_code, name, phone, email, tax_id, supplier_category, is_active, status, supporting_doc_ref, created_by)
       VALUES (?, ?, ?, ?, ?, ?, 1, 'active', ?, ?)`,
      [code, cleanName.slice(0, 120), phone || null, email || null, taxId || null, supplierCategory || null, supportingDocRef || null, actorId]
    );
    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'ap_vendors', recordId: ins.insertId, newValue: { vendor_code: code, name: cleanName }, ...requestMeta },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM ap_vendors WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

// ============================================================================
// 2. PURCHASE REQUESTS (PR)
// ============================================================================

async function listPurchaseRequests({ facilityId = null, facilityIds = null, departmentId = null, status = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const params = [];
  let where = 'WHERE 1=1';
  if (departmentId) {
    where += ' AND pr.department_id = ?';
    params.push(Number(departmentId));
  }
  if (status) {
    where += ' AND pr.status = ?';
    params.push(status);
  }
  where += facInSql('pr.facility_id', effFacIds, params);

  const [rows] = await pool.execute(
    `SELECT pr.*, f.name AS facility_name, d.name AS department_name, u_r.full_name AS requested_by_name, u_a.full_name AS approved_by_name
     FROM procurement_purchase_requests pr
     JOIN facilities f ON f.id = pr.facility_id
     LEFT JOIN departments d ON d.id = pr.department_id
     LEFT JOIN users u_r ON u_r.id = pr.requested_by
     LEFT JOIN users u_a ON u_a.id = pr.approved_by
     ${where}
     ORDER BY pr.id DESC`,
    params
  );
  return rows;
}

async function createPurchaseRequest({ facilityId, departmentId = null, priority = 'normal', justification, items = [], actorId, requestMeta = {} }) {
  if (!facilityId || !justification || !Array.isArray(items) || items.length === 0) {
    throw new AppError(400, 'facility_id, justification, and at least one item are required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const prNo = generateCode('PR');
    const [ins] = await conn.execute(
      `INSERT INTO procurement_purchase_requests (pr_no, facility_id, department_id, priority, justification, status, requested_by)
       VALUES (?, ?, ?, ?, ?, 'submitted', ?)`,
      [prNo, Number(facilityId), departmentId ? Number(departmentId) : null, priority, String(justification).trim().slice(0, 255), actorId]
    );
    for (const it of items) {
      if (!it.item_description || Number(it.quantity) <= 0) {
        throw new AppError(400, 'Each PR item requires item_description and quantity > 0.', 'VALIDATION_ERROR');
      }
      await conn.execute(
        `INSERT INTO procurement_purchase_request_items (pr_id, item_category, drug_id, consumable_item_id, item_description, quantity, estimated_unit_cost)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          ins.insertId, it.item_category || 'consumable', it.drug_id || null, it.consumable_item_id || null,
          String(it.item_description).trim().slice(0, 200), Number(it.quantity),
          it.estimated_unit_cost !== undefined && it.estimated_unit_cost !== null ? fromCents(toCents(it.estimated_unit_cost)) : null,
        ]
      );
    }
    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'procurement_purchase_requests', recordId: ins.insertId, newValue: { pr_no: prNo, facility_id: Number(facilityId) }, ...requestMeta },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM procurement_purchase_requests WHERE id = ?`, [ins.insertId]);
    const [itemRows] = await conn.execute(`SELECT * FROM procurement_purchase_request_items WHERE pr_id = ?`, [ins.insertId]);
    return { ...rows[0], items: itemRows };
  });
}

async function reviewPurchaseRequest({ prId, decision, decisionReason = null, actorId, requestMeta = {} }) {
  if (!['approved', 'rejected'].includes(decision)) {
    throw new AppError(400, 'decision must be approved or rejected.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM procurement_purchase_requests WHERE id = ? FOR UPDATE`, [prId]);
    if (rows.length === 0) throw new AppError(404, 'Purchase request not found.', 'PR_NOT_FOUND');
    const pr = rows[0];
    if (pr.status !== 'submitted') throw new AppError(409, `PR in status '${pr.status}' cannot be reviewed.`, 'INVALID_STATUS');
    if (Number(pr.requested_by) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: requester cannot approve their own purchase request.', 'SELF_APPROVAL_BLOCKED');
    }
    await conn.execute(
      `UPDATE procurement_purchase_requests SET status = ?, approved_by = ?, approved_at = NOW(), decision_reason = ? WHERE id = ?`,
      [decision, actorId, decisionReason || null, prId]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'procurement_purchase_requests', recordId: prId, newValue: { status: decision }, ...requestMeta },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM procurement_purchase_requests WHERE id = ?`, [prId]);
    return updated[0];
  });
}

// ============================================================================
// 3. PURCHASE ORDERS (PO)
// ============================================================================

async function listPurchaseOrders({ facilityId = null, facilityIds = null, status = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const params = [];
  let where = 'WHERE 1=1';
  if (status) {
    where += ' AND po.status = ?';
    params.push(status);
  }
  where += facInSql('po.facility_id', effFacIds, params);

  const [rows] = await pool.execute(
    `SELECT po.*, v.name AS vendor_name, f.name AS facility_name
     FROM procurement_purchase_orders po
     JOIN ap_vendors v ON v.id = po.vendor_id
     JOIN facilities f ON f.id = po.facility_id
     ${where}
     ORDER BY po.id DESC`,
    params
  );
  return rows;
}

async function getPurchaseOrderDetail(poId) {
  const [rows] = await pool.execute(
    `SELECT po.*, v.name AS vendor_name FROM procurement_purchase_orders po JOIN ap_vendors v ON v.id = po.vendor_id WHERE po.id = ?`,
    [poId]
  );
  if (rows.length === 0) throw new AppError(404, 'Purchase order not found.', 'PO_NOT_FOUND');
  const [items] = await pool.execute(`SELECT * FROM procurement_purchase_order_items WHERE po_id = ? ORDER BY id ASC`, [poId]);
  return { ...rows[0], items };
}

async function createPurchaseOrder({
  prId = null,
  vendorId,
  facilityId,
  storeId = null,
  orderDate = null,
  expectedDeliveryDate = null,
  deliveryAddress = null,
  paymentTerms = null,
  items = [],
  actorId,
  requestMeta = {},
}) {
  if (!vendorId || !facilityId || !Array.isArray(items) || items.length === 0) {
    throw new AppError(400, 'vendor_id, facility_id, and at least one item are required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [vRows] = await conn.execute(`SELECT id FROM ap_vendors WHERE id = ? AND is_active = 1`, [vendorId]);
    if (vRows.length === 0) throw new AppError(404, 'Active supplier not found.', 'SUPPLIER_NOT_FOUND');

    if (prId) {
      const [prRows] = await conn.execute(`SELECT id, status FROM procurement_purchase_requests WHERE id = ? FOR UPDATE`, [prId]);
      if (prRows.length === 0) throw new AppError(404, 'Purchase request not found.', 'PR_NOT_FOUND');
      if (prRows[0].status !== 'approved') throw new AppError(409, 'Only approved purchase requests can generate POs.', 'PR_NOT_APPROVED');
      await conn.execute(`UPDATE procurement_purchase_requests SET status = 'converted' WHERE id = ?`, [prId]);
    }

    let totalCents = 0;
    for (const it of items) {
      const qty = Number(it.ordered_qty || it.quantity || 0);
      const uCents = toCents(it.unit_cost || 0);
      if (!it.item_description || qty <= 0 || uCents <= 0) {
        throw new AppError(400, 'Each PO item requires item_description, ordered_qty > 0, and unit_cost > 0.', 'VALIDATION_ERROR');
      }
      totalCents += qty * uCents;
    }

    const poNo = generateCode('PO');
    const [ins] = await conn.execute(
      `INSERT INTO procurement_purchase_orders
         (po_no, pr_id, vendor_id, facility_id, store_id, order_date, expected_delivery_date, delivery_address, payment_terms, total_amount, status, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?)`,
      [
        poNo, prId || null, Number(vendorId), Number(facilityId), storeId || null,
        formatDateOnly(orderDate) || new Date().toISOString().slice(0, 10), formatDateOnly(expectedDeliveryDate),
        deliveryAddress || null, paymentTerms || null, fromCents(totalCents), actorId,
      ]
    );

    for (const it of items) {
      const qty = Number(it.ordered_qty || it.quantity);
      const uCents = toCents(it.unit_cost);
      await conn.execute(
        `INSERT INTO procurement_purchase_order_items
           (po_id, item_category, drug_id, consumable_item_id, item_description, ordered_qty, received_qty, unit_cost, line_total)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        [ins.insertId, it.item_category || 'consumable', it.drug_id || null, it.consumable_item_id || null, String(it.item_description).slice(0, 200), qty, fromCents(uCents), fromCents(qty * uCents)]
      );
    }

    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'procurement_purchase_orders', recordId: ins.insertId, newValue: { po_no: poNo, total_amount: fromCents(totalCents) }, ...requestMeta },
      conn
    );
    return ins.insertId;
  }).then((id) => getPurchaseOrderDetail(id));
}

async function approvePurchaseOrder({ poId, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM procurement_purchase_orders WHERE id = ? FOR UPDATE`, [poId]);
    if (rows.length === 0) throw new AppError(404, 'Purchase order not found.', 'PO_NOT_FOUND');
    const po = rows[0];
    if (po.status !== 'draft') throw new AppError(409, `PO in status '${po.status}' cannot be approved.`, 'INVALID_STATUS');
    if (Number(po.created_by) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: PO creator cannot approve their own purchase order.', 'SELF_APPROVAL_BLOCKED');
    }

    // Approved PO does NOT become an expense or GL liability yet!
    await conn.execute(`UPDATE procurement_purchase_orders SET status = 'approved', approved_by = ?, approved_at = NOW() WHERE id = ?`, [actorId, poId]);
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'procurement_purchase_orders', recordId: poId, newValue: { status: 'approved' }, ...requestMeta },
      conn
    );
    return getPurchaseOrderDetail(poId);
  });
}

// ============================================================================
// 4. GOODS RECEIVED NOTES (GRN) -> INVENTORY & AP BILL INTEGRATION
// ============================================================================

async function listGrns({ facilityId = null, facilityIds = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const params = [];
  const facSql = facInSql('g.facility_id', effFacIds, params);
  const [rows] = await pool.execute(
    `SELECT g.*, po.po_no, v.name AS vendor_name, u.full_name AS received_by_name
     FROM procurement_grns g
     JOIN procurement_purchase_orders po ON po.id = g.po_id
     JOIN ap_vendors v ON v.id = po.vendor_id
     LEFT JOIN users u ON u.id = g.received_by
     WHERE 1=1${facSql}
     ORDER BY g.id DESC`,
    params
  );
  return rows;
}

async function recordGrn({ poId, receivedDate = null, referenceNo, notes = null, items = [], actorId, requestMeta = {} }) {
  if (!poId || !referenceNo || !Array.isArray(items) || items.length === 0) {
    throw new AppError(400, 'po_id, reference_no, and received items are required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [poRows] = await conn.execute(`SELECT * FROM procurement_purchase_orders WHERE id = ? FOR UPDATE`, [poId]);
    if (poRows.length === 0) throw new AppError(404, 'Purchase order not found.', 'PO_NOT_FOUND');
    const po = poRows[0];
    if (!['approved', 'partially_received'].includes(po.status)) {
      throw new AppError(409, `PO in status '${po.status}' cannot receive goods.`, 'INVALID_PO_STATUS');
    }

    const grnNo = generateCode('GRN');
    const rDate = formatDateOnly(receivedDate) || new Date().toISOString().slice(0, 10);
    let grnIns;
    try {
      [grnIns] = await conn.execute(
        `INSERT INTO procurement_grns (grn_no, po_id, facility_id, store_id, received_date, received_by, reference_no, notes, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'recorded')`,
        [grnNo, poId, po.facility_id, po.store_id || null, rDate, actorId, String(referenceNo).trim().slice(0, 80), notes || null]
      );
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY') {
        throw new AppError(409, 'Duplicate GRN reference for this purchase order.', 'DUPLICATE_GRN');
      }
      throw err;
    }
    const grnId = grnIns.insertId;

    for (const ln of items) {
      const poItemId = Number(ln.po_item_id);
      const recQty = Number(ln.received_qty || 0);
      const rejQty = Number(ln.rejected_qty || 0);
      const dmgQty = Number(ln.damaged_qty || 0);
      if (recQty < 0 || rejQty < 0 || dmgQty < 0 || recQty + rejQty + dmgQty <= 0) {
        throw new AppError(400, 'Invalid received/rejected/damaged quantities.', 'VALIDATION_ERROR');
      }

      const [poiRows] = await conn.execute(`SELECT * FROM procurement_purchase_order_items WHERE id = ? AND po_id = ? FOR UPDATE`, [poItemId, poId]);
      if (poiRows.length === 0) throw new AppError(404, `PO item #${poItemId} not found.`, 'PO_ITEM_NOT_FOUND');
      const poi = poiRows[0];
      if (Number(poi.received_qty) + recQty > Number(poi.ordered_qty)) {
        throw new AppError(409, `Received quantity exceeds ordered quantity for "${poi.item_description}".`, 'OVER_RECEIPT_BLOCKED');
      }

      await conn.execute(`UPDATE procurement_purchase_order_items SET received_qty = received_qty + ? WHERE id = ?`, [recQty, poItemId]);

      let valEvId = null;
      if (recQty > 0) {
        if (poi.drug_id) {
          const [dRows] = await conn.execute(`SELECT stock_qty FROM drugs WHERE id = ? FOR UPDATE`, [poi.drug_id]);
          const newBal = Number(dRows[0]?.stock_qty || 0) + recQty;
          await conn.execute(`UPDATE drugs SET stock_qty = ?, unit_cost = ? WHERE id = ?`, [newBal, poi.unit_cost, poi.drug_id]);
          await conn.execute(
            `INSERT INTO drug_stock_movements (drug_id, movement_type, quantity_delta, balance_after, reference_type, reference_id, reason, performed_by)
             VALUES (?, 'restock', ?, ?, 'procurement_grn', ?, ?, ?)`,
            [poi.drug_id, recQty, newBal, grnId, `GRN ${grnNo}`, actorId]
          );
        } else if (poi.consumable_item_id) {
          const [cRows] = await conn.execute(`SELECT stock_qty, reserved_qty FROM consumable_items WHERE id = ? FOR UPDATE`, [poi.consumable_item_id]);
          const newBal = Number(cRows[0]?.stock_qty || 0) + recQty;
          await conn.execute(`UPDATE consumable_items SET stock_qty = ?, unit_cost = ? WHERE id = ?`, [newBal, poi.unit_cost, poi.consumable_item_id]);
          await conn.execute(
            `INSERT INTO consumable_stock_movements (consumable_item_id, store_id, movement_type, quantity_delta, reserved_delta, balance_after, reserved_after, reference_type, reference_id, reason, performed_by)
             VALUES (?, ?, 'restock', ?, 0, ?, ?, 'procurement_grn', ?, ?, ?)`,
            [poi.consumable_item_id, po.store_id || null, recQty, newBal, Number(cRows[0]?.reserved_qty || 0), grnId, `GRN ${grnNo}`, actorId]
          );
        }

        if (['medicine', 'lab_reagent', 'medical_supply', 'consumable'].includes(poi.item_category)) {
          const totalCostCents = recQty * toCents(poi.unit_cost);
          const [veIns] = await conn.execute(
            `INSERT INTO inventory_valuation_events
               (facility_id, store_id, item_category, drug_id, consumable_item_id, event_type, reference_type, reference_id, quantity_delta, unit_cost, total_cost_delta, status, reason, performed_by)
             VALUES (?, ?, ?, ?, ?, 'purchase_receipt', 'procurement_grn_item', ?, ?, ?, ?, 'pending_approval', ?, ?)`,
            [po.facility_id, po.store_id || null, poi.item_category, poi.drug_id || null, poi.consumable_item_id || null, poItemId * 100000 + grnId, recQty, poi.unit_cost, fromCents(totalCostCents), `GRN ${grnNo}: ${poi.item_description}`, actorId]
          );
          valEvId = veIns.insertId;
        }
      }

      await conn.execute(
        `INSERT INTO procurement_grn_items (grn_id, po_item_id, received_qty, rejected_qty, damaged_qty, unit_cost, valuation_event_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [grnId, poItemId, recQty, rejQty, dmgQty, poi.unit_cost, valEvId]
      );
    }

    const [[remRow]] = await conn.execute(
      `SELECT SUM(ordered_qty - received_qty) AS rem_qty FROM procurement_purchase_order_items WHERE po_id = ?`,
      [poId]
    );
    const newPoStatus = Number(remRow?.rem_qty || 0) === 0 ? 'received' : 'partially_received';
    await conn.execute(`UPDATE procurement_purchase_orders SET status = ? WHERE id = ?`, [newPoStatus, poId]);

    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'procurement_grns', recordId: grnId, newValue: { grn_no: grnNo, po_id: poId, po_status: newPoStatus }, ...requestMeta },
      conn
    );
    const [grnRows] = await conn.execute(`SELECT * FROM procurement_grns WHERE id = ?`, [grnId]);
    const [grnItems] = await conn.execute(`SELECT * FROM procurement_grn_items WHERE grn_id = ?`, [grnId]);
    return { ...grnRows[0], items: grnItems, po_status: newPoStatus };
  });
}

async function createApBillFromGrn({ grnId, billDate = null, dueDate = null, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [gRows] = await conn.execute(`SELECT * FROM procurement_grns WHERE id = ? FOR UPDATE`, [grnId]);
    if (gRows.length === 0) throw new AppError(404, 'GRN not found.', 'GRN_NOT_FOUND');
    const grn = gRows[0];
    if (grn.ap_bill_id || grn.status === 'invoiced') {
      throw new AppError(409, 'An AP bill has already been created for this GRN.', 'DUPLICATE_GRN_INVOICE');
    }

    const [poRows] = await conn.execute(`SELECT * FROM procurement_purchase_orders WHERE id = ?`, [grn.po_id]);
    const po = poRows[0];
    const [gItems] = await conn.execute(`SELECT * FROM procurement_grn_items WHERE grn_id = ?`, [grnId]);
    let totalCents = 0;
    for (const gi of gItems) {
      totalCents += Number(gi.received_qty) * toCents(gi.unit_cost);
    }
    if (totalCents <= 0) throw new AppError(400, 'GRN has zero received value.', 'VALIDATION_ERROR');

    const map = await resolveAccountIdsByCodeTx(conn, ['1200', '5020']);
    const expAcctId = map?.['1200'] || map?.['5020'];
    const billNo = generateCode('BILL');
    const bDate = formatDateOnly(billDate) || formatDateOnly(grn.received_date);
    const dDate = formatDateOnly(dueDate) || bDate;

    const [bIns] = await conn.execute(
      `INSERT INTO ap_bills (bill_no, vendor_id, facility_id, bill_date, due_date, expense_account_id, description, total_amount, paid_amount, status, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0.00, 'pending_approval', ?)`,
      [billNo, po.vendor_id, grn.facility_id, bDate, dDate, expAcctId, `Supplier Invoice for ${grn.grn_no} (${po.po_no})`, fromCents(totalCents), actorId]
    );

    await conn.execute(`UPDATE procurement_grns SET status = 'invoiced', ap_bill_id = ? WHERE id = ?`, [bIns.insertId, grnId]);
    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'ap_bills', recordId: bIns.insertId, newValue: { bill_no: billNo, grn_id: grnId, total_amount: fromCents(totalCents) }, ...requestMeta },
      conn
    );
    const [billRows] = await conn.execute(`SELECT * FROM ap_bills WHERE id = ?`, [bIns.insertId]);
    return billRows[0];
  });
}

module.exports = {
  listSuppliers,
  registerSupplier,
  listPurchaseRequests,
  createPurchaseRequest,
  reviewPurchaseRequest,
  listPurchaseOrders,
  getPurchaseOrderDetail,
  createPurchaseOrder,
  approvePurchaseOrder,
  listGrns,
  recordGrn,
  createApBillFromGrn,
};
