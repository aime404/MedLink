const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const { toCents } = require('../utils/money');

function resolveTariffGroupFromNationality(nationalityGroup) {
  switch (nationalityGroup) {
    case 'EAST_AFRICA':
      return 3;
    case 'OTHER_AFRICA':
      return 4;
    case 'REST_OF_WORLD':
      return 5;
    case 'RWANDAN':
    default:
      return 2;
  }
}

function pickPriceForTariffLevel(row, tariffLevel = 1) {
  if (!row) return 0;
  const lvl = Number(tariffLevel || 1);
  if (lvl === 3) {
    if (Number(row.price_level3) > 0) return Number(row.price_level3);
    if (Number(row.price_level2) > 0) return Number(row.price_level2);
    return Number(row.price_level1 || 0);
  }
  if (lvl === 2) {
    if (Number(row.price_level2) > 0) return Number(row.price_level2);
    return Number(row.price_level1 || 0);
  }
  return Number(row.price_level1 || 0);
}

async function computeVisitFinancialStateTx(conn, visit) {
  let insuranceOk = true;
  if (['insurance', 'shared_payment'].includes(visit.payer_type)) {
    if (!visit.patient_insurance_id) {
      insuranceOk = false;
    } else {
      const [polRows] = await conn.execute(
        `SELECT eligibility_status, preauth_status, is_active FROM patient_insurances WHERE id = ? LIMIT 1`,
        [visit.patient_insurance_id]
      );
      const pol = polRows[0];
      if (!pol || Number(pol.is_active) !== 1 || pol.eligibility_status !== 'verified' || ['pending', 'rejected'].includes(pol.preauth_status)) {
        insuranceOk = false;
      }
    }
  }

  const [invRows] = await conn.execute(
    `SELECT id, total_amount, patient_amount, insurance_amount, status
     FROM invoices
     WHERE visit_id = ? AND status NOT IN ('draft','cancelled')`,
    [visit.id]
  );

  if (invRows.length === 0) {
    return {
      hasIssuedInvoice: false,
      insuranceOk,
      patientShareCents: 0,
      patientPaidCents: 0,
      patientCleared: false,
    };
  }

  const invIds = invRows.map((r) => r.id);
  const ph = invIds.map(() => '?').join(', ');
  const [[payAgg]] = await conn.execute(
    `SELECT COALESCE(SUM(CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END), 0) AS pat_paid
     FROM payments
     WHERE invoice_id IN (${ph}) AND status = 'recorded' AND method <> 'insurance' AND payment_type <> 'insurance'`,
    invIds
  );

  const patientShareCents = invRows.reduce((s, r) => s + toCents(r.patient_amount), 0);
  const patientPaidCents = toCents(payAgg?.pat_paid || 0);

  return {
    hasIssuedInvoice: true,
    insuranceOk,
    patientShareCents,
    patientPaidCents,
    patientCleared: patientPaidCents >= patientShareCents,
  };
}

function deriveGateStatus(visit, finState) {
  if (Number(visit.is_emergency_exception || 0) === 1) return 'emergency_exception';
  if (visit.payer_type === 'approved_credit') return 'released_for_service';
  if (['insurance', 'shared_payment'].includes(visit.payer_type) && !finState.insuranceOk) {
    return 'insurance_authorization_pending';
  }
  if (!finState.hasIssuedInvoice) return 'awaiting_payment';
  if (finState.patientShareCents > 0 && finState.patientPaidCents <= 0) return 'awaiting_payment';
  if (finState.patientShareCents > 0 && finState.patientPaidCents < finState.patientShareCents) return 'partially_paid';
  if (['insurance', 'shared_payment'].includes(visit.payer_type)) return 'insurance_authorized';
  return 'payment_confirmed';
}

async function assertOrderClearedForServiceTx(conn, { orderType, orderId }) {
  const table = orderType === 'prescription' ? 'prescriptions' : 'service_orders';
  const [rows] = await conn.execute(
    `SELECT o.id, o.visit_id, o.payment_gate_status,
            v.payer_type, v.patient_insurance_id, v.payment_gate_enforced, v.is_emergency_exception
     FROM ${table} o
     JOIN visits v ON v.id = o.visit_id
     WHERE o.id = ?
     LIMIT 1`,
    [orderId]
  );
  if (rows.length === 0) return { cleared: true, mode: 'missing' };

  const row = rows[0];
  if (Number(row.payment_gate_enforced || 0) !== 1) {
    return { cleared: true, mode: 'legacy_unforced' };
  }
  if (Number(row.is_emergency_exception || 0) === 1 || row.payment_gate_status === 'emergency_exception') {
    return { cleared: true, status: 'emergency_exception' };
  }
  if (row.payment_gate_status === 'blocked') {
    throw new AppError(402, 'Service delivery is blocked by financial control.', 'PAYMENT_GATE_BLOCKED');
  }
  if (['payment_confirmed', 'insurance_authorized', 'released_for_service'].includes(row.payment_gate_status)) {
    return { cleared: true, status: row.payment_gate_status };
  }

  const finState = await computeVisitFinancialStateTx(conn, {
    id: row.visit_id,
    payer_type: row.payer_type,
    patient_insurance_id: row.patient_insurance_id,
    is_emergency_exception: row.is_emergency_exception,
  });

  if (['insurance', 'shared_payment'].includes(row.payer_type) && !finState.insuranceOk) {
    throw new AppError(
      402,
      'Insurance eligibility and preauthorization must be verified before service delivery.',
      'INSURANCE_AUTH_REQUIRED'
    );
  }
  if (row.payer_type !== 'approved_credit' && (!finState.hasIssuedInvoice || !finState.patientCleared)) {
    throw new AppError(
      402,
      'Payment clearance required: invoice must be issued and patient responsibility paid before service delivery.',
      'PAYMENT_CLEARANCE_REQUIRED'
    );
  }

  return { cleared: true, status: deriveGateStatus(row, finState) };
}

