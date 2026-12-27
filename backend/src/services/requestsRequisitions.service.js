const crypto = require('node:crypto');
const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const { generateCode, toCents, fromCents } = require('../utils/money');
const procurementSvc = require('./procurement.service');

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

async function notifyRoleUsersTx(conn, { facilityId, roleNames = [], title, message, sourceTable, sourceId, eventKeyPrefix }) {
  if (!roleNames.length) return;
  const [users] = await conn.execute(
    `SELECT DISTINCT u.id
     FROM users u
     JOIN user_roles ur ON ur.user_id = u.id AND ur.is_active = 1
     JOIN roles r ON r.id = ur.role_id
     WHERE u.is_active = 1
       AND r.name IN (${roleNames.map(() => '?').join(',')})
       AND (ur.facility_id IS NULL OR ur.facility_id = ?)`,
    [...roleNames, Number(facilityId)]
  );
  for (const u of users) {
    await conn.execute(
      `INSERT IGNORE INTO notifications
         (facility_id, recipient_user_id, category, severity, title, message, source_module, source_table, source_id, action_url, event_key, is_mandatory)
       VALUES (?, ?, 'procurement', 'medium', ?, ?, 'requests_requisitions', ?, ?, '/requests-requisitions', ?, 1)`,
      [
        Number(facilityId),
        u.id,
        String(title).slice(0, 180),
        String(message).slice(0, 500),
        sourceTable,
        sourceId,
        `${eventKeyPrefix}:u:${u.id}`,
      ]
    );
  }
}

async function createInternalRequest({
  facilityId,
  departmentId,
  purpose,
  requiredDate = null,
  comments = null,
  items = [],
  submitImmediately = false,
  actorId,
  facilityIds = null,
}) {
  if (!facilityId || !departmentId || !purpose || !Array.isArray(items) || items.length === 0) {
    throw new AppError(400, 'facility_id, department_id, purpose, and at least one item are required.', 'VALIDATION_ERROR');
  }
  const effFac = resolveEffFacIds(null, facilityIds);
  if (Array.isArray(effFac) && !effFac.includes(Number(facilityId))) {
    throw new AppError(403, 'Access denied: cannot create request for an unauthorized facility.', 'FORBIDDEN');
  }

  for (const it of items) {
    if (!it.item_name || Number(it.quantity_requested) <= 0) {
      throw new AppError(400, 'Each request item requires item_name and quantity_requested > 0.', 'VALIDATION_ERROR');
    }
  }

  return withTransaction(async (conn) => {
    const [[dept]] = await conn.execute(`SELECT id, facility_id FROM departments WHERE id = ? LIMIT 1`, [Number(departmentId)]);
    if (!dept || Number(dept.facility_id) !== Number(facilityId)) {
      throw new AppError(400, 'Department does not belong to the specified facility.', 'INVALID_DEPARTMENT');
    }

    const requestNo = generateCode('REQ');
    const initialStatus = submitImmediately ? 'pending_approval' : 'draft';
    const [ins] = await conn.execute(
      `INSERT INTO internal_supply_requests
         (request_no, facility_id, department_id, requested_by, status, purpose, required_date, comments)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        requestNo,
        Number(facilityId),
        Number(departmentId),
        actorId,
        initialStatus,
        String(purpose).trim().slice(0, 255),
        requiredDate || null,
        comments ? String(comments).trim() : null,
      ]
    );
    const requestId = ins.insertId;

    for (const it of items) {
      await conn.execute(
        `INSERT INTO internal_supply_request_items
           (request_id, item_category, consumable_item_id, drug_id, item_name, unit_of_measure, quantity_requested, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          requestId,
          it.item_category || 'medical_supply',
          it.consumable_item_id ? Number(it.consumable_item_id) : null,
          it.drug_id ? Number(it.drug_id) : null,
          String(it.item_name).trim().slice(0, 180),
          String(it.unit_of_measure || 'unit').slice(0, 32),
          Number(it.quantity_requested),
          it.notes ? String(it.notes).slice(0, 255) : null,
        ]
      );
    }

    await conn.execute(
      `INSERT INTO internal_request_events (request_id, previous_status, new_status, actor_user_id, note)
       VALUES (?, NULL, ?, ?, ?)`,
      [requestId, initialStatus, actorId, submitImmediately ? 'Created and submitted for approval' : 'Draft created']
    );

    if (submitImmediately) {
      await notifyRoleUsersTx(conn, {
        facilityId,
        roleNames: ['department_head', 'clinical_director'],
        title: 'Internal Supply Request Pending Approval',
        message: `Request ${requestNo} requires departmental approval.`,
        sourceTable: 'internal_supply_requests',
        sourceId: requestId,
        eventKeyPrefix: `isr_sub:${requestId}`,
      });
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'internal_supply_requests',
        recordId: requestId,
        newValue: { request_no: requestNo, facility_id: Number(facilityId), department_id: Number(departmentId), status: initialStatus, item_count: items.length },
        reason: 'Created internal supply request',
      },
      conn
    );

    return getInternalRequestByIdTx(conn, requestId);
  });
}

