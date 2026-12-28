const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const { toCents, fromCents, formatDateOnly } = require('../utils/money');
const {
  resolveEffectiveUnitPriceTx,
  emitBillingEventTx,
  voidOrReverseBillingEventTx,
} = require('./billingEngine.service');
const {
  assertOrderClearedForServiceTx,
  releaseArrangementReservationTx,
  evaluateVisitInsuranceClearanceTx,
  estimateItemTariffAndSplitTx,
} = require('./paymentGate.service');

// ============================================================================
// WORKSTREAM A: Consumables & Medical Supplies Billing + Stock Reservations
// ============================================================================

async function listConsumableItems({ search = null, activeOnly = true } = {}) {
  const conds = [];
  const params = [];
  if (activeOnly) conds.push('ci.is_active = 1');
  if (search && String(search).trim()) {
    conds.push('(ci.name LIKE ? OR ci.item_code LIKE ?)');
    const q = `%${String(search).trim()}%`;
    params.push(q, q);
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const [rows] = await pool.execute(
    `SELECT ci.*, (ci.stock_qty - ci.reserved_qty) AS available_qty,
            s.name AS service_name, s.service_type, st.name AS store_name
     FROM consumable_items ci
     JOIN services s ON s.id = ci.service_id
     LEFT JOIN stores st ON st.id = ci.store_id
     ${where}
     ORDER BY ci.name ASC`,
    params
  );
  return rows;
}

async function listConsumableOrdersForAdmission(admissionId) {
  const [rows] = await pool.execute(
    `SELECT so.*, ci.item_code, ci.name AS consumable_name, ci.unit_of_measure,
            s.name AS service_name, u.full_name AS ordered_by_name
     FROM service_orders so
     JOIN consumable_items ci ON ci.id = so.consumable_item_id
     JOIN services s ON s.id = so.service_id
     LEFT JOIN users u ON u.id = so.ordered_by
     WHERE so.admission_id = ? AND so.consumable_item_id IS NOT NULL
     ORDER BY so.id DESC`,
    [admissionId]
  );
  return rows;
}

async function requestInpatientConsumable({
  admissionId,
  consumableItemId,
  quantity = 1,
  notes = null,
  clientRequestId = null,
  actorId,
  requestMeta = {},
}) {
  const qty = Number(quantity);
  if (!Number.isInteger(qty) || qty <= 0 || qty > 500) {
    throw new AppError(400, 'quantity must be a positive integer between 1 and 500.', 'VALIDATION_ERROR');
  }

  const orderId = await withTransaction(async (conn) => {
    if (clientRequestId) {
      const [dup] = await conn.execute(
        `SELECT id FROM service_orders WHERE client_request_id = ? LIMIT 1`,
        [String(clientRequestId).slice(0, 64)]
      );
      if (dup.length > 0) {
        return Number(dup[0].id);
      }
    }

    const [aRows] = await conn.execute(
      `SELECT id, patient_id, visit_id, status FROM admissions WHERE id = ? FOR UPDATE`,
      [admissionId]
    );
    if (aRows.length === 0) throw new AppError(404, 'Admission not found.', 'ADMISSION_NOT_FOUND');
    const adm = aRows[0];
    if (adm.status !== 'admitted') {
      throw new AppError(409, `Cannot request consumables for a "${adm.status}" admission.`, 'ADMISSION_NOT_ACTIVE');
    }

    const [vRows] = await conn.execute(
      `SELECT v.*, p.nationality_group, p.tariff_group_id AS patient_tariff_group_id
       FROM visits v
       JOIN patients p ON p.id = v.patient_id
       WHERE v.id = ? FOR UPDATE`,
      [adm.visit_id]
    );
    if (vRows.length === 0) throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');
    const visit = vRows[0];
    if (['completed', 'cancelled'].includes(visit.status)) {
      throw new AppError(409, `Cannot request consumables on a "${visit.status}" visit.`, 'VISIT_NOT_ACTIVE');
    }

    const [cRows] = await conn.execute(
      `SELECT ci.*, s.name AS service_name, s.service_type, s.department_id, COALESCE(s.is_active, 1) AS service_active
       FROM consumable_items ci
       JOIN services s ON s.id = ci.service_id
       WHERE ci.id = ? FOR UPDATE`,
      [consumableItemId]
    );
    if (cRows.length === 0) throw new AppError(404, 'Consumable item not found.', 'CONSUMABLE_NOT_FOUND');
    const item = cRows[0];
    if (Number(item.is_active) !== 1 || Number(item.service_active) !== 1) {
      throw new AppError(409, `Consumable "${item.name}" or its linked service is inactive.`, 'CONSUMABLE_INACTIVE');
    }

    const available = Number(item.stock_qty || 0) - Number(item.reserved_qty || 0);
    if (available < qty) {
      throw new AppError(
        409,
        `Insufficient available stock for "${item.name}": available ${available}, requested ${qty}.`,
        'INSUFFICIENT_STOCK'
      );
    }

    const resolved = await resolveEffectiveUnitPriceTx(conn, {
      serviceId: Number(item.service_id),
      visitId: Number(visit.id),
      fallbackPrice: 0,
    });
    if (resolved.unitPriceCents <= 0) {
      throw new AppError(
        402,
        `Consumable "${item.name}" has no active approved tariff configured.`,
        'TARIFF_NOT_CONFIGURED'
      );
    }

    const [updStock] = await conn.execute(
      `UPDATE consumable_items
       SET reserved_qty = reserved_qty + ?
       WHERE id = ? AND (stock_qty - reserved_qty) >= ?`,
      [qty, item.id, qty]
    );
    if (Number(updStock.affectedRows || 0) === 0) {
      throw new AppError(409, `Concurrent stock exhaustion for "${item.name}".`, 'INSUFFICIENT_STOCK');
    }

    const initGateStatus = Number(visit.is_emergency_exception || 0) === 1 ? 'emergency_exception' : 'awaiting_payment';

    const [ordIns] = await conn.execute(
      `INSERT INTO service_orders
         (visit_id, admission_id, consultation_id, service_id, consumable_item_id, ordered_by, quantity, fulfilled_quantity, unit_price, status, payment_gate_status, priority, clinical_notes, client_request_id, workflow_stage)
       VALUES (?, ?, NULL, ?, ?, ?, ?, 0, ?, 'ordered', ?, 'routine', ?, ?, 'pending')`,
      [
        visit.id,
        admissionId,
        item.service_id,
        item.id,
        actorId,
        qty,
        fromCents(resolved.unitPriceCents),
        initGateStatus,
        notes ? String(notes).trim().slice(0, 500) : null,
        clientRequestId ? String(clientRequestId).slice(0, 64) : null,
      ]
    );
    const newOrderId = Number(ordIns.insertId);

    const newReserved = Number(item.reserved_qty || 0) + qty;
    await conn.execute(
      `INSERT INTO consumable_stock_movements
         (consumable_item_id, store_id, movement_type, quantity_delta, reserved_delta, balance_after, reserved_after, reference_type, reference_id, reason, performed_by)
       VALUES (?, ?, 'reserve', 0, ?, ?, ?, 'service_order', ?, ?, ?)`,
      [
        item.id,
        item.store_id || null,
        qty,
        Number(item.stock_qty || 0),
        newReserved,
        newOrderId,
        `Reserved for inpatient admission #${admissionId}`,
        actorId,
      ]
    );

    await emitBillingEventTx(conn, {
      patientId: Number(adm.patient_id),
      visitId: Number(visit.id),
      admissionId: Number(admissionId),
      departmentId: item.department_id || null,
      sourceModule: 'inpatient',
      sourceType: 'service_order',
      sourceId: newOrderId,
      activeSourceKey: `so:${newOrderId}`,
      serviceId: Number(item.service_id),
      description: `${item.name} [${item.item_code}]`,
      quantity: qty,
      fallbackUnitPrice: Number(fromCents(resolved.unitPriceCents)),
      performedBy: actorId,
      actorId,
    });

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'service_orders',
        recordId: newOrderId,
        newValue: { admission_id: admissionId, consumable_item_id: item.id, quantity: qty, unit_price: fromCents(resolved.unitPriceCents), ...requestMeta },
        reason: `Requested inpatient consumable "${item.name}" x${qty}`,
      },
      conn
    );

    return newOrderId;
  });

  const list = await listConsumableOrdersForAdmission(admissionId);
  return list.find((o) => Number(o.id) === Number(orderId)) || null;
}

