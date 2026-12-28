const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const {
  resolvePaymentAccountCode,
  postSystemJournalByCodesTx,
  postInvoiceIssuedJournalTx,
} = require('./glPosting.service');

const toCents = (n) => Math.round(Number(n || 0) * 100);
const fromCents = (c) => Number((Number(c || 0) / 100).toFixed(2));

function genCode(prefix) {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Allocate & deduct quantity across active non-expired batches in strict FEFO order (expiry_date ASC, id ASC).
 * Must be called inside an active DB transaction.
 */
async function allocateFefoBatchesTx(conn, { drugId, facilityId = null, quantity, preferredBatchNumber = null }) {
  const today = todayIso();
  const params = [Number(drugId)];
  let facFilter = '';
  if (facilityId) {
    facFilter = ' AND (facility_id = ? OR facility_id IS NULL)';
    params.push(Number(facilityId));
  }

  const [allBatches] = await conn.execute(
    `SELECT id, drug_id, facility_id, store_id, batch_number,
            DATE_FORMAT(expiry_date, '%Y-%m-%d') AS expiry_date_str,
            remaining_qty, reserved_qty, status, unit_cost
     FROM drug_batches
     WHERE drug_id = ? ${facFilter}
     ORDER BY expiry_date ASC, id ASC
     FOR UPDATE`,
    params
  );

  if (allBatches.length === 0) {
    return { hasBatchRecords: false, allocations: [] };
  }

  if (preferredBatchNumber) {
    const pref = allBatches.find((b) => b.batch_number === preferredBatchNumber);
    if (!pref) {
      throw new AppError(404, `Batch "${preferredBatchNumber}" not found for drug #${drugId}.`, 'BATCH_NOT_FOUND');
    }
    if (pref.status === 'recalled' || pref.status === 'quarantined') {
      throw new AppError(409, `Batch "${preferredBatchNumber}" is ${pref.status} and cannot be dispensed.`, 'BATCH_RESTRICTED');
    }
    if (pref.status === 'expired' || (pref.expiry_date_str && pref.expiry_date_str < today)) {
      throw new AppError(409, `Batch "${preferredBatchNumber}" expired on ${pref.expiry_date_str}.`, 'DRUG_EXPIRED');
    }
  }

  const eligible = allBatches.filter(
    (b) =>
      b.status === 'active' &&
      (!b.expiry_date_str || b.expiry_date_str >= today) &&
      Math.max(0, Number(b.remaining_qty || 0) - Number(b.reserved_qty || 0)) > 0
  );

  if (preferredBatchNumber) {
    eligible.sort((a, b) => {
      if (a.batch_number === preferredBatchNumber && b.batch_number !== preferredBatchNumber) return -1;
      if (b.batch_number === preferredBatchNumber && a.batch_number !== preferredBatchNumber) return 1;
      return String(a.expiry_date_str).localeCompare(String(b.expiry_date_str)) || a.id - b.id;
    });
  }

  const totalEligible = eligible.reduce(
    (sum, b) => sum + Math.max(0, Number(b.remaining_qty || 0) - Number(b.reserved_qty || 0)),
    0
  );

  if (totalEligible < quantity) {
    const hasRestrictedOnly = allBatches.some((b) => Number(b.remaining_qty || 0) > 0 && (b.status !== 'active' || (b.expiry_date_str && b.expiry_date_str < today)));
    throw new AppError(
      409,
      hasRestrictedOnly
        ? `Insufficient active non-expired batch stock for drug #${drugId} (available ${totalEligible}, requested ${quantity}; expired/recalled/quarantined batches excluded).`
        : `Insufficient batch stock for drug #${drugId}: available ${totalEligible}, requested ${quantity}.`,
      'INSUFFICIENT_STOCK'
    );
  }

  let remainingToAllocate = Number(quantity);
  const allocations = [];
  for (const b of eligible) {
    if (remainingToAllocate <= 0) break;
    const avail = Math.max(0, Number(b.remaining_qty || 0) - Number(b.reserved_qty || 0));
    if (avail <= 0) continue;
    const take = Math.min(avail, remainingToAllocate);
    const nextRem = Number(b.remaining_qty) - take;
    const nextStatus = nextRem <= 0 ? 'depleted' : 'active';
    await conn.execute(
      `UPDATE drug_batches SET remaining_qty = ?, status = ? WHERE id = ?`,
      [nextRem, nextStatus, b.id]
    );
    allocations.push({
      batchId: b.id,
      batchNumber: b.batch_number,
      expiryDate: b.expiry_date_str,
      quantityDeducted: take,
      unitCost: b.unit_cost !== null ? Number(b.unit_cost) : null,
    });
    remainingToAllocate -= take;
  }

  return { hasBatchRecords: true, allocations };
}

/**
 * Sync drugs.stock_qty to match active+available drug_batches.remaining_qty for consistency.
 */
async function syncDrugStockFromBatchesTx(conn, drugId) {
  const [[sumRow]] = await conn.execute(
    `SELECT COALESCE(SUM(CASE WHEN status = 'active' THEN remaining_qty ELSE 0 END), 0) AS active_qty
     FROM drug_batches WHERE drug_id = ?`,
    [Number(drugId)]
  );
  const activeQty = Number(sumRow?.active_qty || 0);
  await conn.execute(`UPDATE drugs SET stock_qty = ? WHERE id = ?`, [activeQty, Number(drugId)]);
  return activeQty;
}

async function listDrugBatches({ drugId = null, facilityId = null, status = null } = {}) {
  const params = [];
  let where = '1=1';
  if (drugId) {
    where += ' AND b.drug_id = ?';
    params.push(Number(drugId));
  }
  if (facilityId) {
    where += ' AND (b.facility_id = ? OR b.facility_id IS NULL)';
    params.push(Number(facilityId));
  }
  if (status) {
    where += ' AND b.status = ?';
    params.push(String(status));
  }
  const [rows] = await pool.execute(
    `SELECT b.id, b.drug_id, d.code AS drug_code, d.name AS drug_name, d.unit, d.is_controlled, d.requires_prescription,
            b.facility_id, b.store_id, s.name AS store_name, b.batch_number,
            DATE_FORMAT(b.manufacturing_date, '%Y-%m-%d') AS manufacturing_date,
            DATE_FORMAT(b.expiry_date, '%Y-%m-%d') AS expiry_date,
            b.supplier_vendor_id, b.unit_cost, b.received_qty, b.remaining_qty, b.reserved_qty,
            b.status, b.quarantine_reason, b.created_at
     FROM drug_batches b
     JOIN drugs d ON d.id = b.drug_id
     LEFT JOIN stores s ON s.id = b.store_id
     WHERE ${where}
     ORDER BY b.expiry_date ASC, b.id ASC`,
    params
  );
  return rows;
}

async function createDrugBatch({
  drugId,
  facilityId,
  storeId = null,
  batchNumber,
  manufacturingDate = null,
  expiryDate,
  supplierVendorId = null,
  unitCost = null,
  quantity,
  actorId,
  requestMeta = {},
}) {
  if (!drugId || !batchNumber || !expiryDate || !Number.isInteger(Number(quantity)) || Number(quantity) <= 0) {
    throw new AppError(400, 'drug_id, batch_number, expiry_date, and positive integer quantity are required.', 'VALIDATION_ERROR');
  }
  const qty = Number(quantity);
  const today = todayIso();
  const exp = String(expiryDate).slice(0, 10);
  const initialStatus = exp < today ? 'expired' : 'active';

  return withTransaction(async (conn) => {
    const [[drug]] = await conn.execute(`SELECT id, name FROM drugs WHERE id = ? FOR UPDATE`, [Number(drugId)]);
    if (!drug) throw new AppError(404, 'Drug not found.', 'DRUG_NOT_FOUND');

    const [ins] = await conn.execute(
      `INSERT INTO drug_batches
         (drug_id, facility_id, store_id, batch_number, manufacturing_date, expiry_date, supplier_vendor_id, unit_cost, received_qty, remaining_qty, status, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        Number(drugId),
        facilityId ? Number(facilityId) : null,
        storeId ? Number(storeId) : null,
        String(batchNumber).trim().slice(0, 64),
        manufacturingDate ? String(manufacturingDate).slice(0, 10) : null,
        exp,
        supplierVendorId ? Number(supplierVendorId) : null,
        unitCost !== null && unitCost !== undefined ? Number(unitCost) : null,
        qty,
        qty,
        initialStatus,
        actorId,
      ]
    );

    const nextStock = await syncDrugStockFromBatchesTx(conn, drugId);
    await conn.execute(
      `INSERT INTO drug_stock_movements
         (drug_id, movement_type, quantity_delta, balance_after, batch_number, expiry_date, reference_type, reference_id, reason, performed_by)
       VALUES (?, 'restock', ?, ?, ?, ?, 'drug_batch', ?, ?, ?)`,
      [Number(drugId), qty, nextStock, String(batchNumber).trim(), exp, ins.insertId, `Batch ${batchNumber} received`, actorId]
    );

    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'drug_batches', recordId: ins.insertId, newValue: { drug_id: drugId, batch_number: batchNumber, quantity: qty, expiry_date: exp }, ...requestMeta },
      conn
    );

    const [[created]] = await conn.execute(`SELECT * FROM drug_batches WHERE id = ?`, [ins.insertId]);
    return created;
  });
}

async function quarantineOrRecallBatch({ batchId, recallType = 'quarantine', reason, actorId, requestMeta = {} }) {
  if (!batchId || !reason || !String(reason).trim()) {
    throw new AppError(400, 'batch_id and reason are required.', 'VALIDATION_ERROR');
  }
  const allowed = ['manufacturer_recall', 'expired_disposal', 'damaged', 'patient_return', 'quarantine'];
  if (!allowed.includes(recallType)) {
    throw new AppError(400, 'Invalid recall_type.', 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const [[batch]] = await conn.execute(`SELECT * FROM drug_batches WHERE id = ? FOR UPDATE`, [Number(batchId)]);
    if (!batch) throw new AppError(404, 'Drug batch not found.', 'BATCH_NOT_FOUND');

    const nextBatchStatus = recallType === 'manufacturer_recall' ? 'recalled' : 'quarantined';
    await conn.execute(
      `UPDATE drug_batches SET status = ?, quarantine_reason = ? WHERE id = ?`,
      [nextBatchStatus, String(reason).trim().slice(0, 255), batch.id]
    );

    await syncDrugStockFromBatchesTx(conn, batch.drug_id);

    const [ins] = await conn.execute(
      `INSERT INTO drug_recalls
         (facility_id, drug_id, batch_id, batch_number, recall_type, quantity, reason, status, reported_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'quarantined', ?)`,
      [batch.facility_id, batch.drug_id, batch.id, batch.batch_number, recallType, Number(batch.remaining_qty || 0), String(reason).trim().slice(0, 255), actorId]
    );

    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'drug_recalls', recordId: ins.insertId, newValue: { batch_id: batch.id, recall_type: recallType, status: nextBatchStatus }, ...requestMeta },
      conn
    );

    const [[rec]] = await conn.execute(`SELECT * FROM drug_recalls WHERE id = ?`, [ins.insertId]);
    return rec;
  });
}

async function listDrugRecalls({ facilityId = null, status = null } = {}) {
  const params = [];
  let where = '1=1';
  if (facilityId) {
    where += ' AND (r.facility_id = ? OR r.facility_id IS NULL)';
    params.push(Number(facilityId));
  }
  if (status) {
    where += ' AND r.status = ?';
    params.push(String(status));
  }
  const [rows] = await pool.execute(
    `SELECT r.*, d.name AS drug_name, d.code AS drug_code, u.full_name AS reported_by_name, v.full_name AS verified_by_name
     FROM drug_recalls r
     JOIN drugs d ON d.id = r.drug_id
     LEFT JOIN users u ON u.id = r.reported_by
     LEFT JOIN users v ON v.id = r.verified_by
     WHERE ${where}
     ORDER BY r.created_at DESC, r.id DESC`,
    params
  );
  return rows;
}

async function verifyAndDisposeRecall({ recallId, decision, disposalNotes = null, actorId, requestMeta = {} }) {
  if (!['disposed', 'returned_to_stock'].includes(decision)) {
    throw new AppError(400, 'decision must be disposed or returned_to_stock.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [[rec]] = await conn.execute(`SELECT * FROM drug_recalls WHERE id = ? FOR UPDATE`, [Number(recallId)]);
    if (!rec) throw new AppError(404, 'Recall/quarantine record not found.', 'NOT_FOUND');
    if (Number(rec.reported_by) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: reporter cannot verify own recall/return disposition.', 'SELF_APPROVAL_BLOCKED');
    }

    if (rec.batch_id) {
      const [[batch]] = await conn.execute(`SELECT * FROM drug_batches WHERE id = ? FOR UPDATE`, [rec.batch_id]);
      if (batch) {
        if (decision === 'returned_to_stock') {
          const today = todayIso();
          const exp = batch.expiry_date instanceof Date ? batch.expiry_date.toISOString().slice(0, 10) : String(batch.expiry_date).slice(0, 10);
          if (exp < today) {
            throw new AppError(409, 'Cannot return an expired batch to saleable stock.', 'DRUG_EXPIRED');
          }
          await conn.execute(`UPDATE drug_batches SET status = 'active', quarantine_reason = NULL WHERE id = ?`, [batch.id]);
        } else {
          await conn.execute(`UPDATE drug_batches SET status = 'recalled', remaining_qty = 0 WHERE id = ?`, [batch.id]);
        }
        await syncDrugStockFromBatchesTx(conn, rec.drug_id);
      }
    }

    await conn.execute(
      `UPDATE drug_recalls SET status = ?, verified_by = ?, verified_at = NOW(), disposal_notes = ? WHERE id = ?`,
      [decision, actorId, disposalNotes || null, rec.id]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'drug_recalls', recordId: rec.id, newValue: { decision, disposal_notes: disposalNotes }, ...requestMeta },
      conn
    );
    const [[updated]] = await conn.execute(`SELECT * FROM drug_recalls WHERE id = ?`, [rec.id]);
    return updated;
  });
}

async function listControlledDrugLogs({ drugId = null, facilityId = null } = {}) {
  const params = [];
  let where = '1=1';
  if (drugId) {
    where += ' AND c.drug_id = ?';
    params.push(Number(drugId));
  }
  if (facilityId) {
    where += ' AND (c.facility_id = ? OR c.facility_id IS NULL)';
    params.push(Number(facilityId));
  }
  const [rows] = await pool.execute(
    `SELECT c.*, d.name AS drug_name, d.code AS drug_code, b.batch_number,
            u.full_name AS performed_by_name, w.full_name AS witnessed_by_name, p.full_name AS patient_name
     FROM controlled_drug_logs c
     JOIN drugs d ON d.id = c.drug_id
     LEFT JOIN drug_batches b ON b.id = c.batch_id
     LEFT JOIN users u ON u.id = c.performed_by
     LEFT JOIN users w ON w.id = c.witnessed_by
     LEFT JOIN patients p ON p.id = c.patient_id
     WHERE ${where}
     ORDER BY c.created_at DESC, c.id DESC
     LIMIT 200`,
    params
  );
  return rows;
}

/**
 * Walk-in OTC Point of Sale (M02-R04)
 */
async function createPosSale({
  facilityId,
  patientId = null,
  customerName = null,
  customerPhone = null,
  items = [],
  discountAmount = 0,
  paymentMethod = 'cash',
  clientRequestId = null,
  witnessedBy = null,
  actorId,
  requestMeta = {},
}) {
  if (!facilityId) throw new AppError(400, 'facility_id is required.', 'VALIDATION_ERROR');
  if (!Array.isArray(items) || items.length === 0) {
    throw new AppError(400, 'At least one OTC item is required.', 'VALIDATION_ERROR');
  }
  const allowedMethods = ['cash', 'momo', 'mtn_momo_code', 'airtel', 'card', 'bank'];
  if (!allowedMethods.includes(paymentMethod)) {
    throw new AppError(400, `payment_method must be one of: ${allowedMethods.join(', ')}.`, 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    if (clientRequestId) {
      const [[dup]] = await conn.execute(
        `SELECT id FROM pharmacy_pos_sales WHERE facility_id = ? AND client_request_id = ? LIMIT 1`,
        [Number(facilityId), String(clientRequestId)]
      );
      if (dup) {
        throw new AppError(409, 'Duplicate OTC POS sale request.', 'DUPLICATE_POS_SALE');
      }
    }

    let subtotalCents = 0;
    const preparedLines = [];

    for (const item of items) {
      const drugId = Number(item.drug_id);
      const qty = Number(item.quantity);
      if (!drugId || !Number.isInteger(qty) || qty <= 0) {
        throw new AppError(400, 'Each item requires drug_id and positive integer quantity.', 'VALIDATION_ERROR');
      }

      const [[drug]] = await conn.execute(
        `SELECT id, name, unit, unit_price, unit_cost, stock_qty, is_active, is_controlled, requires_prescription
         FROM drugs WHERE id = ? FOR UPDATE`,
        [drugId]
      );
      if (!drug) throw new AppError(404, `Drug #${drugId} not found.`, 'DRUG_NOT_FOUND');
      if (Number(drug.is_active) === 0) {
        throw new AppError(409, `Drug "${drug.name}" is inactive.`, 'DRUG_INACTIVE');
      }
      if (Number(drug.requires_prescription) === 1) {
        throw new AppError(409, `Drug "${drug.name}" requires a prescription and cannot be sold via OTC POS.`, 'PRESCRIPTION_REQUIRED');
      }
      if (Number(drug.is_controlled) === 1) {
        if (!witnessedBy || Number(witnessedBy) === Number(actorId)) {
          throw new AppError(400, `Controlled substance "${drug.name}" requires a separate witnessed_by user.`, 'CONTROLLED_WITNESS_REQUIRED');
        }
      }

      const { hasBatchRecords, allocations } = await allocateFefoBatchesTx(conn, {
        drugId,
        facilityId,
        quantity: qty,
        preferredBatchNumber: item.batch_number || null,
      });

      if (!hasBatchRecords) {
        if (Number(drug.stock_qty || 0) < qty) {
          throw new AppError(409, `Insufficient stock for "${drug.name}".`, 'INSUFFICIENT_STOCK');
        }
        await conn.execute(`UPDATE drugs SET stock_qty = stock_qty - ? WHERE id = ?`, [qty, drugId]);
      } else {
        await syncDrugStockFromBatchesTx(conn, drugId);
      }

      const unitPriceCents = toCents(drug.unit_price);
      const lineTotalCents = unitPriceCents * qty;
      subtotalCents += lineTotalCents;

      preparedLines.push({
        drug,
        qty,
        unitPrice: fromCents(unitPriceCents),
        lineTotal: fromCents(lineTotalCents),
        allocations: allocations.length > 0 ? allocations : [{ batchId: null, batchNumber: item.batch_number || null, expiryDate: null, quantityDeducted: qty }],
      });
    }

    const discountCents = toCents(discountAmount);
    if (discountCents < 0 || discountCents > subtotalCents) {
      throw new AppError(400, 'discount_amount must be between 0 and subtotal.', 'VALIDATION_ERROR');
    }
    const totalCents = subtotalCents - discountCents;
    const totalAmount = fromCents(totalCents);
    const saleNo = genCode('POS');
    const invoiceNo = genCode('INV-POS');
    const receiptNo = genCode('RCP-POS');

    const [invRes] = await conn.execute(
      `INSERT INTO invoices
         (invoice_no, visit_id, patient_id, facility_id, payer_type, status,
          subtotal_amount, discount_amount, total_amount, insurance_amount, patient_amount,
          issued_by, issued_at, created_by, notes)
       VALUES (?, NULL, ?, ?, 'self_pay', 'paid', ?, ?, ?, 0, ?, ?, NOW(), ?, ?)`,
      [
        invoiceNo,
        patientId ? Number(patientId) : null,
        Number(facilityId),
        fromCents(subtotalCents),
        fromCents(discountCents),
        totalAmount,
        totalAmount,
        actorId,
        actorId,
        `Pharmacy OTC POS ${saleNo}${customerName ? ` — ${customerName}` : ''}`,
      ]
    );
    const invoiceId = invRes.insertId;

    for (const line of preparedLines) {
      await conn.execute(
        `INSERT INTO invoice_items
           (invoice_id, item_type, drug_id, description, quantity, unit_price, discount_amount,
            line_total, eligible_amount, insurance_share, patient_share, created_by)
         VALUES (?, 'pharmacy', ?, ?, ?, ?, 0, ?, ?, 0, ?, ?)`,
        [invoiceId, line.drug.id, `${line.drug.name} (OTC)`, line.qty, line.unitPrice, line.lineTotal, line.lineTotal, line.lineTotal, actorId]
      );
    }

    const [payRes] = await conn.execute(
      `INSERT INTO payments
         (invoice_id, payment_type, transaction_kind, payment_direction, payer_name, amount, method,
          received_by, receipt_no, status, approval_status, approved_by, approved_at, facility_id, notes)
       VALUES (?, 'patient', 'payment', 'inflow', ?, ?, ?, ?, ?, 'recorded', 'approved', ?, NOW(), ?, ?)`,
      [
        invoiceId,
        customerName || 'Walk-in Customer',
        totalAmount,
        paymentMethod,
        actorId,
        receiptNo,
        actorId,
        Number(facilityId),
        `OTC POS Sale ${saleNo}`,
      ]
    );
    const paymentId = payRes.insertId;

    await postInvoiceIssuedJournalTx(conn, {
      invoiceId,
      invoiceNo,
      totalCents,
      insuranceCents: 0,
      patientCents: totalCents,
      actorId,
      requestMeta,
    });

    const cashAcct = resolvePaymentAccountCode(paymentMethod);
    const jeRes = await postSystemJournalByCodesTx(conn, {
      sourceType: 'payment_collected',
      sourceId: paymentId,
      description: `OTC POS Payment ${receiptNo}`,
      lines: [
        { accountCode: cashAcct, debitAmount: totalAmount, creditAmount: 0, memo: receiptNo },
        { accountCode: '1100', debitAmount: 0, creditAmount: totalAmount, memo: invoiceNo },
      ],
      actorId,
      facilityId: Number(facilityId),
      requestMeta,
    });
    const jeId = jeRes?.id || (typeof jeRes === 'number' ? jeRes : null);
    if (jeId) {
      await conn.execute(`UPDATE payments SET gl_journal_entry_id = ? WHERE id = ?`, [jeId, paymentId]);
    }

    const [posRes] = await conn.execute(
      `INSERT INTO pharmacy_pos_sales
         (sale_no, facility_id, patient_id, customer_name, customer_phone, invoice_id, payment_id,
          subtotal, discount_amount, tax_amount, total_amount, payment_method, status, client_request_id, cashier_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'paid', ?, ?)`,
      [
        saleNo,
        Number(facilityId),
        patientId ? Number(patientId) : null,
        customerName || null,
        customerPhone || null,
        invoiceId,
        paymentId,
        fromCents(subtotalCents),
        fromCents(discountCents),
        totalAmount,
        paymentMethod,
        clientRequestId || null,
        actorId,
      ]
    );
    const posSaleId = posRes.insertId;

    for (const line of preparedLines) {
      for (const alloc of line.allocations) {
        await conn.execute(
          `INSERT INTO pharmacy_pos_sale_items
             (pos_sale_id, drug_id, batch_id, batch_number, quantity, unit_price, line_total)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            posSaleId,
            line.drug.id,
            alloc.batchId,
            alloc.batchNumber,
            alloc.quantityDeducted,
            line.unitPrice,
            fromCents(toCents(line.unitPrice) * alloc.quantityDeducted),
          ]
        );
        const [[dAfter]] = await conn.execute(`SELECT stock_qty FROM drugs WHERE id = ?`, [line.drug.id]);
        await conn.execute(
          `INSERT INTO drug_stock_movements
             (drug_id, movement_type, quantity_delta, balance_after, batch_number, expiry_date, reference_type, reference_id, reason, performed_by)
           VALUES (?, 'dispense', ?, ?, ?, ?, 'pos_sale', ?, ?, ?)`,
          [
            line.drug.id,
            -alloc.quantityDeducted,
            Number(dAfter?.stock_qty || 0),
            alloc.batchNumber,
            alloc.expiryDate,
            posSaleId,
            `OTC POS Sale ${saleNo}`,
            actorId,
          ]
        );
        if (Number(line.drug.is_controlled) === 1) {
          await conn.execute(
            `INSERT INTO controlled_drug_logs
               (facility_id, drug_id, batch_id, pos_sale_id, action_type, quantity_delta, balance_after, patient_id, performed_by, witnessed_by, notes)
             VALUES (?, ?, ?, ?, 'pos_sale', ?, ?, ?, ?, ?, ?)`,
            [
              Number(facilityId),
              line.drug.id,
              alloc.batchId,
              posSaleId,
              -alloc.quantityDeducted,
              Number(dAfter?.stock_qty || 0),
              patientId ? Number(patientId) : null,
              actorId,
              witnessedBy ? Number(witnessedBy) : null,
              `OTC POS Sale ${saleNo}`,
            ]
          );
        }
      }
    }

    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'pharmacy_pos_sales', recordId: posSaleId, newValue: { sale_no: saleNo, total_amount: totalAmount, payment_method: paymentMethod }, ...requestMeta },
      conn
    );

    const [[sale]] = await conn.execute(`SELECT * FROM pharmacy_pos_sales WHERE id = ?`, [posSaleId]);
    const [saleItems] = await conn.execute(`SELECT * FROM pharmacy_pos_sale_items WHERE pos_sale_id = ?`, [posSaleId]);
    return { ...sale, invoice_no: invoiceNo, receipt_no: receiptNo, items: saleItems };
  });
}

async function listPosSales({ facilityIds = null, status = null } = {}) {
  const params = [];
  let where = '1=1';
  if (Array.isArray(facilityIds) && facilityIds.length > 0) {
    where += ` AND s.facility_id IN (${facilityIds.map(() => '?').join(',')})`;
    params.push(...facilityIds);
  }
  if (status) {
    where += ' AND s.status = ?';
    params.push(String(status));
  }
  const [rows] = await pool.execute(
    `SELECT s.*, i.invoice_no, p.receipt_no, u.full_name AS cashier_name
     FROM pharmacy_pos_sales s
     JOIN invoices i ON i.id = s.invoice_id
     LEFT JOIN payments p ON p.id = s.payment_id
     LEFT JOIN users u ON u.id = s.cashier_user_id
     WHERE ${where}
     ORDER BY s.created_at DESC, s.id DESC
     LIMIT 100`,
    params
  );
  return rows;
}

async function returnPosSale({ saleId, reason, restockVerified = false, actorId, facilityIds = null, requestMeta = {} }) {
  if (!reason || !String(reason).trim()) {
    throw new AppError(400, 'return_reason is required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [[sale]] = await conn.execute(`SELECT * FROM pharmacy_pos_sales WHERE id = ? FOR UPDATE`, [Number(saleId)]);
    if (!sale) throw new AppError(404, 'POS sale not found.', 'NOT_FOUND');
    if (Array.isArray(facilityIds) && facilityIds.length > 0 && !facilityIds.includes(Number(sale.facility_id))) {
      throw new AppError(403, 'Access denied for target facility.', 'FORBIDDEN');
    }
    if (sale.status === 'refunded' || sale.status === 'cancelled') {
      throw new AppError(409, `POS sale is already ${sale.status}.`, 'INVALID_STATUS_TRANSITION');
    }
    if (Number(sale.cashier_user_id) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: cashier cannot approve own POS refund.', 'SELF_APPROVAL_BLOCKED');
    }

    const [items] = await conn.execute(`SELECT * FROM pharmacy_pos_sale_items WHERE pos_sale_id = ?`, [sale.id]);
    for (const it of items) {
      if (restockVerified && it.batch_id) {
        await conn.execute(
          `UPDATE drug_batches SET remaining_qty = remaining_qty + ?, status = 'active' WHERE id = ?`,
          [Number(it.quantity), it.batch_id]
        );
        const nextStock = await syncDrugStockFromBatchesTx(conn, it.drug_id);
        await conn.execute(
          `INSERT INTO drug_stock_movements
             (drug_id, movement_type, quantity_delta, balance_after, batch_number, reference_type, reference_id, reason, performed_by)
           VALUES (?, 'return', ?, ?, ?, 'pos_return', ?, ?, ?)`,
          [it.drug_id, Number(it.quantity), nextStock, it.batch_number, sale.id, String(reason).trim(), actorId]
        );
      } else {
        await conn.execute(
          `INSERT INTO drug_recalls (facility_id, drug_id, batch_id, batch_number, recall_type, quantity, reason, status, reported_by)
           VALUES (?, ?, ?, ?, 'patient_return', ?, ?, 'quarantined', ?)`,
          [sale.facility_id, it.drug_id, it.batch_id, it.batch_number, Number(it.quantity), String(reason).trim(), actorId]
        );
      }
      await conn.execute(`UPDATE pharmacy_pos_sale_items SET returned_qty = quantity WHERE id = ?`, [it.id]);
    }

    const cashAcct = resolvePaymentAccountCode(sale.payment_method);
    const totalAmt = Number(sale.total_amount);
    if (totalAmt > 0) {
      await postSystemJournalByCodesTx(conn, {
        sourceType: 'pos_refund',
        sourceId: sale.id,
        description: `OTC POS Refund ${sale.sale_no}`,
        lines: [
          { accountCode: '4040', debitAmount: totalAmt, creditAmount: 0, memo: sale.sale_no },
          { accountCode: cashAcct, debitAmount: 0, creditAmount: totalAmt, memo: sale.sale_no },
        ],
        actorId,
        facilityId: Number(sale.facility_id),
        requestMeta,
      });
    }

    await conn.execute(`UPDATE invoices SET status = 'refunded' WHERE id = ?`, [sale.invoice_id]);
    if (sale.payment_id) {
      await conn.execute(
        `UPDATE payments SET status = 'reversed', reversed_by = ?, reversed_at = NOW(), reversal_reason = ? WHERE id = ?`,
        [actorId, String(reason).trim(), sale.payment_id]
      );
    }
    await conn.execute(
      `UPDATE pharmacy_pos_sales SET status = 'refunded', returned_by = ?, returned_at = NOW(), return_reason = ? WHERE id = ?`,
      [actorId, String(reason).trim(), sale.id]
    );

    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'pharmacy_pos_sales', recordId: sale.id, newValue: { status: 'refunded', restock_verified: restockVerified }, ...requestMeta },
      conn
    );
    const [[updated]] = await conn.execute(`SELECT * FROM pharmacy_pos_sales WHERE id = ?`, [sale.id]);
    return updated;
  });
}

async function getPharmacyAnalyticsDashboard({ facilityIds = null } = {}) {
  const today = todayIso();
  const in30 = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);

  const [[stockSummary]] = await pool.execute(
    `SELECT COUNT(*) AS total_drugs,
            SUM(CASE WHEN is_active = 1 AND stock_qty <= 0 THEN 1 ELSE 0 END) AS out_of_stock_count,
            SUM(CASE WHEN is_active = 1 AND stock_qty > 0 AND stock_qty <= reorder_level THEN 1 ELSE 0 END) AS low_stock_count,
            COALESCE(SUM(COALESCE(unit_cost, unit_price, 0) * GREATEST(0, stock_qty)), 0) AS total_stock_value
     FROM drugs`
  );

  const [[batchSummary]] = await pool.execute(
    `SELECT SUM(CASE WHEN status = 'active' AND expiry_date < ? AND remaining_qty > 0 THEN 1 ELSE 0 END) AS expired_batches,
            SUM(CASE WHEN status = 'active' AND expiry_date >= ? AND expiry_date <= ? AND remaining_qty > 0 THEN 1 ELSE 0 END) AS near_expiry_30d_batches,
            SUM(CASE WHEN status IN ('quarantined','recalled') THEN 1 ELSE 0 END) AS quarantined_or_recalled_batches
     FROM drug_batches`,
    [today, today, in30]
  );

  const posParams = [];
  let posWhere = '1=1';
  if (Array.isArray(facilityIds) && facilityIds.length > 0) {
    posWhere += ` AND facility_id IN (${facilityIds.map(() => '?').join(',')})`;
    posParams.push(...facilityIds);
  }
  const [[posSummary]] = await pool.execute(
    `SELECT COUNT(*) AS total_pos_sales,
            COALESCE(SUM(CASE WHEN status = 'paid' THEN total_amount ELSE 0 END), 0) AS pos_revenue,
            COALESCE(SUM(CASE WHEN status = 'refunded' THEN total_amount ELSE 0 END), 0) AS pos_refunds
     FROM pharmacy_pos_sales
     WHERE ${posWhere}`,
    posParams
  );

  const [[rxSummary]] = await pool.execute(
    `SELECT SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending_rx,
            SUM(CASE WHEN status = 'partially_dispensed' THEN 1 ELSE 0 END) AS partial_rx,
            SUM(CASE WHEN status = 'dispensed' THEN 1 ELSE 0 END) AS dispensed_rx
     FROM prescriptions`
  );

  const [[ctrlSummary]] = await pool.execute(
    `SELECT COUNT(*) AS controlled_movements_count FROM controlled_drug_logs`
  );

  return {
    stock: stockSummary,
    batches: batchSummary,
    pos: posSummary,
    prescriptions: rxSummary,
    controlled: ctrlSummary,
  };
}

/**
 * Inter-store Stock Transfers (M02-R05 & M13-R02)
 */
async function listStockTransfers({ facilityIds = null, status = null } = {}) {
  const params = [];
  let where = '1=1';
  if (Array.isArray(facilityIds) && facilityIds.length > 0) {
    where += ` AND t.facility_id IN (${facilityIds.map(() => '?').join(',')})`;
    params.push(...facilityIds);
  }
  if (status) {
    where += ' AND t.status = ?';
    params.push(String(status));
  }
  const [rows] = await pool.execute(
    `SELECT t.*, fs.name AS from_store_name, ts.name AS to_store_name, u.full_name AS requested_by_name
     FROM stock_transfers t
     JOIN stores fs ON fs.id = t.from_store_id
     JOIN stores ts ON ts.id = t.to_store_id
     LEFT JOIN users u ON u.id = t.requested_by
     WHERE ${where}
     ORDER BY t.created_at DESC, t.id DESC`,
    params
  );
  return rows;
}

async function createStockTransfer({ facilityId, fromStoreId, toStoreId, toDepartmentId = null, notes = null, items = [], actorId, requestMeta = {} }) {
  if (!facilityId || !fromStoreId || !toStoreId || Number(fromStoreId) === Number(toStoreId)) {
    throw new AppError(400, 'facility_id, distinct from_store_id and to_store_id are required.', 'VALIDATION_ERROR');
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw new AppError(400, 'At least one transfer item is required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [stores] = await conn.execute(
      `SELECT id, facility_id FROM stores WHERE id IN (?, ?)`,
      [Number(fromStoreId), Number(toStoreId)]
    );
    if (stores.length !== 2 || stores.some((s) => Number(s.facility_id) !== Number(facilityId))) {
      throw new AppError(403, 'Both stores must belong to the authorized facility.', 'FORBIDDEN');
    }

    const transferNo = genCode('TRF-STK');
    const [ins] = await conn.execute(
      `INSERT INTO stock_transfers (transfer_no, facility_id, from_store_id, to_store_id, to_department_id, status, notes, requested_by)
       VALUES (?, ?, ?, ?, ?, 'requested', ?, ?)`,
      [transferNo, Number(facilityId), Number(fromStoreId), Number(toStoreId), toDepartmentId ? Number(toDepartmentId) : null, notes || null, actorId]
    );
    const transferId = ins.insertId;

    for (const it of items) {
      const qty = Number(it.requested_qty || it.quantity);
      if (!Number.isInteger(qty) || qty <= 0) {
        throw new AppError(400, 'Each item requires positive integer requested_qty.', 'VALIDATION_ERROR');
      }
      await conn.execute(
        `INSERT INTO stock_transfer_items (transfer_id, item_category, drug_id, consumable_item_id, batch_id, requested_qty)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [transferId, it.item_category || 'drug', it.drug_id || null, it.consumable_item_id || null, it.batch_id || null, qty]
      );
    }

    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'stock_transfers', recordId: transferId, newValue: { transfer_no: transferNo, from_store_id: fromStoreId, to_store_id: toStoreId }, ...requestMeta },
      conn
    );
    const [[created]] = await conn.execute(`SELECT * FROM stock_transfers WHERE id = ?`, [transferId]);
    return created;
  });
}