async function getInternalRequestByIdTx(conn, requestId) {
  const [[reqRow]] = await conn.execute(
    `SELECT r.*, f.name AS facility_name, d.name AS department_name,
            u_req.full_name AS requested_by_name, u_app.full_name AS approved_by_name
     FROM internal_supply_requests r
     JOIN facilities f ON f.id = r.facility_id
     JOIN departments d ON d.id = r.department_id
     JOIN users u_req ON u_req.id = r.requested_by
     LEFT JOIN users u_app ON u_app.id = r.approved_by
     WHERE r.id = ? LIMIT 1`,
    [Number(requestId)]
  );
  if (!reqRow) throw new AppError(404, 'Internal supply request not found.', 'REQUEST_NOT_FOUND');

  const [items] = await conn.execute(`SELECT * FROM internal_supply_request_items WHERE request_id = ? ORDER BY id`, [reqRow.id]);
  const [fulfillments] = await conn.execute(
    `SELECT f.*, u.full_name AS issued_by_name FROM internal_supply_fulfillments f JOIN users u ON u.id = f.issued_by WHERE f.request_id = ? ORDER BY f.id DESC`,
    [reqRow.id]
  );
  const [events] = await conn.execute(
    `SELECT e.*, u.full_name AS actor_name FROM internal_request_events e JOIN users u ON u.id = e.actor_user_id WHERE e.request_id = ? ORDER BY e.id ASC`,
    [reqRow.id]
  );
  const [linkedPrs] = await conn.execute(
    `SELECT id, pr_no, status, finance_review_status, procurement_review_status, created_at FROM procurement_purchase_requests WHERE internal_request_id = ? ORDER BY id DESC`,
    [reqRow.id]
  );

  return { ...reqRow, items, fulfillments, events, linked_requisitions: linkedPrs };
}

async function getInternalRequestDetails({ requestId, facilityIds = null }) {
  return withTransaction(async (conn) => {
    const det = await getInternalRequestByIdTx(conn, requestId);
    const effFac = resolveEffFacIds(null, facilityIds);
    if (Array.isArray(effFac) && !effFac.includes(Number(det.facility_id))) {
      throw new AppError(403, 'Access denied to internal request outside your facility.', 'FORBIDDEN');
    }
    return det;
  });
}

async function listInternalRequests({ facilityId = null, facilityIds = null, departmentId = null, status = null } = {}) {
  const effFac = resolveEffFacIds(facilityId, facilityIds);
  const params = [];
  let where = 'WHERE 1=1';
  if (departmentId) { where += ' AND r.department_id = ?'; params.push(Number(departmentId)); }
  if (status) { where += ' AND r.status = ?'; params.push(status); }
  where += facInSql('r.facility_id', effFac, params);

  const [rows] = await pool.execute(
    `SELECT r.*, f.name AS facility_name, d.name AS department_name, u_req.full_name AS requested_by_name,
            (SELECT COUNT(*) FROM internal_supply_request_items i WHERE i.request_id = r.id) AS item_count
     FROM internal_supply_requests r
     JOIN facilities f ON f.id = r.facility_id
     JOIN departments d ON d.id = r.department_id
     JOIN users u_req ON u_req.id = r.requested_by
     ${where}
     ORDER BY r.id DESC LIMIT 100`,
    params
  );
  return rows;
}