async function issueInpatientConsumable({
  orderId,
  quantityToIssue = null,
  notes = null,
  actorId,
  requestMeta = {},
}) {
  const result = await withTransaction(async (conn) => {
    const [oRows] = await conn.execute(
      `SELECT so.*, ci.name AS consumable_name, ci.store_id, ci.stock_qty, ci.reserved_qty
       FROM service_orders so
       JOIN consumable_items ci ON ci.id = so.consumable_item_id
       WHERE so.id = ? AND so.consumable_item_id IS NOT NULL
       FOR UPDATE`,
      [orderId]
    );
    if (oRows.length === 0) throw new AppError(404, 'Consumable order not found.', 'ORDER_NOT_FOUND');
    const ord = oRows[0];
    if (['done', 'cancelled', 'not_performed'].includes(ord.status)) {
      throw new AppError(409, `Consumable order #${orderId} is already "${ord.status}".`, 'INVALID_STATUS_TRANSITION');
    }

    const remainingToFulfill = Math.max(0, Number(ord.quantity) - Number(ord.fulfilled_quantity || 0));
    const issueQty = quantityToIssue !== null && quantityToIssue !== undefined ? Number(quantityToIssue) : remainingToFulfill;
    if (!Number.isInteger(issueQty) || issueQty <= 0 || issueQty > remainingToFulfill) {
      throw new AppError(
        400,
        `quantity_to_issue must be between 1 and remaining quantity (${remainingToFulfill}).`,
        'VALIDATION_ERROR'
      );
    }

    const nextFulfilled = Number(ord.fulfilled_quantity || 0) + issueQty;

    // Enforce individual per-order payment clearance (or authorized emergency/arrangement)
    const gateRes = await assertOrderClearedForServiceTx(conn, {
      orderType: 'service_order',
      orderId: Number(orderId),
      requestedTotalQty: nextFulfilled,
      actorId,
      actionLabel: 'issue_inpatient_consumable',
      requestMeta,
    });

    const [updStock] = await conn.execute(
      `UPDATE consumable_items
       SET stock_qty = stock_qty - ?,
           reserved_qty = reserved_qty - ?
       WHERE id = ? AND stock_qty >= ? AND reserved_qty >= ?`,
      [issueQty, issueQty, ord.consumable_item_id, issueQty, issueQty]
    );
    if (Number(updStock.affectedRows || 0) === 0) {
      throw new AppError(409, 'Insufficient reserved stock to issue consumable.', 'INSUFFICIENT_STOCK');
    }

    const isComplete = nextFulfilled >= Number(ord.quantity);
    await conn.execute(
      `UPDATE service_orders
       SET fulfilled_quantity = ?,
           status = ?,
           workflow_stage = ?,
           result_text = COALESCE(?, result_text, ?),
           result_by = ?,
           result_at = NOW()
       WHERE id = ?`,
      [
        nextFulfilled,
        isComplete ? 'done' : 'ordered',
        isComplete ? 'released' : 'in_progress',
        notes,
        `Issued ${nextFulfilled}/${ord.quantity} ${ord.consumable_name}`,
        actorId,
        orderId,
      ]
    );

    const newStock = Number(ord.stock_qty) - issueQty;
    const newReserved = Number(ord.reserved_qty) - issueQty;
    await conn.execute(
      `INSERT INTO consumable_stock_movements
         (consumable_item_id, store_id, movement_type, quantity_delta, reserved_delta, balance_after, reserved_after, reference_type, reference_id, reason, performed_by)
       VALUES (?, ?, 'issue', ?, ?, ?, ?, 'service_order', ?, ?, ?)`,
      [
        ord.consumable_item_id,
        ord.store_id || null,
        -issueQty,
        -issueQty,
        newStock,
        newReserved,
        orderId,
        notes ? String(notes).slice(0, 255) : `Issued to admission #${ord.admission_id}`,
        actorId,
      ]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'service_orders',
        recordId: Number(orderId),
        oldValue: { fulfilled_quantity: ord.fulfilled_quantity, status: ord.status },
        newValue: { fulfilled_quantity: nextFulfilled, status: isComplete ? 'done' : 'ordered', gate_status: gateRes.status, ...requestMeta },
        reason: `Issued ${issueQty} unit(s) of "${ord.consumable_name}"`,
      },
      conn
    );

    return Number(ord.admission_id);
  });

  const list = await listConsumableOrdersForAdmission(result);
  return list.find((o) => Number(o.id) === Number(orderId)) || null;
}