async function approveStockTransfer({ transferId, actorId, facilityIds = null, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [[trf]] = await conn.execute(`SELECT * FROM stock_transfers WHERE id = ? FOR UPDATE`, [Number(transferId)]);
    if (!trf) throw new AppError(404, 'Stock transfer not found.', 'NOT_FOUND');
    if (Array.isArray(facilityIds) && facilityIds.length > 0 && !facilityIds.includes(Number(trf.facility_id))) {
      throw new AppError(403, 'Access denied for target facility.', 'FORBIDDEN');
    }
    if (trf.status !== 'requested') throw new AppError(409, `Cannot approve from status "${trf.status}".`, 'INVALID_STATUS_TRANSITION');
    if (Number(trf.requested_by) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: requester cannot approve own stock transfer.', 'SELF_APPROVAL_BLOCKED');
    }

    await conn.execute(`UPDATE stock_transfers SET status = 'approved', approved_by = ?, approved_at = NOW() WHERE id = ?`, [actorId, trf.id]);
    await logAuditEvent({ userId: actorId, action: 'update', tableName: 'stock_transfers', recordId: trf.id, newValue: { status: 'approved' }, ...requestMeta }, conn);
    const [[updated]] = await conn.execute(`SELECT * FROM stock_transfers WHERE id = ?`, [trf.id]);
    return updated;
  });
}