async function submitInternalRequest({ requestId, actorId, facilityIds = null }) {
  return withTransaction(async (conn) => {
    const [[reqRow]] = await conn.execute(`SELECT * FROM internal_supply_requests WHERE id = ? LIMIT 1 FOR UPDATE`, [Number(requestId)]);
    if (!reqRow) throw new AppError(404, 'Internal supply request not found.', 'REQUEST_NOT_FOUND');
    const effFac = resolveEffFacIds(null, facilityIds);
    if (Array.isArray(effFac) && !effFac.includes(Number(reqRow.facility_id))) {
      throw new AppError(403, 'Access denied outside your facility.', 'FORBIDDEN');
    }
    if (Number(reqRow.requested_by) !== Number(actorId)) {
      throw new AppError(403, 'Only the requester may submit their draft request.', 'FORBIDDEN');
    }
    if (reqRow.status !== 'draft') {
      throw new AppError(409, `Cannot submit request in status '${reqRow.status}'.`, 'INVALID_STATUS');
    }

    await conn.execute(`UPDATE internal_supply_requests SET status = 'pending_approval' WHERE id = ?`, [reqRow.id]);
    await conn.execute(
      `INSERT INTO internal_request_events (request_id, previous_status, new_status, actor_user_id, note)
       VALUES (?, 'draft', 'pending_approval', ?, 'Submitted for approval')`,
      [reqRow.id, actorId]
    );
    await notifyRoleUsersTx(conn, {
      facilityId: reqRow.facility_id,
      roleNames: ['department_head', 'clinical_director'],
      title: 'Internal Supply Request Pending Approval',
      message: `Request ${reqRow.request_no} requires departmental approval.`,
      sourceTable: 'internal_supply_requests',
      sourceId: reqRow.id,
      eventKeyPrefix: `isr_sub:${reqRow.id}`,
    });
    return getInternalRequestByIdTx(conn, reqRow.id);
  });
}

async function reviewInternalRequest({ requestId, action, reason = null, actorId, facilityIds = null }) {
  if (!['approve', 'reject'].includes(action)) {
    throw new AppError(400, "action must be 'approve' or 'reject'.", 'VALIDATION_ERROR');
  }
  if (action === 'reject' && (!reason || !String(reason).trim())) {
    throw new AppError(400, 'Rejection reason is mandatory.', 'REASON_REQUIRED');
  }

  return withTransaction(async (conn) => {
    const [[reqRow]] = await conn.execute(`SELECT * FROM internal_supply_requests WHERE id = ? LIMIT 1 FOR UPDATE`, [Number(requestId)]);
    if (!reqRow) throw new AppError(404, 'Internal supply request not found.', 'REQUEST_NOT_FOUND');

    const effFac = resolveEffFacIds(null, facilityIds);
    if (Array.isArray(effFac) && !effFac.includes(Number(reqRow.facility_id))) {
      throw new AppError(403, 'Access denied outside your facility.', 'FORBIDDEN');
    }
    if (Number(reqRow.requested_by) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: requester cannot approve or reject their own request.', 'SELF_APPROVAL_FORBIDDEN');
    }
    if (!['submitted', 'pending_approval'].includes(reqRow.status)) {
      throw new AppError(409, `Cannot ${action} request in status '${reqRow.status}'.`, 'INVALID_STATUS');
    }

    const nextStatus = action === 'approve' ? 'approved' : 'rejected';
    await conn.execute(
      `UPDATE internal_supply_requests SET status = ?, approved_by = ?, approved_at = NOW(), decision_reason = ? WHERE id = ?`,
      [nextStatus, actorId, reason ? String(reason).trim().slice(0, 500) : null, reqRow.id]
    );
    await conn.execute(
      `INSERT INTO internal_request_events (request_id, previous_status, new_status, actor_user_id, note)
       VALUES (?, ?, ?, ?, ?)`,
      [reqRow.id, reqRow.status, nextStatus, actorId, reason ? String(reason).slice(0, 500) : `Request ${nextStatus}`]
    );

    if (nextStatus === 'approved') {
      await notifyRoleUsersTx(conn, {
        facilityId: reqRow.facility_id,
        roleNames: ['inventory_manager', 'main_storekeeper', 'clinical_storekeeper'],
        title: 'Supply Request Approved for Fulfilment',
        message: `Request ${reqRow.request_no} is approved and ready for storekeeper stock check.`,
        sourceTable: 'internal_supply_requests',
        sourceId: reqRow.id,
        eventKeyPrefix: `isr_app:${reqRow.id}`,
      });
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'internal_supply_requests',
        recordId: reqRow.id,
        oldValue: { status: reqRow.status },
        newValue: { status: nextStatus, reason },
        reason: `Internal request ${nextStatus}`,
      },
      conn
    );

    return getInternalRequestByIdTx(conn, reqRow.id);
  });
}