async function cancelInpatientConsumableOrder({
  orderId,
  reason = 'Cancelled by clinician',
  actorId,
  requestMeta = {},
}) {
  const admId = await withTransaction(async (conn) => {
    const [oRows] = await conn.execute(
      `SELECT so.*, ci.name AS consumable_name, ci.store_id, ci.stock_qty, ci.reserved_qty
       FROM service_orders so
       JOIN consumable_items ci ON ci.id = so.consumable_item_id
       WHERE so.id = ? AND so.consumable_item_id IS NOT NULL
       FOR UPDATE`,
      [orderId]
    );
    if (oRows.length === 0) throw new AppError(404, 'Consumable order not found.', 'ORDER_NOT_FOUND');
    const ord = oRows[0];
    if (['done', 'cancelled', 'not_performed'].includes(ord.status)) {
      throw new AppError(409, `Consumable order #${orderId} is already "${ord.status}".`, 'INVALID_STATUS_TRANSITION');
    }

    const unfulfilled = Math.max(0, Number(ord.quantity) - Number(ord.fulfilled_quantity || 0));
    if (unfulfilled > 0) {
      await conn.execute(
        `UPDATE consumable_items
         SET reserved_qty = GREATEST(0, reserved_qty - ?)
         WHERE id = ?`,
        [unfulfilled, ord.consumable_item_id]
      );
      await conn.execute(
        `INSERT INTO consumable_stock_movements
           (consumable_item_id, store_id, movement_type, quantity_delta, reserved_delta, balance_after, reserved_after, reference_type, reference_id, reason, performed_by)
         VALUES (?, ?, 'release', 0, ?, ?, GREATEST(0, ? - ?), 'service_order', ?, ?, ?)`,
        [
          ord.consumable_item_id,
          ord.store_id || null,
          -unfulfilled,
          Number(ord.stock_qty),
          Number(ord.reserved_qty),
          unfulfilled,
          orderId,
          String(reason).slice(0, 255),
          actorId,
        ]
      );
    }

    const hasFulfilled = Number(ord.fulfilled_quantity || 0) > 0;
    const nextStatus = hasFulfilled ? 'done' : 'cancelled';
    const nextStage = hasFulfilled ? 'released' : 'cancelled';
    await conn.execute(
      `UPDATE service_orders
       SET status = ?, workflow_stage = ?, not_performed_reason = ?, cancelled_by = ?, cancelled_at = NOW()
       WHERE id = ?`,
      [nextStatus, nextStage, String(reason).slice(0, 255), actorId, orderId]
    );

    if (!hasFulfilled) {
      await voidOrReverseBillingEventTx(conn, {
        activeSourceKey: `so:${orderId}`,
        nextStatus: 'cancelled',
        reason,
        actorId,
        requestMeta,
      });
      await releaseArrangementReservationTx(conn, {
        sourceType: 'service_order',
        sourceId: orderId,
        reason,
        actorId,
        targetStatus: 'released',
      });
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'service_orders',
        recordId: Number(orderId),
        oldValue: { status: ord.status, fulfilled_quantity: ord.fulfilled_quantity },
        newValue: { status: nextStatus, released_reserved_qty: unfulfilled, ...requestMeta },
        reason: String(reason).slice(0, 255),
      },
      conn
    );

    return Number(ord.admission_id);
  });

  const list = await listConsumableOrdersForAdmission(admId);
  return list.find((o) => Number(o.id) === Number(orderId)) || null;
}

// ============================================================================
// WORKSTREAM B: Automated Daily Inpatient Bed Billing (Calendar-Day Rule)
// ============================================================================