async function dispatchStockTransfer({ transferId, actorId, facilityIds = null, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [[trf]] = await conn.execute(`SELECT * FROM stock_transfers WHERE id = ? FOR UPDATE`, [Number(transferId)]);
    if (!trf) throw new AppError(404, 'Stock transfer not found.', 'NOT_FOUND');
    if (Array.isArray(facilityIds) && facilityIds.length > 0 && !facilityIds.includes(Number(trf.facility_id))) {
      throw new AppError(403, 'Access denied for target facility.', 'FORBIDDEN');
    }
    if (trf.status !== 'approved') throw new AppError(409, `Transfer must be approved before dispatch.`, 'INVALID_STATUS_TRANSITION');

    const [items] = await conn.execute(`SELECT * FROM stock_transfer_items WHERE transfer_id = ?`, [trf.id]);
    for (const it of items) {
      if (it.item_category === 'drug' && it.drug_id) {
        const { allocations } = await allocateFefoBatchesTx(conn, {
          drugId: it.drug_id,
          facilityId: trf.facility_id,
          quantity: Number(it.requested_qty),
        });
        const firstAlloc = allocations[0] || {};
        await conn.execute(
          `UPDATE stock_transfer_items SET dispatched_qty = ?, batch_id = ?, batch_number = ?, expiry_date = ? WHERE id = ?`,
          [Number(it.requested_qty), firstAlloc.batchId || null, firstAlloc.batchNumber || null, firstAlloc.expiryDate || null, it.id]
        );
      } else if (it.item_category === 'consumable' && it.consumable_item_id) {
        const [[ci]] = await conn.execute(`SELECT id, name, stock_qty FROM consumable_items WHERE id = ? FOR UPDATE`, [it.consumable_item_id]);
        if (!ci || Number(ci.stock_qty) < Number(it.requested_qty)) {
          throw new AppError(409, `Insufficient consumable stock for transfer item #${it.id}.`, 'INSUFFICIENT_STOCK');
        }
        await conn.execute(`UPDATE consumable_items SET stock_qty = stock_qty - ? WHERE id = ?`, [Number(it.requested_qty), ci.id]);
        await conn.execute(`UPDATE stock_transfer_items SET dispatched_qty = ? WHERE id = ?`, [Number(it.requested_qty), it.id]);
      }
    }

    await conn.execute(`UPDATE stock_transfers SET status = 'dispatched', dispatched_by = ?, dispatched_at = NOW() WHERE id = ?`, [actorId, trf.id]);
    await logAuditEvent({ userId: actorId, action: 'update', tableName: 'stock_transfers', recordId: trf.id, newValue: { status: 'dispatched' }, ...requestMeta }, conn);
    const [[updated]] = await conn.execute(`SELECT * FROM stock_transfers WHERE id = ?`, [trf.id]);
    return updated;
  });
}