async function cancelInternalRequest({ requestId, reason = null, actorId, facilityIds = null }) {
  return withTransaction(async (conn) => {
    const [[reqRow]] = await conn.execute(`SELECT * FROM internal_supply_requests WHERE id = ? LIMIT 1 FOR UPDATE`, [Number(requestId)]);
    if (!reqRow) throw new AppError(404, 'Internal supply request not found.', 'REQUEST_NOT_FOUND');
    const effFac = resolveEffFacIds(null, facilityIds);
    if (Array.isArray(effFac) && !effFac.includes(Number(reqRow.facility_id))) {
      throw new AppError(403, 'Access denied outside your facility.', 'FORBIDDEN');
    }
    if (Number(reqRow.requested_by) !== Number(actorId)) {
      throw new AppError(403, 'Only the requester may cancel this request.', 'FORBIDDEN');
    }
    if (!['draft', 'submitted', 'pending_approval'].includes(reqRow.status)) {
      throw new AppError(409, `Cannot cancel request in status '${reqRow.status}'.`, 'INVALID_STATUS');
    }

    await conn.execute(
      `UPDATE internal_supply_requests SET status = 'cancelled', cancelled_by = ?, cancelled_at = NOW(), cancel_reason = ? WHERE id = ?`,
      [actorId, reason ? String(reason).slice(0, 500) : 'Cancelled by requester', reqRow.id]
    );
    await conn.execute(
      `INSERT INTO internal_request_events (request_id, previous_status, new_status, actor_user_id, note)
       VALUES (?, ?, 'cancelled', ?, ?)`,
      [reqRow.id, reqRow.status, actorId, reason ? String(reason).slice(0, 500) : 'Cancelled']
    );
    return getInternalRequestByIdTx(conn, reqRow.id);
  });
}