async function resolveBedForAdmissionDateTx(conn, admission, dateStr) {
  // Normalize all admission, discharge, and transfer timestamps to Africa/Kigali (+02:00)
  const [[admTz]] = await conn.execute(
    `SELECT DATE_FORMAT(CONVERT_TZ(?, @@session.time_zone, '+02:00'), '%Y-%m-%d') AS admission_date_kigali,
            DATE_FORMAT(CONVERT_TZ(?, @@session.time_zone, '+02:00'), '%Y-%m-%d %H:%i:%s') AS admitted_at_kigali,
            DATE_FORMAT(CONVERT_TZ(?, @@session.time_zone, '+02:00'), '%Y-%m-%d') AS discharge_date_kigali,
            DATE_FORMAT(CONVERT_TZ(?, @@session.time_zone, '+02:00'), '%Y-%m-%d %H:%i:%s') AS discharged_at_kigali`,
    [admission.admitted_at, admission.admitted_at, admission.discharged_at || null, admission.discharged_at || null]
  );

  const admissionDateKigali = admTz?.admission_date_kigali || null;
  const dischargeDateKigali = admTz?.discharge_date_kigali || null;
  const dischargedAtKigali = admTz?.discharged_at_kigali || null;

  if (!admissionDateKigali) {
    return { ambiguous: true, reason: 'ADMISSION_TIMESTAMP_MISSING' };
  }
  if (admission.status === 'discharged' && !dischargedAtKigali) {
    return { ambiguous: true, reason: 'DISCHARGE_TIMESTAMP_MISSING' };
  }
  if (dateStr < admissionDateKigali || (dischargeDateKigali && dateStr > dischargeDateKigali)) {
    return { ambiguous: true, reason: 'DATE_OUTSIDE_ADMISSION_RANGE' };
  }

  const [transfers] = await conn.execute(
    `SELECT bt.id, bt.from_bed_id, bt.to_bed_id,
            DATE_FORMAT(CONVERT_TZ(bt.transferred_at, @@session.time_zone, '+02:00'), '%Y-%m-%d %H:%i:%s') AS transferred_at_kigali,
            DATE_FORMAT(CONVERT_TZ(bt.transferred_at, @@session.time_zone, '+02:00'), '%Y-%m-%d') AS transfer_date_kigali
     FROM bed_transfers bt
     WHERE bt.admission_id = ?
     ORDER BY bt.transferred_at ASC, bt.id ASC`,
    [admission.id]
  );

  let admissionBedId = null;
  if (transfers.length > 0) {
    if (!transfers[0].from_bed_id) {
      return { ambiguous: true, reason: 'TRANSFER_SOURCE_BED_MISSING' };
    }
    admissionBedId = Number(transfers[0].from_bed_id);
  } else {
    admissionBedId = admission.bed_id ? Number(admission.bed_id) : null;
  }

  const isAdmissionDate = dateStr === admissionDateKigali;
  const isDischargeDate = dischargeDateKigali !== null && dateStr === dischargeDateKigali;

  // Rule 4: Same-day admission and discharge involving different beds -> fail closed & flag for manual review
  if (isAdmissionDate && isDischargeDate) {
    const involvedBeds = new Set();
    if (admissionBedId) involvedBeds.add(admissionBedId);
    for (const tr of transfers) {
      if (tr.transfer_date_kigali === dateStr && (!dischargedAtKigali || tr.transferred_at_kigali <= dischargedAtKigali)) {
        if (tr.from_bed_id) involvedBeds.add(Number(tr.from_bed_id));
        if (tr.to_bed_id) involvedBeds.add(Number(tr.to_bed_id));
      }
    }
    if (transfers.length === 0 && admission.bed_id) {
      involvedBeds.add(Number(admission.bed_id));
    }
    if (involvedBeds.size > 1) {
      return {
        ambiguous: true,
        manual_review_required: true,
        reason: 'SAME_DAY_ADMISSION_DISCHARGE_MULTI_BED_REVIEW_REQUIRED',
      };
    }
    return { ambiguous: false, bedId: admissionBedId, policy: 'same_day_single_bed' };
  }

  // Rule 2: Admission date -> bed assigned at admission
  if (isAdmissionDate) {
    return { ambiguous: false, bedId: admissionBedId, policy: 'admission_date' };
  }

  // Rule 3: Discharge date -> bed occupied immediately before discharge
  if (isDischargeDate) {
    const transfersBeforeDischarge = transfers.filter((tr) => tr.transferred_at_kigali <= dischargedAtKigali);
    if (transfersBeforeDischarge.length > 0) {
      const last = transfersBeforeDischarge[transfersBeforeDischarge.length - 1];
      if (!last.to_bed_id) {
        return { ambiguous: true, reason: 'TRANSFER_TARGET_BED_MISSING' };
      }
      return { ambiguous: false, bedId: Number(last.to_bed_id), policy: 'discharge_date' };
    }
    return { ambiguous: false, bedId: admissionBedId, policy: 'discharge_date' };
  }

  // Rule 1: Ordinary inpatient date -> bed occupied at midnight (00:00 Africa/Kigali)
  const midnightKigali = `${dateStr} 00:00:00`;
  const transfersAtOrBeforeMidnight = transfers.filter((tr) => tr.transferred_at_kigali <= midnightKigali);
  if (transfersAtOrBeforeMidnight.length > 0) {
    const last = transfersAtOrBeforeMidnight[transfersAtOrBeforeMidnight.length - 1];
    if (!last.to_bed_id) {
      return { ambiguous: true, reason: 'TRANSFER_TARGET_BED_MISSING' };
    }
    return { ambiguous: false, bedId: Number(last.to_bed_id), policy: 'ordinary_midnight_kigali' };
  }

  return { ambiguous: false, bedId: admissionBedId, policy: 'ordinary_midnight_kigali' };
}