async function receiveStockTransfer({ transferId, actorId, facilityIds = null, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [[trf]] = await conn.execute(`SELECT * FROM stock_transfers WHERE id = ? FOR UPDATE`, [Number(transferId)]);
    if (!trf) throw new AppError(404, 'Stock transfer not found.', 'NOT_FOUND');
    if (Array.isArray(facilityIds) && facilityIds.length > 0 && !facilityIds.includes(Number(trf.facility_id))) {
      throw new AppError(403, 'Access denied for target facility.', 'FORBIDDEN');
    }
    if (trf.status !== 'dispatched') throw new AppError(409, `Transfer must be dispatched before receipt.`, 'INVALID_STATUS_TRANSITION');

    const [items] = await conn.execute(`SELECT * FROM stock_transfer_items WHERE transfer_id = ?`, [trf.id]);
    for (const it of items) {
      const recQty = Number(it.dispatched_qty || it.requested_qty);
      if (it.item_category === 'drug' && it.drug_id) {
        const exp = it.expiry_date
          ? (it.expiry_date instanceof Date ? it.expiry_date.toISOString().slice(0, 10) : String(it.expiry_date).slice(0, 10))
          : new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10);
        await conn.execute(
          `INSERT INTO drug_batches (drug_id, facility_id, store_id, batch_number, expiry_date, received_qty, remaining_qty, status, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
          [it.drug_id, trf.facility_id, trf.to_store_id, it.batch_number || `TRF-${trf.id}`, exp, recQty, recQty, actorId]
        );
        await syncDrugStockFromBatchesTx(conn, it.drug_id);
      } else if (it.item_category === 'consumable' && it.consumable_item_id) {
        await conn.execute(`UPDATE consumable_items SET stock_qty = stock_qty + ? WHERE id = ?`, [recQty, it.consumable_item_id]);
      }
      await conn.execute(`UPDATE stock_transfer_items SET received_qty = ? WHERE id = ?`, [recQty, it.id]);
    }

    await conn.execute(`UPDATE stock_transfers SET status = 'received', received_by = ?, received_at = NOW() WHERE id = ?`, [actorId, trf.id]);
    await logAuditEvent({ userId: actorId, action: 'update', tableName: 'stock_transfers', recordId: trf.id, newValue: { status: 'received' }, ...requestMeta }, conn);
    const [[updated]] = await conn.execute(`SELECT * FROM stock_transfers WHERE id = ?`, [trf.id]);
    return updated;
  });
}

/**
 * Automatic Reorder Proposals (M02-R05 & M13-R02) — never creates POs without human approval
 */
async function listAutoReorderProposals({ facilityIds = null, status = null } = {}) {
  const params = [];
  let where = '1=1';
  if (Array.isArray(facilityIds) && facilityIds.length > 0) {
    where += ` AND p.facility_id IN (${facilityIds.map(() => '?').join(',')})`;
    params.push(...facilityIds);
  }
  if (status) {
    where += ' AND p.status = ?';
    params.push(String(status));
  }
  const [rows] = await pool.execute(
    `SELECT p.*, d.name AS drug_name, d.code AS drug_code, ci.name AS consumable_name
     FROM auto_reorder_proposals p
     LEFT JOIN drugs d ON d.id = p.drug_id
     LEFT JOIN consumable_items ci ON ci.id = p.consumable_item_id
     WHERE ${where}
     ORDER BY p.created_at DESC, p.id DESC`,
    params
  );
  return rows;
}

async function generateAutoReorderProposals({ facilityId, actorId, requestMeta = {} }) {
  if (!facilityId) throw new AppError(400, 'facility_id is required.', 'VALIDATION_ERROR');
  return withTransaction(async (conn) => {
    const [lowDrugs] = await conn.execute(
      `SELECT id, name, stock_qty, reorder_level, COALESCE(reorder_qty, GREATEST(reorder_level * 2, 20)) AS target_qty
       FROM drugs
       WHERE is_active = 1 AND stock_qty <= reorder_level`
    );

    const created = [];
    for (const d of lowDrugs) {
      const [[existing]] = await conn.execute(
        `SELECT id FROM auto_reorder_proposals WHERE facility_id = ? AND item_category = 'drug' AND drug_id = ? AND status = 'pending' LIMIT 1`,
        [Number(facilityId), d.id]
      );
      if (existing) continue;

      const suggested = Math.max(1, Number(d.target_qty) - Math.max(0, Number(d.stock_qty)));
      const [ins] = await conn.execute(
        `INSERT INTO auto_reorder_proposals (facility_id, item_category, drug_id, current_stock, reorder_level, suggested_qty, status, generated_by)
         VALUES (?, 'drug', ?, ?, ?, ?, 'pending', ?)`,
        [Number(facilityId), d.id, Number(d.stock_qty), Number(d.reorder_level), suggested, actorId]
      );
      created.push({ id: ins.insertId, drug_id: d.id, name: d.name, suggested_qty: suggested });
    }

    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'auto_reorder_proposals', recordId: Number(facilityId), newValue: { generated_count: created.length }, ...requestMeta },
      conn
    );
    return { generated_count: created.length, proposals: created };
  });
}

async function reviewAutoReorderProposal({ proposalId, decision, departmentId = null, actorId, facilityIds = null, requestMeta = {} }) {
  if (!['approve_to_pr', 'dismiss'].includes(decision)) {
    throw new AppError(400, 'decision must be approve_to_pr or dismiss.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [[prop]] = await conn.execute(`SELECT * FROM auto_reorder_proposals WHERE id = ? FOR UPDATE`, [Number(proposalId)]);
    if (!prop) throw new AppError(404, 'Reorder proposal not found.', 'NOT_FOUND');
    if (Array.isArray(facilityIds) && facilityIds.length > 0 && !facilityIds.includes(Number(prop.facility_id))) {
      throw new AppError(403, 'Access denied for target facility.', 'FORBIDDEN');
    }
    if (prop.status !== 'pending') throw new AppError(409, `Proposal already "${prop.status}".`, 'INVALID_STATUS_TRANSITION');

    if (decision === 'dismiss') {
      await conn.execute(`UPDATE auto_reorder_proposals SET status = 'dismissed', reviewed_by = ?, reviewed_at = NOW() WHERE id = ?`, [actorId, prop.id]);
      const [[updated]] = await conn.execute(`SELECT * FROM auto_reorder_proposals WHERE id = ?`, [prop.id]);
      return updated;
    }

    let effDeptId = departmentId ? Number(departmentId) : null;
    if (!effDeptId) {
      const [[dept]] = await conn.execute(`SELECT id FROM departments WHERE facility_id = ? ORDER BY id ASC LIMIT 1`, [prop.facility_id]);
      effDeptId = dept?.id || 1;
    }
    const prNo = genCode('PR-REORD');
    const [prIns] = await conn.execute(
      `INSERT INTO procurement_purchase_requests (pr_no, facility_id, department_id, priority, justification, status, requested_by)
       VALUES (?, ?, ?, 'high', ?, 'submitted', ?)`,
      [prNo, prop.facility_id, effDeptId, `Approved auto-reorder proposal #${prop.id}`, actorId]
    );
    const [[drug]] = await conn.execute(`SELECT name, unit_cost, unit_price FROM drugs WHERE id = ?`, [prop.drug_id]);
    const estCost = Number(drug?.unit_cost || drug?.unit_price || 0);
    await conn.execute(
      `INSERT INTO procurement_purchase_request_items (pr_id, item_category, drug_id, item_description, quantity, estimated_unit_cost)
       VALUES (?, 'medicine', ?, ?, ?, ?)`,
      [prIns.insertId, prop.drug_id, drug?.name || `Drug #${prop.drug_id}`, Number(prop.suggested_qty), estCost]
    );

    await conn.execute(
      `UPDATE auto_reorder_proposals SET status = 'approved_to_pr', pr_id = ?, reviewed_by = ?, reviewed_at = NOW() WHERE id = ?`,
      [prIns.insertId, actorId, prop.id]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'auto_reorder_proposals', recordId: prop.id, newValue: { status: 'approved_to_pr', pr_id: prIns.insertId, pr_no: prNo }, ...requestMeta },
      conn
    );
    const [[updated]] = await conn.execute(`SELECT * FROM auto_reorder_proposals WHERE id = ?`, [prop.id]);
    return { ...updated, pr_no: prNo };
  });
}

module.exports = {
  allocateFefoBatchesTx,
  syncDrugStockFromBatchesTx,
  listDrugBatches,
  createDrugBatch,
  quarantineOrRecallBatch,
  listDrugRecalls,
  verifyAndDisposeRecall,
  listControlledDrugLogs,
  createPosSale,
  listPosSales,
  returnPosSale,
  getPharmacyAnalyticsDashboard,
  listStockTransfers,
  createStockTransfer,
  approveStockTransfer,
  dispatchStockTransfer,
  receiveStockTransfer,
  listAutoReorderProposals,
  generateAutoReorderProposals,
  reviewAutoReorderProposal,
};