async function fulfillInternalRequest({ requestId, lines = [], notes = null, idempotencyKey, actorId, facilityIds = null }) {
  if (!idempotencyKey || !String(idempotencyKey).trim()) {
    throw new AppError(400, 'idempotency_key is required to prevent duplicate stock issue.', 'IDEMPOTENCY_KEY_REQUIRED');
  }
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new AppError(400, 'At least one fulfilment line is required.', 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const [[reqRow]] = await conn.execute(`SELECT * FROM internal_supply_requests WHERE id = ? LIMIT 1 FOR UPDATE`, [Number(requestId)]);
    if (!reqRow) throw new AppError(404, 'Internal supply request not found.', 'REQUEST_NOT_FOUND');

    const effFac = resolveEffFacIds(null, facilityIds);
    if (Array.isArray(effFac) && !effFac.includes(Number(reqRow.facility_id))) {
      throw new AppError(403, 'Access denied outside your facility.', 'FORBIDDEN');
    }
    if (!['approved', 'partially_fulfilled'].includes(reqRow.status)) {
      throw new AppError(409, `Cannot fulfill request in status '${reqRow.status}'.`, 'INVALID_STATUS');
    }

    const [[dupFul]] = await conn.execute(
      `SELECT id FROM internal_supply_fulfillments WHERE request_id = ? AND idempotency_key = ? LIMIT 1`,
      [reqRow.id, String(idempotencyKey).trim()]
    );
    if (dupFul) {
      throw new AppError(409, 'Duplicate fulfilment submission rejected.', 'DUPLICATE_FULFILMENT');
    }

    let anyShortage = false;

    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      const issueQty = Number(line.issue_qty || 0);
      if (issueQty < 0 || !Number.isInteger(issueQty)) {
        throw new AppError(400, 'issue_qty must be a non-negative integer.', 'VALIDATION_ERROR');
      }

      const [[item]] = await conn.execute(
        `SELECT * FROM internal_supply_request_items WHERE id = ? AND request_id = ? LIMIT 1 FOR UPDATE`,
        [Number(line.request_item_id), reqRow.id]
      );
      if (!item) throw new AppError(404, 'Request item not found.', 'ITEM_NOT_FOUND');

      const remaining = Number(item.quantity_requested) - Number(item.quantity_issued);
      if (issueQty > remaining) {
        throw new AppError(409, `Cannot issue ${issueQty} for '${item.item_name}'; remaining requested is ${remaining}.`, 'OVER_ISSUE_FORBIDDEN');
      }

      let availableQty = 0;
      let movementId = null;
      let storeId = line.store_id ? Number(line.store_id) : null;

      if (item.consumable_item_id) {
        const [[ci]] = await conn.execute(`SELECT * FROM consumable_items WHERE id = ? LIMIT 1 FOR UPDATE`, [item.consumable_item_id]);
        if (!ci) throw new AppError(404, 'Consumable item not found.', 'ITEM_NOT_FOUND');
        storeId = storeId || ci.store_id;
        availableQty = Math.max(0, Number(ci.stock_qty) - Number(ci.reserved_qty || 0));
        if (issueQty > availableQty) {
          throw new AppError(409, `Insufficient stock for '${ci.name}': available ${availableQty}, requested issue ${issueQty}.`, 'INSUFFICIENT_STOCK');
        }
        if (issueQty > 0) {
          const newBalance = Number(ci.stock_qty) - issueQty;
          await conn.execute(`UPDATE consumable_items SET stock_qty = ? WHERE id = ?`, [newBalance, ci.id]);
          const [mIns] = await conn.execute(
            `INSERT INTO consumable_stock_movements
               (consumable_item_id, store_id, movement_type, quantity_delta, reserved_delta, balance_after, reserved_after, reference_type, reference_id, reason, performed_by)
             VALUES (?, ?, 'issue', ?, 0, ?, ?, 'internal_supply_request', ?, ?, ?)`,
            [ci.id, storeId, -issueQty, newBalance, Number(ci.reserved_qty || 0), reqRow.id, `Issued for ${reqRow.request_no}`, actorId]
          );
          movementId = mIns.insertId;
        }
      } else if (item.drug_id) {
        const [[dr]] = await conn.execute(`SELECT * FROM drugs WHERE id = ? LIMIT 1 FOR UPDATE`, [item.drug_id]);
        if (!dr) throw new AppError(404, 'Drug item not found.', 'ITEM_NOT_FOUND');
        availableQty = Math.max(0, Number(dr.stock_qty || 0));
        if (issueQty > availableQty) {
          throw new AppError(409, `Insufficient drug stock for '${dr.name}': available ${availableQty}, requested issue ${issueQty}.`, 'INSUFFICIENT_STOCK');
        }
        if (issueQty > 0) {
          const newBalance = availableQty - issueQty;
          await conn.execute(`UPDATE drugs SET stock_qty = ? WHERE id = ?`, [newBalance, dr.id]);
          const [mIns] = await conn.execute(
            `INSERT INTO drug_stock_movements
               (drug_id, movement_type, quantity_delta, balance_after, batch_number, expiry_date, reference_type, reference_id, reason, performed_by)
             VALUES (?, 'adjustment', ?, ?, ?, ?, 'internal_supply_request', ?, ?, ?)`,
            [dr.id, -issueQty, newBalance, dr.batch_number, dr.expiry_date, reqRow.id, `Issued for ${reqRow.request_no}`, actorId]
          );
          movementId = mIns.insertId;
        }
      } else {
        availableQty = Number(line.available_qty || 0);
      }

      const newIssued = Number(item.quantity_issued) + issueQty;
      const shortageQty = Math.max(0, Number(item.quantity_requested) - newIssued);
      if (shortageQty > 0) anyShortage = true;

      await conn.execute(
        `UPDATE internal_supply_request_items SET quantity_issued = ?, quantity_shortage = ? WHERE id = ?`,
        [newIssued, shortageQty, item.id]
      );

      const lineKey = idx === 0 ? String(idempotencyKey).trim() : `${String(idempotencyKey).trim()}:${idx}`;
      await conn.execute(
        `INSERT INTO internal_supply_fulfillments
           (request_id, request_item_id, facility_id, store_id, available_qty, issued_qty, shortage_qty, stock_movement_id, notes, issued_by, idempotency_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [reqRow.id, item.id, reqRow.facility_id, storeId, availableQty, issueQty, shortageQty, movementId, notes ? String(notes).slice(0, 500) : null, actorId, lineKey]
      );
    }

    const [allItems] = await conn.execute(`SELECT quantity_requested, quantity_issued FROM internal_supply_request_items WHERE request_id = ?`, [reqRow.id]);
    const allFulfilled = allItems.every((i) => Number(i.quantity_issued) >= Number(i.quantity_requested));
    const nextStatus = allFulfilled ? 'fulfilled' : 'partially_fulfilled';

    await conn.execute(`UPDATE internal_supply_requests SET status = ? WHERE id = ?`, [nextStatus, reqRow.id]);
    await conn.execute(
      `INSERT INTO internal_request_events (request_id, previous_status, new_status, actor_user_id, note)
       VALUES (?, ?, ?, ?, ?)`,
      [reqRow.id, reqRow.status, nextStatus, actorId, notes ? String(notes).slice(0, 500) : `Fulfilment recorded (${nextStatus})`]
    );

    if (anyShortage) {
      await notifyRoleUsersTx(conn, {
        facilityId: reqRow.facility_id,
        roleNames: ['inventory_manager', 'procurement_officer'],
        title: 'Stock Shortage Detected on Supply Request',
        message: `Request ${reqRow.request_no} has unfulfilled shortage quantities requiring procurement requisition.`,
        sourceTable: 'internal_supply_requests',
        sourceId: reqRow.id,
        eventKeyPrefix: `isr_short:${reqRow.id}:${Date.now()}`,
      });
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'internal_supply_requests',
        recordId: reqRow.id,
        oldValue: { status: reqRow.status },
        newValue: { status: nextStatus, lines_count: lines.length },
        reason: 'Storekeeper stock verification and fulfilment',
      },
      conn
    );

    return getInternalRequestByIdTx(conn, reqRow.id);
  });
}

async function createRequisitionFromShortage({
  internalRequestId,
  priority = 'normal',
  requiredDeliveryDate = null,
  justification,
  items = null,
  actorId,
  facilityIds = null,
}) {
  return withTransaction(async (conn) => {
    const reqDet = await getInternalRequestByIdTx(conn, internalRequestId);
    const effFac = resolveEffFacIds(null, facilityIds);
    if (Array.isArray(effFac) && !effFac.includes(Number(reqDet.facility_id))) {
      throw new AppError(403, 'Access denied outside your facility.', 'FORBIDDEN');
    }

    const [[existingPr]] = await conn.execute(
      `SELECT id, pr_no FROM procurement_purchase_requests WHERE internal_request_id = ? AND status IN ('draft','submitted','approved') LIMIT 1`,
      [reqDet.id]
    );
    if (existingPr) {
      throw new AppError(409, `Active requisition ${existingPr.pr_no} already exists for this internal request.`, 'DUPLICATE_REQUISITION');
    }

    const shortageItems = Array.isArray(items) && items.length > 0
      ? items
      : (reqDet.items || [])
          .filter((i) => Number(i.quantity_shortage) > 0 || Number(i.quantity_requested) > Number(i.quantity_issued))
          .map((i) => ({
            item_category: i.item_category === 'medication' ? 'drug' : 'consumable',
            drug_id: i.drug_id || null,
            consumable_item_id: i.consumable_item_id || null,
            item_description: i.item_name,
            quantity: Number(i.quantity_shortage) > 0 ? Number(i.quantity_shortage) : Number(i.quantity_requested) - Number(i.quantity_issued),
            estimated_unit_cost: null,
          }));

    if (shortageItems.length === 0) {
      throw new AppError(400, 'No shortage items found to create a procurement requisition.', 'NO_SHORTAGE');
    }

    const prNo = generateCode('PR');
    const [ins] = await conn.execute(
      `INSERT INTO procurement_purchase_requests
         (pr_no, facility_id, department_id, internal_request_id, priority, justification, required_delivery_date, status, finance_review_status, procurement_review_status, requested_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'submitted', 'pending', 'pending', ?)`,
      [
        prNo,
        reqDet.facility_id,
        reqDet.department_id,
        reqDet.id,
        priority,
        String(justification || `Shortage requisition for ${reqDet.request_no}`).trim().slice(0, 255),
        requiredDeliveryDate || reqDet.required_date || null,
        actorId,
      ]
    );

    for (const it of shortageItems) {
      await conn.execute(
        `INSERT INTO procurement_purchase_request_items (pr_id, item_category, drug_id, consumable_item_id, item_description, quantity, estimated_unit_cost)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          ins.insertId,
          it.item_category || 'consumable',
          it.drug_id || null,
          it.consumable_item_id || null,
          String(it.item_description).trim().slice(0, 200),
          Number(it.quantity),
          it.estimated_unit_cost != null ? fromCents(toCents(it.estimated_unit_cost)) : null,
        ]
      );
    }

    await notifyRoleUsersTx(conn, {
      facilityId: reqDet.facility_id,
      roleNames: ['director_of_finance', 'procurement_officer', 'managing_director'],
      title: 'New Shortage Purchase Requisition',
      message: `Requisition ${prNo} created from ${reqDet.request_no}; finance & procurement review required.`,
      sourceTable: 'procurement_purchase_requests',
      sourceId: ins.insertId,
      eventKeyPrefix: `pr_short:${ins.insertId}`,
    });

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'procurement_purchase_requests',
        recordId: ins.insertId,
        newValue: { pr_no: prNo, internal_request_id: reqDet.id, item_count: shortageItems.length },
        reason: 'Created procurement requisition from internal request shortage',
      },
      conn
    );

    const [[pr]] = await conn.execute(`SELECT * FROM procurement_purchase_requests WHERE id = ?`, [ins.insertId]);
    const [prItems] = await conn.execute(`SELECT * FROM procurement_purchase_request_items WHERE pr_id = ?`, [ins.insertId]);
    return { ...pr, items: prItems };
  });
}