async function resolveStrictBedTariffTx(conn, { bedId, visitId }) {
  if (!bedId) {
    throw new AppError(402, 'Admission has no bed assigned for daily bed billing.', 'BED_TARIFF_NOT_CONFIGURED');
  }

  const [bRows] = await conn.execute(
    `SELECT b.id, b.bed_number, b.hospitalization_service_id, b.facility_id AS bed_facility_id,
            w.ward_name, w.department_id, w.facility_id AS ward_facility_id,
            s.name AS service_name, s.service_type, COALESCE(s.is_active, 1) AS service_active
     FROM beds b
     LEFT JOIN wards w ON w.id = b.ward_id
     LEFT JOIN services s ON s.id = b.hospitalization_service_id
     WHERE b.id = ?
     LIMIT 1`,
    [bedId]
  );
  if (bRows.length === 0) {
    throw new AppError(404, 'Bed not found.', 'BED_NOT_FOUND');
  }
  const bed = bRows[0];

  if (!bed.hospitalization_service_id) {
    throw new AppError(
      402,
      `Bed ${bed.bed_number} is not mapped to an active hospitalization_service_id. Configure bed tariff mapping before daily bed billing.`,
      'BED_TARIFF_NOT_CONFIGURED'
    );
  }
  if (Number(bed.service_active) !== 1 || bed.service_type !== 'hospitalization') {
    throw new AppError(
      402,
      `Bed ${bed.bed_number} hospitalization service #${bed.hospitalization_service_id} is inactive or not of type "hospitalization".`,
      'BED_TARIFF_NOT_CONFIGURED'
    );
  }

  const facId = bed.bed_facility_id || bed.ward_facility_id || null;
  let facilityLevel = 1;
  if (facId) {
    const [fRows] = await conn.execute(
      `SELECT id, default_tariff_level FROM facilities WHERE id = ? AND is_active = 1 LIMIT 1`,
      [facId]
    );
    if (fRows.length > 0) {
      facilityLevel = [1, 2, 3].includes(Number(fRows[0].default_tariff_level))
        ? Number(fRows[0].default_tariff_level)
        : 1;
    }
  } else {
    const [fRows] = await conn.execute(
      `SELECT id, default_tariff_level FROM facilities WHERE is_active = 1 ORDER BY id ASC LIMIT 1`
    );
    if (fRows.length > 0) {
      facilityLevel = [1, 2, 3].includes(Number(fRows[0].default_tariff_level))
        ? Number(fRows[0].default_tariff_level)
        : 1;
    }
  }

  // Strictly use configured service_prices + facility tariff level; NEVER fall back to beds.daily_rate or admission_deposit_service_id
  const resolved = await resolveEffectiveUnitPriceTx(conn, {
    serviceId: Number(bed.hospitalization_service_id),
    visitId: Number(visitId),
    fallbackPrice: 0,
    tariffLevelOverride: facilityLevel,
  });

  if (resolved.unitPriceCents <= 0) {
    throw new AppError(
      402,
      `Hospitalization service "${bed.service_name}" for Bed ${bed.bed_number} has no approved tariff price for level ${facilityLevel}.`,
      'BED_TARIFF_NOT_CONFIGURED'
    );
  }

  return {
    bed,
    serviceId: Number(bed.hospitalization_service_id),
    tariffLevel: facilityLevel,
    unitPriceCents: resolved.unitPriceCents,
  };
}

async function accrueDailyBedChargeForDateTx(conn, { admissionId, dateStr, actorId = null, requestMeta = {} }) {
  const sourceKey = `bed:${admissionId}:${dateStr}`;

  const [aRows] = await conn.execute(`SELECT * FROM admissions WHERE id = ? FOR UPDATE`, [admissionId]);
  if (aRows.length === 0) throw new AppError(404, 'Admission not found.', 'ADMISSION_NOT_FOUND');
  const adm = aRows[0];

  const [vRows] = await conn.execute(`SELECT * FROM visits WHERE id = ? FOR UPDATE`, [adm.visit_id]);
  if (vRows.length === 0) throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');
  const visit = vRows[0];
  if (visit.status === 'cancelled') {
    return { created: false, skipped: true, reason: 'VISIT_CANCELLED' };
  }

  // Strict max 1 bed-day per admission per calendar date
  const [dupRows] = await conn.execute(
    `SELECT id FROM billing_events WHERE active_source_key = ? LIMIT 1 FOR UPDATE`,
    [sourceKey]
  );
  if (dupRows.length > 0) {
    return { created: false, deduplicated: true, billing_event_id: Number(dupRows[0].id) };
  }

  const bedLookup = await resolveBedForAdmissionDateTx(conn, adm, dateStr);
  if (bedLookup.ambiguous) {
    return {
      created: false,
      skipped: true,
      manual_review_required: Boolean(bedLookup.manual_review_required),
      reason: bedLookup.reason,
    };
  }

  const tariff = await resolveStrictBedTariffTx(conn, { bedId: bedLookup.bedId, visitId: visit.id });
  const initGateStatus = Number(visit.is_emergency_exception || 0) === 1 ? 'emergency_exception' : 'awaiting_payment';

  // Create individual service_order so every bed-day has its own individual payment gate
  const [ordIns] = await conn.execute(
    `INSERT INTO service_orders
       (visit_id, admission_id, consultation_id, service_id, ordered_by, quantity, unit_price, status, payment_gate_status, priority, clinical_notes, workflow_stage)
     VALUES (?, ?, NULL, ?, ?, 1, ?, 'done', ?, 'routine', ?, 'released')`,
    [
      visit.id,
      admissionId,
      tariff.serviceId,
      actorId || adm.admitting_doctor_id || 1,
      fromCents(tariff.unitPriceCents),
      initGateStatus,
      `Inpatient bed-day ${dateStr} (${tariff.bed.ward_name || 'Ward'} · Bed ${tariff.bed.bed_number})`,
    ]
  );
  const bedOrderId = Number(ordIns.insertId);

  const emitted = await emitBillingEventTx(conn, {
    patientId: Number(adm.patient_id),
    visitId: Number(visit.id),
    admissionId: Number(admissionId),
    departmentId: tariff.bed.department_id ? Number(tariff.bed.department_id) : null,
    sourceModule: 'inpatient',
    sourceType: 'admission_bed',
    sourceId: bedOrderId,
    activeSourceKey: sourceKey,
    serviceId: tariff.serviceId,
    description: `Inpatient Bed Charge (${tariff.bed.ward_name || 'Ward'} · Bed ${tariff.bed.bed_number} · ${dateStr})`,
    quantity: 1,
    tariffLevelOverride: tariff.tariffLevel,
    performedBy: actorId || adm.admitting_doctor_id || 1,
    actorId: actorId || adm.admitting_doctor_id || 1,
  });

  await logAuditEvent(
    {
      userId: actorId || adm.admitting_doctor_id || null,
      action: 'create',
      tableName: 'billing_events',
      recordId: emitted?.id || bedOrderId,
      newValue: {
        admission_id: admissionId,
        service_order_id: bedOrderId,
        charge_date: dateStr,
        unit_price: fromCents(tariff.unitPriceCents),
        tariff_level: tariff.tariffLevel,
        ...requestMeta,
      },
      reason: `Accrued daily inpatient bed charge for ${dateStr}`,
    },
    conn
  );

  return {
    created: true,
    admission_id: Number(admissionId),
    charge_date: dateStr,
    service_order_id: bedOrderId,
    billing_event: emitted,
  };
}