async function syncVisitPaymentGatesTx(conn, visitId, actorId = null) {
  const [vRows] = await conn.execute(
    `SELECT id, payer_type, patient_insurance_id, payment_gate_enforced, is_emergency_exception
     FROM visits WHERE id = ? LIMIT 1`,
    [visitId]
  );
  if (vRows.length === 0) return null;
  const visit = vRows[0];
  if (Number(visit.payment_gate_enforced || 0) !== 1 && Number(visit.is_emergency_exception || 0) !== 1) {
    return null;
  }

  const finState = await computeVisitFinancialStateTx(conn, visit);
  const nextStatus = deriveGateStatus(visit, finState);
  const clearedNow = ['payment_confirmed', 'insurance_authorized', 'released_for_service', 'emergency_exception'].includes(nextStatus);

  await conn.execute(
    `UPDATE service_orders
     SET payment_gate_status = ?,
         gate_cleared_by = CASE WHEN ? THEN COALESCE(gate_cleared_by, ?) ELSE gate_cleared_by END,
         gate_cleared_at = CASE WHEN ? THEN COALESCE(gate_cleared_at, NOW()) ELSE gate_cleared_at END
     WHERE visit_id = ?
       AND status NOT IN ('done','cancelled','not_performed')
       AND payment_gate_status <> 'blocked'`,
    [nextStatus, clearedNow ? 1 : 0, actorId, clearedNow ? 1 : 0, visitId]
  );

  await conn.execute(
    `UPDATE prescriptions
     SET payment_gate_status = ?,
         gate_cleared_by = CASE WHEN ? THEN COALESCE(gate_cleared_by, ?) ELSE gate_cleared_by END,
         gate_cleared_at = CASE WHEN ? THEN COALESCE(gate_cleared_at, NOW()) ELSE gate_cleared_at END
     WHERE visit_id = ?
       AND status NOT IN ('dispensed','cancelled')
       AND payment_gate_status <> 'blocked'`,
    [nextStatus, clearedNow ? 1 : 0, actorId, clearedNow ? 1 : 0, visitId]
  );

  return nextStatus;
}

async function authorizeEmergencyException({ visitId, reason, actorId, requestMeta = {} }) {
  const cleanReason = String(reason || '').trim();
  if (cleanReason.length < 5) {
    throw new AppError(400, 'Emergency authorization reason (at least 5 characters) is required.', 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const [vRows] = await conn.execute(`SELECT * FROM visits WHERE id = ? FOR UPDATE`, [visitId]);
    if (vRows.length === 0) throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');

    await conn.execute(
      `UPDATE visits
       SET is_emergency_exception = 1,
           emergency_authorized_by = ?,
           emergency_authorized_at = NOW(),
           emergency_reason = ?
       WHERE id = ?`,
      [actorId, cleanReason.slice(0, 255), visitId]
    );

    await syncVisitPaymentGatesTx(conn, visitId, actorId);

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'visits',
        recordId: visitId,
        newValue: { is_emergency_exception: 1, emergency_reason: cleanReason },
        reason: `Emergency clinical exception authorized: ${cleanReason}`,
        ...requestMeta,
      },
      conn
    );

    const [updated] = await conn.execute(`SELECT * FROM visits WHERE id = ?`, [visitId]);
    return updated[0];
  });
}

async function getVisitPaymentGateSummary(visitId) {
  const [vRows] = await pool.execute(
    `SELECT v.id, v.visit_no, v.patient_id, v.payer_type, v.tariff_level, v.payment_gate_enforced,
            v.is_emergency_exception, v.emergency_reason, v.emergency_authorized_at,
            p.nationality_group, p.tariff_group_id, tg.name AS tariff_group_name
     FROM visits v
     JOIN patients p ON p.id = v.patient_id
     LEFT JOIN tariff_groups tg ON tg.id = p.tariff_group_id
     WHERE v.id = ? LIMIT 1`,
    [visitId]
  );
  if (vRows.length === 0) throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');

  const [orders] = await pool.execute(
    `SELECT so.id, so.service_id, s.name AS service_name, s.service_type, so.status, so.workflow_stage,
            so.payment_gate_status, so.gate_cleared_at
     FROM service_orders so
     JOIN services s ON s.id = so.service_id
     WHERE so.visit_id = ?
     ORDER BY so.id ASC`,
    [visitId]
  );

  const [prescriptions] = await pool.execute(
    `SELECT rx.id, rx.drug_id, d.name AS drug_name, rx.quantity, rx.dispensed_quantity, rx.status,
            rx.payment_gate_status, rx.gate_cleared_at
     FROM prescriptions rx
     JOIN drugs d ON d.id = rx.drug_id
     WHERE rx.visit_id = ?
     ORDER BY rx.id ASC`,
    [visitId]
  );

  return {
    visit: vRows[0],
    service_orders: orders,
    prescriptions,
  };
}

module.exports = {
  resolveTariffGroupFromNationality,
  pickPriceForTariffLevel,
  assertOrderClearedForServiceTx,
  syncVisitPaymentGatesTx,
  authorizeEmergencyException,
  getVisitPaymentGateSummary,
};