async function financeReviewRequisition({ prId, status = 'reviewed', notes = null, actorId, facilityIds = null }) {
  if (!['reviewed', 'budget_unavailable'].includes(status)) {
    throw new AppError(400, "status must be 'reviewed' or 'budget_unavailable'.", 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [[pr]] = await conn.execute(`SELECT * FROM procurement_purchase_requests WHERE id = ? LIMIT 1 FOR UPDATE`, [Number(prId)]);
    if (!pr) throw new AppError(404, 'Requisition not found.', 'PR_NOT_FOUND');
    const effFac = resolveEffFacIds(null, facilityIds);
    if (Array.isArray(effFac) && !effFac.includes(Number(pr.facility_id))) {
      throw new AppError(403, 'Access denied outside your facility.', 'FORBIDDEN');
    }

    await conn.execute(
      `UPDATE procurement_purchase_requests
       SET finance_review_status = ?, finance_reviewed_by = ?, finance_reviewed_at = NOW(), finance_review_notes = ?
       WHERE id = ?`,
      [status, actorId, notes ? String(notes).slice(0, 500) : null, pr.id]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'procurement_purchase_requests', recordId: pr.id, newValue: { finance_review_status: status }, reason: 'Finance budget review on requisition' },
      conn
    );
    const [[updated]] = await conn.execute(`SELECT * FROM procurement_purchase_requests WHERE id = ?`, [pr.id]);
    return updated;
  });
}