async function accrueOverdueBedChargesBatch({ asOfDate = null, actorId = null } = {}) {
  const [[dateRow]] = await pool.execute(
    `SELECT DATE_FORMAT(COALESCE(?, DATE(CONVERT_TZ(NOW(), @@session.time_zone, '+02:00'))), '%Y-%m-%d') AS eff_date`,
    [asOfDate]
  );
  const effToday = dateRow.eff_date;

  const [admissions] = await pool.execute(
    `SELECT id,
            DATE_FORMAT(CONVERT_TZ(admitted_at, @@session.time_zone, '+02:00'), '%Y-%m-%d') AS start_date,
            DATE_FORMAT(COALESCE(CONVERT_TZ(discharged_at, @@session.time_zone, '+02:00'), CONCAT(?, ' 00:00:00')), '%Y-%m-%d') AS end_date
     FROM admissions
     WHERE status IN ('admitted', 'discharged')
       AND DATE(CONVERT_TZ(admitted_at, @@session.time_zone, '+02:00')) <= ?`,
    [effToday, effToday]
  );

  let accruedCount = 0;
  let deduplicatedCount = 0;
  const errors = [];

  for (const adm of admissions) {
    // Enumerate calendar dates inclusive [start_date, min(end_date, effToday)]
    const endCap = adm.end_date <= effToday ? adm.end_date : effToday;
    const cur = new Date(`${adm.start_date}T00:00:00Z`);
    const end = new Date(`${endCap}T00:00:00Z`);
    while (cur <= end) {
      const dateStr = cur.toISOString().slice(0, 10);
      try {
        const res = await withTransaction((conn) =>
          accrueDailyBedChargeForDateTx(conn, { admissionId: Number(adm.id), dateStr, actorId })
        );
        if (res.created) accruedCount += 1;
        else if (res.deduplicated) deduplicatedCount += 1;
        else if (res.skipped) errors.push({ admission_id: Number(adm.id), date: dateStr, reason: res.reason });
      } catch (err) {
        errors.push({ admission_id: Number(adm.id), date: dateStr, reason: err.code || err.message });
      }
      cur.setUTCDate(cur.getUTCDate() + 1);
    }
  }

  return { accrued_count: accruedCount, deduplicated_count: deduplicatedCount, errors };
}

function startInpatientBedBillingScheduler({ intervalMs = 15 * 60 * 1000 } = {}) {
  const effectiveMs = Math.max(5000, Number(process.env.INPATIENT_BED_BILLING_INTERVAL_MS || intervalMs));
  let running = false;

  const runTick = async () => {
    if (running) return;
    running = true;
    try {
      const res = await accrueOverdueBedChargesBatch();
      if (res.accrued_count > 0) {
        console.log(`[MEDLINK Scheduler] Accrued ${res.accrued_count} inpatient daily bed charge(s).`);
      }
    } catch (err) {
      console.error('[MEDLINK Scheduler] Daily inpatient bed billing tick failed:', err.code || err.message);
    } finally {
      running = false;
    }
  };

  runTick();
  const timer = setInterval(runTick, effectiveMs);
  if (typeof timer.unref === 'function') timer.unref();

  return {
    runTick,
    stop() {
      clearInterval(timer);
    },
  };
}

// ============================================================================
// WORKSTREAM C: Admission-Level Financial Visibility (Full SQL Aggregates)
// ============================================================================