async function procurementReviewRequisition({ prId, notes = null, actorId, facilityIds = null }) {
  return withTransaction(async (conn) => {
    const [[pr]] = await conn.execute(`SELECT * FROM procurement_purchase_requests WHERE id = ? LIMIT 1 FOR UPDATE`, [Number(prId)]);
    if (!pr) throw new AppError(404, 'Requisition not found.', 'PR_NOT_FOUND');
    const effFac = resolveEffFacIds(null, facilityIds);
    if (Array.isArray(effFac) && !effFac.includes(Number(pr.facility_id))) {
      throw new AppError(403, 'Access denied outside your facility.', 'FORBIDDEN');
    }

    await conn.execute(
      `UPDATE procurement_purchase_requests
       SET procurement_review_status = 'reviewed', procurement_reviewed_by = ?, procurement_reviewed_at = NOW(), procurement_review_notes = ?
       WHERE id = ?`,
      [actorId, notes ? String(notes).slice(0, 500) : null, pr.id]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'procurement_purchase_requests', recordId: pr.id, newValue: { procurement_review_status: 'reviewed' }, reason: 'Procurement review on requisition' },
      conn
    );
    const [[updated]] = await conn.execute(`SELECT * FROM procurement_purchase_requests WHERE id = ?`, [pr.id]);
    return updated;
  });
}

async function mdApproveRequisition({ prId, decision, reason = null, actorId, facilityIds = null }) {
  const [[pr]] = await pool.execute(`SELECT * FROM procurement_purchase_requests WHERE id = ? LIMIT 1`, [Number(prId)]);
  if (!pr) throw new AppError(404, 'Requisition not found.', 'PR_NOT_FOUND');
  const effFac = resolveEffFacIds(null, facilityIds);
  if (Array.isArray(effFac) && !effFac.includes(Number(pr.facility_id))) {
    throw new AppError(403, 'Access denied outside your facility.', 'FORBIDDEN');
  }
  if (Number(pr.requested_by) === Number(actorId)) {
    throw new AppError(403, 'Segregation of duties: requester cannot approve their own requisition.', 'SELF_APPROVAL_FORBIDDEN');
  }
  if (decision === 'approved' && pr.finance_review_status === 'budget_unavailable') {
    throw new AppError(409, 'Cannot approve requisition when finance review marked budget_unavailable.', 'BUDGET_UNAVAILABLE');
  }
  return procurementSvc.reviewPurchaseRequest({ prId, decision, reason, actorId });
}

async function updatePoSupplierStatus({ poId, supplierStatus, expectedDeliveryDate = null, supplierNotes = null, actorId, facilityIds = null }) {
  if (!['sent', 'confirmed', 'delayed'].includes(supplierStatus)) {
    throw new AppError(400, "supplier_status must be 'sent', 'confirmed', or 'delayed'.", 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [[po]] = await conn.execute(`SELECT * FROM procurement_purchase_orders WHERE id = ? LIMIT 1 FOR UPDATE`, [Number(poId)]);
    if (!po) throw new AppError(404, 'Purchase order not found.', 'PO_NOT_FOUND');
    const effFac = resolveEffFacIds(null, facilityIds);
    if (Array.isArray(effFac) && !effFac.includes(Number(po.facility_id))) {
      throw new AppError(403, 'Access denied outside your facility.', 'FORBIDDEN');
    }
    if (!['approved', 'partially_received'].includes(po.status)) {
      throw new AppError(409, 'PO must be approved by Managing Director before sending to supplier.', 'PO_NOT_APPROVED');
    }

    const sentAtCol = supplierStatus === 'sent' ? ', sent_to_supplier_at = NOW()' : '';
    const confAtCol = supplierStatus === 'confirmed' ? ', supplier_confirmed_at = NOW()' : '';
    await conn.execute(
      `UPDATE procurement_purchase_orders
       SET supplier_status = ?, expected_delivery_date = COALESCE(?, expected_delivery_date), supplier_notes = COALESCE(?, supplier_notes) ${sentAtCol} ${confAtCol}
       WHERE id = ?`,
      [supplierStatus, expectedDeliveryDate || null, supplierNotes ? String(supplierNotes).slice(0, 500) : null, po.id]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'procurement_purchase_orders', recordId: po.id, newValue: { supplier_status: supplierStatus, expected_delivery_date: expectedDeliveryDate }, reason: `PO supplier status updated to ${supplierStatus}` },
      conn
    );
    const [[updated]] = await conn.execute(`SELECT * FROM procurement_purchase_orders WHERE id = ?`, [po.id]);
    return updated;
  });
}

async function getCentralizedDashboard({ facilityId = null, facilityIds = null, departmentId = null, from = null, to = null } = {}) {
  const effFac = resolveEffFacIds(facilityId, facilityIds);
  const params = [];
  let reqWhere = 'WHERE 1=1';
  if (departmentId) { reqWhere += ' AND r.department_id = ?'; params.push(Number(departmentId)); }
  if (from) { reqWhere += ' AND r.created_at >= ?'; params.push(new Date(from)); }
  if (to) { reqWhere += ' AND r.created_at <= ?'; params.push(new Date(to)); }
  reqWhere += facInSql('r.facility_id', effFac, params);

  const [reqByStatus] = await pool.execute(
    `SELECT r.status, COUNT(*) AS count FROM internal_supply_requests r ${reqWhere} GROUP BY r.status`,
    params
  );

  const prParams = [];
  let prWhere = 'WHERE 1=1' + facInSql('pr.facility_id', effFac, prParams);
  const [prSummary] = await pool.execute(
    `SELECT pr.status, pr.finance_review_status, pr.procurement_review_status, COUNT(*) AS count
     FROM procurement_purchase_requests pr ${prWhere}
     GROUP BY pr.status, pr.finance_review_status, pr.procurement_review_status`,
    prParams
  );

  const poParams = [];
  let poWhere = 'WHERE 1=1' + facInSql('po.facility_id', effFac, poParams);
  const [poSummary] = await pool.execute(
    `SELECT po.status, po.supplier_status, COUNT(*) AS count, COALESCE(SUM(po.total_amount), 0) AS total_amount
     FROM procurement_purchase_orders po ${poWhere}
     GROUP BY po.status, po.supplier_status`,
    poParams
  );

  const shortParams = [];
  let shortWhere = 'WHERE i.quantity_shortage > 0' + facInSql('r.facility_id', effFac, shortParams);
  const [shortages] = await pool.execute(
    `SELECT i.*, r.request_no, r.department_id, d.name AS department_name
     FROM internal_supply_request_items i
     JOIN internal_supply_requests r ON r.id = i.request_id
     JOIN departments d ON d.id = r.department_id
     ${shortWhere}
     ORDER BY i.id DESC LIMIT 50`,
    shortParams
  );

  return {
    internal_requests_by_status: reqByStatus,
    requisitions_summary: prSummary,
    purchase_orders_summary: poSummary,
    stock_shortages: shortages,
  };
}

module.exports = {
  createInternalRequest,
  getInternalRequestDetails,
  listInternalRequests,
  submitInternalRequest,
  reviewInternalRequest,
  cancelInternalRequest,
  fulfillInternalRequest,
  createRequisitionFromShortage,
  financeReviewRequisition,
  procurementReviewRequisition,
  mdApproveRequisition,
  updatePoSupplierStatus,
  getCentralizedDashboard,
};