async function getAdmissionFinancialSummary(admissionId) {
  const [[adm]] = await pool.execute(
    `SELECT a.id, a.patient_id, a.visit_id, a.status, a.discharge_financial_status, a.payment_gate_status,
            v.visit_no, v.payer_type, v.is_emergency_exception, v.emergency_reason
     FROM admissions a
     JOIN visits v ON v.id = a.visit_id
     WHERE a.id = ?
     LIMIT 1`,
    [admissionId]
  );
  if (!adm) throw new AppError(404, 'Admission not found.', 'ADMISSION_NOT_FOUND');

  const visitId = Number(adm.visit_id);

  // 1. Admission-linked charges (bed charges + consumables linked directly to admission_id)
  const [[admChargeRow]] = await pool.execute(
    `SELECT
       COALESCE(SUM(CASE WHEN source_type = 'admission_bed' THEN gross_amount ELSE 0 END), 0) AS accrued_bed_charges,
       COALESCE(SUM(CASE WHEN source_type = 'service_order' AND admission_id = ? THEN gross_amount ELSE 0 END), 0) AS consumables_and_adm_orders,
       SUM(CASE WHEN source_type = 'admission_bed' THEN 1 ELSE 0 END) AS bed_days_count
     FROM billing_events
     WHERE (admission_id = ? OR (visit_id = ? AND source_type = 'admission_bed'))
       AND status NOT IN ('cancelled', 'reversed', 'credited')`,
    [admissionId, admissionId, visitId]
  );

  // 2. Visit-linked charges (pharmacy, lab, imaging, procedures)
  const [[visitChargeRow]] = await pool.execute(
    `SELECT
       COALESCE(SUM(CASE WHEN be.source_module = 'pharmacy' OR be.source_type = 'dispensation' THEN be.gross_amount ELSE 0 END), 0) AS pharmacy_charges,
       COALESCE(SUM(CASE WHEN s.service_type IN ('lab', 'imaging') THEN be.gross_amount ELSE 0 END), 0) AS lab_imaging_charges,
       COALESCE(SUM(CASE WHEN s.service_type IN ('procedure', 'nursing') OR be.source_type = 'nursing_procedure' THEN be.gross_amount ELSE 0 END), 0) AS procedures_charges
     FROM billing_events be
     LEFT JOIN services s ON s.id = be.service_id
     WHERE be.visit_id = ?
       AND be.status NOT IN ('cancelled', 'reversed', 'credited')`,
    [visitId]
  );

  // 3. Invoices & Payments (full SQL aggregates, strictly separating approved vs pending vs rejected, patient vs insurer)
  const [[invRow]] = await pool.execute(
    `SELECT
       COALESCE(SUM(total_amount), 0) AS total_invoiced,
       COALESCE(SUM(patient_amount), 0) AS patient_responsibility,
       COALESCE(SUM(insurance_amount), 0) AS insurer_responsibility
     FROM invoices
     WHERE visit_id = ? AND status NOT IN ('draft', 'cancelled', 'refunded')`,
    [visitId]
  );

  const [[payRow]] = await pool.execute(
    `SELECT
       COALESCE(SUM(CASE WHEN p.status = 'recorded' AND COALESCE(p.approval_status, 'approved') = 'approved' AND p.payment_type IN ('patient', 'sponsor') AND p.method <> 'insurance'
         THEN (CASE WHEN COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN -p.amount ELSE p.amount END) ELSE 0 END), 0) AS approved_patient_paid_net,
       COALESCE(SUM(CASE WHEN p.status = 'recorded' AND COALESCE(p.approval_status, 'approved') = 'approved' AND (p.payment_type = 'insurance' OR p.method = 'insurance')
         THEN (CASE WHEN COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN -p.amount ELSE p.amount END) ELSE 0 END), 0) AS approved_insurer_paid,
       SUM(CASE WHEN p.status = 'recorded' AND p.approval_status = 'pending_approval' THEN 1 ELSE 0 END) AS pending_payments_count,
       COALESCE(SUM(CASE WHEN p.status = 'recorded' AND p.approval_status = 'pending_approval' THEN p.amount ELSE 0 END), 0) AS pending_payments_amount,
       SUM(CASE WHEN p.approval_status = 'rejected' THEN 1 ELSE 0 END) AS rejected_payments_count,
       COALESCE(SUM(CASE WHEN p.approval_status = 'rejected' THEN p.amount ELSE 0 END), 0) AS rejected_payments_amount
     FROM payments p
     JOIN invoices i ON i.id = p.invoice_id
     WHERE i.visit_id = ?`,
    [visitId]
  );

  // 4. Supply requests & individual admission service gates
  const [supplySummaryRows] = await pool.execute(
    `SELECT status, COUNT(*) AS cnt, COALESCE(SUM(quantity), 0) AS total_qty, COALESCE(SUM(fulfilled_quantity), 0) AS fulfilled_qty
     FROM service_orders
     WHERE admission_id = ? AND consumable_item_id IS NOT NULL
     GROUP BY status`,
    [admissionId]
  );

  const [gateRows] = await pool.execute(
    `SELECT so.id AS order_id, so.service_id, so.consumable_item_id, so.quantity, so.fulfilled_quantity,
            so.unit_price, so.status, so.payment_gate_status, s.name AS service_name, s.service_type
     FROM service_orders so
     JOIN services s ON s.id = so.service_id
     WHERE so.admission_id = ?
     ORDER BY so.id DESC`,
    [admissionId]
  );

  const [claimsRows] = await pool.execute(
    `SELECT ic.id, ic.claim_no, ic.status, ic.claimed_amount, ic.approved_amount, ic.paid_amount
     FROM insurance_claims ic
     JOIN invoices i ON i.id = ic.invoice_id
     WHERE i.visit_id = ?
     ORDER BY ic.id DESC`,
    [visitId]
  );

  const [emergencyRows] = await pool.execute(
    `SELECT id, scope_type, followup_status, reason, authorized_at
     FROM emergency_financial_followups
     WHERE visit_id = ?
     ORDER BY id DESC`,
    [visitId]
  );

  const patientRespCents = toCents(invRow.patient_responsibility || 0);
  const patientPaidCents = toCents(payRow.approved_patient_paid_net || 0);
  const outstandingPatientCents = Math.max(0, patientRespCents - patientPaidCents);

  return {
    admission_id: Number(adm.id),
    visit_id: visitId,
    visit_no: adm.visit_no,
    payer_type: adm.payer_type,
    admission_status: adm.status,
    discharge_financial_status: adm.discharge_financial_status,
    is_emergency_exception: Number(adm.is_emergency_exception || 0) === 1,
    emergency_reason: adm.emergency_reason || null,
    admission_linked: {
      bed_days_count: Number(admChargeRow.bed_days_count || 0),
      accrued_bed_charges: Number(admChargeRow.accrued_bed_charges || 0),
      consumables_charges: Number(admChargeRow.consumables_and_adm_orders || 0),
    },
    visit_linked: {
      pharmacy_charges: Number(visitChargeRow.pharmacy_charges || 0),
      lab_imaging_charges: Number(visitChargeRow.lab_imaging_charges || 0),
      procedures_charges: Number(visitChargeRow.procedures_charges || 0),
    },
    totals: {
      total_invoiced: Number(invRow.total_invoiced || 0),
      patient_responsibility: Number(fromCents(patientRespCents)),
      insurer_responsibility: Number(invRow.insurer_responsibility || 0),
      approved_payments_net: Number(fromCents(patientPaidCents)),
      approved_insurer_paid: Number(payRow.approved_insurer_paid || 0),
      outstanding_patient_balance: Number(fromCents(outstandingPatientCents)),
      pending_payments_count: Number(payRow.pending_payments_count || 0),
      pending_payments_amount: Number(payRow.pending_payments_amount || 0),
      rejected_payments_count: Number(payRow.rejected_payments_count || 0),
      rejected_payments_amount: Number(payRow.rejected_payments_amount || 0),
    },
    supply_requests_summary: supplySummaryRows.map((r) => ({
      status: r.status,
      count: Number(r.cnt || 0),
      total_qty: Number(r.total_qty || 0),
      fulfilled_qty: Number(r.fulfilled_qty || 0),
    })),
    individual_gates: gateRows.map((g) => ({
      order_id: Number(g.order_id),
      service_name: g.service_name,
      service_type: g.service_type,
      is_consumable: Boolean(g.consumable_item_id),
      quantity: Number(g.quantity || 1),
      fulfilled_quantity: Number(g.fulfilled_quantity || 0),
      unit_price: Number(g.unit_price || 0),
      status: g.status,
      payment_gate_status: g.payment_gate_status,
    })),
    insurance_claims: claimsRows,
    emergency_followups: emergencyRows,
  };
}

/**
 * Stage P11 (M01-R15): Hour-capable inpatient billing using ward.hourly_rate
 */
async function accrueHourlyBedCharges({ admissionId, asOfTime = null, actorId = null, facilityIds = null, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [[adm]] = await conn.execute(
      `SELECT a.id, a.visit_id, a.patient_id, a.facility_id, a.bed_id,
              a.admitted_at, a.discharged_at, a.status, a.billing_basis, a.hours_billed,
              w.ward_name, w.hourly_rate
       FROM admissions a
       JOIN beds b ON b.id = a.bed_id
       JOIN wards w ON w.id = b.ward_id
       WHERE a.id = ? FOR UPDATE`,
      [Number(admissionId)]
    );
    if (!adm) throw new AppError(404, 'Admission not found.', 'ADMISSION_NOT_FOUND');
    if (Array.isArray(facilityIds) && facilityIds.length > 0 && !facilityIds.includes(Number(adm.facility_id))) {
      throw new AppError(403, 'Access denied for admission facility.', 'FORBIDDEN');
    }
    const hourlyRate = Number(adm.hourly_rate || 0);
    if (hourlyRate <= 0) {
      throw new AppError(409, `Ward "${adm.ward_name}" does not have an hourly_rate configured.`, 'HOURLY_TARIFF_UNCONFIGURED');
    }

    const startMs = new Date(adm.admitted_at).getTime();
    const endMs = adm.discharged_at
      ? new Date(adm.discharged_at).getTime()
      : asOfTime
        ? new Date(asOfTime).getTime()
        : Date.now();
    const elapsedHours = Math.max(1, Math.ceil(Math.max(0, endMs - startMs) / 3600000));
    const alreadyBilled = Number(adm.hours_billed || 0);
    const deltaHours = elapsedHours - alreadyBilled;
    if (deltaHours <= 0) {
      return { admission_id: adm.id, accrued_hours: 0, total_hours_billed: alreadyBilled, amount: 0 };
    }

    const activeKey = `bed_hr:${adm.id}:${elapsedHours}`;
    await emitBillingEventTx(conn, {
      patientId: Number(adm.patient_id),
      visitId: Number(adm.visit_id),
      sourceModule: 'inpatient',
      sourceType: 'admission_bed',
      sourceId: adm.id,
      activeSourceKey: activeKey,
      description: `Hourly Bed Stay (${adm.ward_name}) — ${deltaHours} hr(s) @ ${hourlyRate.toFixed(2)}`,
      quantity: deltaHours,
      fallbackUnitPrice: hourlyRate,
      performedBy: actorId,
      actorId,
      requestMeta,
    });

    await conn.execute(
      `UPDATE admissions SET billing_basis = 'hourly', hours_billed = ? WHERE id = ?`,
      [elapsedHours, adm.id]
    );

    return {
      admission_id: adm.id,
      accrued_hours: deltaHours,
      total_hours_billed: elapsedHours,
      hourly_rate: hourlyRate,
      amount: Number((deltaHours * hourlyRate).toFixed(2)),
    };
  });
}

module.exports = {
  listConsumableItems,
  listConsumableOrdersForAdmission,
  requestInpatientConsumable,
  issueInpatientConsumable,
  cancelInpatientConsumableOrder,
  resolveBedForAdmissionDateTx,
  resolveStrictBedTariffTx,
  accrueDailyBedChargeForDateTx,
  accrueHourlyBedCharges,
  accrueOverdueBedChargesBatch,
  startInpatientBedBillingScheduler,
  getAdmissionFinancialSummary,
};
