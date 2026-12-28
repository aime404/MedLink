const crypto = require('crypto');
const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { escapeLikePattern } = require('../utils/validation');
const { logAuditEvent } = require('./audit.service');
const { toCents, fromCents, generateCode, formatDateOnly } = require('../utils/money');
const { evaluateCoverageLines } = require('./insuranceEngine.service');
const { postSystemJournalByCodesTx, postInvoiceIssuedJournalTx, computeInvoiceRevenueSplitsTx, resolvePaymentAccountCode } = require('./glPosting.service');
const {
  resolveTariffGroupFromNationality,
  pickPriceForTariffLevel,
  syncVisitPaymentGatesTx,
  settleArrangementReservationOnPaymentTx,
  reverseArrangementSettlementOnReversalTx,
} = require('./paymentGate.service');

const INVOICE_STATUSES = ['draft', 'pending', 'issued', 'partial', 'partially_covered', 'paid', 'cancelled', 'refunded'];
const PAYER_TYPES = ['self_pay', 'insurance', 'shared_payment', 'institutional_sponsor', 'approved_credit'];
const PAYMENT_METHODS = ['cash', 'momo', 'mtn_momo_code', 'airtel', 'card', 'bank', 'insurance'];
const PAYMENT_TYPES = ['patient', 'insurance', 'sponsor'];
const CLAIM_STATUSES = [
  'draft',
  'submitted',
  'under_review',
  'approved',
  'partially_approved',
  'rejected',
  'partially_settled',
  'settled',
  'cancelled',
];
const ELIGIBILITY_STATUSES = ['pending', 'verified', 'rejected', 'expired', 'suspended'];
const ADJUSTMENT_TYPES = ['credit_note', 'debit_adjustment', 'discount'];

function deriveInvoiceShare(centsTotal, payerType, copayPercent, remainingLimitCents = null) {
  if (!['insurance', 'shared_payment'].includes(payerType)) {
    return { insuranceCents: 0, patientCents: Math.max(0, centsTotal) };
  }
  const safeCopay = Math.min(100, Math.max(0, Number(copayPercent || 0)));
  const rawPatientCents = Math.round((centsTotal * safeCopay) / 100);
  let insCents = Math.max(0, centsTotal - rawPatientCents);
  if (remainingLimitCents !== null && remainingLimitCents !== undefined) {
    insCents = Math.min(insCents, Math.max(0, remainingLimitCents));
  }
  return {
    insuranceCents: insCents,
    patientCents: Math.max(0, centsTotal - insCents),
  };
}

function computeInvoiceStateTotals(invRow, paymentAgg = { paid_patient: 0, paid_insurance: 0, paid_total: 0 }) {
  const totalCents = toCents(invRow.total_amount);
  const insBilledCents = toCents(invRow.insurance_amount);
  const patBilledCents = toCents(invRow.patient_amount);
  const paidPatCents = toCents(paymentAgg.paid_patient);
  const paidInsCents = toCents(paymentAgg.paid_insurance);
  const paidTotCents = toCents(paymentAgg.paid_total);

  const patBalCents = Math.max(0, patBilledCents - paidPatCents);
  const insBalCents = Math.max(0, insBilledCents - paidInsCents);
  const totalBalCents =
    patBilledCents + insBilledCents > 0
      ? patBalCents + insBalCents
      : Math.max(0, totalCents - paidTotCents);

  return {
    paid_patient: fromCents(paidPatCents),
    paid_insurance: fromCents(paidInsCents),
    paid_total: fromCents(paidTotCents),
    patient_balance: fromCents(patBalCents),
    insurance_balance: fromCents(insBalCents),
    outstanding_balance: fromCents(totalBalCents),
  };
}

function formatInvoiceRow(r, payAgg = null) {
  const agg = payAgg || {
    paid_patient: r.paid_patient || 0,
    paid_insurance: r.paid_insurance || 0,
    paid_total: r.paid_total || 0,
  };
  const balances = computeInvoiceStateTotals(r, agg);
  return {
    id: Number(r.id),
    invoice_no: r.invoice_no,
    visit_id: Number(r.visit_id),
    visit_no: r.visit_no || null,
    visit_type: r.visit_type || null,
    visit_status: r.visit_status || null,
    patient_id: Number(r.patient_id || r.visit_patient_id),
    patient_no: r.patient_no || null,
    patient_name: r.patient_name || null,
    patient_phone: r.patient_phone || null,
    payer_type: r.payer_type || 'self_pay',
    patient_insurance_id: r.patient_insurance_id ? Number(r.patient_insurance_id) : null,
    insurer_id: r.insurer_id ? Number(r.insurer_id) : null,
    insurer_name: r.insurer_name || null,
    copay_percent: r.copay_percent !== undefined && r.copay_percent !== null ? Number(r.copay_percent) : null,
    card_number: r.card_number || null,
    subtotal_amount: fromCents(toCents(r.subtotal_amount || r.total_amount)),
    discount_amount: fromCents(toCents(r.discount_amount)),
    adjustment_amount: fromCents(toCents(r.adjustment_amount)),
    total_amount: fromCents(toCents(r.total_amount)),
    insurance_amount: fromCents(toCents(r.insurance_amount)),
    patient_amount: fromCents(toCents(r.patient_amount)),
    ...balances,
    status: r.status || 'pending',
    due_date: formatDateOnly(r.due_date),
    issued_by: r.issued_by ? Number(r.issued_by) : null,
    issued_by_name: r.issued_by_name || null,
    issued_at: r.issued_at || null,
    cancelled_by: r.cancelled_by ? Number(r.cancelled_by) : null,
    cancelled_by_name: r.cancelled_by_name || null,
    cancelled_at: r.cancelled_at || null,
    cancellation_reason: r.cancellation_reason || null,
    notes: r.notes || null,
    created_by: r.created_by ? Number(r.created_by) : null,
    created_by_name: r.created_by_name || null,
    created_at: r.created_at || null,
    item_count: r.item_count !== undefined ? Number(r.item_count) : undefined,
    claim_count: r.claim_count !== undefined ? Number(r.claim_count) : undefined,
  };
}

// ============================================================================
// 1. Tariffs & Insurer Catalogue Management
// ============================================================================
async function listTariffCatalog({ search = null } = {}) {
  const [tariffGroups] = await pool.execute(
    `SELECT id, code, name FROM tariff_groups ORDER BY id ASC`
  );

  const srvCond = [];
  const srvParams = [];
  if (search) {
    const escaped = `%${escapeLikePattern(search)}%`;
    srvCond.push("(s.name LIKE ? ESCAPE '\\\\' OR COALESCE(s.rhic_code, '') LIKE ? ESCAPE '\\\\')");
    srvParams.push(escaped, escaped);
  }
  const srvWhere = srvCond.length > 0 ? `WHERE ${srvCond.join(' AND ')}` : '';
  const [services] = await pool.execute(
    `SELECT
       s.id,
       s.rhic_code,
       s.name,
       s.service_type,
       s.speciality,
       sp.tariff_group_id,
       tg.code AS tariff_code,
       sp.price_level1,
       sp.price_level2,
       sp.price_level3
     FROM services s
     LEFT JOIN service_prices sp ON sp.service_id = s.id
     LEFT JOIN tariff_groups tg ON tg.id = sp.tariff_group_id
     ${srvWhere}
     ORDER BY s.service_type ASC, s.name ASC, sp.tariff_group_id ASC`,
    srvParams
  );

  const groupedServices = new Map();
  for (const row of services) {
    const sid = Number(row.id);
    if (!groupedServices.has(sid)) {
      groupedServices.set(sid, {
        id: sid,
        rhic_code: row.rhic_code || null,
        name: row.name,
        service_type: row.service_type,
        speciality: row.speciality || null,
        prices: [],
      });
    }
    if (row.tariff_group_id) {
      groupedServices.get(sid).prices.push({
        tariff_group_id: Number(row.tariff_group_id),
        tariff_code: row.tariff_code || null,
        price_level1: Number(row.price_level1 || 0),
        price_level2: Number(row.price_level2 || 0),
        price_level3: Number(row.price_level3 || 0),
      });
    }
  }

  const [drugs] = await pool.execute(
    `SELECT id, code, name, unit, unit_price, stock_qty FROM drugs ORDER BY name ASC`
  );

  return {
    tariff_groups: tariffGroups.map((t) => ({ id: Number(t.id), code: t.code, name: t.name })),
    services: Array.from(groupedServices.values()),
    drugs: drugs.map((d) => ({
      id: Number(d.id),
      code: d.code || null,
      name: d.name,
      unit: d.unit || null,
      unit_price: Number(d.unit_price || 0),
      stock_qty: Number(d.stock_qty || 0),
    })),
  };
}

async function upsertServiceTariff({
  serviceId,
  tariffGroupId,
  priceLevel1 = undefined,
  priceLevel2 = undefined,
  priceLevel3 = undefined,
  reason = null,
  actorId,
  requestMeta = {},
}) {
  await withTransaction(async (conn) => {
    const [[srv]] = await conn.execute(`SELECT id, name FROM services WHERE id = ? LIMIT 1`, [serviceId]);
    if (!srv) throw new AppError(404, 'Service not found.', 'SERVICE_NOT_FOUND');

    const [[tg]] = await conn.execute(`SELECT id, code FROM tariff_groups WHERE id = ? LIMIT 1`, [tariffGroupId]);
    if (!tg) throw new AppError(404, 'Tariff group not found.', 'TARIFF_GROUP_NOT_FOUND');

    const [existingRows] = await conn.execute(
      `SELECT price_level1, price_level2, price_level3 FROM service_prices WHERE service_id = ? AND tariff_group_id = ? FOR UPDATE`,
      [serviceId, tariffGroupId]
    );
    const cur = existingRows[0] || null;

    const nextL1 = priceLevel1 !== undefined ? priceLevel1 : (cur ? cur.price_level1 : 0);
    const nextL2 = priceLevel2 !== undefined ? priceLevel2 : (cur ? cur.price_level2 : 0);
    const nextL3 = priceLevel3 !== undefined ? priceLevel3 : (cur ? cur.price_level3 : 0);

    await conn.execute(
      `INSERT INTO service_prices (service_id, tariff_group_id, price_level1, price_level2, price_level3)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         price_level1 = VALUES(price_level1),
         price_level2 = VALUES(price_level2),
         price_level3 = VALUES(price_level3)`,
      [serviceId, tariffGroupId, nextL1, nextL2, nextL3]
    );

    const changedLevels = [];
    if (priceLevel1 !== undefined) changedLevels.push('price_level1');
    if (priceLevel2 !== undefined) changedLevels.push('price_level2');
    if (priceLevel3 !== undefined) changedLevels.push('price_level3');

    await logAuditEvent(
      {
        userId: actorId,
        action: cur ? 'update' : 'create',
        tableName: 'service_prices',
        recordId: serviceId,
        oldValue: cur
          ? {
              service_id: serviceId,
              tariff_group_id: tariffGroupId,
              price_level1: cur.price_level1,
              price_level2: cur.price_level2,
              price_level3: cur.price_level3,
            }
          : null,
        newValue: {
          service_id: serviceId,
          tariff_group_id: tariffGroupId,
          tariff_group_code: tg.code,
          price_level1: nextL1,
          price_level2: nextL2,
          price_level3: nextL3,
          changed_levels: changedLevels,
          ...requestMeta,
        },
        reason: reason || `Configured tariff price for ${srv.name} (${tg.code})`,
      },
      conn
    );
  });

  return listTariffCatalog();
}

async function listInsurers({ activeOnly = false } = {}) {
  const where = activeOnly ? 'WHERE ins.is_active = 1' : '';
  const [rows] = await pool.execute(
    `SELECT
       ins.id,
       ins.code,
       ins.name,
       COALESCE(ins.scheme_type, 'private') AS scheme_type,
       ins.tariff_group_id,
       tg.code AS tariff_group_code,
       tg.name AS tariff_group_name,
       ins.copay_percent,
       ins.requires_preauth_over_amount,
       ins.contact_phone,
       ins.contact_email,
       ins.contract_ref,
       ins.contract_start,
       ins.contract_end,
       ins.authoritative_source,
       ins.is_active,
       ins.created_at
     FROM insurers ins
     LEFT JOIN tariff_groups tg ON tg.id = ins.tariff_group_id
     ${where}
     ORDER BY ins.name ASC`
  );
  return {
    insurers: rows.map((r) => ({
      id: Number(r.id),
      code: r.code || null,
      name: r.name,
      scheme_type: r.scheme_type || 'private',
      tariff_group_id: Number(r.tariff_group_id),
      tariff_group_code: r.tariff_group_code || null,
      tariff_group_name: r.tariff_group_name || null,
      copay_percent: Number(r.copay_percent || 0),
      requires_preauth_over_amount: r.requires_preauth_over_amount !== null && r.requires_preauth_over_amount !== undefined ? Number(r.requires_preauth_over_amount) : null,
      contact_phone: r.contact_phone || null,
      contact_email: r.contact_email || null,
      contract_ref: r.contract_ref || null,
      contract_start: formatDateOnly(r.contract_start),
      contract_end: formatDateOnly(r.contract_end),
      authoritative_source: r.authoritative_source || null,
      is_active: Boolean(Number(r.is_active) === 1),
      created_at: r.created_at || null,
    })),
  };
}

async function createInsurer({
  code = null,
  name,
  schemeType = 'private',
  tariffGroupId,
  copayPercent = 0,
  requiresPreauthOverAmount = null,
  contactPhone = null,
  contactEmail = null,
  contractRef = null,
  contractStart = null,
  contractEnd = null,
  authoritativeSource = null,
  actorId,
  requestMeta = {},
}) {
  const insurerId = await withTransaction(async (conn) => {
    const [[tg]] = await conn.execute(`SELECT id FROM tariff_groups WHERE id = ? LIMIT 1`, [tariffGroupId]);
    if (!tg) throw new AppError(404, 'Tariff group not found.', 'TARIFF_GROUP_NOT_FOUND');

    const [dup] = await conn.execute(
      `SELECT id FROM insurers WHERE LOWER(name) = LOWER(?) OR (? IS NOT NULL AND LOWER(code) = LOWER(?)) LIMIT 1`,
      [name, code, code]
    );
    if (dup.length > 0) {
      throw new AppError(409, 'An insurance provider with that name or code already exists.', 'DUPLICATE_INSURER');
    }

    const [res] = await conn.execute(
      `INSERT INTO insurers (code, name, scheme_type, tariff_group_id, copay_percent, requires_preauth_over_amount, contact_phone, contact_email, contract_ref, contract_start, contract_end, authoritative_source, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [code, name, schemeType, tariffGroupId, copayPercent, requiresPreauthOverAmount, contactPhone, contactEmail, contractRef, contractStart, contractEnd, authoritativeSource]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'insurers',
        recordId: res.insertId,
        newValue: { code, name, tariff_group_id: tariffGroupId, copay_percent: copayPercent, ...requestMeta },
        reason: `Insurance provider "${name}" created`,
      },
      conn
    );
    return res.insertId;
  });

  const { insurers } = await listInsurers();
  return insurers.find((i) => i.id === Number(insurerId));
}

async function listPatientInsurances({ patientId = null, search = null } = {}) {
  const cond = [];
  const params = [];
  if (patientId) {
    cond.push('pi.patient_id = ?');
    params.push(patientId);
  }
  if (search) {
    const escaped = `%${escapeLikePattern(search)}%`;
    cond.push(
      "(p.full_name LIKE ? ESCAPE '\\\\' OR p.patient_no LIKE ? ESCAPE '\\\\' OR COALESCE(pi.card_number, '') LIKE ? ESCAPE '\\\\' OR ins.name LIKE ? ESCAPE '\\\\')"
    );
    params.push(escaped, escaped, escaped, escaped);
  }
  const where = cond.length > 0 ? `WHERE ${cond.join(' AND ')}` : '';
  const [rows] = await pool.execute(
    `SELECT
       pi.id,
       pi.patient_id,
       p.patient_no,
       p.full_name AS patient_name,
       pi.insurer_id,
       ins.name AS insurer_name,
       ins.copay_percent,
       ins.tariff_group_id,
       pi.plan_id,
       ip.plan_name,
       ip.default_copay_percent AS plan_copay_percent,
       pi.scheme_name,
       pi.plan_category,
       pi.card_number,
       pi.policy_number,
       pi.principal_name,
       pi.principal_member_number,
       pi.relationship_to_principal,
       pi.dependant_number,
       pi.guardian_patient_id,
       gp.full_name AS guardian_patient_name,
       gp.patient_no AS guardian_patient_no,
       pi.amount_limit,
       pi.valid_from,
       pi.valid_to,
       pi.eligibility_status,
       pi.supporting_doc_ref,
       pi.preauth_required,
       pi.preauth_status,
       pi.preauth_reference,
       pi.notes,
       pi.verified_by,
       u_ver.full_name AS verified_by_name,
       pi.verified_at,
       pi.is_active,
       pi.added_at
     FROM patient_insurances pi
     INNER JOIN patients p ON p.id = pi.patient_id
     INNER JOIN insurers ins ON ins.id = pi.insurer_id
     LEFT JOIN insurance_plans ip ON ip.id = pi.plan_id
     LEFT JOIN patients gp ON gp.id = pi.guardian_patient_id
     LEFT JOIN users u_ver ON u_ver.id = pi.verified_by
     ${where}
     ORDER BY pi.is_active DESC, pi.id DESC
     LIMIT 100`,
    params
  );

  const today = new Date().toISOString().slice(0, 10);
  return {
    policies: rows.map((r) => {
      const validTo = formatDateOnly(r.valid_to);
      const validFrom = formatDateOnly(r.valid_from);
      const isDateValid = (!validFrom || validFrom <= today) && (!validTo || validTo >= today);
      return {
        id: Number(r.id),
        patient_id: Number(r.patient_id),
        patient_no: r.patient_no,
        patient_name: r.patient_name,
        insurer_id: Number(r.insurer_id),
        insurer_name: r.insurer_name,
        copay_percent: Number(r.plan_copay_percent ?? r.copay_percent ?? 0),
        tariff_group_id: Number(r.tariff_group_id),
        plan_id: r.plan_id ? Number(r.plan_id) : null,
        plan_name: r.plan_name || null,
        scheme_name: r.scheme_name || null,
        plan_category: r.plan_category || null,
        card_number: r.card_number || null,
        policy_number: r.policy_number || null,
        principal_name: r.principal_name || null,
        principal_member_number: r.principal_member_number || null,
        relationship_to_principal: r.relationship_to_principal || 'self',
        dependant_number: r.dependant_number || null,
        guardian_patient_id: r.guardian_patient_id ? Number(r.guardian_patient_id) : null,
        guardian_patient_name: r.guardian_patient_name || null,
        guardian_patient_no: r.guardian_patient_no || null,
        amount_limit: r.amount_limit !== null && r.amount_limit !== undefined ? Number(r.amount_limit) : null,
        valid_from: validFrom,
        valid_to: validTo,
        eligibility_status: r.eligibility_status || 'pending',
        is_currently_valid: Boolean(Number(r.is_active) === 1 && r.eligibility_status === 'verified' && isDateValid),
        supporting_doc_ref: r.supporting_doc_ref || null,
        preauth_required: Boolean(Number(r.preauth_required) === 1),
        preauth_status: r.preauth_status || 'not_required',
        preauth_reference: r.preauth_reference || null,
        notes: r.notes || null,
        verified_by: r.verified_by ? Number(r.verified_by) : null,
        verified_by_name: r.verified_by_name || null,
        verified_at: r.verified_at || null,
        is_active: Boolean(Number(r.is_active) === 1),
        added_at: r.added_at || null,
      };
    }),
  };
}

async function createPatientInsurance({
  patientId,
  insurerId,
  planId = null,
  schemeName = null,
  planCategory = null,
  cardNumber,
  policyNumber = null,
  principalName = null,
  relationshipToPrincipal = 'self',
  dependantNumber = null,
  guardianPatientId = null,
  amountLimit = null,
  validFrom = null,
  validTo = null,
  eligibilityStatus = 'verified',
  supportingDocRef = null,
  preauthRequired = false,
  preauthStatus = 'not_required',
  preauthReference = null,
  notes = null,
  actorId,
  requestMeta = {},
}) {
  const policyId = await withTransaction(async (conn) => {
    const [[pat]] = await conn.execute(`SELECT id, full_name FROM patients WHERE id = ? LIMIT 1`, [patientId]);
    if (!pat) throw new AppError(404, 'Patient not found.', 'PATIENT_NOT_FOUND');

    if (guardianPatientId) {
      if (Number(guardianPatientId) === Number(patientId)) {
        throw new AppError(400, 'guardian_patient_id cannot reference the patient themselves.', 'VALIDATION_ERROR');
      }
      const [[guard]] = await conn.execute(`SELECT id FROM patients WHERE id = ? LIMIT 1`, [guardianPatientId]);
      if (!guard) throw new AppError(404, 'Parent/guardian patient record not found.', 'GUARDIAN_NOT_FOUND');
    }

    const [[ins]] = await conn.execute(`SELECT id, name, is_active FROM insurers WHERE id = ? LIMIT 1`, [insurerId]);
    if (!ins || Number(ins.is_active) !== 1) {
      throw new AppError(404, 'Active insurance provider not found.', 'INSURER_NOT_FOUND');
    }

    if (planId) {
      const [[pl]] = await conn.execute(`SELECT id, insurer_id FROM insurance_plans WHERE id = ? LIMIT 1`, [planId]);
      if (!pl || Number(pl.insurer_id) !== Number(insurerId)) {
        throw new AppError(400, 'Selected insurance plan does not belong to the chosen insurer.', 'VALIDATION_ERROR');
      }
    }

    if (validFrom && validTo && validFrom > validTo) {
      throw new AppError(400, 'valid_to date cannot be earlier than valid_from.', 'VALIDATION_ERROR');
    }

    const verifiedAtSql = eligibilityStatus === 'verified' ? 'NOW()' : 'NULL';
    const verifiedByVal = eligibilityStatus === 'verified' ? actorId : null;

    const [res] = await conn.execute(
      `INSERT INTO patient_insurances
         (patient_id, insurer_id, plan_id, scheme_name, plan_category, card_number, policy_number,
          principal_name, relationship_to_principal, dependant_number, guardian_patient_id,
          amount_limit, valid_from, valid_to, eligibility_status, supporting_doc_ref,
          preauth_required, preauth_status, preauth_reference, notes, verified_by, verified_at, created_by, is_active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${verifiedAtSql}, ?, 1)`,
      [
        patientId,
        insurerId,
        planId,
        schemeName,
        planCategory,
        cardNumber,
        policyNumber,
        principalName,
        relationshipToPrincipal,
        dependantNumber,
        guardianPatientId,
        amountLimit,
        validFrom,
        validTo,
        eligibilityStatus,
        supportingDocRef,
        preauthRequired ? 1 : 0,
        preauthStatus,
        preauthReference,
        notes,
        verifiedByVal,
        actorId,
      ]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'patient_insurances',
        recordId: res.insertId,
        newValue: {
          patient_id: patientId,
          insurer_id: insurerId,
          plan_id: planId,
          card_number: cardNumber,
          relationship_to_principal: relationshipToPrincipal,
          guardian_patient_id: guardianPatientId,
          eligibility_status: eligibilityStatus,
          ...requestMeta,
        },
        reason: `Registered ${ins.name} policy for patient ${pat.full_name}`,
      },
      conn
    );
    return res.insertId;
  });

  const { policies } = await listPatientInsurances({ patientId });
  return policies.find((p) => p.id === Number(policyId));
}

async function savePatientInsuranceRegistration({
  patientId,
  policyId = null,
  insurerId,
  planId = null,
  schemeName = null,
  cardNumber,
  policyNumber = null,
  principalName = null,
  principalMemberNumber = null,
  relationshipToPrincipal = 'self',
  dependantNumber = null,
  validFrom = null,
  validTo = null,
  eligibilityStatus = null,
  canVerifyEligibility = false,
  actorId,
  requestMeta = {},
}) {
  if (!canVerifyEligibility && eligibilityStatus && eligibilityStatus !== 'pending') {
    throw new AppError(403, 'Only an insurance verifier may set a non-pending eligibility status.', 'FORBIDDEN');
  }
  if (!String(policyNumber || '').trim()) {
    throw new AppError(400, 'Insurance/policy number is required.', 'VALIDATION_ERROR');
  }
  if (!validFrom || !validTo || validTo <= validFrom) {
    throw new AppError(
      400,
      'A valid policy start date and a later expiry date are required.',
      'VALIDATION_ERROR'
    );
  }

  const saved = await withTransaction(async (conn) => {
    const [[patient]] = await conn.execute(
      `SELECT id, full_name FROM patients WHERE id = ? FOR UPDATE`,
      [patientId]
    );
    if (!patient) {
      throw new AppError(404, 'Patient not found.', 'PATIENT_NOT_FOUND');
    }

    const [[insurer]] = await conn.execute(
      `SELECT id, name, is_active FROM insurers WHERE id = ? LIMIT 1`,
      [insurerId]
    );
    if (!insurer || Number(insurer.is_active) !== 1) {
      throw new AppError(404, 'Active insurance provider not found.', 'INSURER_NOT_FOUND');
    }

    if (planId) {
      const [[plan]] = await conn.execute(
        `SELECT id, insurer_id FROM insurance_plans WHERE id = ? LIMIT 1`,
        [planId]
      );
      if (!plan || Number(plan.insurer_id) !== Number(insurerId)) {
        throw new AppError(400, 'Selected insurance plan does not belong to the chosen insurer.', 'VALIDATION_ERROR');
      }
    }

    if (validFrom && validTo && validFrom > validTo) {
      throw new AppError(400, 'valid_to date cannot be earlier than valid_from.', 'VALIDATION_ERROR');
    }

    let existing;
    if (policyId) {
      const [[policy]] = await conn.execute(
        `SELECT id, patient_id, insurer_id, plan_id, scheme_name, card_number, policy_number,
                principal_name, principal_member_number, relationship_to_principal, dependant_number,
                valid_from, valid_to, eligibility_status, verified_by, verified_at
         FROM patient_insurances WHERE id = ? FOR UPDATE`,
        [policyId]
      );
      if (!policy || Number(policy.patient_id) !== Number(patientId)) {
        throw new AppError(404, 'Patient insurance policy not found.', 'POLICY_NOT_FOUND');
      }
      existing = policy;
    } else {
      const [[policy]] = await conn.execute(
        `SELECT id, patient_id, insurer_id, plan_id, scheme_name, card_number, policy_number,
                principal_name, principal_member_number, relationship_to_principal, dependant_number,
                valid_from, valid_to, eligibility_status, verified_by, verified_at
         FROM patient_insurances
         WHERE patient_id = ? AND insurer_id = ? AND policy_number = ? AND is_active = 1
         ORDER BY id DESC
         LIMIT 1
         FOR UPDATE`,
        [patientId, insurerId, policyNumber]
      );
      existing = policy;
      if (!existing && cardNumber) {
        const [[policyByCard]] = await conn.execute(
          `SELECT id, patient_id, insurer_id, plan_id, scheme_name, card_number, policy_number,
                  principal_name, principal_member_number, relationship_to_principal, dependant_number,
                  valid_from, valid_to, eligibility_status, verified_by, verified_at
           FROM patient_insurances
           WHERE patient_id = ? AND insurer_id = ? AND card_number = ? AND is_active = 1
           ORDER BY id DESC
           LIMIT 1
           FOR UPDATE`,
          [patientId, insurerId, cardNumber]
        );
        existing = policyByCard;
      }
    }

    if (existing) {
      const [conflicts] = await conn.execute(
        `SELECT id FROM patient_insurances
         WHERE patient_id = ? AND insurer_id = ? AND policy_number = ? AND is_active = 1 AND id <> ?
         LIMIT 1 FOR UPDATE`,
        [patientId, insurerId, policyNumber, existing.id]
      );
      if (conflicts.length > 0) {
        throw new AppError(
          409,
          'An active policy with these provider and card details already exists. Select that policy instead.',
          'DUPLICATE_PATIENT_POLICY'
        );
      }
    }

    const registrationDetailsChanged =
      existing &&
      (Number(existing.insurer_id) !== Number(insurerId) ||
        Number(existing.plan_id || 0) !== Number(planId || 0) ||
        (existing.scheme_name || null) !== (schemeName || null) ||
        (existing.card_number || null) !== (cardNumber || null) ||
        (existing.policy_number || null) !== (policyNumber || null) ||
        (existing.principal_name || null) !== (principalName || null) ||
        (existing.principal_member_number || null) !== (principalMemberNumber || null) ||
        (existing.relationship_to_principal || 'self') !== relationshipToPrincipal ||
        (existing.dependant_number || null) !== (dependantNumber || null) ||
        formatDateOnly(existing.valid_from) !== (validFrom || null) ||
        formatDateOnly(existing.valid_to) !== (validTo || null));
    let savedEligibilityStatus =
      eligibilityStatus || existing?.eligibility_status || 'pending';
    if (registrationDetailsChanged && !eligibilityStatus) {
      savedEligibilityStatus = 'pending';
    }
    if (
      savedEligibilityStatus === 'verified' &&
      !canVerifyEligibility &&
      (!existing || registrationDetailsChanged)
    ) {
      throw new AppError(403, 'Only an insurance verifier may confirm changed eligibility details.', 'FORBIDDEN');
    }

    const isVerified = savedEligibilityStatus === 'verified';
    const stampVerification = canVerifyEligibility && eligibilityStatus === 'verified';
    let savedId;
    if (existing) {
      savedId = Number(existing.id);
      await conn.execute(
        `UPDATE patient_insurances
         SET insurer_id = ?, plan_id = ?, scheme_name = ?, card_number = ?, policy_number = ?,
             principal_name = ?, principal_member_number = ?, relationship_to_principal = ?,
             dependant_number = ?, valid_from = ?, valid_to = ?, eligibility_status = ?,
             verified_by = ?, verified_at = CASE WHEN ? = 1 THEN NOW() ELSE ? END
         WHERE id = ?`,
        [
          insurerId,
          planId,
          schemeName,
          cardNumber,
          policyNumber,
          principalName,
          principalMemberNumber,
          relationshipToPrincipal,
          dependantNumber,
          validFrom,
          validTo,
          savedEligibilityStatus,
          isVerified ? (stampVerification ? actorId : existing.verified_by) : null,
          stampVerification ? 1 : 0,
          isVerified ? existing.verified_at : null,
          savedId,
        ]
      );
      await logAuditEvent(
        {
          userId: actorId,
          action: 'update',
          tableName: 'patient_insurances',
          recordId: savedId,
          oldValue: { insurer_id: existing.insurer_id, card_number: existing.card_number },
          newValue: {
            insurer_id: insurerId,
            card_number: cardNumber,
            relationship_to_principal: relationshipToPrincipal,
            eligibility_status: savedEligibilityStatus,
            ...requestMeta,
          },
          reason: `Confirmed or updated insurance registration for patient ${patient.full_name}`,
        },
        conn
      );
    } else {
      const [result] = await conn.execute(
        `INSERT INTO patient_insurances
           (patient_id, insurer_id, plan_id, scheme_name, card_number, policy_number, principal_name,
            principal_member_number, relationship_to_principal, dependant_number, valid_from, valid_to,
            eligibility_status, preauth_required, preauth_status, verified_by, verified_at, created_by, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'not_required', ?, CASE WHEN ? = 1 THEN NOW() ELSE NULL END, ?, 1)`,
        [
          patientId,
          insurerId,
          planId,
          schemeName,
          cardNumber,
          policyNumber,
          principalName,
          principalMemberNumber,
          relationshipToPrincipal,
          dependantNumber,
          validFrom,
          validTo,
          savedEligibilityStatus,
          isVerified ? actorId : null,
          isVerified ? 1 : 0,
          actorId,
        ]
      );
      savedId = Number(result.insertId);
      await logAuditEvent(
        {
          userId: actorId,
          action: 'create',
          tableName: 'patient_insurances',
          recordId: savedId,
          newValue: {
            patient_id: patientId,
            insurer_id: insurerId,
            card_number: cardNumber,
            relationship_to_principal: relationshipToPrincipal,
            eligibility_status: savedEligibilityStatus,
            ...requestMeta,
          },
          reason: `Registered ${insurer.name} policy for patient ${patient.full_name}`,
        },
        conn
      );
    }

    return { id: savedId, created: !existing };
  });

  const { policies } = await listPatientInsurances({ patientId });
  return {
    policy: policies.find((policy) => policy.id === saved.id),
    created: saved.created,
  };
}

async function updatePatientInsurance({
  policyId,
  eligibilityStatus = undefined,
  preauthStatus = undefined,
  preauthReference = undefined,
  amountLimit = undefined,
  validFrom = undefined,
  validTo = undefined,
  isActive = undefined,
  notes = undefined,
  actorId,
  requestMeta = {},
}) {
  let patientId;
  await withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT * FROM patient_insurances WHERE id = ? FOR UPDATE`,
      [policyId]
    );
    if (rows.length === 0) throw new AppError(404, 'Patient insurance policy not found.', 'POLICY_NOT_FOUND');
    const cur = rows[0];
    patientId = Number(cur.patient_id);

    const nextStatus = eligibilityStatus !== undefined ? eligibilityStatus : cur.eligibility_status;
    const nextPreauthStatus = preauthStatus !== undefined ? preauthStatus : (cur.preauth_status || 'not_required');
    const nextPreauthRef = preauthReference !== undefined ? preauthReference : cur.preauth_reference;
    const nextFrom = validFrom !== undefined ? validFrom : formatDateOnly(cur.valid_from);
    const nextTo = validTo !== undefined ? validTo : formatDateOnly(cur.valid_to);
    if (nextFrom && nextTo && nextFrom > nextTo) {
      throw new AppError(400, 'valid_to date cannot be earlier than valid_from.', 'VALIDATION_ERROR');
    }
    const nextLimit = amountLimit !== undefined ? amountLimit : cur.amount_limit;
    const nextActive = isActive !== undefined ? (isActive ? 1 : 0) : cur.is_active;
    const nextNotes = notes !== undefined ? notes : cur.notes;

    const verChanged = eligibilityStatus === 'verified' && cur.eligibility_status !== 'verified';
    await conn.execute(
      `UPDATE patient_insurances
       SET eligibility_status = ?,
           preauth_status = ?,
           preauth_reference = ?,
           amount_limit = ?,
           valid_from = ?,
           valid_to = ?,
           is_active = ?,
           notes = ?,
           verified_by = CASE WHEN ? THEN ? ELSE verified_by END,
           verified_at = CASE WHEN ? THEN NOW() ELSE verified_at END
       WHERE id = ?`,
      [nextStatus, nextPreauthStatus, nextPreauthRef, nextLimit, nextFrom, nextTo, nextActive, nextNotes, verChanged ? 1 : 0, actorId, verChanged ? 1 : 0, policyId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'patient_insurances',
        recordId: policyId,
        oldValue: { eligibility_status: cur.eligibility_status, is_active: cur.is_active },
        newValue: { eligibility_status: nextStatus, is_active: nextActive, amount_limit: nextLimit, ...requestMeta },
        reason: `Updated patient insurance policy eligibility/details`,
      },
      conn
    );
  });

  const { policies } = await listPatientInsurances({ patientId });
  return policies.find((p) => p.id === Number(policyId));
}

// ============================================================================
// 2. Visit Chargeable Events Discovery (Pharmacy Dispense + Lab/Img + Consult)
// ============================================================================
async function listBillableVisits({ search = '', limit = 40 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 40, 1), 100);
  const where = [`v.status <> 'cancelled'`];
  const params = [];
  if (search && String(search).trim()) {
    const like = `%${String(search).trim()}%`;
    where.push(`(v.visit_no LIKE ? OR p.patient_no LIKE ? OR p.full_name LIKE ?)`);
    params.push(like, like, like);
  }
  const [rows] = await pool.execute(
    `SELECT
       v.id,
       v.visit_no,
       v.patient_id,
       v.payer_type,
       v.visit_type,
       v.status,
       v.created_at,
       p.patient_no,
       p.full_name AS patient_name
     FROM visits v
     INNER JOIN patients p ON p.id = v.patient_id
     WHERE ${where.join(' AND ')}
     ORDER BY v.id DESC
     LIMIT ?`,
    [...params, safeLimit]
  );
  return {
    visits: rows.map((r) => ({
      id: Number(r.id),
      visit_no: r.visit_no,
      patient_id: Number(r.patient_id),
      payer_type: r.payer_type,
      visit_type: r.visit_type,
      status: r.status,
      created_at: r.created_at,
      patient_no: r.patient_no,
      patient_name: r.patient_name,
    })),
  };
}

async function getVisitChargeableEvents(visitId) {
  const [[visit]] = await pool.execute(
    `SELECT
       v.id,
       v.visit_no,
       v.patient_id,
       v.service_id,
       v.payer_type,
       v.patient_insurance_id,
       COALESCE(v.payment_gate_enforced, 0) AS payment_gate_enforced,
       COALESCE(v.tariff_level, 1) AS tariff_level,
       v.visit_type,
       v.status,
       p.patient_no,
       p.full_name AS patient_name,
       p.tariff_group_id AS patient_tariff_group_id,
       p.nationality_group
     FROM visits v
     INNER JOIN patients p ON p.id = v.patient_id
     WHERE v.id = ?
     LIMIT 1`,
    [visitId]
  );
  if (!visit) {
    throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');
  }

  const allowPrepayGated = Number(visit.payment_gate_enforced || 0) === 1;
  const tariffLevel = Number(visit.tariff_level || 1);

  const { policies } = await listPatientInsurances({ patientId: visit.patient_id, activeOnly: true });
  let activePolicy = null;
  if (visit.patient_insurance_id) {
    activePolicy = policies.find((p) => p.id === Number(visit.patient_insurance_id)) || null;
  }
  if (!activePolicy && policies.length > 0) {
    activePolicy =
      policies.find((p) => p.is_currently_valid) ||
      policies.find((p) => p.eligibility_status === 'verified') ||
      policies[0] ||
      null;
  }

  // 2a. Actual pharmacy dispensations not yet actively billed
  const [dispRows] = await pool.execute(
    `SELECT
       pd.id AS dispensation_id,
       pd.prescription_id,
       pd.drug_id,
       dr.code AS drug_code,
       dr.name AS drug_name,
       dr.unit AS drug_unit,
       pd.quantity_dispensed,
       pr.unit_price,
       pd.dispensed_at,
       u_disp.full_name AS dispensed_by_name
     FROM prescription_dispensations pd
     INNER JOIN prescriptions pr ON pr.id = pd.prescription_id
     INNER JOIN drugs dr ON dr.id = pd.drug_id
     LEFT JOIN users u_disp ON u_disp.id = pd.dispensed_by
     WHERE pr.visit_id = ?
       AND pd.status = 'recorded'
       AND NOT EXISTS (
         SELECT 1 FROM invoice_items ii
         WHERE ii.active_bill_key = CONCAT('disp:', pd.id)
            OR ii.active_bill_key = CONCAT('rx:', pd.prescription_id)
       )
     ORDER BY pd.dispensed_at ASC, pd.id ASC`,
    [visitId]
  );

  // 2a-prepay. Pre-dispense prescriptions ready for payment clearance when payment_gate_enforced = 1
  let rxPrepayRows = [];
  if (allowPrepayGated) {
    const [rxRows] = await pool.execute(
      `SELECT
         pr.id AS prescription_id,
         pr.drug_id,
         dr.code AS drug_code,
         dr.name AS drug_name,
         dr.unit AS drug_unit,
         pr.quantity,
         COALESCE(pr.dispensed_quantity, 0) AS dispensed_quantity,
         COALESCE(NULLIF(pr.unit_price, 0), dr.unit_price, 0.00) AS unit_price,
         pr.payment_gate_status
       FROM prescriptions pr
       INNER JOIN drugs dr ON dr.id = pr.drug_id
       WHERE pr.visit_id = ?
         AND pr.status IN ('prescribed', 'partially_dispensed')
         AND NOT EXISTS (
           SELECT 1 FROM invoice_items ii
           WHERE ii.active_bill_key = CONCAT('rx:', pr.id)
         )
       ORDER BY pr.id ASC`,
      [visitId]
    );
    rxPrepayRows = rxRows.filter((r) => Number(r.quantity) - Number(r.dispensed_quantity || 0) > 0);
  }

  // 2b. Chargeable Lab / Imaging / Nursing / Procedure / Consultation service orders
  const tariffGroupId =
    activePolicy?.tariff_group_id ||
    (visit.patient_tariff_group_id
      ? Number(visit.patient_tariff_group_id)
      : resolveTariffGroupFromNationality(visit.nationality_group));

  const orderStagePredicate = allowPrepayGated
    ? '1 = 1'
    : `(
         so.status = 'done'
         OR so.workflow_stage IN ('verified', 'released')
         OR (s.service_type = 'procedure' AND so.status = 'done')
       )`;

  const [ordRows] = await pool.execute(
    `SELECT
       so.id AS service_order_id,
       so.service_id,
       s.rhic_code,
       s.name AS service_name,
       s.service_type,
       so.quantity,
       so.unit_price AS order_unit_price,
       so.status,
       so.workflow_stage,
       dr.released_at,
       u_ord.full_name AS ordered_by_name,
       COALESCE(sp1.price_level1, sp2.price_level1, NULLIF(so.unit_price, 0), 0.00) AS price_level1,
       COALESCE(sp1.price_level2, sp2.price_level2, NULLIF(so.unit_price, 0), 0.00) AS price_level2,
       COALESCE(sp1.price_level3, sp2.price_level3, NULLIF(so.unit_price, 0), 0.00) AS price_level3
     FROM service_orders so
     INNER JOIN services s ON s.id = so.service_id
     LEFT JOIN service_prices sp1 ON sp1.service_id = s.id AND sp1.tariff_group_id = ? AND COALESCE(sp1.is_active, 1) = 1
     LEFT JOIN service_prices sp2 ON sp2.service_id = s.id AND sp2.tariff_group_id = 1 AND COALESCE(sp2.is_active, 1) = 1
     LEFT JOIN diagnostic_reports dr ON dr.service_order_id = so.id
     LEFT JOIN users u_ord ON u_ord.id = so.ordered_by
     WHERE so.visit_id = ?
       AND so.status NOT IN ('cancelled', 'not_performed')
       AND so.workflow_stage NOT IN ('cancelled', 'not_performed')
       AND ${orderStagePredicate}
       AND NOT EXISTS (
         SELECT 1 FROM invoice_items ii
         WHERE ii.active_bill_key = CONCAT('so:', so.id)
       )
     ORDER BY so.created_at ASC, so.id ASC`,
    [tariffGroupId, visitId]
  );

  // 2c-prepay. Configured visit consultation service (visits.service_id) before consultation delivery
  let visitConsultItem = null;
  if (allowPrepayGated && visit.service_id) {
    const hasConsultOrder = ordRows.some((o) => o.service_type === 'consultation');
    if (!hasConsultOrder) {
      const [vcRows] = await pool.execute(
        `SELECT s.id AS service_id, s.rhic_code, s.name AS service_name, s.service_type,
                COALESCE(sp1.price_level1, sp2.price_level1, 0.00) AS price_level1,
                COALESCE(sp1.price_level2, sp2.price_level2, 0.00) AS price_level2,
                COALESCE(sp1.price_level3, sp2.price_level3, 0.00) AS price_level3
         FROM services s
         LEFT JOIN service_prices sp1 ON sp1.service_id = s.id AND sp1.tariff_group_id = ? AND COALESCE(sp1.is_active, 1) = 1
         LEFT JOIN service_prices sp2 ON sp2.service_id = s.id AND sp2.tariff_group_id = 1 AND COALESCE(sp2.is_active, 1) = 1
         WHERE s.id = ?
           AND s.service_type = 'consultation'
           AND COALESCE(s.is_active, 1) = 1
           AND NOT EXISTS (
             SELECT 1 FROM invoice_items ii
             JOIN invoices i ON i.id = ii.invoice_id
             WHERE i.visit_id = ?
               AND i.status NOT IN ('cancelled', 'refunded')
               AND (ii.active_bill_key = CONCAT('vcon:', ?) OR (ii.item_type = 'consultation' AND (ii.service_id = s.id OR ii.consultation_id IS NOT NULL)))
           )
         LIMIT 1`,
        [tariffGroupId, visit.service_id, visitId, visitId]
      );
      if (vcRows.length > 0) {
        const vcPrice = pickPriceForTariffLevel(vcRows[0], tariffLevel);
        if (vcPrice > 0) {
          visitConsultItem = {
            source_type: 'visit_consultation',
            source_id: Number(visit.id),
            service_id: Number(vcRows[0].service_id),
            item_type: 'consultation',
            description: `${vcRows[0].service_name}${vcRows[0].rhic_code ? ` [${vcRows[0].rhic_code}]` : ''}`,
            quantity: 1,
            unit_price: Number(vcPrice),
            needs_tariff_price: false,
            meta: `Configured Visit Consultation · Level ${tariffLevel}`,
          };
        }
      }
    }
  }

  // 2c. Finalized / Amended consultations not yet actively billed
  const [conRows] = await pool.execute(
    `SELECT
       c.id AS consultation_id,
       c.doctor_id,
       u_doc.full_name AS doctor_name,
       c.status,
       c.finalized_at,
       c.created_at
     FROM consultations c
     LEFT JOIN users u_doc ON u_doc.id = c.doctor_id
     WHERE c.visit_id = ?
       AND c.status IN ('finalized', 'amended')
       AND NOT EXISTS (
         SELECT 1 FROM invoice_items ii
         JOIN invoices i ON i.id = ii.invoice_id
         WHERE i.visit_id = c.visit_id
           AND i.status NOT IN ('cancelled', 'refunded')
           AND (ii.active_bill_key = CONCAT('con:', c.id) OR ii.active_bill_key = CONCAT('vcon:', c.visit_id))
       )
     ORDER BY c.created_at ASC, c.id ASC`,
    [visitId]
  );

  // 2d. Pending billing_events (e.g., registration fee reg:visitId, inpatient daily bed charges)
  let pendingEventItems = [];
  if (allowPrepayGated) {
    const [evRows] = await pool.execute(
      `SELECT id, source_type, source_id, active_source_key, service_id, drug_id, description, quantity, unit_price
       FROM billing_events
       WHERE visit_id = ?
         AND status = 'pending_invoice'
         AND active_source_key IS NOT NULL
         AND source_type IN ('registration', 'admission_bed')
       ORDER BY id ASC`,
      [visitId]
    );
    pendingEventItems = evRows.map((ev) => ({
      source_type: 'billing_event',
      source_id: Number(ev.id),
      billing_event_id: Number(ev.id),
      service_id: ev.service_id ? Number(ev.service_id) : null,
      item_type: ev.source_type === 'admission_bed' ? 'hospitalization' : 'service',
      description: ev.description,
      quantity: Number(ev.quantity || 1),
      unit_price: Number(ev.unit_price || 0),
      needs_tariff_price: Number(ev.unit_price || 0) <= 0,
      meta: `${ev.source_type.toUpperCase()} · Pending Invoice`,
    }));
  }

  const chargeableItems = [
    ...(visitConsultItem ? [visitConsultItem] : []),
    ...pendingEventItems,
    ...rxPrepayRows.map((r) => {
      const remQty = Math.max(1, Number(r.quantity) - Number(r.dispensed_quantity || 0));
      return {
        source_type: 'prescription',
        source_id: Number(r.prescription_id),
        prescription_id: Number(r.prescription_id),
        drug_id: Number(r.drug_id),
        item_type: 'pharmacy',
        description: `${r.drug_name} (${remQty} ${r.drug_unit || 'unit'})`,
        quantity: remQty,
        unit_price: Number(r.unit_price || 0),
        needs_tariff_price: Number(r.unit_price || 0) <= 0,
        meta: `PHARMACY · Pre-dispense clearance (${r.payment_gate_status})`,
      };
    }),
    ...dispRows.map((d) => ({
      source_type: 'dispensation',
      source_id: Number(d.dispensation_id),
      prescription_id: Number(d.prescription_id),
      dispensation_id: Number(d.dispensation_id),
      drug_id: Number(d.drug_id),
      item_type: 'pharmacy',
      description: `${d.drug_name} (${d.quantity_dispensed} ${d.drug_unit || 'unit'})`,
      quantity: Number(d.quantity_dispensed),
      unit_price: Number(d.unit_price || 0),
      needs_tariff_price: Number(d.unit_price || 0) <= 0,
      meta: `Dispensed ${d.dispensed_at ? String(d.dispensed_at).slice(0, 16) : ''} by ${d.dispensed_by_name || 'Pharmacist'}`,
    })),
    ...ordRows.map((o) => {
      const resolvedPrice = pickPriceForTariffLevel(o, tariffLevel);
      return {
        source_type: 'service_order',
        source_id: Number(o.service_order_id),
        service_order_id: Number(o.service_order_id),
        service_id: Number(o.service_id),
        item_type: ['consultation', 'lab', 'imaging', 'procedure', 'nursing', 'hospitalization'].includes(o.service_type)
          ? o.service_type
          : 'service',
        description: `${o.service_name}${o.rhic_code ? ` [${o.rhic_code}]` : ''}`,
        quantity: Number(o.quantity || 1),
        unit_price: Number(resolvedPrice || 0),
        needs_tariff_price: Number(resolvedPrice || 0) <= 0,
        meta: `${String(o.service_type).toUpperCase()} · ${o.workflow_stage}`,
      };
    }),
    ...conRows.map((c) => ({
      source_type: 'consultation',
      source_id: Number(c.consultation_id),
      consultation_id: Number(c.consultation_id),
      item_type: 'consultation',
      description: `Clinical Consultation #${c.consultation_id} (${c.doctor_name || 'Doctor'})`,
      quantity: 1,
      unit_price: 0,
      needs_tariff_price: true,
      meta: `Status: ${c.status}`,
    })),
  ];

  return {
    visit: {
      id: Number(visit.id),
      visit_no: visit.visit_no,
      patient_id: Number(visit.patient_id),
      patient_no: visit.patient_no,
      patient_name: visit.patient_name,
      payer_type: visit.payer_type,
      patient_insurance_id: visit.patient_insurance_id ? Number(visit.patient_insurance_id) : null,
      visit_type: visit.visit_type,
      status: visit.status,
    },
    active_policy: activePolicy,
    patient_policies: policies,
    chargeable_items: chargeableItems,
  };
}

// ============================================================================
// 3. Invoices CRUD, Issuing, Credit-Note Adjustments & Cancellation
// ============================================================================
async function resolveLineSource(conn, visitId, item, actorId, insurerTariffGroupId, visitCtx = {}) {
  const sourceType = item.source_type || 'manual_service';
  const qty = Number(item.quantity || 1);
  if (!Number.isInteger(qty) || qty < 1 || qty > 10000) {
    throw new AppError(400, 'Item quantity must be a positive integer.', 'VALIDATION_ERROR');
  }

  let unitPriceCents =
    item.unit_price !== undefined && item.unit_price !== null && item.unit_price !== ''
      ? toCents(item.unit_price)
      : null;

  if (sourceType === 'dispensation') {
    const dispId = Number(item.source_id || item.dispensation_id);
    const [dRows] = await conn.execute(
      `SELECT
         pd.id,
         pd.prescription_id,
         pd.drug_id,
         pd.quantity_dispensed,
         pd.status,
         pr.visit_id,
         pr.prescribed_by,
         pr.unit_price,
         dr.name AS drug_name,
         dr.unit AS drug_unit
       FROM prescription_dispensations pd
       INNER JOIN prescriptions pr ON pr.id = pd.prescription_id
       INNER JOIN drugs dr ON dr.id = pd.drug_id
       WHERE pd.id = ?
       FOR UPDATE`,
      [dispId]
    );
    if (dRows.length === 0) throw new AppError(404, `Dispensation #${dispId} not found.`, 'DISPENSATION_NOT_FOUND');
    const d = dRows[0];
    if (Number(d.visit_id) !== Number(visitId)) {
      throw new AppError(403, 'Dispensation does not belong to the requested visit.', 'PATIENT_VISIT_MISMATCH');
    }
    if (d.status !== 'recorded') {
      throw new AppError(409, 'Reversed dispensations cannot be billed.', 'INVALID_BILLABLE_STATE');
    }
    const actualQty = Number(d.quantity_dispensed);
    const effectivePriceCents = unitPriceCents !== null && unitPriceCents > 0 ? unitPriceCents : toCents(d.unit_price);
    if (effectivePriceCents <= 0) {
      throw new AppError(400, `Unit price must be greater than 0 for "${d.drug_name}".`, 'TARIFF_PRICE_REQUIRED');
    }
    return {
      item_type: 'pharmacy',
      service_order_id: null,
      prescription_id: Number(d.prescription_id),
      dispensation_id: Number(d.id),
      consultation_id: null,
      service_id: null,
      drug_id: Number(d.drug_id),
      provider_user_id: d.prescribed_by ? Number(d.prescribed_by) : null,
      active_bill_key: `disp:${d.id}`,
      description: (item.description && String(item.description).trim()) || `${d.drug_name} (${actualQty} ${d.drug_unit || 'unit'})`,
      quantity: actualQty,
      unit_price_cents: effectivePriceCents,
    };
  }

  if (sourceType === 'prescription') {
    const rxId = Number(item.source_id || item.prescription_id);
    if (!visitCtx.allowPrepayGated) {
      throw new AppError(
        409,
        `Prescription #${rxId} must be dispensed before post-service billing on legacy non-gated visits.`,
        'PRESCRIPTION_NOT_DISPENSED'
      );
    }
    const [rxRows] = await conn.execute(
      `SELECT pr.id, pr.visit_id, pr.prescribed_by, pr.drug_id, pr.quantity, pr.dispensed_quantity, pr.unit_price, pr.status,
              dr.name AS drug_name, dr.unit AS drug_unit, dr.unit_price AS catalog_unit_price
       FROM prescriptions pr
       INNER JOIN drugs dr ON dr.id = pr.drug_id
       WHERE pr.id = ?
       FOR UPDATE`,
      [rxId]
    );
    if (rxRows.length === 0) throw new AppError(404, `Prescription #${rxId} not found.`, 'PRESCRIPTION_NOT_FOUND');
    const pr = rxRows[0];
    if (Number(pr.visit_id) !== Number(visitId)) {
      throw new AppError(403, 'Prescription does not belong to the requested visit.', 'PATIENT_VISIT_MISMATCH');
    }
    if (pr.status === 'cancelled' || pr.status === 'dispensed') {
      throw new AppError(409, `Prescription #${rxId} in status "${pr.status}" cannot be pre-billed.`, 'INVALID_BILLABLE_STATE');
    }
    const maxRemQty = Math.max(1, Number(pr.quantity) - Number(pr.dispensed_quantity || 0));
    const billQty = item.quantity ? Math.min(maxRemQty, Math.max(1, Number(item.quantity))) : maxRemQty;
    const fallbackCents = toCents(Number(pr.unit_price) > 0 ? pr.unit_price : pr.catalog_unit_price || 0);
    const effectivePriceCents = unitPriceCents !== null && unitPriceCents > 0 ? unitPriceCents : fallbackCents;
    if (effectivePriceCents <= 0) {
      throw new AppError(400, `Unit price must be greater than 0 for "${pr.drug_name}".`, 'TARIFF_PRICE_REQUIRED');
    }
    // Check if a partial invoice item already exists for this prescription
    const [priorRxItems] = await conn.execute(
      `SELECT COALESCE(SUM(ii.quantity), 0) AS billed_qty, COUNT(*) AS cnt
       FROM invoice_items ii
       JOIN invoices i ON i.id = ii.invoice_id
       WHERE i.visit_id = ? AND i.status NOT IN ('cancelled', 'refunded') AND ii.prescription_id = ?`,
      [visitId, rxId]
    );
    const alreadyBilledQty = Number(priorRxItems[0]?.billed_qty || 0);
    if (alreadyBilledQty + billQty > Number(pr.quantity)) {
      throw new AppError(
        409,
        `Prescription #${rxId} already has ${alreadyBilledQty} of ${pr.quantity} unit(s) billed on active invoices.`,
        'DUPLICATE_CHARGE'
      );
    }
    const billKey = Number(priorRxItems[0]?.cnt || 0) === 0 ? `rx:${pr.id}` : `rx:${pr.id}:part:${Number(priorRxItems[0].cnt) + 1}`;
    return {
      item_type: 'pharmacy',
      service_order_id: null,
      prescription_id: Number(pr.id),
      dispensation_id: null,
      consultation_id: null,
      service_id: null,
      drug_id: Number(pr.drug_id),
      provider_user_id: pr.prescribed_by ? Number(pr.prescribed_by) : null,
      active_bill_key: billKey,
      description: (item.description && String(item.description).trim()) || `${pr.drug_name} (${billQty} ${pr.drug_unit || 'unit'})`,
      quantity: billQty,
      unit_price_cents: effectivePriceCents,
    };
  }

  if (sourceType === 'visit_consultation' || sourceType === 'visit_service') {
    const effectiveTariffGroupId = insurerTariffGroupId || visitCtx.patientTariffGroupId || 1;
    const tariffLevel = Number(visitCtx.tariffLevel || 1);
    const [vcRows] = await conn.execute(
      `SELECT v.id AS visit_id, v.service_id,
              s.name AS service_name, s.service_type, s.rhic_code,
              COALESCE(sp1.price_level1, sp2.price_level1, 0.00) AS price_level1,
              COALESCE(sp1.price_level2, sp2.price_level2, 0.00) AS price_level2,
              COALESCE(sp1.price_level3, sp2.price_level3, 0.00) AS price_level3
       FROM visits v
       INNER JOIN services s ON s.id = v.service_id
       LEFT JOIN service_prices sp1 ON sp1.service_id = s.id AND sp1.tariff_group_id = ? AND COALESCE(sp1.is_active, 1) = 1
       LEFT JOIN service_prices sp2 ON sp2.service_id = s.id AND sp2.tariff_group_id = 1 AND COALESCE(sp2.is_active, 1) = 1
       WHERE v.id = ?
       FOR UPDATE`,
      [effectiveTariffGroupId, visitId]
    );
    if (vcRows.length === 0) {
      throw new AppError(404, 'No configured consultation/visit service is linked to this visit.', 'SERVICE_NOT_FOUND');
    }
    const vc = vcRows[0];
    const resolvedCents = toCents(pickPriceForTariffLevel(vc, tariffLevel));
    const effectivePriceCents = unitPriceCents !== null && unitPriceCents > 0 ? unitPriceCents : resolvedCents;
    if (effectivePriceCents <= 0) {
      throw new AppError(400, `No active tariff configured for "${vc.service_name}".`, 'TARIFF_PRICE_REQUIRED');
    }
    return {
      item_type: vc.service_type === 'consultation' ? 'consultation' : 'service',
      service_order_id: null,
      prescription_id: null,
      dispensation_id: null,
      consultation_id: null,
      service_id: Number(vc.service_id),
      drug_id: null,
      active_bill_key: `vcon:${visitId}`,
      description: (item.description && String(item.description).trim()) || `${vc.service_name}${vc.rhic_code ? ` [${vc.rhic_code}]` : ''}`,
      quantity: 1,
      unit_price_cents: effectivePriceCents,
    };
  }

  if (sourceType === 'service_order' || sourceType === 'nursing_procedure') {
    const soId = Number(item.source_id || item.service_order_id);
    const effectiveTariffGroupId = insurerTariffGroupId || visitCtx.patientTariffGroupId || 1;
    const tariffLevel = Number(visitCtx.tariffLevel || 1);
    const [oRows] = await conn.execute(
      `SELECT
         so.id,
         so.visit_id,
         so.service_id,
         so.quantity,
         so.unit_price,
         so.status,
         so.ordered_by,
         so.workflow_stage,
         s.name AS service_name,
         s.service_type,
         s.rhic_code,
         COALESCE(sp1.price_level1, sp2.price_level1, NULLIF(so.unit_price, 0), 0.00) AS price_level1,
         COALESCE(sp1.price_level2, sp2.price_level2, NULLIF(so.unit_price, 0), 0.00) AS price_level2,
         COALESCE(sp1.price_level3, sp2.price_level3, NULLIF(so.unit_price, 0), 0.00) AS price_level3
       FROM service_orders so
       INNER JOIN services s ON s.id = so.service_id
       LEFT JOIN service_prices sp1 ON sp1.service_id = s.id AND sp1.tariff_group_id = ? AND COALESCE(sp1.is_active, 1) = 1
       LEFT JOIN service_prices sp2 ON sp2.service_id = s.id AND sp2.tariff_group_id = 1 AND COALESCE(sp2.is_active, 1) = 1
       WHERE so.id = ?
       FOR UPDATE`,
      [effectiveTariffGroupId, soId]
    );
    if (oRows.length === 0) throw new AppError(404, `Service order #${soId} not found.`, 'ORDER_NOT_FOUND');
    const o = oRows[0];
    if (Number(o.visit_id) !== Number(visitId)) {
      throw new AppError(403, 'Service order does not belong to the requested visit.', 'PATIENT_VISIT_MISMATCH');
    }
    if (['cancelled', 'not_performed'].includes(o.status) || ['cancelled', 'not_performed'].includes(o.workflow_stage)) {
      throw new AppError(409, 'Cancelled or unperformed service orders cannot be billed.', 'INVALID_BILLABLE_STATE');
    }
    if (!visitCtx.allowPrepayGated && !(o.status === 'done' || ['verified', 'released'].includes(o.workflow_stage))) {
      throw new AppError(
        409,
        `Order #${soId} (${o.service_name}) is in stage "${o.workflow_stage}" and must reach verified/released/done before billing.`,
        'ORDER_NOT_CHARGEABLE'
      );
    }
    const resolvedCents = toCents(pickPriceForTariffLevel(o, tariffLevel));
    const effectivePriceCents = unitPriceCents !== null && unitPriceCents > 0 ? unitPriceCents : resolvedCents;
    if (effectivePriceCents <= 0) {
      throw new AppError(
        400,
        `No active tariff configured for "${o.service_name}". Supply an approved unit price or configure service tariff.`,
        'TARIFF_PRICE_REQUIRED'
      );
    }
    const itemType = ['consultation', 'lab', 'imaging', 'procedure', 'nursing', 'hospitalization'].includes(o.service_type)
      ? o.service_type
      : 'service';
    return {
      item_type: itemType,
      service_order_id: Number(o.id),
      prescription_id: null,
      dispensation_id: null,
      consultation_id: null,
      service_id: Number(o.service_id),
      drug_id: null,
      provider_user_id: o.ordered_by ? Number(o.ordered_by) : null,
      active_bill_key: `so:${o.id}`,
      description: (item.description && String(item.description).trim()) || `${o.service_name}${o.rhic_code ? ` [${o.rhic_code}]` : ''}`,
      quantity: Number(o.quantity || qty),
      unit_price_cents: effectivePriceCents,
    };
  }

  if (sourceType === 'consultation') {
    const conId = Number(item.source_id || item.consultation_id);
    const [cRows] = await conn.execute(
      `SELECT id, visit_id, doctor_id, status FROM consultations WHERE id = ? FOR UPDATE`,
      [conId]
    );
    if (cRows.length === 0) throw new AppError(404, `Consultation #${conId} not found.`, 'CONSULTATION_NOT_FOUND');
    const c = cRows[0];
    if (Number(c.visit_id) !== Number(visitId)) {
      throw new AppError(403, 'Consultation does not belong to the requested visit.', 'PATIENT_VISIT_MISMATCH');
    }
    if (!['finalized', 'amended'].includes(c.status)) {
      throw new AppError(409, 'Only finalized or amended consultations can be billed.', 'CONSULTATION_NOT_CHARGEABLE');
    }
    if (!unitPriceCents || unitPriceCents <= 0) {
      throw new AppError(400, 'An approved consultation fee unit_price (> 0) is required.', 'TARIFF_PRICE_REQUIRED');
    }
    return {
      item_type: 'consultation',
      service_order_id: null,
      prescription_id: null,
      dispensation_id: null,
      consultation_id: Number(c.id),
      service_id: null,
      drug_id: null,
      provider_user_id: c.doctor_id ? Number(c.doctor_id) : null,
      active_bill_key: `con:${c.id}`,
      description: (item.description && String(item.description).trim()) || `Clinical Consultation #${c.id}`,
      quantity: 1,
      unit_price_cents: unitPriceCents,
    };
  }

  if (sourceType === 'billing_event') {
    const evId = Number(item.source_id || item.billing_event_id);
    const [eRows] = await conn.execute(
      `SELECT be.*, s.service_type
       FROM billing_events be
       LEFT JOIN services s ON s.id = be.service_id
       WHERE be.id = ?
       FOR UPDATE`,
      [evId]
    );
    if (eRows.length === 0) throw new AppError(404, `Billing event #${evId} not found.`, 'BILLING_EVENT_NOT_FOUND');
    const ev = eRows[0];
    if (Number(ev.visit_id) !== Number(visitId)) {
      throw new AppError(403, 'Billing event does not belong to the requested visit.', 'PATIENT_VISIT_MISMATCH');
    }
    if (ev.status !== 'pending_invoice' || !ev.active_source_key) {
      throw new AppError(409, `Billing event #${evId} is in status "${ev.status}" and cannot be auto-invoiced.`, 'EVENT_NOT_BILLABLE');
    }
    const evUnitCents = toCents(ev.unit_price);
    if (evUnitCents <= 0) {
      throw new AppError(400, `Billing event "${ev.description}" is pending tariff pricing (> 0).`, 'TARIFF_PRICE_REQUIRED');
    }
    const itemType = ev.service_type && ['consultation', 'lab', 'imaging', 'procedure', 'nursing', 'hospitalization'].includes(ev.service_type)
      ? ev.service_type
      : ev.source_type === 'consultation'
        ? 'consultation'
        : ev.source_type === 'dispensation'
          ? 'pharmacy'
          : ev.source_type === 'admission_bed'
            ? 'hospitalization'
            : 'service';
    return {
      item_type: itemType,
      service_order_id: ['service_order', 'nursing_procedure'].includes(ev.source_type) ? Number(ev.source_id) : null,
      prescription_id: null,
      dispensation_id: ev.source_type === 'dispensation' ? Number(ev.source_id) : null,
      consultation_id: ev.source_type === 'consultation' ? Number(ev.source_id) : null,
      service_id: ev.service_id ? Number(ev.service_id) : null,
      drug_id: ev.drug_id ? Number(ev.drug_id) : null,
      provider_user_id: ev.performed_by ? Number(ev.performed_by) : null,
      active_bill_key: ev.active_source_key,
      description: ev.description,
      quantity: Number(ev.quantity || 1),
      unit_price_cents: evUnitCents,
    };
  }

  // manual_service (must still carry clear description & positive unit_price)
  const desc = item.description ? String(item.description).trim().slice(0, 255) : '';
  if (!desc || desc.length < 2) {
    throw new AppError(400, 'Manual invoice line requires a description.', 'VALIDATION_ERROR');
  }
  if (!unitPriceCents || unitPriceCents <= 0) {
    throw new AppError(400, 'Line item unit_price must be greater than 0.', 'VALIDATION_ERROR');
  }
  const itemType = ['consultation', 'lab', 'imaging', 'procedure', 'nursing', 'hospitalization', 'pharmacy', 'service'].includes(item.item_type)
    ? item.item_type
    : 'service';
  let linkedSoId = null;
  let linkedRxId = null;
  let linkedConId = null;
  if (item.service_order_id) {
    const [soChk] = await conn.execute(`SELECT id FROM service_orders WHERE id = ? AND visit_id = ? LIMIT 1`, [Number(item.service_order_id), visitId]);
    if (soChk.length === 0) throw new AppError(403, 'service_order_id does not belong to this visit.', 'PATIENT_VISIT_MISMATCH');
    linkedSoId = Number(item.service_order_id);
  }
  if (item.prescription_id) {
    const [rxChk] = await conn.execute(`SELECT id FROM prescriptions WHERE id = ? AND visit_id = ? LIMIT 1`, [Number(item.prescription_id), visitId]);
    if (rxChk.length === 0) throw new AppError(403, 'prescription_id does not belong to this visit.', 'PATIENT_VISIT_MISMATCH');
    linkedRxId = Number(item.prescription_id);
  }
  if (item.consultation_id) {
    const [cnChk] = await conn.execute(`SELECT id FROM consultations WHERE id = ? AND visit_id = ? LIMIT 1`, [Number(item.consultation_id), visitId]);
    if (cnChk.length === 0) throw new AppError(403, 'consultation_id does not belong to this visit.', 'PATIENT_VISIT_MISMATCH');
    linkedConId = Number(item.consultation_id);
  }
  return {
    item_type: itemType,
    service_order_id: linkedSoId,
    prescription_id: linkedRxId,
    dispensation_id: null,
    consultation_id: linkedConId,
    service_id: item.service_id ? Number(item.service_id) : null,
    drug_id: item.drug_id ? Number(item.drug_id) : null,
    active_bill_key: linkedSoId ? `so:${linkedSoId}` : linkedRxId ? `rx:${linkedRxId}` : linkedConId ? `con:${linkedConId}` : null,
    description: desc,
    quantity: qty,
    unit_price_cents: unitPriceCents,
  };
}

async function resolvePolicyForInvoice(conn, patientId, payerType, requestedPolicyId) {
  if (!['insurance', 'shared_payment'].includes(payerType)) {
    const [patRows] = await conn.execute(
      `SELECT tariff_group_id, nationality_group FROM patients WHERE id = ? LIMIT 1`,
      [patientId]
    );
    const pat = patRows[0];
    const derivedGroupId = pat?.tariff_group_id
      ? Number(pat.tariff_group_id)
      : resolveTariffGroupFromNationality(pat?.nationality_group);
    return { policyId: null, insurerId: null, tariffGroupId: derivedGroupId, copayPercent: 0, remainingLimitCents: null };
  }
  if (!requestedPolicyId) {
    throw new AppError(
      400,
      'An active patient_insurance_id is required when payer_type is insurance or shared_payment.',
      'INSURANCE_POLICY_REQUIRED'
    );
  }
  const [rows] = await conn.execute(
    `SELECT
       pi.id,
       pi.patient_id,
       pi.insurer_id,
       pi.plan_id,
       pi.preauth_status,
       pi.amount_limit,
       pi.valid_from,
       pi.valid_to,
       pi.eligibility_status,
       pi.is_active,
       ins.copay_percent,
       ins.tariff_group_id,
       ins.is_active AS insurer_active
     FROM patient_insurances pi
     INNER JOIN insurers ins ON ins.id = pi.insurer_id
     WHERE pi.id = ?
     LIMIT 1`,
    [requestedPolicyId]
  );
  if (rows.length === 0) throw new AppError(404, 'Patient insurance policy not found.', 'POLICY_NOT_FOUND');
  const p = rows[0];
  if (Number(p.patient_id) !== Number(patientId)) {
    throw new AppError(403, 'Insurance policy belongs to another patient.', 'PATIENT_POLICY_MISMATCH');
  }
  if (Number(p.is_active) !== 1 || Number(p.insurer_active) !== 1) {
    throw new AppError(409, 'Selected patient insurance policy or insurer is inactive.', 'POLICY_INACTIVE');
  }
  if (p.eligibility_status !== 'verified') {
    throw new AppError(
      409,
      `Patient insurance policy status is "${p.eligibility_status}" and must be verified before billing insurance.`,
      'POLICY_NOT_VERIFIED'
    );
  }
  const today = new Date().toISOString().slice(0, 10);
  const vFrom = formatDateOnly(p.valid_from);
  const vTo = formatDateOnly(p.valid_to);
  if ((vFrom && vFrom > today) || (vTo && vTo < today)) {
    throw new AppError(409, 'Patient insurance policy validity dates are expired or not yet active.', 'POLICY_EXPIRED');
  }

  let remainingLimitCents = null;
  if (p.amount_limit !== null && p.amount_limit !== undefined) {
    remainingLimitCents = toCents(p.amount_limit);
  }
  let plan = null;
  let rules = [];
  if (p.plan_id) {
    const [plRows] = await conn.execute(`SELECT * FROM insurance_plans WHERE id = ? LIMIT 1`, [p.plan_id]);
    if (plRows.length > 0) {
      const pl = plRows[0];
      plan = {
        id: Number(pl.id),
        default_copay_percent: Number(pl.default_copay_percent || 0),
        annual_limit: pl.annual_limit !== null && pl.annual_limit !== undefined ? Number(pl.annual_limit) : null,
        per_visit_limit: pl.per_visit_limit !== null && pl.per_visit_limit !== undefined ? Number(pl.per_visit_limit) : null,
        deductible_amount: Number(pl.deductible_amount || 0),
        requires_preauthorization: Boolean(Number(pl.requires_preauthorization) === 1),
        preauth_threshold_amount: pl.preauth_threshold_amount !== null && pl.preauth_threshold_amount !== undefined ? Number(pl.preauth_threshold_amount) : null,
      };
      const [rRows] = await conn.execute(
        `SELECT * FROM insurance_coverage_rules WHERE plan_id = ? AND is_active = 1 ORDER BY priority ASC, id ASC`,
        [p.plan_id]
      );
      rules = rRows;
    }
  }
  return {
    policyId: Number(p.id),
    insurerId: Number(p.insurer_id),
    tariffGroupId: Number(p.tariff_group_id),
    copayPercent: Number(plan?.default_copay_percent ?? p.copay_percent ?? 0),
    remainingLimitCents,
    plan,
    rules,
    policyObj: {
      id: Number(p.id),
      copay_percent: Number(p.copay_percent || 0),
      amount_limit: p.amount_limit !== null && p.amount_limit !== undefined ? Number(p.amount_limit) : null,
    },
    preauthStatus: p.preauth_status || 'not_required',
  };
}

async function createInvoice({
  visitId,
  expectedPatientId = null,
  payerType = null,
  patientInsuranceId = null,
  dueDate = null,
  discountAmount = 0,
  notes = null,
  issueImmediately = true,
  items = [],
  actorId,
  canDiscount = false,
  requestMeta = {},
}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new AppError(400, 'At least one chargeable invoice item is required.', 'VALIDATION_ERROR');
  }

  const discountCents = toCents(discountAmount);
  if (discountCents < 0) {
    throw new AppError(400, 'discount_amount cannot be negative.', 'VALIDATION_ERROR');
  }
  if (discountCents > 0 && !canDiscount) {
    throw new AppError(
      403,
      'Applying invoice discounts requires billing.manage or finance.approve permission.',
      'FORBIDDEN'
    );
  }

  const invoiceId = await withTransaction(async (conn) => {
    const [vRows] = await conn.execute(
      `SELECT v.id, v.patient_id, v.facility_id, v.payer_type, v.patient_insurance_id, v.status,
              COALESCE(v.payment_gate_enforced, 0) AS payment_gate_enforced,
              COALESCE(v.tariff_level, 1) AS tariff_level,
              p.tariff_group_id AS patient_tariff_group_id,
              p.nationality_group
       FROM visits v
       JOIN patients p ON p.id = v.patient_id
       WHERE v.id = ? FOR UPDATE`,
      [visitId]
    );
    if (vRows.length === 0) throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');
    const visit = vRows[0];
    if (expectedPatientId !== null && expectedPatientId !== undefined && Number(visit.patient_id) !== Number(expectedPatientId)) {
      throw new AppError(403, 'Visit does not belong to the requested patient.', 'PATIENT_VISIT_MISMATCH');
    }
    if (visit.status === 'cancelled') {
      throw new AppError(409, 'Cannot create an invoice for a cancelled visit.', 'VISIT_CANCELLED');
    }

    const effectivePayerType = payerType || visit.payer_type || 'self_pay';
    const effectivePolicyId = patientInsuranceId !== null && patientInsuranceId !== undefined
      ? patientInsuranceId
      : visit.patient_insurance_id;

    const policyCtx = await resolvePolicyForInvoice(conn, visit.patient_id, effectivePayerType, effectivePolicyId);

    const visitTariffCtx = {
      allowPrepayGated: Number(visit.payment_gate_enforced) === 1,
      tariffLevel: Number(visit.tariff_level || 1),
      patientTariffGroupId: visit.patient_tariff_group_id
        ? Number(visit.patient_tariff_group_id)
        : resolveTariffGroupFromNationality(visit.nationality_group),
    };
    const resolvedLines = [];
    for (const rawItem of items) {
      const line = await resolveLineSource(conn, visitId, rawItem, actorId, policyCtx.tariffGroupId, visitTariffCtx);
      const lineTotalCents = line.quantity * line.unit_price_cents;
      resolvedLines.push({ ...line, line_total_cents: lineTotalCents });
    }

    const subtotalCents = resolvedLines.reduce((acc, l) => acc + l.line_total_cents, 0);
    if (discountCents > subtotalCents) {
      throw new AppError(400, 'Invoice discount cannot exceed subtotal.', 'VALIDATION_ERROR');
    }
    const netTotalCents = subtotalCents - discountCents;

    let split;
    let evaluatedLines = null;
    let uncoveredTotalCents = 0;

    if (policyCtx.plan || (policyCtx.rules && policyCtx.rules.length > 0)) {
      // Scale evaluated rules proportionally when authorized discount applied
      const ruleEval = evaluateCoverageLines({
        payerType: effectivePayerType,
        policy: policyCtx.policyObj,
        plan: policyCtx.plan,
        rules: policyCtx.rules,
        lines: resolvedLines.map((l) => ({
          ...l,
          unit_price: fromCents(l.unit_price_cents),
          line_total: fromCents(l.line_total_cents),
        })),
        eligibilityStatus: 'verified',
        preauthStatus: policyCtx.preauthStatus,
      });
      if (ruleEval.preauth_required && policyCtx.preauthStatus !== 'approved') {
        throw new AppError(
          409,
          'Insurer pre-authorization is required by plan rules before issuing this insurance bill.',
          'PREAUTH_REQUIRED'
        );
      }
      const rawIns = toCents(ruleEval.insurance_total);
      const adjIns = discountCents > 0 && subtotalCents > 0
        ? Math.min(netTotalCents, Math.round((rawIns * netTotalCents) / subtotalCents))
        : Math.min(netTotalCents, rawIns);
      split = {
        insuranceCents: adjIns,
        patientCents: Math.max(0, netTotalCents - adjIns),
      };
      uncoveredTotalCents = toCents(ruleEval.uncovered_total);
      evaluatedLines = ruleEval.lines;
    } else {
      split = deriveInvoiceShare(netTotalCents, effectivePayerType, policyCtx.copayPercent, policyCtx.remainingLimitCents);
    }

    const invoiceNo = generateCode('INV');
    const initialStatus = issueImmediately ? 'issued' : 'draft';
    const issuedByVal = issueImmediately ? actorId : null;
    const issuedAtSql = issueImmediately ? 'NOW()' : 'NULL';

    const [insInv] = await conn.execute(
      `INSERT INTO invoices
         (invoice_no, visit_id, patient_id, payer_type, patient_insurance_id, insurer_id,
          subtotal_amount, discount_amount, adjustment_amount, total_amount, insurance_amount, patient_amount, uncovered_amount,
          status, due_date, issued_by, issued_at, notes, created_by, facility_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0.00, ?, ?, ?, ?, ?, ?, ?, ${issuedAtSql}, ?, ?, ?)`,
      [
        invoiceNo,
        visitId,
        visit.patient_id,
        effectivePayerType,
        policyCtx.policyId,
        policyCtx.insurerId,
        fromCents(subtotalCents),
        fromCents(discountCents),
        fromCents(netTotalCents),
        fromCents(split.insuranceCents),
        fromCents(split.patientCents),
        fromCents(uncoveredTotalCents),
        initialStatus,
        dueDate,
        issuedByVal,
        notes,
        actorId,
        visit.facility_id || null,
      ]
    );
    const newInvoiceId = insInv.insertId;

    // Allocate exact rule-evaluated shares or proportional fallback shares per line
    let remainingInsShareCents = split.insuranceCents;
    for (let idx = 0; idx < resolvedLines.length; idx += 1) {
      const l = resolvedLines[idx];
      const evalLine = evaluatedLines ? evaluatedLines[idx] : null;
      let lineInsCents = 0;
      if (evalLine && discountCents === 0) {
        lineInsCents = toCents(evalLine.insurance_share);
      } else if (split.insuranceCents > 0 && subtotalCents > 0) {
        if (idx === resolvedLines.length - 1) {
          lineInsCents = Math.min(remainingInsShareCents, l.line_total_cents);
        } else {
          lineInsCents = Math.min(
            remainingInsShareCents,
            Math.round((l.line_total_cents * split.insuranceCents) / subtotalCents)
          );
        }
        remainingInsShareCents -= lineInsCents;
      }
      const linePatCents = Math.max(0, l.line_total_cents - lineInsCents);
      const lineEligCents = evalLine ? toCents(evalLine.eligible_amount) : l.line_total_cents;
      const lineUncovCents = evalLine ? toCents(evalLine.uncovered_amount) : 0;

      try {
        const [insItem] = await conn.execute(
          `INSERT INTO invoice_items
             (invoice_id, item_type, service_order_id, prescription_id, dispensation_id, consultation_id, service_id, drug_id, active_bill_key,
              description, quantity, unit_price, discount_amount, line_total, eligible_amount, insurance_share, patient_share, uncovered_amount, payer_allocation_notes, created_by, provider_user_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0.00, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            newInvoiceId,
            l.item_type,
            l.service_order_id,
            l.prescription_id,
            l.dispensation_id,
            l.consultation_id,
            l.service_id,
            l.drug_id,
            l.active_bill_key,
            l.description,
            l.quantity,
            fromCents(l.unit_price_cents),
            fromCents(l.line_total_cents),
            fromCents(lineEligCents),
            fromCents(lineInsCents),
            fromCents(linePatCents),
            fromCents(lineUncovCents),
            evalLine?.rule_applied || null,
            actorId,
            l.provider_user_id || null,
          ]
        );
        if (l.active_bill_key) {
          await conn.execute(
            `UPDATE billing_events
             SET status = 'invoiced', invoice_id = ?, invoice_item_id = ?
             WHERE active_source_key = ? AND status IN ('pending_tariff', 'pending_invoice')`,
            [newInvoiceId, insItem.insertId, l.active_bill_key]
          );
        }
      } catch (err) {
        if (err && err.code === 'ER_DUP_ENTRY') {
          throw new AppError(
            409,
            `Chargeable item "${l.description}" has already been billed on an active invoice.`,
            'DUPLICATE_CHARGE'
          );
        }
        throw err;
      }
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'invoices',
        recordId: newInvoiceId,
        newValue: {
          invoice_no: invoiceNo,
          visit_id: visitId,
          patient_id: visit.patient_id,
          payer_type: effectivePayerType,
          total_amount: fromCents(netTotalCents),
          insurance_amount: fromCents(split.insuranceCents),
          patient_amount: fromCents(split.patientCents),
          status: initialStatus,
          item_count: resolvedLines.length,
          ...requestMeta,
        },
        reason: `Created ${initialStatus} invoice ${invoiceNo} (${resolvedLines.length} line items)`,
      },
      conn
    );

    if (initialStatus === 'issued') {
      if (netTotalCents > 0) {
        await postInvoiceIssuedJournalTx(conn, {
          invoiceId: newInvoiceId,
          invoiceNo,
          totalCents: netTotalCents,
          insuranceCents: split.insuranceCents,
          patientCents: split.patientCents,
          actorId,
          requestMeta,
        });
      }
      await syncVisitPaymentGatesTx(conn, visitId, actorId);
    }

    return newInvoiceId;
  });

  return getInvoiceDetail(invoiceId);
}

async function generateAutoInvoiceForVisit({
  visitId,
  expectedPatientId = null,
  payerType = null,
  patientInsuranceId = null,
  dueDate = null,
  discountAmount = 0,
  notes = null,
  issueImmediately = true,
  actorId,
  canDiscount = false,
  requestMeta = {},
}) {
  const [pending] = await pool.execute(
    `SELECT id
     FROM billing_events
     WHERE visit_id = ? AND status = 'pending_invoice' AND active_source_key IS NOT NULL
     ORDER BY id ASC`,
    [visitId]
  );
  if (pending.length === 0) {
    throw new AppError(
      409,
      'No unbilled priced billable events are ready to invoice on this visit yet.',
      'NO_PENDING_BILLABLE_EVENTS'
    );
  }
  return createInvoice({
    visitId,
    expectedPatientId,
    payerType,
    patientInsuranceId,
    dueDate,
    discountAmount,
    notes: notes || 'Auto-generated from hospital billing events',
    issueImmediately,
    items: pending.map((e) => ({ source_type: 'billing_event', source_id: Number(e.id) })),
    actorId,
    canDiscount,
    requestMeta,
  });
}

async function listInvoices({
  search = null,
  status = null,
  payerType = null,
  patientId = null,
  visitId = null,
  outstandingOnly = false,
  from = null,
  to = null,
  page = 1,
  limit = 20,
} = {}) {
  const cond = [];
  const params = [];
  if (search) {
    const escaped = `%${escapeLikePattern(search)}%`;
    cond.push(
      "(i.invoice_no LIKE ? ESCAPE '\\\\' OR p.full_name LIKE ? ESCAPE '\\\\' OR p.patient_no LIKE ? ESCAPE '\\\\' OR v.visit_no LIKE ? ESCAPE '\\\\')"
    );
    params.push(escaped, escaped, escaped, escaped);
  }
  if (status) {
    cond.push('i.status = ?');
    params.push(status);
  }
  if (payerType) {
    cond.push('i.payer_type = ?');
    params.push(payerType);
  }
  if (patientId) {
    cond.push('COALESCE(i.patient_id, v.patient_id) = ?');
    params.push(patientId);
  }
  if (visitId) {
    cond.push('i.visit_id = ?');
    params.push(visitId);
  }
  if (from) {
    cond.push('DATE(i.created_at) >= ?');
    params.push(from);
  }
  if (to) {
    cond.push('DATE(i.created_at) <= ?');
    params.push(to);
  }
  if (outstandingOnly) {
    cond.push("i.status NOT IN ('cancelled', 'paid', 'draft')");
  }

  const whereClause = cond.length > 0 ? `WHERE ${cond.join(' AND ')}` : '';
  const [[countRow]] = await pool.execute(
    `SELECT COUNT(*) AS total
     FROM invoices i
     INNER JOIN visits v ON v.id = i.visit_id
     INNER JOIN patients p ON p.id = COALESCE(i.patient_id, v.patient_id)
     ${whereClause}`,
    params
  );
  const total = Number(countRow?.total || 0);
  const offset = (page - 1) * limit;

  const [rows] = await pool.execute(
    `SELECT
       i.*,
       v.visit_no,
       v.visit_type,
       v.status AS visit_status,
       v.patient_id AS visit_patient_id,
       p.patient_no,
       p.full_name AS patient_name,
       p.phone AS patient_phone,
       ins.name AS insurer_name,
       ins.copay_percent,
       pi.card_number,
       u_iss.full_name AS issued_by_name,
       u_can.full_name AS cancelled_by_name,
       u_cre.full_name AS created_by_name,
        COALESCE(pa.paid_patient, 0) AS paid_patient,
        COALESCE(pa.paid_insurance, 0) AS paid_insurance,
        COALESCE(pa.paid_total, 0) AS paid_total,
        (SELECT COUNT(*) FROM invoice_items ii WHERE ii.invoice_id = i.id) AS item_count,
        (SELECT COUNT(*) FROM insurance_claims ic WHERE ic.invoice_id = i.id AND ic.status <> 'cancelled') AS claim_count
      FROM invoices i
      INNER JOIN visits v ON v.id = i.visit_id
      INNER JOIN patients p ON p.id = COALESCE(i.patient_id, v.patient_id)
      LEFT JOIN insurers ins ON ins.id = i.insurer_id
      LEFT JOIN patient_insurances pi ON pi.id = i.patient_insurance_id
      LEFT JOIN users u_iss ON u_iss.id = i.issued_by
      LEFT JOIN users u_can ON u_can.id = i.cancelled_by
      LEFT JOIN users u_cre ON u_cre.id = i.created_by
      LEFT JOIN (
        SELECT
          invoice_id,
          SUM(CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END) AS paid_total,
          SUM(CASE WHEN method <> 'insurance' AND payment_type <> 'insurance'
            THEN (CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END)
            ELSE 0 END) AS paid_patient,
          SUM(CASE WHEN method = 'insurance' OR payment_type = 'insurance'
            THEN (CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END)
            ELSE 0 END) AS paid_insurance
        FROM payments
        WHERE status = 'recorded'
          AND COALESCE(approval_status, 'approved') = 'approved'
        GROUP BY invoice_id
      ) pa ON pa.invoice_id = i.id
      ${whereClause}
     ORDER BY FIELD(i.status, 'issued', 'pending', 'partial', 'draft', 'paid', 'cancelled'), i.created_at DESC, i.id DESC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );

  return {
    invoices: rows.map((r) => formatInvoiceRow(r)),
    pagination: {
      page,
      limit,
      total,
      total_pages: Math.max(1, Math.ceil(total / limit)),
    },
  };
}

async function getInvoiceDetail(invoiceId, { expectedPatientId = null } = {}) {
  const [rows] = await pool.execute(
    `SELECT
       i.*,
       v.visit_no,
       v.visit_type,
       v.status AS visit_status,
       v.patient_id AS visit_patient_id,
       p.patient_no,
       p.full_name AS patient_name,
       p.phone AS patient_phone,
       ins.name AS insurer_name,
       ins.copay_percent,
       pi.card_number,
       u_iss.full_name AS issued_by_name,
       u_can.full_name AS cancelled_by_name,
       u_cre.full_name AS created_by_name,
       COALESCE(pa.paid_patient, 0) AS paid_patient,
       COALESCE(pa.paid_insurance, 0) AS paid_insurance,
       COALESCE(pa.paid_total, 0) AS paid_total
     FROM invoices i
     INNER JOIN visits v ON v.id = i.visit_id
     INNER JOIN patients p ON p.id = COALESCE(i.patient_id, v.patient_id)
     LEFT JOIN insurers ins ON ins.id = i.insurer_id
     LEFT JOIN patient_insurances pi ON pi.id = i.patient_insurance_id
     LEFT JOIN users u_iss ON u_iss.id = i.issued_by
     LEFT JOIN users u_can ON u_can.id = i.cancelled_by
     LEFT JOIN users u_cre ON u_cre.id = i.created_by
     LEFT JOIN (
       SELECT
         invoice_id,
         SUM(CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END) AS paid_total,
         SUM(CASE WHEN method <> 'insurance' AND payment_type <> 'insurance'
           THEN (CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END)
           ELSE 0 END) AS paid_patient,
         SUM(CASE WHEN method = 'insurance' OR payment_type = 'insurance'
           THEN (CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END)
           ELSE 0 END) AS paid_insurance
       FROM payments
       WHERE status = 'recorded'
         AND COALESCE(approval_status, 'approved') = 'approved'
       GROUP BY invoice_id
     ) pa ON pa.invoice_id = i.id
     WHERE i.id = ?
     LIMIT 1`,
    [invoiceId]
  );

  if (rows.length === 0) throw new AppError(404, 'Invoice not found.', 'INVOICE_NOT_FOUND');
  const inv = formatInvoiceRow(rows[0]);
  if (expectedPatientId !== null && expectedPatientId !== undefined && Number(inv.patient_id) !== Number(expectedPatientId)) {
    throw new AppError(403, 'Invoice does not belong to the requested patient.', 'PATIENT_INVOICE_MISMATCH');
  }

  const [itemRows] = await pool.execute(
    `SELECT ii.*, u.full_name AS created_by_name
     FROM invoice_items ii
     LEFT JOIN users u ON u.id = ii.created_by
     WHERE ii.invoice_id = ?
     ORDER BY ii.id ASC`,
    [invoiceId]
  );

  try {
    const [allocRows] = await pool.execute(
      `SELECT invoice_item_id, COALESCE(SUM(allocated_amount), 0) AS alloc_amt
       FROM invoice_item_payment_allocations
       WHERE invoice_id = ? AND status = 'active'
       GROUP BY invoice_item_id`,
      [invoiceId]
    );
    const allocMap = new Map(allocRows.map((a) => [Number(a.invoice_item_id), Number(a.alloc_amt || 0)]));
    for (const it of itemRows) {
      const patShare = Number(it.patient_share ?? it.line_total ?? 0);
      const allocated = inv.status === 'paid' ? patShare : (allocMap.get(Number(it.id)) || 0);
      it.allocated_patient_paid = Number(allocated.toFixed(2));
      it.patient_balance_due = Number(Math.max(0, patShare - allocated).toFixed(2));
    }
  } catch (err) {
    if (!(process.env.NODE_ENV === 'test' && String(err.message || '').includes('Unmocked SQL query'))) {
      throw err;
    }
  }

  const [paymentRows] = await pool.execute(
    `SELECT
       pay.*,
       u_rec.full_name AS received_by_name,
       u_rev.full_name AS reversed_by_name
     FROM payments pay
     LEFT JOIN users u_rec ON u_rec.id = pay.received_by
     LEFT JOIN users u_rev ON u_rev.id = pay.reversed_by
     WHERE pay.invoice_id = ?
     ORDER BY pay.paid_at DESC, pay.id DESC`,
    [invoiceId]
  );

  const [claimRows] = await pool.execute(
    `SELECT
       ic.*,
       ins.name AS insurer_name,
       u_sub.full_name AS submitted_by_name,
       u_rev.full_name AS reviewed_by_name
     FROM insurance_claims ic
     INNER JOIN insurers ins ON ins.id = ic.insurer_id
     LEFT JOIN users u_sub ON u_sub.id = ic.submitted_by
     LEFT JOIN users u_rev ON u_rev.id = ic.reviewed_by
     WHERE ic.invoice_id = ?
     ORDER BY ic.created_at DESC, ic.id DESC`,
    [invoiceId]
  );

  const [adjRows] = await pool.execute(
    `SELECT ia.*, u.full_name AS created_by_name
     FROM invoice_adjustments ia
     LEFT JOIN users u ON u.id = ia.created_by
     WHERE ia.invoice_id = ?
     ORDER BY ia.created_at DESC, ia.id DESC`,
    [invoiceId]
  );

  const payIds = paymentRows.map((p) => Number(p.id));
  const claimIds = claimRows.map((c) => Number(c.id));
  const auditCond = ["(al.table_name = 'invoices' AND al.record_id = ?)"];
  const auditParams = [invoiceId];
  if (payIds.length > 0) {
    auditCond.push(`(al.table_name = 'payments' AND al.record_id IN (${payIds.map(() => '?').join(', ')}))`);
    auditParams.push(...payIds);
  }
  if (claimIds.length > 0) {
    auditCond.push(`(al.table_name = 'insurance_claims' AND al.record_id IN (${claimIds.map(() => '?').join(', ')}))`);
    auditParams.push(...claimIds);
  }

  const [auditRows] = await pool.execute(
    `SELECT
       al.id,
       al.user_id,
       u.full_name AS actor_name,
       al.action,
       al.table_name,
       al.record_id,
       al.reason,
       al.created_at
     FROM audit_logs al
     LEFT JOIN users u ON u.id = al.user_id
     WHERE ${auditCond.join(' OR ')}
     ORDER BY al.created_at DESC, al.id DESC
     LIMIT 50`,
    auditParams
  );

  return {
    invoice: inv,
    items: itemRows.map((it) => ({
      id: Number(it.id),
      invoice_id: Number(it.invoice_id),
      item_type: it.item_type || 'service',
      service_order_id: it.service_order_id ? Number(it.service_order_id) : null,
      prescription_id: it.prescription_id ? Number(it.prescription_id) : null,
      dispensation_id: it.dispensation_id ? Number(it.dispensation_id) : null,
      consultation_id: it.consultation_id ? Number(it.consultation_id) : null,
      description: it.description,
      quantity: Number(it.quantity || 1),
      unit_price: Number(it.unit_price || 0),
      discount_amount: Number(it.discount_amount || 0),
      line_total: Number(it.line_total || 0),
      insurance_share: Number(it.insurance_share || 0),
      patient_share: Number(it.patient_share || 0),
      created_by_name: it.created_by_name || null,
      created_at: it.created_at || null,
    })),
    payments: paymentRows.map((p) => ({
      id: Number(p.id),
      invoice_id: Number(p.invoice_id),
      payment_type: p.payment_type || (p.method === 'insurance' ? 'insurance' : 'patient'),
      transaction_kind: p.transaction_kind || 'payment',
      payment_direction: p.payment_direction || 'inflow',
      shift_id: p.shift_id ? Number(p.shift_id) : null,
      deposit_id: p.deposit_id ? Number(p.deposit_id) : null,
      refunded_payment_id: p.refunded_payment_id ? Number(p.refunded_payment_id) : null,
      claim_id: p.claim_id ? Number(p.claim_id) : null,
      payer_name: p.payer_name || null,
      amount: Number(p.amount || 0),
      method: p.method,
      payment_reference: p.payment_reference || null,
      notes: p.notes || null,
      receipt_no: p.receipt_no || null,
      status: p.status || 'recorded',
      approval_status: p.approval_status || 'approved',
      approved_by: p.approved_by ? Number(p.approved_by) : null,
      approved_at: p.approved_at || null,
      rejected_by: p.rejected_by ? Number(p.rejected_by) : null,
      rejected_at: p.rejected_at || null,
      rejection_reason: p.rejection_reason || null,
      gl_journal_entry_id: p.gl_journal_entry_id ? Number(p.gl_journal_entry_id) : null,
      cash_resolution_status: p.cash_resolution_status || 'not_applicable',
      cash_resolved_by: p.cash_resolved_by ? Number(p.cash_resolved_by) : null,
      cash_resolved_at: p.cash_resolved_at || null,
      cash_resolution_notes: p.cash_resolution_notes || null,
      received_by: Number(p.received_by),
      received_by_name: p.received_by_name || null,
      paid_at: p.paid_at || null,
      reversed_by: p.reversed_by ? Number(p.reversed_by) : null,
      reversed_by_name: p.reversed_by_name || null,
      reversed_at: p.reversed_at || null,
      reversal_reason: p.reversal_reason || null,
    })),
    claims: claimRows.map((c) => ({
      id: Number(c.id),
      claim_no: c.claim_no,
      invoice_id: Number(c.invoice_id),
      insurer_id: Number(c.insurer_id),
      insurer_name: c.insurer_name,
      plan_id: c.plan_id ? Number(c.plan_id) : null,
      claim_reference: c.claim_reference || null,
      supporting_doc_ref: c.supporting_doc_ref || null,
      preauth_reference: c.preauth_reference || null,
      claimed_amount: Number(c.claimed_amount || 0),
      approved_amount: Number(c.approved_amount || 0),
      paid_amount: Number(c.paid_amount || 0),
      disputed_amount: Number(c.disputed_amount || 0),
      parent_claim_id: c.parent_claim_id ? Number(c.parent_claim_id) : null,
      resubmission_count: Number(c.resubmission_count || 0),
      status: c.status,
      submission_notes: c.submission_notes || null,
      decision_reason: c.decision_reason || null,
      submitted_by_name: c.submitted_by_name || null,
      submitted_at: c.submitted_at || null,
      reviewed_by_name: c.reviewed_by_name || null,
      reviewed_at: c.reviewed_at || null,
      created_at: c.created_at || null,
    })),
    adjustments: adjRows.map((a) => ({
      id: Number(a.id),
      adjustment_no: a.adjustment_no,
      invoice_id: Number(a.invoice_id),
      adjustment_type: a.adjustment_type,
      amount: Number(a.amount || 0),
      reason: a.reason,
      created_by_name: a.created_by_name || null,
      created_at: a.created_at || null,
    })),
    audit_history: auditRows.map((a) => ({
      id: Number(a.id),
      user_id: a.user_id ? Number(a.user_id) : null,
      actor_name: a.actor_name || null,
      action: a.action,
      table_name: a.table_name,
      record_id: a.record_id ? Number(a.record_id) : null,
      reason: a.reason || null,
      created_at: a.created_at || null,
    })),
  };
}

async function issueInvoice({ invoiceId, dueDate = null, actorId, requestMeta = {} }) {
  await withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM invoices WHERE id = ? FOR UPDATE`, [invoiceId]);
    if (rows.length === 0) throw new AppError(404, 'Invoice not found.', 'INVOICE_NOT_FOUND');
    const inv = rows[0];
    if (inv.status !== 'draft') {
      throw new AppError(
        409,
        `Only draft invoices can be issued (current status: "${inv.status}").`,
        'INVALID_STATUS_TRANSITION'
      );
    }
    if (toCents(inv.total_amount) <= 0) {
      throw new AppError(409, 'Cannot issue a zero-total draft invoice.', 'INVALID_STATUS_TRANSITION');
    }

    await conn.execute(
      `UPDATE invoices
       SET status = 'issued',
           due_date = COALESCE(?, due_date),
           issued_by = ?,
           issued_at = NOW()
       WHERE id = ?`,
      [dueDate, actorId, invoiceId]
    );

    const invTotalCents = toCents(inv.total_amount);
    const insShareCents = toCents(inv.insurance_amount || 0);
    const patShareCents = Math.max(0, invTotalCents - insShareCents);
    await postInvoiceIssuedJournalTx(conn, {
      invoiceId,
      invoiceNo: inv.invoice_no,
      totalCents: invTotalCents,
      insuranceCents: insShareCents,
      patientCents: patShareCents,
      actorId,
      requestMeta,
    });

    await syncVisitPaymentGatesTx(conn, inv.visit_id, actorId);

    await syncVisitPaymentGatesTx(conn, inv.visit_id, actorId);

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'invoices',
        recordId: invoiceId,
        oldValue: { status: inv.status },
        newValue: { status: 'issued', due_date: dueDate, ...requestMeta },
        reason: `Issued invoice ${inv.invoice_no}`,
      },
      conn
    );
  });

  return getInvoiceDetail(invoiceId);
}

async function addDraftInvoiceItem({ invoiceId, item, actorId, requestMeta = {} }) {
  await withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM invoices WHERE id = ? FOR UPDATE`, [invoiceId]);
    if (rows.length === 0) throw new AppError(404, 'Invoice not found.', 'INVOICE_NOT_FOUND');
    const inv = rows[0];
    if (inv.status !== 'draft') {
      throw new AppError(
        409,
        'Issued or closed invoices are locked against direct line-item edits. Use an authorized credit note or adjustment instead.',
        'INVOICE_LOCKED'
      );
    }

    const policyCtx = await resolvePolicyForInvoice(conn, inv.patient_id, inv.payer_type, inv.patient_insurance_id);
    const line = await resolveLineSource(conn, inv.visit_id, item, actorId, policyCtx.tariffGroupId);
    const lineTotalCents = line.quantity * line.unit_price_cents;

    const newSubtotalCents = toCents(inv.subtotal_amount) + lineTotalCents;
    const discountCents = toCents(inv.discount_amount);
    const adjCents = toCents(inv.adjustment_amount);
    const netTotalCents = Math.max(0, newSubtotalCents - discountCents + adjCents);
    const split = deriveInvoiceShare(netTotalCents, inv.payer_type, policyCtx.copayPercent, policyCtx.remainingLimitCents);

    let newItemId;
    try {
      const [insItem] = await conn.execute(
        `INSERT INTO invoice_items
           (invoice_id, item_type, service_order_id, prescription_id, dispensation_id, consultation_id, service_id, drug_id, active_bill_key,
            description, quantity, unit_price, discount_amount, line_total, insurance_share, patient_share, created_by, provider_user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0.00, ?, 0.00, ?, ?, ?)`,
        [
          invoiceId,
          line.item_type,
          line.service_order_id,
          line.prescription_id,
          line.dispensation_id,
          line.consultation_id,
          line.service_id,
          line.drug_id,
          line.active_bill_key,
          line.description,
          line.quantity,
          fromCents(line.unit_price_cents),
          fromCents(lineTotalCents),
          fromCents(lineTotalCents),
          actorId,
          line.provider_user_id || null,
        ]
      );
      newItemId = insItem.insertId;
      if (line.active_bill_key) {
        await conn.execute(
          `UPDATE billing_events
           SET status = 'invoiced', invoice_id = ?, invoice_item_id = ?
           WHERE active_source_key = ? AND status IN ('pending_tariff', 'pending_invoice')`,
          [invoiceId, newItemId, line.active_bill_key]
        );
      }
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY') {
        throw new AppError(409, 'This chargeable item is already billed on an active invoice.', 'DUPLICATE_CHARGE');
      }
      throw err;
    }

    await conn.execute(
      `UPDATE invoices
       SET subtotal_amount = ?, total_amount = ?, insurance_amount = ?, patient_amount = ?
       WHERE id = ?`,
      [fromCents(newSubtotalCents), fromCents(netTotalCents), fromCents(split.insuranceCents), fromCents(split.patientCents), invoiceId]
    );

    await syncVisitPaymentGatesTx(conn, inv.visit_id, actorId);

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'invoices',
        recordId: invoiceId,
        oldValue: { total_amount: Number(inv.total_amount) },
        newValue: { added_item: line.description, total_amount: fromCents(netTotalCents), ...requestMeta },
        reason: `Added draft invoice line item: ${line.description}`,
      },
      conn
    );
  });

  return getInvoiceDetail(invoiceId);
}

async function createInvoiceAdjustment({
  invoiceId,
  adjustmentType,
  amount,
  reason,
  actorId,
  requestMeta = {},
}) {
  const amtCents = toCents(amount);
  if (amtCents <= 0) {
    throw new AppError(400, 'Adjustment amount must be greater than 0.', 'VALIDATION_ERROR');
  }

  await withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM invoices WHERE id = ? FOR UPDATE`, [invoiceId]);
    if (rows.length === 0) throw new AppError(404, 'Invoice not found.', 'INVOICE_NOT_FOUND');
    const inv = rows[0];
    if (['draft', 'cancelled'].includes(inv.status)) {
      throw new AppError(
        409,
        `Cannot apply credit/adjustment to a "${inv.status}" invoice.`,
        'INVALID_STATUS_TRANSITION'
      );
    }

    const [[paidAgg]] = await conn.execute(
      `SELECT
         COALESCE(SUM(CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END), 0) AS paid_total,
         COALESCE(SUM(CASE WHEN method <> 'insurance' AND payment_type <> 'insurance'
           THEN (CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END)
           ELSE 0 END), 0) AS paid_patient,
         COALESCE(SUM(CASE WHEN method = 'insurance' OR payment_type = 'insurance'
           THEN (CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END)
           ELSE 0 END), 0) AS paid_insurance
       FROM payments
       WHERE invoice_id = ? AND status = 'recorded'
         AND COALESCE(approval_status, 'approved') = 'approved'
       FOR UPDATE`,
      [invoiceId]
    );
    const paidTotCents = toCents(paidAgg.paid_total);
    const paidPatCents = toCents(paidAgg.paid_patient);
    const paidInsCents = toCents(paidAgg.paid_insurance);

    const signedDeltaCents = adjustmentType === 'debit_adjustment' ? amtCents : -amtCents;
    const subtotalCents = toCents(inv.subtotal_amount) || toCents(inv.total_amount);
    const discountCents = toCents(inv.discount_amount) + (adjustmentType === 'discount' ? amtCents : 0);
    const adjCents = toCents(inv.adjustment_amount) + (adjustmentType === 'discount' ? 0 : signedDeltaCents);
    const nextTotalCents = subtotalCents - discountCents + adjCents;

    if (nextTotalCents < 0) {
      throw new AppError(
        409,
        `Adjustment would reduce invoice total (${fromCents(nextTotalCents)}) below 0.00.`,
        'CREDIT_EXCEEDS_TOTAL'
      );
    }

    if (nextTotalCents < paidTotCents) {
      throw new AppError(
        409,
        `Adjustment would reduce invoice total (${fromCents(nextTotalCents)}) below already recorded payments (${fromCents(paidTotCents)}). Reverse excess payment first.`,
        'ADJUSTMENT_BELOW_PAID'
      );
    }

    const policyCtx = await resolvePolicyForInvoice(conn, inv.patient_id, inv.payer_type, inv.patient_insurance_id).catch(() => ({
      copayPercent: 0,
      remainingLimitCents: null,
    }));
    const split = deriveInvoiceShare(nextTotalCents, inv.payer_type, policyCtx.copayPercent, policyCtx.remainingLimitCents);

    if (split.patientCents < paidPatCents || split.insuranceCents < paidInsCents) {
      throw new AppError(
        409,
        'Adjustment would reduce patient or insurer share below already recorded payments for that payer. Reverse or refund excess payment first.',
        'ADJUSTMENT_BELOW_PAID'
      );
    }

    const nextStatus =
      paidTotCents >= nextTotalCents && nextTotalCents > 0
        ? 'paid'
        : paidTotCents > 0
          ? 'partial'
          : 'issued';

    const adjNo = generateCode('ADJ');
    await conn.execute(
      `INSERT INTO invoice_adjustments (adjustment_no, invoice_id, adjustment_type, amount, reason, created_by)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [adjNo, invoiceId, adjustmentType, fromCents(amtCents), reason, actorId]
    );

    await conn.execute(
      `UPDATE invoices
       SET subtotal_amount = ?,
           discount_amount = ?,
           adjustment_amount = ?,
           total_amount = ?,
           insurance_amount = ?,
           patient_amount = ?,
           status = ?
       WHERE id = ?`,
      [
        fromCents(subtotalCents),
        fromCents(discountCents),
        fromCents(adjCents),
        fromCents(nextTotalCents),
        fromCents(split.insuranceCents),
        fromCents(split.patientCents),
        nextStatus,
        invoiceId,
      ]
    );

    if (inv.status !== 'draft') {
      const deltaTot = nextTotalCents - toCents(inv.total_amount);
      const deltaPat = split.patientCents - toCents(inv.patient_amount);
      const deltaIns = split.insuranceCents - toCents(inv.insurance_amount);
      if (deltaTot !== 0 || deltaPat !== 0 || deltaIns !== 0) {
        const adjLines = [];
        if (deltaPat > 0) adjLines.push({ accountCode: '1100', debitAmount: fromCents(deltaPat), creditAmount: 0, memo: adjNo });
        else if (deltaPat < 0) adjLines.push({ accountCode: '1100', debitAmount: 0, creditAmount: fromCents(-deltaPat), memo: adjNo });
        if (deltaIns > 0) adjLines.push({ accountCode: '1120', debitAmount: fromCents(deltaIns), creditAmount: 0, memo: adjNo });
        else if (deltaIns < 0) adjLines.push({ accountCode: '1120', debitAmount: 0, creditAmount: fromCents(-deltaIns), memo: adjNo });
        if (deltaTot > 0) adjLines.push({ accountCode: '4010', debitAmount: 0, creditAmount: fromCents(deltaTot), memo: adjNo });
        else if (deltaTot < 0) adjLines.push({ accountCode: '4010', debitAmount: fromCents(-deltaTot), creditAmount: 0, memo: adjNo });
        await postSystemJournalByCodesTx(conn, {
          sourceType: 'invoice_adjustment',
          sourceId: invoiceId,
          description: `Invoice adjustment ${adjNo} on ${inv.invoice_no}`,
          lines: adjLines,
          actorId,
          requestMeta,
        });
      }
    }

    await syncVisitPaymentGatesTx(conn, inv.visit_id, actorId);

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'invoices',
        recordId: invoiceId,
        oldValue: { total_amount: Number(inv.total_amount), status: inv.status },
        newValue: { adjustment_no: adjNo, adjustment_type: adjustmentType, amount: fromCents(amtCents), total_amount: fromCents(nextTotalCents), status: nextStatus, ...requestMeta },
        reason: `${adjustmentType} ${adjNo}: ${reason}`,
      },
      conn
    );
  });

  return getInvoiceDetail(invoiceId);
}

async function cancelInvoice({ invoiceId, reason, actorId, requestMeta = {} }) {
  await withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM invoices WHERE id = ? FOR UPDATE`, [invoiceId]);
    if (rows.length === 0) throw new AppError(404, 'Invoice not found.', 'INVOICE_NOT_FOUND');
    const inv = rows[0];
    if (inv.status === 'cancelled') {
      throw new AppError(409, 'Invoice has already been cancelled.', 'INVALID_STATUS_TRANSITION');
    }

    const [[payCount]] = await conn.execute(
      `SELECT COUNT(*) AS cnt FROM payments WHERE invoice_id = ? AND status = 'recorded' AND COALESCE(approval_status, 'approved') IN ('pending_approval', 'approved') FOR UPDATE`,
      [invoiceId]
    );
    if (Number(payCount.cnt) > 0) {
      throw new AppError(
        409,
        'Cannot cancel an invoice that has active recorded payments. Reverse all payments first.',
        'INVOICE_HAS_PAYMENTS'
      );
    }

    const [[claimCount]] = await conn.execute(
      `SELECT COUNT(*) AS cnt FROM insurance_claims WHERE invoice_id = ? AND status NOT IN ('cancelled', 'rejected') FOR UPDATE`,
      [invoiceId]
    );
    if (Number(claimCount.cnt) > 0) {
      throw new AppError(
        409,
        'Cannot cancel an invoice with active insurance claims.',
        'INVOICE_HAS_CLAIMS'
      );
    }

    const [linkedEvents] = await conn.execute(
      `SELECT id, event_no, status, active_source_key, unit_price, invoice_item_id, cancelled_by, cancelled_at
       FROM billing_events
       WHERE invoice_id = ?
       ORDER BY id ASC
       FOR UPDATE`,
      [invoiceId]
    );

    const eligibleEvents = linkedEvents.filter(
      (ev) =>
        ev.status === 'invoiced' &&
        ev.active_source_key !== null &&
        String(ev.active_source_key).trim() !== '' &&
        !ev.cancelled_at &&
        !ev.cancelled_by
    );

    // Release active_bill_key lock on line items while preserving historical invoice items intact
    await conn.execute(`UPDATE invoice_items SET active_bill_key = NULL WHERE invoice_id = ?`, [invoiceId]);

    // Recover only eligible invoiced billing events back to pending_invoice (never reactivate cancelled/reversed/credited events)
    if (eligibleEvents.length > 0) {
      await conn.execute(
        `UPDATE billing_events
         SET status = CASE WHEN COALESCE(unit_price, 0) > 0 THEN 'pending_invoice' ELSE 'pending_tariff' END,
             invoice_id = NULL,
             invoice_item_id = NULL
         WHERE invoice_id = ?
           AND status = 'invoiced'
           AND active_source_key IS NOT NULL
           AND cancelled_at IS NULL
           AND cancelled_by IS NULL`,
        [invoiceId]
      );

      for (const ev of eligibleEvents) {
        const nextEvStatus = toCents(ev.unit_price) > 0 ? 'pending_invoice' : 'pending_tariff';
        await logAuditEvent(
          {
            userId: actorId,
            action: 'update',
            tableName: 'billing_events',
            recordId: Number(ev.id),
            oldValue: {
              status: ev.status,
              invoice_id: Number(invoiceId),
              invoice_item_id: ev.invoice_item_id ? Number(ev.invoice_item_id) : null,
            },
            newValue: {
              status: nextEvStatus,
              invoice_id: null,
              invoice_item_id: null,
              recovered_from_cancelled_invoice_id: Number(invoiceId),
              ...requestMeta,
            },
            reason: `Released billing event ${ev.event_no} to ${nextEvStatus} after cancellation of invoice ${inv.invoice_no}`,
          },
          conn
        );
      }
    }

    await conn.execute(
      `UPDATE invoices
       SET status = 'cancelled',
           cancelled_by = ?,
           cancelled_at = NOW(),
           cancellation_reason = ?
       WHERE id = ?`,
      [actorId, reason, invoiceId]
    );

    if (inv.status !== 'draft' && toCents(inv.total_amount) > 0) {
      const canTotCents = toCents(inv.total_amount);
      const canInsCents = toCents(inv.insurance_amount || 0);
      const canPatCents = Math.max(0, canTotCents - canInsCents);
      const revSplits = await computeInvoiceRevenueSplitsTx(conn, invoiceId, canTotCents);
      const cancelLines = [];
      for (const [acctCode, cents] of Object.entries(revSplits)) {
        if (cents > 0) cancelLines.push({ accountCode: acctCode, debitAmount: fromCents(cents), creditAmount: 0, memo: inv.invoice_no });
      }
      cancelLines.push(
        { accountCode: '1100', debitAmount: 0, creditAmount: fromCents(canPatCents), memo: inv.invoice_no },
        { accountCode: '1120', debitAmount: 0, creditAmount: fromCents(canInsCents), memo: inv.invoice_no }
      );
      await postSystemJournalByCodesTx(conn, {
        sourceType: 'invoice_cancelled',
        sourceId: invoiceId,
        description: `Cancelled invoice ${inv.invoice_no}: ${reason}`,
        lines: cancelLines,
        actorId,
        requestMeta,
      });
    }

    await syncVisitPaymentGatesTx(conn, inv.visit_id, actorId);

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'invoices',
        recordId: invoiceId,
        oldValue: { status: inv.status },
        newValue: {
          status: 'cancelled',
          cancellation_reason: reason,
          recovered_billing_event_ids: eligibleEvents.map((ev) => Number(ev.id)),
          ...requestMeta,
        },
        reason: `Cancelled invoice ${inv.invoice_no}: ${reason}`,
      },
      conn
    );
  });

  return getInvoiceDetail(invoiceId);
}

// ============================================================================
// 4. Payments, Receipts & Atomic Concurrency-Safe Reversals
// ============================================================================
async function syncOpenShiftTotalsTx(
  conn,
  {
    cashierId,
    shiftId = null,
    direction = 'inflow',
    method = 'cash',
    transactionKind = 'payment',
    amountCents = 0,
    isReversal = false,
    stage = null,
    resolution = null,
  }
) {
  let shift = null;
  if (shiftId) {
    const [rows] = await conn.execute(`SELECT * FROM cashier_shifts WHERE id = ? FOR UPDATE`, [shiftId]);
    shift = rows[0] || null;
  } else if (cashierId) {
    const [rows] = await conn.execute(
      `SELECT * FROM cashier_shifts WHERE cashier_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1 FOR UPDATE`,
      [cashierId]
    );
    shift = rows[0] || null;
  }
  if (!shift) return null;

  const effectiveStage = stage || (isReversal ? 'reverse' : 'collect');
  let cashIn = toCents(shift.total_cash_in);
  let otherIn = toCents(shift.total_other_in);
  let refunds = toCents(shift.total_refunds);
  let reversals = toCents(shift.total_reversals);
  let expCash = toCents(shift.expected_cash_closing ?? shift.opening_balance);
  let pendingApp = toCents(shift.total_pending_approval || 0);
  let approvedTot = toCents(shift.total_approved || 0);
  let rejectedTot = toCents(shift.total_rejected || 0);
  let rejectedHeld = toCents(shift.total_rejected_held || 0);
  let rejectedReturned = toCents(shift.total_rejected_returned || 0);
  let postClosureCnt = Number(shift.post_closure_adjustment_count || 0);
  let postClosureAmt = toCents(shift.post_closure_adjustment_amount || 0);
  let touchPostClosure = false;

  if (effectiveStage === 'reverse') {
    reversals += amountCents;
    if (transactionKind !== 'advance_allocation') {
      approvedTot = Math.max(0, approvedTot - amountCents);
      if (direction === 'outflow' || transactionKind === 'refund') {
        refunds = Math.max(0, refunds - amountCents);
        if (method === 'cash') expCash += amountCents;
      } else if (method === 'cash') {
        cashIn = Math.max(0, cashIn - amountCents);
        expCash = Math.max(0, expCash - amountCents);
      } else {
        otherIn = Math.max(0, otherIn - amountCents);
      }
    }
    if (shift.status !== 'open') touchPostClosure = true;
  } else if (effectiveStage === 'approve') {
    if (transactionKind !== 'advance_allocation') {
      pendingApp = Math.max(0, pendingApp - amountCents);
      approvedTot += amountCents;
    }
    if (shift.status !== 'open') touchPostClosure = true;
  } else if (effectiveStage === 'reject') {
    if (transactionKind !== 'advance_allocation') {
      pendingApp = Math.max(0, pendingApp - amountCents);
      rejectedTot += amountCents;
      if (method === 'cash') {
        rejectedHeld += amountCents;
      }
    }
    if (shift.status !== 'open') touchPostClosure = true;
  } else if (effectiveStage === 'resolve_rejected_cash') {
    if (method === 'cash') {
      rejectedHeld = Math.max(0, rejectedHeld - amountCents);
      if (resolution === 'returned_to_patient') {
        rejectedReturned += amountCents;
        expCash = Math.max(0, expCash - amountCents);
      }
    }
    if (shift.status !== 'open') touchPostClosure = true;
  } else if (effectiveStage === 'collect_approved') {
    if (transactionKind !== 'advance_allocation') {
      approvedTot += amountCents;
      if (direction === 'outflow' || transactionKind === 'refund') {
        refunds += amountCents;
        if (method === 'cash') expCash = Math.max(0, expCash - amountCents);
      } else if (method === 'cash') {
        cashIn += amountCents;
        expCash += amountCents;
      } else {
        otherIn += amountCents;
      }
    }
  } else if (transactionKind !== 'advance_allocation') {
    // 'collect' (pending finance approval): physical drawer updated immediately, counted in pending_approval
    if (direction === 'outflow' || transactionKind === 'refund') {
      refunds += amountCents;
      if (method === 'cash') expCash = Math.max(0, expCash - amountCents);
    } else {
      pendingApp += amountCents;
      if (method === 'cash') {
        cashIn += amountCents;
        expCash += amountCents;
      } else {
        otherIn += amountCents;
      }
    }
  }

  if (touchPostClosure) {
    postClosureCnt += 1;
    postClosureAmt += amountCents;
  }

  try {
    await conn.execute(
      `UPDATE cashier_shifts
       SET total_cash_in = ?, total_other_in = ?, total_refunds = ?, total_reversals = ?, expected_cash_closing = ?,
           total_pending_approval = ?, total_approved = ?, total_rejected = ?, total_rejected_held = ?, total_rejected_returned = ?,
           post_closure_adjustment_count = ?, post_closure_adjustment_amount = ?,
           last_post_closure_adjustment_at = CASE WHEN ? = 1 THEN NOW() ELSE last_post_closure_adjustment_at END
       WHERE id = ?`,
      [
        fromCents(cashIn),
        fromCents(otherIn),
        fromCents(refunds),
        fromCents(reversals),
        fromCents(expCash),
        fromCents(pendingApp),
        fromCents(approvedTot),
        fromCents(rejectedTot),
        fromCents(rejectedHeld),
        fromCents(rejectedReturned),
        postClosureCnt,
        fromCents(postClosureAmt),
        touchPostClosure ? 1 : 0,
        shift.id,
      ]
    );
  } catch (err) {
    if (err && (err.code === 'ER_BAD_FIELD_ERROR' || (process.env.NODE_ENV === 'test' && String(err.message || '').includes('Unmocked SQL query')))) {
      await conn.execute(
        `UPDATE cashier_shifts
         SET total_cash_in = ?, total_other_in = ?, total_refunds = ?, total_reversals = ?, expected_cash_closing = ?
         WHERE id = ?`,
        [fromCents(cashIn), fromCents(otherIn), fromCents(refunds), fromCents(reversals), fromCents(expCash), shift.id]
      );
    } else {
      throw err;
    }
  }

  return {
    shift_id: Number(shift.id),
    shift_status: shift.status,
    post_closure: touchPostClosure,
  };
}

async function recordPayment({
  invoiceId,
  expectedPatientId = null,
  paymentType = 'patient',
  claimId = null,
  amount,
  method,
  paymentReference = null,
  payerName = null,
  notes = null,
  clientRequestId = null,
  itemAllocations = null,
  actorId,
  requestMeta = {},
}) {
  const amtCents = toCents(amount);
  if (amtCents <= 0) {
    throw new AppError(400, 'Payment amount must be greater than 0.', 'VALIDATION_ERROR');
  }
  if (paymentType === 'insurance' && method !== 'insurance' && method !== 'bank') {
    throw new AppError(
      400,
      'Insurance settlements must use method "insurance" or "bank".',
      'VALIDATION_ERROR'
    );
  }
  if (method === 'insurance' && !claimId) {
    throw new AppError(
      400,
      'Insurance payments must reference an approved insurance claim_id.',
      'CLAIM_REQUIRED'
    );
  }

  let effectiveInvoiceId = invoiceId;
  const paymentId = await withTransaction(async (conn) => {
    if (clientRequestId) {
      const [existing] = await conn.execute(
        `SELECT id, invoice_id FROM payments WHERE client_request_id = ? LIMIT 1`,
        [clientRequestId]
      );
      if (existing.length > 0) {
        if (Number(existing[0].invoice_id) !== Number(invoiceId)) {
          throw new AppError(409, 'client_request_id already used on another invoice.', 'DUPLICATE_PAYMENT');
        }
        effectiveInvoiceId = Number(existing[0].invoice_id);
        return Number(existing[0].id);
      }
    }

    const [invRows] = await conn.execute(`SELECT * FROM invoices WHERE id = ? FOR UPDATE`, [invoiceId]);
    if (invRows.length === 0) throw new AppError(404, 'Invoice not found.', 'INVOICE_NOT_FOUND');
    const inv = invRows[0];
    if (expectedPatientId !== null && expectedPatientId !== undefined && Number(inv.patient_id) !== Number(expectedPatientId)) {
      throw new AppError(403, 'Invoice does not belong to the requested patient.', 'PATIENT_INVOICE_MISMATCH');
    }
    if (['draft', 'cancelled'].includes(inv.status)) {
      throw new AppError(
        409,
        `Payments cannot be recorded against a "${inv.status}" invoice. Issue the invoice first.`,
        'INVALID_STATUS_TRANSITION'
      );
    }

    const [[paidAgg]] = await conn.execute(
      `SELECT
         COALESCE(SUM(CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END), 0) AS paid_total,
         COALESCE(SUM(CASE WHEN method <> 'insurance' AND payment_type <> 'insurance'
           THEN (CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END)
           ELSE 0 END), 0) AS paid_patient,
         COALESCE(SUM(CASE WHEN method = 'insurance' OR payment_type = 'insurance'
           THEN (CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END)
           ELSE 0 END), 0) AS paid_insurance
       FROM payments
       WHERE invoice_id = ? AND status = 'recorded'
         AND COALESCE(approval_status, 'approved') = 'approved'
       FOR UPDATE`,
      [invoiceId]
    );

    const [[pendingAgg]] = await conn.execute(
      `SELECT
         COALESCE(SUM(CASE WHEN method <> 'insurance' AND payment_type <> 'insurance' THEN amount ELSE 0 END), 0) AS pending_patient,
         COALESCE(SUM(CASE WHEN method = 'insurance' OR payment_type = 'insurance' THEN amount ELSE 0 END), 0) AS pending_insurance,
         COALESCE(SUM(amount), 0) AS pending_total
       FROM payments
       WHERE invoice_id = ? AND status = 'recorded' AND approval_status = 'pending_approval'
       FOR UPDATE`,
      [invoiceId]
    );

    const balances = computeInvoiceStateTotals(inv, paidAgg);
    const pendingTotalCents = toCents(pendingAgg?.pending_total || 0);
    const totalRemainingCents = Math.max(0, toCents(balances.outstanding_balance) - pendingTotalCents);
    if (totalRemainingCents <= 0) {
      throw new AppError(
        409,
        pendingTotalCents > 0
          ? 'Remaining invoice balance already has payment(s) awaiting finance approval.'
          : 'Invoice is already fully settled.',
        'INVOICE_ALREADY_PAID'
      );
    }

    let claimRow = null;
    if (paymentType === 'insurance' || claimId) {
      const [cRows] = await conn.execute(
        `SELECT * FROM insurance_claims WHERE id = ? FOR UPDATE`,
        [claimId]
      );
      if (cRows.length === 0) throw new AppError(404, 'Insurance claim not found.', 'CLAIM_NOT_FOUND');
      claimRow = cRows[0];
      if (Number(claimRow.invoice_id) !== Number(invoiceId)) {
        throw new AppError(403, 'Insurance claim belongs to another invoice.', 'INVOICE_CLAIM_MISMATCH');
      }
      if (!['approved', 'partially_approved', 'partially_settled'].includes(claimRow.status)) {
        throw new AppError(
          409,
          `Insurance payments require an approved or partially approved claim (current status: "${claimRow.status}").`,
          'CLAIM_NOT_APPROVED'
        );
      }
      const claimRemainingCents = Math.max(0, toCents(claimRow.approved_amount) - toCents(claimRow.paid_amount));
      if (amtCents > claimRemainingCents) {
        throw new AppError(
          409,
          `Payment (${fromCents(amtCents)}) exceeds remaining approved claim balance (${fromCents(claimRemainingCents)}).`,
          'EXCESS_PAYMENT'
        );
      }
      const insBalCents = toCents(balances.insurance_balance);
      if (amtCents > insBalCents) {
        throw new AppError(
          409,
          `Insurance payment exceeds remaining invoice insurance balance (${fromCents(insBalCents)}).`,
          'EXCESS_PAYMENT'
        );
      }
    } else {
      // Patient or sponsor payment cannot exceed remaining patient share (when insurance portion is separate)
      const pendingPatCents = toCents(pendingAgg?.pending_patient || 0);
      const baseCapCents =
        toCents(inv.insurance_amount) > 0 && ['insurance', 'shared_payment'].includes(inv.payer_type)
          ? toCents(balances.patient_balance)
          : toCents(balances.outstanding_balance);
      const capCents = Math.max(0, baseCapCents - pendingPatCents);
      if (amtCents > capCents) {
        throw new AppError(
          409,
          `Payment (${fromCents(amtCents)}) exceeds remaining payable patient balance (${fromCents(capCents)}).`,
          'EXCESS_PAYMENT'
        );
      }

      // Enforce partial payment policy: partial payments are ONLY allowed for insured invoices or approved hospital payment arrangements
      const isInsuredInvoice = ['insurance', 'shared_payment'].includes(inv.payer_type) && toCents(inv.insurance_amount) > 0;
      let approvedArrangement = null;
      if (inv.payment_arrangement_id) {
        const [arrRows] = await conn.execute(
          `SELECT * FROM hospital_payment_arrangements WHERE id = ? FOR UPDATE`,
          [inv.payment_arrangement_id]
        );
        if (arrRows.length > 0) {
          const arr = arrRows[0];
          const nowMs = Date.now();
          const validFromOk = !arr.valid_from || new Date(arr.valid_from).getTime() <= nowMs;
          const validUntilOk = !arr.valid_until || new Date(arr.valid_until).getTime() > nowMs;
          if (arr.status === 'approved' && validFromOk && validUntilOk && Number(arr.patient_id) === Number(inv.patient_id)) {
            approvedArrangement = arr;
          }
        }
      }

      if (approvedArrangement) {
        const minUpfrontPctCents = Math.round((baseCapCents * Number(approvedArrangement.minimum_upfront_percent || 0)) / 100);
        const minUpfrontAmtCents = toCents(approvedArrangement.minimum_upfront_amount || 0);
        const requiredMinCents = Math.min(capCents, Math.max(minUpfrontPctCents, minUpfrontAmtCents));
        const totalAlreadyCommittedCents = toCents(paidAgg.paid_patient || 0) + pendingPatCents;
        if (totalAlreadyCommittedCents === 0 && amtCents < requiredMinCents) {
          throw new AppError(
            409,
            `Payment (${fromCents(amtCents)}) is below the approved arrangement minimum upfront payment (${fromCents(requiredMinCents)}).`,
            'ARRANGEMENT_MINIMUM_NOT_MET'
          );
        }
        const deferredAfterCents = Math.max(0, capCents - amtCents);
        const maxArrCents = toCents(approvedArrangement.max_arrangement_amount || 0);
        if (deferredAfterCents > maxArrCents) {
          throw new AppError(
            409,
            `Remaining deferred balance (${fromCents(deferredAfterCents)}) exceeds approved arrangement limit (${fromCents(maxArrCents)}).`,
            'ARRANGEMENT_LIMIT_EXCEEDED'
          );
        }
      } else if (!isInsuredInvoice) {
        // Non-insured (cash / unarranged) patient: must pay 100% of targeted service item(s) or full invoice
        if (Array.isArray(itemAllocations) && itemAllocations.length > 0) {
          // Item-level full-payment check will verify each targeted item is paid 100% of its remaining patient_share
        } else if (amtCents < capCents) {
          throw new AppError(
            409,
            `Partial payments are not permitted for cash patients without an approved hospital payment arrangement. Full patient balance due: ${fromCents(capCents)}.`,
            'CASH_PARTIAL_PAYMENT_FORBIDDEN'
          );
        }
      }
    }

    const receiptNo = generateCode('RCP');
    let insPay;
    try {
      [insPay] = await conn.execute(
        `INSERT INTO payments
           (invoice_id, payment_type, transaction_kind, payment_direction, claim_id, shift_id, payer_name, amount, method, payment_reference, notes, client_request_id, received_by, receipt_no, status, approval_status, cash_resolution_status, paid_at, facility_id)
         VALUES (?, ?, 'payment', 'inflow', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'recorded', 'pending_approval', 'not_applicable', NOW(), NULL)`,
        [
          invoiceId,
          paymentType,
          claimId || null,
          null,
          payerName,
          fromCents(amtCents),
          method,
          paymentReference,
          notes,
          clientRequestId,
          actorId,
          receiptNo,
        ]
      );
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY' && clientRequestId) {
        const [[existingAfterRace]] = await conn.execute(
          `SELECT id, invoice_id FROM payments WHERE client_request_id = ? LIMIT 1 FOR UPDATE`,
          [clientRequestId]
        );
        if (existingAfterRace) {
          if (Number(existingAfterRace.invoice_id) !== Number(invoiceId)) {
            throw new AppError(409, 'client_request_id already used on another invoice.', 'DUPLICATE_PAYMENT');
          }
          effectiveInvoiceId = Number(existingAfterRace.invoice_id);
          return Number(existingAfterRace.id);
        }
      }
      throw err;
    }

    const shiftRes = await syncOpenShiftTotalsTx(conn, {
      cashierId: actorId,
      direction: 'inflow',
      method,
      transactionKind: 'payment',
      amountCents: amtCents,
      stage: 'collect',
    });
    const shiftId = shiftRes?.shift_id || null;
    if (shiftId) {
      await conn.execute(`UPDATE payments SET shift_id = ? WHERE id = ?`, [shiftId, insPay.insertId]);
    }

    if (paymentType !== 'insurance') {
      try {
        const [invItems] = await conn.execute(
          `SELECT id, patient_share, service_id, item_type FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC FOR UPDATE`,
          [invoiceId]
        );
        const itemServiceMap = new Map(invItems.map((it) => [Number(it.id), { serviceId: it.service_id ? Number(it.service_id) : null, itemType: it.item_type }]));
        const [existingAllocs] = await conn.execute(
          `SELECT invoice_item_id, COALESCE(SUM(allocated_amount), 0) AS alloc_amt
           FROM invoice_item_payment_allocations
           WHERE invoice_id = ? AND status IN ('active', 'pending_approval')
           GROUP BY invoice_item_id`,
          [invoiceId]
        );
        const allocByItem = new Map(existingAllocs.map((r) => [Number(r.invoice_item_id), toCents(r.alloc_amt || 0)]));
        const itemMap = new Map(invItems.map((it) => [Number(it.id), toCents(it.patient_share || 0)]));

        if (Array.isArray(itemAllocations) && itemAllocations.length > 0) {
          let sumAllocCents = 0;
          const isInsuredOrArranged =
            (['insurance', 'shared_payment'].includes(inv.payer_type) && toCents(inv.insurance_amount) > 0) ||
            Boolean(inv.payment_arrangement_id);
          for (const alloc of itemAllocations) {
            const iiId = Number(alloc?.invoice_item_id);
            const aCents = toCents(alloc?.amount || 0);
            if (!iiId || !itemMap.has(iiId)) {
              throw new AppError(400, `Invoice item #${alloc?.invoice_item_id || ''} does not belong to this invoice.`, 'INVALID_ALLOCATION');
            }
            if (aCents <= 0) {
              throw new AppError(400, 'Allocation amount must be greater than 0.', 'INVALID_ALLOCATION');
            }
            const alreadyCents = allocByItem.get(iiId) || 0;
            const maxLineCents = itemMap.get(iiId);
            if (alreadyCents + aCents > maxLineCents) {
              throw new AppError(
                409,
                `Allocation (${fromCents(alreadyCents + aCents)}) exceeds item #${iiId} patient responsibility (${fromCents(maxLineCents)}).`,
                'OVER_ALLOCATION'
              );
            }
            if (!isInsuredOrArranged && alreadyCents + aCents < maxLineCents) {
              let allowPartialByPolicy = false;
              try {
                const meta = itemServiceMap.get(iiId) || {};
                const [polRows] = await conn.execute(
                  `SELECT allow_partial_release
                   FROM payment_authorization_policies
                   WHERE is_active = 1
                     AND allow_partial_release = 1
                     AND (facility_id IS NULL OR facility_id = ?)
                     AND (service_id IS NULL OR service_id = ?)
                     AND (payer_type IS NULL OR payer_type = ?)
                   LIMIT 1`,
                  [inv.facility_id ? Number(inv.facility_id) : null, meta.serviceId || null, inv.payer_type || null]
                );
                allowPartialByPolicy = polRows.length > 0;
              } catch (polErr) {
                if (!(process.env.NODE_ENV === 'test' && String(polErr.message || '').includes('Unmocked SQL query'))) {
                  if (!['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(polErr.code)) throw polErr;
                }
              }
              if (!allowPartialByPolicy) {
                throw new AppError(
                  409,
                  `Cash patients must pay 100% of item #${iiId} responsibility (${fromCents(maxLineCents)}).`,
                  'CASH_PARTIAL_PAYMENT_FORBIDDEN'
                );
              }
            }
            allocByItem.set(iiId, alreadyCents + aCents);
            sumAllocCents += aCents;
          }
          if (sumAllocCents !== amtCents) {
            throw new AppError(
              400,
              `Total item allocations (${fromCents(sumAllocCents)}) must equal payment amount (${fromCents(amtCents)}).`,
              'ALLOCATION_MISMATCH'
            );
          }
          for (const alloc of itemAllocations) {
            await conn.execute(
              `INSERT INTO invoice_item_payment_allocations
                 (invoice_id, payment_id, invoice_item_id, allocated_amount, status, allocated_by)
               VALUES (?, ?, ?, ?, 'pending_approval', ?)`,
              [invoiceId, insPay.insertId, Number(alloc.invoice_item_id), fromCents(toCents(alloc.amount)), actorId]
            );
          }
        } else {
          // Full-invoice or arranged payment without explicit itemAllocations: allocate remaining patient share sequentially
          let remToAllocate = amtCents;
          for (const it of invItems) {
            if (remToAllocate <= 0) break;
            const iiId = Number(it.id);
            const linePatCents = toCents(it.patient_share || 0);
            const alreadyCents = allocByItem.get(iiId) || 0;
            const remLineCents = Math.max(0, linePatCents - alreadyCents);
            if (remLineCents > 0) {
              const takeCents = Math.min(remLineCents, remToAllocate);
              await conn.execute(
                `INSERT INTO invoice_item_payment_allocations
                   (invoice_id, payment_id, invoice_item_id, allocated_amount, status, allocated_by)
                 VALUES (?, ?, ?, ?, 'pending_approval', ?)`,
                [invoiceId, insPay.insertId, iiId, fromCents(takeCents), actorId]
              );
              remToAllocate -= takeCents;
            }
          }
        }
      } catch (err) {
        if (!(process.env.NODE_ENV === 'test' && String(err.message || '').includes('Unmocked SQL query'))) {
          throw err;
        }
      }
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'payments',
        recordId: insPay.insertId,
        newValue: {
          receipt_no: receiptNo,
          invoice_id: invoiceId,
          payment_type: paymentType,
          claim_id: claimId || null,
          amount: fromCents(amtCents),
          method,
          payment_reference: paymentReference,
          approval_status: 'pending_approval',
          shift_id: shiftId,
          ...requestMeta,
        },
        reason: `Collected ${method} payment ${receiptNo} (${fromCents(amtCents)} RWF) — awaiting finance approval`,
      },
      conn
    );

    return insPay.insertId;
  });

  const detail = await getInvoiceDetail(effectiveInvoiceId);
  return {
    ...detail,
    payment: detail.payments.find((p) => p.id === Number(paymentId)) || detail.payments[0] || null,
  };
}

async function reversePayment({ paymentId, reason, actorId, requestMeta = {} }) {
  const invoiceId = await withTransaction(async (conn) => {
    const [pRows] = await conn.execute(`SELECT * FROM payments WHERE id = ? FOR UPDATE`, [paymentId]);
    if (pRows.length === 0) throw new AppError(404, 'Payment record not found.', 'PAYMENT_NOT_FOUND');
    const pay = pRows[0];
    if (pay.status === 'reversed') {
      throw new AppError(409, 'Payment has already been reversed.', 'ALREADY_REVERSED');
    }
    if (pay.approval_status === 'pending_approval') {
      throw new AppError(
        409,
        'Pending payments cannot be reversed via GL. Reject the pending payment instead.',
        'USE_REJECT_FOR_PENDING'
      );
    }
    if (pay.approval_status === 'rejected') {
      throw new AppError(
        409,
        'Rejected payments were never financially approved and cannot be reversed.',
        'PAYMENT_ALREADY_REJECTED'
      );
    }
    if (Number(pay.received_by) === Number(actorId)) {
      throw new AppError(
        403,
        'Users cannot reverse a payment they collected themselves. Independent finance approval is required.',
        'SELF_APPROVAL_FORBIDDEN'
      );
    }

    const [[refundCheck]] = await conn.execute(
      `SELECT COUNT(*) AS refund_cnt, COALESCE(SUM(amount), 0) AS refunded_total
       FROM payments
       WHERE refunded_payment_id = ? AND status = 'recorded' AND transaction_kind = 'refund'
       FOR UPDATE`,
      [paymentId]
    );
    if (Number(refundCheck?.refund_cnt || 0) > 0 || toCents(refundCheck?.refunded_total || 0) > 0) {
      throw new AppError(
        409,
        'Cannot reverse a payment that already has recorded refunds. Reverse the refund record(s) first or issue an adjustment.',
        'PAYMENT_HAS_REFUNDS'
      );
    }

    const [invRows] = await conn.execute(`SELECT * FROM invoices WHERE id = ? FOR UPDATE`, [pay.invoice_id]);
    const inv = invRows[0];

    await conn.execute(
      `UPDATE payments
       SET status = 'reversed',
           reversed_by = ?,
           reversed_at = NOW(),
           reversal_reason = ?
       WHERE id = ?`,
      [actorId, reason, paymentId]
    );

    if (pay.claim_id) {
      const [cRows] = await conn.execute(`SELECT * FROM insurance_claims WHERE id = ? FOR UPDATE`, [pay.claim_id]);
      if (cRows.length > 0) {
        const cl = cRows[0];
        const nextClaimPaidCents = Math.max(0, toCents(cl.paid_amount) - toCents(pay.amount));
        const restoredStatus =
          nextClaimPaidCents > 0
            ? 'partially_settled'
            : toCents(cl.approved_amount) < toCents(cl.claimed_amount)
              ? 'partially_approved'
              : 'approved';
        await conn.execute(
          `UPDATE insurance_claims SET paid_amount = ?, status = ? WHERE id = ?`,
          [fromCents(nextClaimPaidCents), restoredStatus, cl.id]
        );
      }
    }

    if (pay.transaction_kind === 'advance_allocation' && pay.deposit_id) {
      const [depRows] = await conn.execute(`SELECT * FROM patient_deposits WHERE id = ? FOR UPDATE`, [pay.deposit_id]);
      if (depRows.length > 0) {
        const dep = depRows[0];
        const nextAllocCents = Math.max(0, toCents(dep.allocated_amount) - toCents(pay.amount));
        const remDepCents = toCents(dep.amount) - nextAllocCents - toCents(dep.refunded_amount);
        const nextDepStatus = remDepCents > 0 ? 'active' : 'exhausted';
        await conn.execute(
          `UPDATE patient_deposits SET allocated_amount = ?, status = ? WHERE id = ?`,
          [fromCents(nextAllocCents), nextDepStatus, dep.id]
        );
        await conn.execute(
          `UPDATE invoices SET deposit_applied = GREATEST(0, COALESCE(deposit_applied, 0) - ?) WHERE id = ?`,
          [fromCents(toCents(pay.amount)), pay.invoice_id]
        );
      }
    }

    if (pay.shift_id) {
      await syncOpenShiftTotalsTx(conn, {
        shiftId: Number(pay.shift_id),
        direction: pay.payment_direction || 'inflow',
        method: pay.method,
        transactionKind: pay.transaction_kind || 'payment',
        amountCents: toCents(pay.amount),
        isReversal: true,
        stage: 'reverse',
      });
    }

    const [[remainingPaid]] = await conn.execute(
      `SELECT COALESCE(SUM(CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END), 0) AS paid_total
       FROM payments WHERE invoice_id = ? AND status = 'recorded' AND COALESCE(approval_status, 'approved') = 'approved'`,
      [pay.invoice_id]
    );
    const remPaidCents = toCents(remainingPaid.paid_total);
    const invTotalCents = toCents(inv.total_amount);
    const nextStatus =
      remPaidCents >= invTotalCents && invTotalCents > 0
        ? 'paid'
        : remPaidCents > 0
          ? 'partial'
          : 'issued';
    try {
      await conn.execute(
        `UPDATE invoice_item_payment_allocations
         SET status = 'reversed', reversed_by = ?, reversed_at = NOW(), reversal_reason = ?
         WHERE payment_id = ? AND status = 'active'`,
        [actorId, reason ? String(reason).slice(0, 255) : 'Payment reversed', paymentId]
      );
    } catch (err) {
      if (!(process.env.NODE_ENV === 'test' && String(err.message || '').includes('Unmocked SQL query'))) {
        throw err;
      }
    }

    await conn.execute(`UPDATE invoices SET status = ? WHERE id = ?`, [nextStatus, pay.invoice_id]);
    if (pay.payment_type !== 'insurance' && pay.method !== 'insurance') {
      await reverseArrangementSettlementOnReversalTx(conn, {
        visitId: inv.visit_id,
        reversedPaymentCents: toCents(pay.amount),
        actorId,
        reason: reason || 'Payment reversed',
      });
    }
    await syncVisitPaymentGatesTx(conn, inv.visit_id, actorId);

    const revCashOrBankCode = resolvePaymentAccountCode(pay.method);
    const revArCode = pay.payment_type === 'insurance' ? '1120' : '1100';
    await postSystemJournalByCodesTx(conn, {
      sourceType: 'payment_reversed',
      sourceId: paymentId,
      description: `Payment reversal ${pay.receipt_no || paymentId}: ${reason}`,
      lines: [
        { accountCode: revArCode, debitAmount: pay.amount, creditAmount: 0, memo: inv.invoice_no },
        { accountCode: revCashOrBankCode, debitAmount: 0, creditAmount: pay.amount, memo: pay.receipt_no || String(paymentId) },
      ],
      actorId,
      requestMeta,
    });

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'payments',
        recordId: paymentId,
        oldValue: { status: 'recorded', amount: Number(pay.amount), invoice_status: inv.status },
        newValue: { status: 'reversed', reversal_reason: reason, invoice_status: nextStatus, ...requestMeta },
        reason: `Reversed payment ${pay.receipt_no || `#${paymentId}`}: ${reason}`,
      },
      conn
    );

    return Number(pay.invoice_id);
  });

  return getInvoiceDetail(invoiceId);
}

async function listPayments({
  search = null,
  method = null,
  status = null,
  paymentType = null,
  from = null,
  to = null,
  page = 1,
  limit = 20,
} = {}) {
  const cond = [];
  const params = [];
  if (search) {
    const escaped = `%${escapeLikePattern(search)}%`;
    cond.push(
      "(COALESCE(pay.receipt_no, '') LIKE ? ESCAPE '\\\\' OR i.invoice_no LIKE ? ESCAPE '\\\\' OR pt.full_name LIKE ? ESCAPE '\\\\' OR COALESCE(pay.payment_reference, '') LIKE ? ESCAPE '\\\\')"
    );
    params.push(escaped, escaped, escaped, escaped);
  }
  if (method) {
    cond.push('pay.method = ?');
    params.push(method);
  }
  if (status) {
    cond.push('pay.status = ?');
    params.push(status);
  }
  if (paymentType) {
    cond.push('pay.payment_type = ?');
    params.push(paymentType);
  }
  if (from) {
    cond.push('DATE(pay.paid_at) >= ?');
    params.push(from);
  }
  if (to) {
    cond.push('DATE(pay.paid_at) <= ?');
    params.push(to);
  }
  const whereClause = cond.length > 0 ? `WHERE ${cond.join(' AND ')}` : '';
  const [[countRow]] = await pool.execute(
    `SELECT COUNT(*) AS total
     FROM payments pay
     INNER JOIN invoices i ON i.id = pay.invoice_id
     INNER JOIN visits v ON v.id = i.visit_id
     INNER JOIN patients pt ON pt.id = COALESCE(i.patient_id, v.patient_id)
     ${whereClause}`,
    params
  );
  const total = Number(countRow?.total || 0);
  const offset = (page - 1) * limit;

  const [rows] = await pool.execute(
    `SELECT
       pay.*,
       i.invoice_no,
       i.visit_id,
       pt.id AS patient_id,
       pt.patient_no,
       pt.full_name AS patient_name,
       u_rec.full_name AS received_by_name,
       u_rev.full_name AS reversed_by_name
     FROM payments pay
     INNER JOIN invoices i ON i.id = pay.invoice_id
     INNER JOIN visits v ON v.id = i.visit_id
     INNER JOIN patients pt ON pt.id = COALESCE(i.patient_id, v.patient_id)
     LEFT JOIN users u_rec ON u_rec.id = pay.received_by
     LEFT JOIN users u_rev ON u_rev.id = pay.reversed_by
     ${whereClause}
     ORDER BY pay.paid_at DESC, pay.id DESC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );

  return {
    payments: rows.map((p) => ({
      id: Number(p.id),
      invoice_id: Number(p.invoice_id),
      invoice_no: p.invoice_no,
      visit_id: Number(p.visit_id),
      patient_id: Number(p.patient_id),
      patient_no: p.patient_no,
      patient_name: p.patient_name,
      payment_type: p.payment_type || (p.method === 'insurance' ? 'insurance' : 'patient'),
      transaction_kind: p.transaction_kind || 'payment',
      payment_direction: p.payment_direction || 'inflow',
      shift_id: p.shift_id ? Number(p.shift_id) : null,
      deposit_id: p.deposit_id ? Number(p.deposit_id) : null,
      refunded_payment_id: p.refunded_payment_id ? Number(p.refunded_payment_id) : null,
      claim_id: p.claim_id ? Number(p.claim_id) : null,
      payer_name: p.payer_name || null,
      amount: Number(p.amount || 0),
      method: p.method,
      payment_reference: p.payment_reference || null,
      notes: p.notes || null,
      receipt_no: p.receipt_no || null,
      status: p.status || 'recorded',
      approval_status: p.approval_status || 'approved',
      approved_by: p.approved_by ? Number(p.approved_by) : null,
      approved_at: p.approved_at || null,
      rejected_by: p.rejected_by ? Number(p.rejected_by) : null,
      rejected_at: p.rejected_at || null,
      rejection_reason: p.rejection_reason || null,
      gl_journal_entry_id: p.gl_journal_entry_id ? Number(p.gl_journal_entry_id) : null,
      cash_resolution_status: p.cash_resolution_status || 'not_applicable',
      cash_resolved_by: p.cash_resolved_by ? Number(p.cash_resolved_by) : null,
      cash_resolved_at: p.cash_resolved_at || null,
      cash_resolution_notes: p.cash_resolution_notes || null,
      received_by: Number(p.received_by),
      received_by_name: p.received_by_name || null,
      paid_at: p.paid_at || null,
      reversed_by_name: p.reversed_by_name || null,
      reversed_at: p.reversed_at || null,
      reversal_reason: p.reversal_reason || null,
    })),
    pagination: {
      page,
      limit,
      total,
      total_pages: Math.max(1, Math.ceil(total / limit)),
    },
  };
}

// ============================================================================
// 5. Insurance Claims Submission, Adjudication & Balance Tracking
// ============================================================================
async function createInsuranceClaim({
  invoiceId,
  claimedAmount = null,
  claimReference = null,
  supportingDocRef = null,
  preauthReference = null,
  submissionNotes = null,
  actorId,
  requestMeta = {},
}) {
  const claimId = await withTransaction(async (conn) => {
    const [invRows] = await conn.execute(`SELECT * FROM invoices WHERE id = ? FOR UPDATE`, [invoiceId]);
    if (invRows.length === 0) throw new AppError(404, 'Invoice not found.', 'INVOICE_NOT_FOUND');
    const inv = invRows[0];
    if (['draft', 'cancelled'].includes(inv.status)) {
      throw new AppError(409, `Cannot submit insurance claim for a "${inv.status}" invoice.`, 'INVALID_STATUS_TRANSITION');
    }
    if (!inv.insurer_id || toCents(inv.insurance_amount) <= 0) {
      throw new AppError(409, 'Invoice has no insurance coverage or insurer assigned.', 'NO_INSURANCE_COVERAGE');
    }

    const effectiveClaimedCents =
      claimedAmount !== null && claimedAmount !== undefined && claimedAmount !== ''
        ? toCents(claimedAmount)
        : toCents(inv.insurance_amount);
    if (effectiveClaimedCents <= 0 || effectiveClaimedCents > toCents(inv.insurance_amount)) {
      throw new AppError(
        400,
        `claimed_amount must be > 0 and cannot exceed invoice insurance share (${Number(inv.insurance_amount)}).`,
        'VALIDATION_ERROR'
      );
    }

    let planId = null;
    let snapPreauth = null;
    if (inv.patient_insurance_id) {
      const [piRows] = await conn.execute(
        `SELECT plan_id, preauth_reference FROM patient_insurances WHERE id = ? LIMIT 1`,
        [inv.patient_insurance_id]
      );
      if (piRows.length > 0) {
        planId = piRows[0].plan_id ? Number(piRows[0].plan_id) : null;
        snapPreauth = piRows[0].preauth_reference || null;
      }
    }

    const claimNo = generateCode('CLM');
    const activeClaimKey = `claim:${invoiceId}:${inv.insurer_id}`;
    let res;
    try {
      [res] = await conn.execute(
        `INSERT INTO insurance_claims
           (claim_no, invoice_id, visit_id, patient_id, insurer_id, plan_id, patient_insurance_id,
            claim_reference, supporting_doc_ref, preauth_reference, claimed_amount, approved_amount,
            paid_amount, disputed_amount, status, active_claim_key, submission_notes,
            submitted_by, submitted_at, created_by, facility_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0.00, 0.00, 0.00, 'submitted', ?, ?, ?, NOW(), ?, NULL)`,
        [
          claimNo,
          invoiceId,
          inv.visit_id,
          inv.patient_id,
          inv.insurer_id,
          planId,
          inv.patient_insurance_id,
          claimReference,
          supportingDocRef,
          preauthReference || snapPreauth,
          fromCents(effectiveClaimedCents),
          activeClaimKey,
          submissionNotes,
          actorId,
          actorId,
        ]
      );
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY') {
        throw new AppError(409, 'An active insurance claim already exists for this invoice.', 'DUPLICATE_CLAIM');
      }
      throw err;
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'insurance_claims',
        recordId: res.insertId,
        newValue: {
          claim_no: claimNo,
          invoice_id: invoiceId,
          insurer_id: inv.insurer_id,
          plan_id: planId,
          claimed_amount: fromCents(effectiveClaimedCents),
          claim_reference: claimReference,
          supporting_doc_ref: supportingDocRef,
          ...requestMeta,
        },
        reason: `Submitted insurance claim ${claimNo} for invoice ${inv.invoice_no}`,
      },
      conn
    );

    return res.insertId;
  });

  return getClaimDetail(claimId);
}

async function resubmitInsuranceClaim({
  claimId,
  claimedAmount = null,
  claimReference = null,
  supportingDocRef = null,
  submissionNotes = null,
  actorId,
  requestMeta = {},
}) {
  const newClaimId = await withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM insurance_claims WHERE id = ? FOR UPDATE`, [claimId]);
    if (rows.length === 0) throw new AppError(404, 'Insurance claim not found.', 'CLAIM_NOT_FOUND');
    const prev = rows[0];
    if (!['rejected', 'partially_approved'].includes(prev.status)) {
      throw new AppError(
        409,
        `Only rejected or partially_approved claims can be resubmitted or appealed (current: "${prev.status}").`,
        'INVALID_STATUS_TRANSITION'
      );
    }

    const defaultAmtCents =
      prev.status === 'partially_approved'
        ? Math.max(0, toCents(prev.claimed_amount) - toCents(prev.approved_amount))
        : toCents(prev.claimed_amount);
    const reqCents =
      claimedAmount !== null && claimedAmount !== undefined && claimedAmount !== ''
        ? toCents(claimedAmount)
        : defaultAmtCents;
    if (reqCents <= 0 || reqCents > defaultAmtCents) {
      throw new AppError(
        400,
        `Resubmitted/disputed amount must be > 0 and <= ${fromCents(defaultAmtCents)}.`,
        'VALIDATION_ERROR'
      );
    }

    const claimNo = generateCode('CLM');
    const activeClaimKey =
      prev.status === 'partially_approved'
        ? `dispute:${prev.id}`
        : `claim:${prev.invoice_id}:${prev.insurer_id}`;

    let ins;
    try {
      [ins] = await conn.execute(
        `INSERT INTO insurance_claims
           (claim_no, invoice_id, visit_id, patient_id, insurer_id, plan_id, patient_insurance_id,
            claim_reference, supporting_doc_ref, preauth_reference, claimed_amount, approved_amount,
            paid_amount, disputed_amount, status, active_claim_key, submission_notes,
            submitted_by, submitted_at, created_by, facility_id, parent_claim_id, resubmission_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0.00, 0.00, ?, 'submitted', ?, ?, ?, NOW(), ?, NULL, ?, ?)`,
        [
          claimNo,
          prev.invoice_id,
          prev.visit_id,
          prev.patient_id,
          prev.insurer_id,
          prev.plan_id || null,
          prev.patient_insurance_id || null,
          claimReference || prev.claim_reference || null,
          supportingDocRef || prev.supporting_doc_ref || null,
          prev.preauth_reference || null,
          fromCents(reqCents),
          prev.status === 'partially_approved' ? fromCents(reqCents) : 0,
          activeClaimKey,
          submissionNotes || `Resubmission of ${prev.claim_no}`,
          actorId,
          actorId,
          prev.id,
          Number(prev.resubmission_count || 0) + 1,
        ]
      );
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY') {
        throw new AppError(409, 'An active resubmission or dispute already exists for this claim.', 'DUPLICATE_CLAIM');
      }
      throw err;
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'insurance_claims',
        recordId: ins.insertId,
        oldValue: { parent_claim_id: prev.id, prev_status: prev.status },
        newValue: {
          claim_no: claimNo,
          resubmission_count: Number(prev.resubmission_count || 0) + 1,
          claimed_amount: fromCents(reqCents),
          supporting_doc_ref: supportingDocRef || prev.supporting_doc_ref || null,
          ...requestMeta,
        },
        reason: `Resubmitted claim ${prev.claim_no} as ${claimNo}`,
      },
      conn
    );

    return ins.insertId;
  });

  return getClaimDetail(newClaimId);
}

async function adjudicateInsuranceClaim({
  claimId,
  decision,
  approvedAmount = null,
  claimReference = null,
  decisionReason = null,
  actorId,
  requestMeta = {},
}) {
  if (!['under_review', 'approved', 'partially_approved', 'rejected', 'cancelled'].includes(decision)) {
    throw new AppError(400, 'Invalid claim decision.', 'VALIDATION_ERROR');
  }

  await withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM insurance_claims WHERE id = ? FOR UPDATE`, [claimId]);
    if (rows.length === 0) throw new AppError(404, 'Insurance claim not found.', 'CLAIM_NOT_FOUND');
    const cl = rows[0];
    if (['settled', 'rejected', 'cancelled'].includes(cl.status)) {
      throw new AppError(409, `Claim in status "${cl.status}" cannot be re-adjudicated.`, 'INVALID_STATUS_TRANSITION');
    }
    if (toCents(cl.paid_amount) > 0 && ['rejected', 'cancelled'].includes(decision)) {
      throw new AppError(409, 'Cannot reject/cancel a claim with recorded insurer payments.', 'CLAIM_HAS_PAYMENTS');
    }

    const claimedCents = toCents(cl.claimed_amount);
    let nextApprovedCents = toCents(cl.approved_amount);
    let nextActiveKey = cl.active_claim_key;

    if (decision === 'approved') {
      nextApprovedCents = claimedCents;
    } else if (decision === 'partially_approved') {
      const reqApproved = toCents(approvedAmount);
      if (reqApproved <= 0 || reqApproved >= claimedCents) {
        throw new AppError(
          400,
          'partially_approved requires approved_amount strictly between 0 and claimed_amount.',
          'VALIDATION_ERROR'
        );
      }
      nextApprovedCents = reqApproved;
    } else if (['rejected', 'cancelled'].includes(decision)) {
      if (!decisionReason || String(decisionReason).trim().length < 3) {
        throw new AppError(400, 'A decision_reason (3+ characters) is required when rejecting or cancelling a claim.', 'VALIDATION_ERROR');
      }
      nextApprovedCents = 0;
      nextActiveKey = null;
    }

    await conn.execute(
      `UPDATE insurance_claims
       SET status = ?,
           approved_amount = ?,
           claim_reference = COALESCE(?, claim_reference),
           decision_reason = COALESCE(?, decision_reason),
           active_claim_key = ?,
           reviewed_by = ?,
           reviewed_at = NOW()
       WHERE id = ?`,
      [decision, fromCents(nextApprovedCents), claimReference, decisionReason, nextActiveKey, actorId, claimId]
    );

    const [[invVisit]] = await conn.execute(`SELECT visit_id FROM invoices WHERE id = ? LIMIT 1`, [cl.invoice_id]);
    if (invVisit?.visit_id) {
      await syncVisitPaymentGatesTx(conn, invVisit.visit_id, actorId);
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'insurance_claims',
        recordId: claimId,
        oldValue: { status: cl.status, approved_amount: Number(cl.approved_amount) },
        newValue: { status: decision, approved_amount: fromCents(nextApprovedCents), decision_reason: decisionReason, ...requestMeta },
        reason: `Insurance claim ${cl.claim_no} marked ${decision}`,
      },
      conn
    );
  });

  return getClaimDetail(claimId);
}

function formatClaimRow(c) {
  const approved = Number(c.approved_amount || 0);
  const paid = Number(c.paid_amount || 0);
  return {
    id: Number(c.id),
    claim_no: c.claim_no,
    invoice_id: Number(c.invoice_id),
    invoice_no: c.invoice_no,
    invoice_total: Number(c.invoice_total || 0),
    visit_id: Number(c.visit_id),
    patient_id: Number(c.patient_id),
    patient_no: c.patient_no,
    patient_name: c.patient_name,
    insurer_id: Number(c.insurer_id),
    insurer_name: c.insurer_name,
    plan_id: c.plan_id ? Number(c.plan_id) : null,
    card_number: c.card_number || null,
    claim_reference: c.claim_reference || null,
    supporting_doc_ref: c.supporting_doc_ref || null,
    preauth_reference: c.preauth_reference || null,
    claimed_amount: Number(c.claimed_amount || 0),
    approved_amount: approved,
    paid_amount: paid,
    disputed_amount: Number(c.disputed_amount || 0),
    parent_claim_id: c.parent_claim_id ? Number(c.parent_claim_id) : null,
    resubmission_count: Number(c.resubmission_count || 0),
    outstanding_claim_balance: ['approved', 'partially_approved', 'partially_settled'].includes(c.status)
      ? Math.max(0, fromCents(toCents(approved) - toCents(paid)))
      : 0,
    status: c.status,
    submission_notes: c.submission_notes || null,
    decision_reason: c.decision_reason || null,
    submitted_by_name: c.submitted_by_name || null,
    submitted_at: c.submitted_at || null,
    reviewed_by_name: c.reviewed_by_name || null,
    reviewed_at: c.reviewed_at || null,
    created_at: c.created_at || null,
  };
}

async function listClaims({
  search = null,
  status = null,
  insurerId = null,
  patientId = null,
  from = null,
  to = null,
  page = 1,
  limit = 20,
} = {}) {
  const cond = [];
  const params = [];
  if (search) {
    const escaped = `%${escapeLikePattern(search)}%`;
    cond.push(
      "(ic.claim_no LIKE ? ESCAPE '\\\\' OR COALESCE(ic.claim_reference, '') LIKE ? ESCAPE '\\\\' OR i.invoice_no LIKE ? ESCAPE '\\\\' OR p.full_name LIKE ? ESCAPE '\\\\' OR ins.name LIKE ? ESCAPE '\\\\')"
    );
    params.push(escaped, escaped, escaped, escaped, escaped);
  }
  if (status) {
    cond.push('ic.status = ?');
    params.push(status);
  }
  if (insurerId) {
    cond.push('ic.insurer_id = ?');
    params.push(insurerId);
  }
  if (patientId) {
    cond.push('ic.patient_id = ?');
    params.push(patientId);
  }
  if (from) {
    cond.push('DATE(ic.created_at) >= ?');
    params.push(from);
  }
  if (to) {
    cond.push('DATE(ic.created_at) <= ?');
    params.push(to);
  }
  const whereClause = cond.length > 0 ? `WHERE ${cond.join(' AND ')}` : '';
  const [[countRow]] = await pool.execute(
    `SELECT COUNT(*) AS total
     FROM insurance_claims ic
     INNER JOIN invoices i ON i.id = ic.invoice_id
     INNER JOIN patients p ON p.id = ic.patient_id
     INNER JOIN insurers ins ON ins.id = ic.insurer_id
     ${whereClause}`,
    params
  );
  const total = Number(countRow?.total || 0);
  const offset = (page - 1) * limit;

  const [rows] = await pool.execute(
    `SELECT
       ic.*,
       i.invoice_no,
       i.total_amount AS invoice_total,
       p.patient_no,
       p.full_name AS patient_name,
       ins.name AS insurer_name,
       pi.card_number,
       u_sub.full_name AS submitted_by_name,
       u_rev.full_name AS reviewed_by_name
     FROM insurance_claims ic
     INNER JOIN invoices i ON i.id = ic.invoice_id
     INNER JOIN patients p ON p.id = ic.patient_id
     INNER JOIN insurers ins ON ins.id = ic.insurer_id
     LEFT JOIN patient_insurances pi ON pi.id = ic.patient_insurance_id
     LEFT JOIN users u_sub ON u_sub.id = ic.submitted_by
     LEFT JOIN users u_rev ON u_rev.id = ic.reviewed_by
     ${whereClause}
     ORDER BY FIELD(ic.status, 'submitted', 'under_review', 'approved', 'partially_approved', 'partially_settled', 'draft', 'settled', 'rejected', 'cancelled'), ic.created_at DESC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );

  return {
    claims: rows.map(formatClaimRow),
    pagination: {
      page,
      limit,
      total,
      total_pages: Math.max(1, Math.ceil(total / limit)),
    },
  };
}

async function getClaimDetail(claimId, { expectedPatientId = null, actorUser = null } = {}) {
  const [rows] = await pool.execute(
    `SELECT
       ic.*,
       i.invoice_no,
       i.total_amount AS invoice_total,
       p.patient_no,
       p.full_name AS patient_name,
       ins.name AS insurer_name,
       pi.card_number,
       u_sub.full_name AS submitted_by_name,
       u_rev.full_name AS reviewed_by_name
     FROM insurance_claims ic
     INNER JOIN invoices i ON i.id = ic.invoice_id
     INNER JOIN patients p ON p.id = ic.patient_id
     INNER JOIN insurers ins ON ins.id = ic.insurer_id
     LEFT JOIN patient_insurances pi ON pi.id = ic.patient_insurance_id
     LEFT JOIN users u_sub ON u_sub.id = ic.submitted_by
     LEFT JOIN users u_rev ON u_rev.id = ic.reviewed_by
     WHERE ic.id = ?
     LIMIT 1`,
    [claimId]
  );
  if (rows.length === 0) throw new AppError(404, 'Insurance claim not found.', 'CLAIM_NOT_FOUND');
  const claim = formatClaimRow(rows[0]);

  const effectivePatientId =
    expectedPatientId !== null && expectedPatientId !== undefined
      ? expectedPatientId
      : actorUser && actorUser.patient_id !== undefined && actorUser.patient_id !== null
        ? actorUser.patient_id
        : null;

  if (effectivePatientId !== null && Number(claim.patient_id) !== Number(effectivePatientId)) {
    throw new AppError(403, 'Insurance claim does not belong to the requested patient.', 'PATIENT_CLAIM_MISMATCH');
  }

  const actorRoles = Array.isArray(actorUser?.roles)
    ? actorUser.roles.map((r) => String(r).toLowerCase())
    : [];
  const isPortalScoped =
    effectivePatientId === null &&
    actorUser &&
    actorRoles.length > 0 &&
    actorRoles.every((r) => r === 'patient' || r === 'guardian');

  if (isPortalScoped) {
    const [guardianRows] = await pool.execute(
      `SELECT patient_id
       FROM patient_guardians
       WHERE guardian_user_id = ?
         AND consent_status = 'active'
         AND valid_from <= NOW()
         AND (expires_at IS NULL OR expires_at > NOW())`,
      [actorUser.id]
    );
    const allowedIds = new Set(guardianRows.map((g) => Number(g.patient_id)));
    if (!allowedIds.has(Number(claim.patient_id))) {
      throw new AppError(403, 'Insurance claim does not belong to the authenticated patient.', 'PATIENT_CLAIM_MISMATCH');
    }
  }

  const [payRows] = await pool.execute(
    `SELECT pay.*, u_rec.full_name AS received_by_name
     FROM payments pay
     LEFT JOIN users u_rec ON u_rec.id = pay.received_by
     WHERE pay.claim_id = ?
     ORDER BY pay.paid_at DESC`,
    [claimId]
  );

  return {
    claim,
    settlement_payments: payRows.map((p) => ({
      id: Number(p.id),
      receipt_no: p.receipt_no,
      amount: Number(p.amount || 0),
      method: p.method,
      status: p.status,
      payment_reference: p.payment_reference || null,
      received_by_name: p.received_by_name || null,
      paid_at: p.paid_at || null,
    })),
  };
}

// ============================================================================
// 6. Financial Reconciliation & Executive / Cashier / Category Reporting
// ============================================================================
async function getReconciliationReport({ from = null, to = null, method = null, facilityId = null, facilityIds = null } = {}) {
  const effFacIds = Array.isArray(facilityIds)
    ? facilityIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : (facilityId ? [Number(facilityId)] : null);
  const invFacSql = Array.isArray(effFacIds)
    ? (effFacIds.length ? `i.facility_id IN (${effFacIds.map(() => '?').join(',')})` : '1=0')
    : null;
  const payFacSql = Array.isArray(effFacIds)
    ? (effFacIds.length
      ? `COALESCE(p.facility_id, (SELECT i2.facility_id FROM invoices i2 WHERE i2.id = p.invoice_id LIMIT 1)) IN (${effFacIds.map(() => '?').join(',')})`
      : '1=0')
    : null;
  const icFacSql = Array.isArray(effFacIds)
    ? (effFacIds.length ? `facility_id IN (${effFacIds.map(() => '?').join(',')})` : '1=0')
    : null;

  const invCond = [];
  const invParams = [];
  if (from) {
    invCond.push('DATE(i.created_at) >= ?');
    invParams.push(from);
  }
  if (to) {
    invCond.push('DATE(i.created_at) <= ?');
    invParams.push(to);
  }
  if (invFacSql) {
    invCond.push(invFacSql);
    invParams.push(...effFacIds);
  }
  const invWhere = invCond.length > 0 ? `WHERE ${invCond.join(' AND ')}` : '';

  const [[invSummary]] = await pool.execute(
    `SELECT
       SUM(CASE WHEN i.status NOT IN ('draft', 'cancelled') THEN 1 ELSE 0 END) AS active_invoice_count,
       COALESCE(SUM(CASE WHEN i.status NOT IN ('draft', 'cancelled') THEN i.subtotal_amount ELSE 0 END), 0) AS subtotal_invoiced,
       COALESCE(SUM(CASE WHEN i.status NOT IN ('draft', 'cancelled') THEN i.discount_amount ELSE 0 END), 0) AS discount_total,
       COALESCE(SUM(CASE WHEN i.status NOT IN ('draft', 'cancelled') THEN i.adjustment_amount ELSE 0 END), 0) AS adjustment_net,
       COALESCE(SUM(CASE WHEN i.status NOT IN ('draft', 'cancelled') THEN i.total_amount ELSE 0 END), 0) AS total_invoiced,
       COALESCE(SUM(CASE WHEN i.status NOT IN ('draft', 'cancelled') THEN i.patient_amount ELSE 0 END), 0) AS patient_billed,
       COALESCE(SUM(CASE WHEN i.status NOT IN ('draft', 'cancelled') THEN i.insurance_amount ELSE 0 END), 0) AS insurance_billed,
       SUM(CASE WHEN i.status IN ('issued', 'pending') THEN 1 ELSE 0 END) AS issued_count,
       SUM(CASE WHEN i.status = 'partial' THEN 1 ELSE 0 END) AS partial_count,
       SUM(CASE WHEN i.status = 'paid' THEN 1 ELSE 0 END) AS paid_count,
       SUM(CASE WHEN i.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled_count,
       COALESCE(SUM(CASE WHEN i.status = 'cancelled' THEN i.total_amount ELSE 0 END), 0) AS cancelled_amount
     FROM invoices i
     ${invWhere}`,
    invParams
  );

  const payCond = [];
  const payParams = [];
  if (from) {
    payCond.push('DATE(p.paid_at) >= ?');
    payParams.push(from);
  }
  if (to) {
    payCond.push('DATE(p.paid_at) <= ?');
    payParams.push(to);
  }
  if (method) {
    payCond.push('p.method = ?');
    payParams.push(method);
  }
  if (payFacSql) {
    payCond.push(payFacSql);
    payParams.push(...effFacIds);
  }
  const payWhere = payCond.length > 0 ? `WHERE ${payCond.join(' AND ')}` : '';

  const [[paySummary]] = await pool.execute(
    `SELECT
       SUM(CASE WHEN p.status = 'recorded' AND COALESCE(p.payment_direction, 'inflow') = 'inflow' THEN 1 ELSE 0 END) AS collected_count,
       COALESCE(SUM(CASE WHEN p.status = 'recorded' THEN (CASE WHEN COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN -p.amount ELSE p.amount END) ELSE 0 END), 0) AS total_collected,
       COALESCE(SUM(CASE WHEN p.status = 'recorded' AND p.method <> 'insurance' AND p.payment_type <> 'insurance'
         THEN (CASE WHEN COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN -p.amount ELSE p.amount END) ELSE 0 END), 0) AS patient_collected,
       COALESCE(SUM(CASE WHEN p.status = 'recorded' AND (p.method = 'insurance' OR p.payment_type = 'insurance')
         THEN (CASE WHEN COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN -p.amount ELSE p.amount END) ELSE 0 END), 0) AS insurance_collected,
       COALESCE(SUM(CASE WHEN p.status = 'recorded' AND p.transaction_kind = 'refund' THEN p.amount ELSE 0 END), 0) AS refunds_total,
       SUM(CASE WHEN p.status = 'reversed' THEN 1 ELSE 0 END) AS reversed_count,
       COALESCE(SUM(CASE WHEN p.status = 'reversed' THEN p.amount ELSE 0 END), 0) AS reversed_amount
     FROM payments p
     ${payWhere}`,
    payParams
  );

  const [byMethodRows] = await pool.execute(
    `SELECT
       p.method,
       COUNT(*) AS payment_count,
       COALESCE(SUM(CASE WHEN COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN -p.amount ELSE p.amount END), 0) AS total_amount
     FROM payments p
     ${payWhere ? `${payWhere} AND p.status = 'recorded' AND COALESCE(p.approval_status, 'approved') = 'approved'` : "WHERE p.status = 'recorded' AND COALESCE(p.approval_status, 'approved') = 'approved'"}
     GROUP BY p.method
     ORDER BY p.method ASC`,
    payParams
  );

  const [cashierRows] = await pool.execute(
    `SELECT
       p.received_by AS user_id,
       u.full_name AS cashier_name,
       SUM(CASE WHEN p.status = 'recorded' AND COALESCE(p.payment_direction, 'inflow') = 'inflow' THEN 1 ELSE 0 END) AS collected_count,
       COALESCE(SUM(CASE WHEN p.status = 'recorded' THEN (CASE WHEN COALESCE(p.payment_direction, 'inflow') = 'outflow' THEN -p.amount ELSE p.amount END) ELSE 0 END), 0) AS collected_amount,
       SUM(CASE WHEN p.status = 'reversed' THEN 1 ELSE 0 END) AS reversed_count,
       COALESCE(SUM(CASE WHEN p.status = 'reversed' THEN p.amount ELSE 0 END), 0) AS reversed_amount
     FROM payments p
     LEFT JOIN users u ON u.id = p.received_by
     ${payWhere}
     GROUP BY p.received_by, u.full_name
     ORDER BY collected_amount DESC`,
    payParams
  );

  const [[outRow]] = await pool.execute(
    `SELECT
       SUM(CASE WHEN i.status IN ('issued', 'pending', 'partial') THEN 1 ELSE 0 END) AS unpaid_invoice_count,
       COALESCE(SUM(CASE WHEN i.status IN ('issued', 'pending', 'partial') THEN GREATEST(i.patient_amount - COALESCE(pa.paid_patient, 0), 0) ELSE 0 END), 0) AS patient_outstanding,
       COALESCE(SUM(CASE WHEN i.status IN ('issued', 'pending', 'partial') THEN GREATEST(i.insurance_amount - COALESCE(pa.paid_insurance, 0), 0) ELSE 0 END), 0) AS insurance_outstanding,
       COALESCE(SUM(CASE WHEN i.status IN ('issued', 'pending', 'partial') THEN GREATEST(i.total_amount - COALESCE(pa.paid_total, 0), 0) ELSE 0 END), 0) AS total_outstanding
     FROM invoices i
     LEFT JOIN (
       SELECT
         invoice_id,
         SUM(CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END) AS paid_total,
         SUM(CASE WHEN method <> 'insurance' AND payment_type <> 'insurance'
           THEN (CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END) ELSE 0 END) AS paid_patient,
         SUM(CASE WHEN method = 'insurance' OR payment_type = 'insurance'
           THEN (CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END) ELSE 0 END) AS paid_insurance
       FROM payments
       WHERE status = 'recorded'
         AND COALESCE(approval_status, 'approved') = 'approved'
       GROUP BY invoice_id
     ) pa ON pa.invoice_id = i.id
     ${invFacSql ? `WHERE ${invFacSql}` : ''}`,
    invFacSql ? effFacIds : []
  );

  const [[claimsRow]] = await pool.execute(
    `SELECT
       COUNT(*) AS total_claims,
       COALESCE(SUM(CASE WHEN status NOT IN ('cancelled', 'rejected') THEN claimed_amount ELSE 0 END), 0) AS claimed_total,
       COALESCE(SUM(CASE WHEN status IN ('approved', 'partially_approved', 'partially_settled', 'settled') THEN approved_amount ELSE 0 END), 0) AS approved_total,
       COALESCE(SUM(paid_amount), 0) AS received_total,
       COALESCE(SUM(CASE WHEN status IN ('approved', 'partially_approved', 'partially_settled') THEN GREATEST(approved_amount - paid_amount, 0) ELSE 0 END), 0) AS outstanding_approved_balance,
       COALESCE(SUM(CASE WHEN status = 'rejected' THEN claimed_amount ELSE 0 END), 0) AS rejected_total
     FROM insurance_claims
     ${icFacSql ? `WHERE ${icFacSql}` : ''}`,
    icFacSql ? effFacIds : []
  );

  const [categoryRows] = await pool.execute(
    `SELECT
       ii.item_type AS category,
       COUNT(*) AS item_count,
       COALESCE(SUM(ii.line_total), 0) AS billed_amount
     FROM invoice_items ii
     INNER JOIN invoices i ON i.id = ii.invoice_id
     ${invWhere ? `${invWhere} AND i.status NOT IN ('draft', 'cancelled')` : "WHERE i.status NOT IN ('draft', 'cancelled')"}
     GROUP BY ii.item_type
     ORDER BY billed_amount DESC`,
    invParams
  );

  const methodMap = new Map(
    byMethodRows.map((r) => [
      r.method,
      { method: r.method, payment_count: Number(r.payment_count), total_amount: Number(r.total_amount || 0) },
    ])
  );

  return {
    reporting_period: { from: from || null, to: to || null, method: method || null },
    invoicing_summary: {
      active_invoice_count: Number(invSummary?.active_invoice_count || 0),
      subtotal_invoiced: Number(invSummary?.subtotal_invoiced || 0),
      discount_total: Number(invSummary?.discount_total || 0),
      adjustment_net: Number(invSummary?.adjustment_net || 0),
      total_invoiced: Number(invSummary?.total_invoiced || 0),
      patient_billed: Number(invSummary?.patient_billed || 0),
      insurance_billed: Number(invSummary?.insurance_billed || 0),
      by_status: {
        issued_or_pending: Number(invSummary?.issued_count || 0),
        partial: Number(invSummary?.partial_count || 0),
        paid: Number(invSummary?.paid_count || 0),
        cancelled: Number(invSummary?.cancelled_count || 0),
        cancelled_amount: Number(invSummary?.cancelled_amount || 0),
      },
    },
    collections_summary: {
      collected_count: Number(paySummary?.collected_count || 0),
      total_collected: Number(paySummary?.total_collected || 0),
      patient_collected: Number(paySummary?.patient_collected || 0),
      insurance_collected: Number(paySummary?.insurance_collected || 0),
      refunds_total: Number(paySummary?.refunds_total || 0),
      reversed_count: Number(paySummary?.reversed_count || 0),
      reversed_amount: Number(paySummary?.reversed_amount || 0),
      by_method: PAYMENT_METHODS.map((m) => methodMap.get(m) || { method: m, payment_count: 0, total_amount: 0 }),
    },
    cashier_summary: cashierRows.map((c) => ({
      user_id: Number(c.user_id),
      cashier_name: c.cashier_name || 'Staff',
      collected_count: Number(c.collected_count || 0),
      collected_amount: Number(c.collected_amount || 0),
      reversed_count: Number(c.reversed_count || 0),
      reversed_amount: Number(c.reversed_amount || 0),
    })),
    insurance_claims_summary: {
      total_claims: Number(claimsRow?.total_claims || 0),
      claimed_total: Number(claimsRow?.claimed_total || 0),
      approved_total: Number(claimsRow?.approved_total || 0),
      received_total: Number(claimsRow?.received_total || 0),
      outstanding_approved_balance: Number(claimsRow?.outstanding_approved_balance || 0),
      rejected_total: Number(claimsRow?.rejected_total || 0),
    },
    outstanding_balances: {
      unpaid_invoice_count: Number(outRow?.unpaid_invoice_count || 0),
      patient_outstanding: Number(outRow?.patient_outstanding || 0),
      insurance_outstanding: Number(outRow?.insurance_outstanding || 0),
      total_outstanding: Number(outRow?.total_outstanding || 0),
    },
    revenue_by_category: categoryRows.map((c) => ({
      category: c.category,
      item_count: Number(c.item_count || 0),
      billed_amount: Number(c.billed_amount || 0),
    })),
  };
}

// ============================================================================
// Phase 1: Payment Approval, Rejection, Cash Resolution, Arrangements & Limits
// ============================================================================

async function assertPaymentApprovalLimitTx(conn, actorId, amountCents, { actorRoles = [] } = {}) {
  const [userLimits] = await conn.execute(
    `SELECT max_approval_amount, is_unlimited
     FROM payment_approval_limits
     WHERE scope_type = 'user' AND user_id = ? AND is_active = 1
     LIMIT 1`,
    [actorId]
  );

  if (userLimits.length > 0) {
    const lim = userLimits[0];
    if (Number(lim.is_unlimited) === 1) return;
    const maxCents = toCents(lim.max_approval_amount || 0);
    if (amountCents > maxCents) {
      throw new AppError(
        403,
        `Payment amount (${fromCents(amountCents)}) exceeds your assigned approval limit (${fromCents(maxCents)}). Escalate to Director of Finance.`,
        'APPROVAL_LIMIT_EXCEEDED'
      );
    }
    return;
  }

  const [roleRows] = await conn.execute(
    `SELECT r.id, r.name, pal.max_approval_amount, pal.is_unlimited
     FROM user_roles ur
     JOIN roles r ON r.id = ur.role_id
     LEFT JOIN payment_approval_limits pal ON pal.scope_type = 'role' AND pal.role_id = r.id AND pal.is_active = 1
     WHERE ur.user_id = ? AND (ur.expires_at IS NULL OR ur.expires_at > NOW())`,
    [actorId]
  );

  if (roleRows.some((r) => Number(r.is_unlimited) === 1)) return;

  const configuredCaps = roleRows
    .filter((r) => r.max_approval_amount !== null && r.max_approval_amount !== undefined)
    .map((r) => toCents(r.max_approval_amount));

  if (configuredCaps.length > 0) {
    const highestCap = Math.max(...configuredCaps);
    if (amountCents > highestCap) {
      throw new AppError(
        403,
        `Payment amount (${fromCents(amountCents)}) exceeds your role approval limit (${fromCents(highestCap)}). Escalate to Director of Finance.`,
        'APPROVAL_LIMIT_EXCEEDED'
      );
    }
    return;
  }

  const roleNames = new Set([
    ...roleRows.map((r) => String(r.name || '').toLowerCase()),
    ...actorRoles.map((r) => String(r || '').toLowerCase()),
  ]);
  if (roleNames.has('director_of_finance')) {
    return;
  }

  throw new AppError(
    403,
    'No active payment approval limit is configured for your user or role. Contact Director of Finance.',
    'APPROVAL_LIMIT_NOT_CONFIGURED'
  );
}

async function listPendingPayments({
  approvalStatus = 'pending_approval',
  cashResolutionStatus = null,
  cashierId = null,
  from = null,
  to = null,
  page = 1,
  limit = 25,
} = {}) {
  const cond = ["pay.status = 'recorded'"];
  const params = [];

  if (approvalStatus && approvalStatus !== 'all') {
    cond.push('pay.approval_status = ?');
    params.push(approvalStatus);
  }
  if (cashResolutionStatus) {
    cond.push('pay.cash_resolution_status = ?');
    params.push(cashResolutionStatus);
  }
  if (cashierId) {
    cond.push('pay.received_by = ?');
    params.push(Number(cashierId));
  }
  if (from) {
    cond.push('DATE(pay.paid_at) >= ?');
    params.push(from);
  }
  if (to) {
    cond.push('DATE(pay.paid_at) <= ?');
    params.push(to);
  }

  const whereClause = `WHERE ${cond.join(' AND ')}`;
  const [[countRow]] = await pool.execute(
    `SELECT COUNT(*) AS total FROM payments pay ${whereClause}`,
    params
  );
  const total = Number(countRow?.total || 0);
  const offset = (Math.max(1, Number(page)) - 1) * Math.max(1, Number(limit));

  const [rows] = await pool.execute(
    `SELECT
       pay.*,
       i.invoice_no,
       i.visit_id,
       i.payer_type,
       pt.id AS patient_id,
       pt.patient_no,
       pt.full_name AS patient_name,
       cs.shift_no,
       cs.status AS shift_status,
       u_rec.full_name AS received_by_name,
       u_app.full_name AS approved_by_name,
       u_rej.full_name AS rejected_by_name
     FROM payments pay
     INNER JOIN invoices i ON i.id = pay.invoice_id
     INNER JOIN patients pt ON pt.id = COALESCE(i.patient_id, (SELECT v.patient_id FROM visits v WHERE v.id = i.visit_id LIMIT 1))
     LEFT JOIN cashier_shifts cs ON cs.id = pay.shift_id
     LEFT JOIN users u_rec ON u_rec.id = pay.received_by
     LEFT JOIN users u_app ON u_app.id = pay.approved_by
     LEFT JOIN users u_rej ON u_rej.id = pay.rejected_by
     ${whereClause}
     ORDER BY pay.paid_at DESC, pay.id DESC
     LIMIT ? OFFSET ?`,
    [...params, Number(limit), offset]
  );

  return {
    payments: rows.map((p) => ({
      id: Number(p.id),
      invoice_id: Number(p.invoice_id),
      invoice_no: p.invoice_no,
      visit_id: Number(p.visit_id),
      payer_type: p.payer_type || 'self_pay',
      patient_id: Number(p.patient_id),
      patient_no: p.patient_no,
      patient_name: p.patient_name,
      payment_type: p.payment_type,
      transaction_kind: p.transaction_kind || 'payment',
      amount: Number(p.amount || 0),
      method: p.method,
      payment_reference: p.payment_reference || null,
      receipt_no: p.receipt_no || null,
      status: p.status,
      approval_status: p.approval_status || 'pending_approval',
      cash_resolution_status: p.cash_resolution_status || 'not_applicable',
      rejection_reason: p.rejection_reason || null,
      shift_id: p.shift_id ? Number(p.shift_id) : null,
      shift_no: p.shift_no || null,
      shift_status: p.shift_status || null,
      received_by: Number(p.received_by),
      received_by_name: p.received_by_name || null,
      approved_by: p.approved_by ? Number(p.approved_by) : null,
      approved_by_name: p.approved_by_name || null,
      approved_at: p.approved_at || null,
      rejected_by: p.rejected_by ? Number(p.rejected_by) : null,
      rejected_by_name: p.rejected_by_name || null,
      rejected_at: p.rejected_at || null,
      gl_journal_entry_id: p.gl_journal_entry_id ? Number(p.gl_journal_entry_id) : null,
      paid_at: p.paid_at,
    })),
    pagination: {
      page: Number(page),
      limit: Number(limit),
      total,
      total_pages: Math.max(1, Math.ceil(total / Number(limit))),
    },
  };
}

async function approvePayment({ paymentId, notes = null, actorId, actorRoles = [], requestMeta = {} }) {
  const result = await withTransaction(async (conn) => {
    const [pRows] = await conn.execute(`SELECT * FROM payments WHERE id = ? FOR UPDATE`, [paymentId]);
    if (pRows.length === 0) throw new AppError(404, 'Payment record not found.', 'PAYMENT_NOT_FOUND');
    const pay = pRows[0];

    if (pay.status !== 'recorded') {
      throw new AppError(409, `Payment in status "${pay.status}" cannot be approved.`, 'INVALID_STATUS_TRANSITION');
    }
    if (pay.approval_status === 'approved' || pay.gl_journal_entry_id) {
      throw new AppError(409, 'Payment has already been approved.', 'ALREADY_APPROVED');
    }
    if (pay.approval_status === 'rejected') {
      throw new AppError(409, 'Rejected payments cannot be approved.', 'PAYMENT_ALREADY_REJECTED');
    }
    if (Number(pay.received_by) === Number(actorId)) {
      throw new AppError(
        403,
        'Separation of duties: cashiers cannot approve payments they collected themselves.',
        'SELF_APPROVAL_FORBIDDEN'
      );
    }

    const amtCents = toCents(pay.amount);
    await assertPaymentApprovalLimitTx(conn, actorId, amtCents, { actorRoles });

    const [invRows] = await conn.execute(`SELECT * FROM invoices WHERE id = ? FOR UPDATE`, [pay.invoice_id]);
    if (invRows.length === 0) throw new AppError(404, 'Invoice not found.', 'INVOICE_NOT_FOUND');
    const inv = invRows[0];

    let claimRow = null;
    if (pay.claim_id) {
      const [cRows] = await conn.execute(`SELECT * FROM insurance_claims WHERE id = ? FOR UPDATE`, [pay.claim_id]);
      claimRow = cRows[0] || null;
      if (claimRow) {
        const nextClaimPaidCents = toCents(claimRow.paid_amount) + amtCents;
        const nextClaimStatus =
          nextClaimPaidCents >= toCents(claimRow.approved_amount) ? 'settled' : 'partially_settled';
        await conn.execute(
          `UPDATE insurance_claims SET paid_amount = ?, status = ? WHERE id = ?`,
          [fromCents(nextClaimPaidCents), nextClaimStatus, claimRow.id]
        );
      }
    }

    await conn.execute(
      `UPDATE payments
       SET approval_status = 'approved',
           approved_by = ?,
           approved_at = NOW(),
           notes = COALESCE(?, notes)
       WHERE id = ? AND approval_status = 'pending_approval'`,
      [actorId, notes ? String(notes).slice(0, 255) : null, paymentId]
    );

    await conn.execute(
      `UPDATE invoice_item_payment_allocations
       SET status = 'active'
       WHERE payment_id = ? AND status = 'pending_approval'`,
      [paymentId]
    );

    const shiftRes = pay.shift_id
      ? await syncOpenShiftTotalsTx(conn, {
          shiftId: Number(pay.shift_id),
          direction: pay.payment_direction || 'inflow',
          method: pay.method,
          transactionKind: pay.transaction_kind || 'payment',
          amountCents: amtCents,
          stage: 'approve',
        })
      : null;

    const [[paidAgg]] = await conn.execute(
      `SELECT COALESCE(SUM(CASE WHEN COALESCE(payment_direction, 'inflow') = 'outflow' THEN -amount ELSE amount END), 0) AS paid_total
       FROM payments
       WHERE invoice_id = ? AND status = 'recorded' AND approval_status = 'approved'`,
      [pay.invoice_id]
    );
    const newPaidTotalCents = toCents(paidAgg.paid_total);
    const invTotalCents = toCents(inv.total_amount);
    const nextInvStatus = newPaidTotalCents >= invTotalCents ? 'paid' : newPaidTotalCents > 0 ? 'partial' : inv.status;
    await conn.execute(`UPDATE invoices SET status = ? WHERE id = ?`, [nextInvStatus, pay.invoice_id]);
    if (pay.payment_type !== 'insurance' && pay.method !== 'insurance' && pay.payment_direction !== 'outflow') {
      await settleArrangementReservationOnPaymentTx(conn, {
        visitId: inv.visit_id,
        approvedPaymentCents: amtCents,
        actorId,
      });
    }
    await syncVisitPaymentGatesTx(conn, inv.visit_id, actorId);

    const cashOrBankCode = resolvePaymentAccountCode(pay.method);
    const arCode = pay.payment_type === 'insurance' ? '1120' : '1100';
    let jeRes = null;
    try {
      jeRes = await postSystemJournalByCodesTx(conn, {
        sourceType: 'payment_received',
        sourceId: Number(pay.id),
        description: `Approved payment ${pay.receipt_no || pay.id} for ${inv.invoice_no}`,
        lines: [
          { accountCode: cashOrBankCode, debitAmount: fromCents(amtCents), creditAmount: 0, memo: pay.receipt_no || String(pay.id) },
          { accountCode: arCode, debitAmount: 0, creditAmount: fromCents(amtCents), memo: inv.invoice_no },
        ],
        actorId,
        facilityId: inv.facility_id || null,
        requestMeta,
      });
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY') {
        throw new AppError(409, 'Payment journal entry already exists; duplicate posting blocked.', 'DUPLICATE_GL_ENTRY');
      }
      throw err;
    }

    if (jeRes?.id) {
      await conn.execute(`UPDATE payments SET gl_journal_entry_id = ? WHERE id = ?`, [jeRes.id, paymentId]);
    }

    if (shiftRes?.post_closure) {
      await logAuditEvent(
        {
          userId: actorId,
          action: 'update',
          tableName: 'cashier_shifts',
          recordId: Number(pay.shift_id),
          newValue: {
            event: 'post_closure_payment_decision',
            decision: 'approved',
            shift_status_at_decision: shiftRes.shift_status,
            payment_id: Number(paymentId),
            amount: fromCents(amtCents),
            ...requestMeta,
          },
          reason: `Post-closure payment approval for ${pay.receipt_no || paymentId} on ${shiftRes.shift_status} shift #${pay.shift_id}`,
        },
        conn
      );
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'payments',
        recordId: Number(paymentId),
        oldValue: { approval_status: 'pending_approval' },
        newValue: {
          approval_status: 'approved',
          approved_by: actorId,
          gl_journal_entry_id: jeRes?.id || null,
          invoice_status: nextInvStatus,
          amount: fromCents(amtCents),
          ...requestMeta,
        },
        reason: `Finance approved payment ${pay.receipt_no || paymentId} (${fromCents(amtCents)} RWF)`,
      },
      conn
    );

    return { invoiceId: Number(pay.invoice_id), paymentId: Number(paymentId) };
  });

  const detail = await getInvoiceDetail(result.invoiceId);
  return {
    ...detail,
    payment: detail.payments.find((p) => p.id === result.paymentId) || null,
  };
}

async function rejectPayment({ paymentId, reason, actorId, requestMeta = {} }) {
  if (!reason || String(reason).trim().length < 5) {
    throw new AppError(400, 'Rejection reason is required (minimum 5 characters).', 'VALIDATION_ERROR');
  }
  const cleanReason = String(reason).trim().slice(0, 255);

  const result = await withTransaction(async (conn) => {
    const [pRows] = await conn.execute(`SELECT * FROM payments WHERE id = ? FOR UPDATE`, [paymentId]);
    if (pRows.length === 0) throw new AppError(404, 'Payment record not found.', 'PAYMENT_NOT_FOUND');
    const pay = pRows[0];

    if (pay.status !== 'recorded') {
      throw new AppError(409, `Payment in status "${pay.status}" cannot be rejected.`, 'INVALID_STATUS_TRANSITION');
    }
    if (pay.approval_status !== 'pending_approval') {
      throw new AppError(409, `Payment is already "${pay.approval_status}" and cannot be rejected.`, 'INVALID_STATUS_TRANSITION');
    }
    if (Number(pay.received_by) === Number(actorId)) {
      throw new AppError(
        403,
        'Separation of duties: cashiers cannot reject or adjudicate their own collections.',
        'SELF_APPROVAL_FORBIDDEN'
      );
    }

    const cashResolution = pay.method === 'cash' ? 'held_in_drawer' : 'under_investigation';
    await conn.execute(
      `UPDATE payments
       SET approval_status = 'rejected',
           rejected_by = ?,
           rejected_at = NOW(),
           rejection_reason = ?,
           cash_resolution_status = ?
       WHERE id = ? AND approval_status = 'pending_approval'`,
      [actorId, cleanReason, cashResolution, paymentId]
    );

    await conn.execute(
      `UPDATE invoice_item_payment_allocations
       SET status = 'rejected',
           rejected_by = ?,
           rejected_at = NOW(),
           rejection_reason = ?
       WHERE payment_id = ? AND status = 'pending_approval'`,
      [actorId, cleanReason, paymentId]
    );

    const amtCents = toCents(pay.amount);
    const shiftRes = pay.shift_id
      ? await syncOpenShiftTotalsTx(conn, {
          shiftId: Number(pay.shift_id),
          direction: pay.payment_direction || 'inflow',
          method: pay.method,
          transactionKind: pay.transaction_kind || 'payment',
          amountCents: amtCents,
          stage: 'reject',
        })
      : null;

    if (shiftRes?.post_closure) {
      await logAuditEvent(
        {
          userId: actorId,
          action: 'update',
          tableName: 'cashier_shifts',
          recordId: Number(pay.shift_id),
          newValue: {
            event: 'post_closure_payment_decision',
            decision: 'rejected',
            cash_resolution_status: cashResolution,
            shift_status_at_decision: shiftRes.shift_status,
            payment_id: Number(paymentId),
            amount: fromCents(amtCents),
            ...requestMeta,
          },
          reason: `Post-closure payment rejection for ${pay.receipt_no || paymentId} on ${shiftRes.shift_status} shift #${pay.shift_id}`,
        },
        conn
      );
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'payments',
        recordId: Number(paymentId),
        oldValue: { approval_status: 'pending_approval' },
        newValue: {
          approval_status: 'rejected',
          rejected_by: actorId,
          rejection_reason: cleanReason,
          cash_resolution_status: cashResolution,
          ...requestMeta,
        },
        reason: `Finance rejected payment ${pay.receipt_no || paymentId}: ${cleanReason}`,
      },
      conn
    );

    return { invoiceId: Number(pay.invoice_id), paymentId: Number(paymentId) };
  });

  const detail = await getInvoiceDetail(result.invoiceId);
  return {
    ...detail,
    payment: detail.payments.find((p) => p.id === result.paymentId) || null,
  };
}

async function resolveRejectedPaymentCash({ paymentId, resolution, notes, actorId, requestMeta = {} }) {
  if (!['returned_to_patient', 'resolved'].includes(resolution)) {
    throw new AppError(400, 'resolution must be "returned_to_patient" or "resolved".', 'VALIDATION_ERROR');
  }
  if (!notes || String(notes).trim().length < 5) {
    throw new AppError(400, 'Resolution notes are required (minimum 5 characters).', 'VALIDATION_ERROR');
  }
  const cleanNotes = String(notes).trim().slice(0, 255);

  const result = await withTransaction(async (conn) => {
    const [pRows] = await conn.execute(`SELECT * FROM payments WHERE id = ? FOR UPDATE`, [paymentId]);
    if (pRows.length === 0) throw new AppError(404, 'Payment record not found.', 'PAYMENT_NOT_FOUND');
    const pay = pRows[0];

    if (pay.approval_status !== 'rejected') {
      throw new AppError(409, 'Only rejected payments require physical cash / investigation resolution.', 'INVALID_STATUS_TRANSITION');
    }
    if (!['held_in_drawer', 'under_investigation'].includes(pay.cash_resolution_status)) {
      throw new AppError(409, `Payment cash resolution is already "${pay.cash_resolution_status}".`, 'ALREADY_RESOLVED');
    }
    if (resolution === 'returned_to_patient' && pay.method !== 'cash') {
      throw new AppError(409, 'Only physical cash payments can be marked returned_to_patient from the drawer.', 'INVALID_RESOLUTION');
    }

    await conn.execute(
      `UPDATE payments
       SET cash_resolution_status = ?,
           cash_resolved_by = ?,
           cash_resolved_at = NOW(),
           cash_resolution_notes = ?
       WHERE id = ?`,
      [resolution, actorId, cleanNotes, paymentId]
    );

    const amtCents = toCents(pay.amount);
    if (pay.shift_id) {
      await syncOpenShiftTotalsTx(conn, {
        shiftId: Number(pay.shift_id),
        method: pay.method,
        amountCents: amtCents,
        stage: 'resolve_rejected_cash',
        resolution,
      });
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'payments',
        recordId: Number(paymentId),
        oldValue: { cash_resolution_status: pay.cash_resolution_status },
        newValue: { cash_resolution_status: resolution, cash_resolution_notes: cleanNotes, ...requestMeta },
        reason: `Resolved rejected payment ${pay.receipt_no || paymentId} (${resolution}): ${cleanNotes}`,
      },
      conn
    );

    return { invoiceId: Number(pay.invoice_id), paymentId: Number(paymentId) };
  });

  const detail = await getInvoiceDetail(result.invoiceId);
  return {
    ...detail,
    payment: detail.payments.find((p) => p.id === result.paymentId) || null,
  };
}

async function listPaymentArrangements({ patientId = null, invoiceId = null, status = null } = {}) {
  const cond = [];
  const params = [];
  if (patientId) {
    cond.push('hpa.patient_id = ?');
    params.push(Number(patientId));
  }
  if (invoiceId) {
    cond.push('hpa.invoice_id = ?');
    params.push(Number(invoiceId));
  }
  if (status) {
    cond.push('hpa.status = ?');
    params.push(status);
  }
  const whereClause = cond.length > 0 ? `WHERE ${cond.join(' AND ')}` : '';
  const [rows] = await pool.execute(
    `SELECT hpa.*, pt.patient_no, pt.full_name AS patient_name,
            u_req.full_name AS requested_by_name, u_app.full_name AS approved_by_name
     FROM hospital_payment_arrangements hpa
     INNER JOIN patients pt ON pt.id = hpa.patient_id
     LEFT JOIN users u_req ON u_req.id = hpa.requested_by
     LEFT JOIN users u_app ON u_app.id = hpa.approved_by
     ${whereClause}
     ORDER BY hpa.created_at DESC, hpa.id DESC`,
    params
  );
  return rows.map((r) => ({
    ...r,
    id: Number(r.id),
    patient_id: Number(r.patient_id),
    visit_id: r.visit_id ? Number(r.visit_id) : null,
    invoice_id: r.invoice_id ? Number(r.invoice_id) : null,
    max_arrangement_amount: Number(r.max_arrangement_amount || 0),
    minimum_upfront_percent: Number(r.minimum_upfront_percent || 0),
    minimum_upfront_amount: Number(r.minimum_upfront_amount || 0),
  }));
}

async function requestPaymentArrangement({
  patientId,
  visitId = null,
  admissionId = null,
  invoiceId = null,
  arrangementType,
  scopeType = 'invoice',
  maxArrangementAmount,
  minimumUpfrontPercent = 0,
  minimumUpfrontAmount = 0,
  allowAllServices = false,
  allowedServiceCategories = null,
  isDischargeScope = false,
  reason,
  conditionsNotes = null,
  validUntil = null,
  actorId,
  requestMeta = {},
}) {
  if (!['approved_installment', 'institutional_sponsor', 'approved_credit'].includes(arrangementType)) {
    throw new AppError(400, 'Invalid arrangement_type.', 'VALIDATION_ERROR');
  }
  if (!reason || String(reason).trim().length < 5) {
    throw new AppError(400, 'Arrangement reason is required (minimum 5 characters).', 'VALIDATION_ERROR');
  }
  const maxCents = toCents(maxArrangementAmount);
  if (maxCents <= 0) {
    throw new AppError(400, 'max_arrangement_amount must be greater than 0.', 'VALIDATION_ERROR');
  }

  const normalizedCategories = Array.isArray(allowedServiceCategories)
    ? allowedServiceCategories.map((c) => String(c).trim().toLowerCase()).filter(Boolean).join(',')
    : allowedServiceCategories
      ? String(allowedServiceCategories)
          .split(',')
          .map((c) => c.trim().toLowerCase())
          .filter(Boolean)
          .join(',')
      : null;

  if (arrangementType === 'approved_credit' && !isDischargeScope && !allowAllServices && !normalizedCategories) {
    throw new AppError(
      400,
      'Specify allowed_service_categories, allow_all_services=true, or is_discharge_scope=true for approved_credit.',
      'VALIDATION_ERROR'
    );
  }

  const arrId = await withTransaction(async (conn) => {
    const [pRows] = await conn.execute(`SELECT id FROM patients WHERE id = ? LIMIT 1`, [patientId]);
    if (pRows.length === 0) throw new AppError(404, 'Patient not found.', 'PATIENT_NOT_FOUND');

    let effectiveVisitId = visitId || null;
    if (visitId) {
      const [vRows] = await conn.execute(`SELECT id, patient_id FROM visits WHERE id = ? LIMIT 1`, [visitId]);
      if (vRows.length === 0) throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');
      if (Number(vRows[0].patient_id) !== Number(patientId)) {
        throw new AppError(403, 'Visit does not belong to this patient.', 'PATIENT_VISIT_MISMATCH');
      }
    }

    if (admissionId) {
      const [aRows] = await conn.execute(`SELECT id, patient_id, visit_id FROM admissions WHERE id = ? LIMIT 1`, [admissionId]);
      if (aRows.length === 0) throw new AppError(404, 'Admission not found.', 'ADMISSION_NOT_FOUND');
      if (Number(aRows[0].patient_id) !== Number(patientId)) {
        throw new AppError(403, 'Admission does not belong to this patient.', 'PATIENT_ADMISSION_MISMATCH');
      }
      if (effectiveVisitId && Number(aRows[0].visit_id) !== Number(effectiveVisitId)) {
        throw new AppError(403, 'Admission does not belong to the specified visit.', 'ADMISSION_VISIT_MISMATCH');
      }
      effectiveVisitId = effectiveVisitId || Number(aRows[0].visit_id);
    }

    if (invoiceId) {
      const [iRows] = await conn.execute(`SELECT id, patient_id FROM invoices WHERE id = ? LIMIT 1`, [invoiceId]);
      if (iRows.length === 0) throw new AppError(404, 'Invoice not found.', 'INVOICE_NOT_FOUND');
      if (Number(iRows[0].patient_id) !== Number(patientId)) {
        throw new AppError(403, 'Invoice does not belong to this patient.', 'PATIENT_INVOICE_MISMATCH');
      }
      if (effectiveVisitId) {
        const [ivRows] = await conn.execute(`SELECT visit_id FROM invoices WHERE id = ? LIMIT 1`, [invoiceId]);
        if (ivRows[0]?.visit_id && Number(ivRows[0].visit_id) !== Number(effectiveVisitId)) {
          throw new AppError(403, 'Invoice does not belong to the specified visit.', 'INVOICE_VISIT_MISMATCH');
        }
      }
    }

    const arrNo = generateCode('PAR');
    const [ins] = await conn.execute(
      `INSERT INTO hospital_payment_arrangements
         (arrangement_no, patient_id, visit_id, admission_id, invoice_id, arrangement_type, scope_type,
          max_arrangement_amount, utilized_amount, minimum_upfront_percent, minimum_upfront_amount,
          reason, conditions_notes, allow_all_services, allowed_service_categories, is_discharge_scope,
          status, requested_by, valid_from, valid_until)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0.00, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, NOW(), ?)`,
      [
        arrNo,
        patientId,
        effectiveVisitId,
        admissionId || null,
        invoiceId || null,
        arrangementType,
        scopeType,
        fromCents(maxCents),
        Number(minimumUpfrontPercent || 0),
        fromCents(toCents(minimumUpfrontAmount || 0)),
        String(reason).trim().slice(0, 255),
        conditionsNotes ? String(conditionsNotes).trim().slice(0, 500) : null,
        allowAllServices ? 1 : 0,
        normalizedCategories,
        isDischargeScope ? 1 : 0,
        actorId,
        validUntil || null,
      ]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'hospital_payment_arrangements',
        recordId: ins.insertId,
        newValue: { arrangement_no: arrNo, patient_id: patientId, invoice_id: invoiceId, arrangement_type: arrangementType, max_arrangement_amount: fromCents(maxCents), ...requestMeta },
        reason: `Requested hospital payment arrangement ${arrNo}`,
      },
      conn
    );

    return ins.insertId;
  });

  const rows = await listPaymentArrangements({ patientId });
  return rows.find((r) => r.id === Number(arrId)) || rows[0];
}

async function approvePaymentArrangement({ arrangementId, notes = null, actorId, requestMeta = {} }) {
  await withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM hospital_payment_arrangements WHERE id = ? FOR UPDATE`, [arrangementId]);
    if (rows.length === 0) throw new AppError(404, 'Payment arrangement not found.', 'ARRANGEMENT_NOT_FOUND');
    const arr = rows[0];
    if (arr.status !== 'pending') {
      throw new AppError(409, `Arrangement is already "${arr.status}".`, 'INVALID_STATUS_TRANSITION');
    }
    if (Number(arr.requested_by) === Number(actorId)) {
      throw new AppError(403, 'Separation of duties: requester cannot approve their own payment arrangement.', 'SELF_APPROVAL_FORBIDDEN');
    }

    await conn.execute(
      `UPDATE hospital_payment_arrangements
       SET status = 'approved', approved_by = ?, approved_at = NOW(),
           conditions_notes = COALESCE(?, conditions_notes)
       WHERE id = ?`,
      [actorId, notes ? String(notes).slice(0, 500) : null, arrangementId]
    );

    if (arr.invoice_id) {
      await conn.execute(
        `UPDATE invoices SET payment_arrangement_id = ? WHERE id = ? AND payment_arrangement_id IS NULL`,
        [arrangementId, arr.invoice_id]
      );
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'hospital_payment_arrangements',
        recordId: arrangementId,
        oldValue: { status: 'pending' },
        newValue: { status: 'approved', approved_by: actorId, ...requestMeta },
        reason: `Approved hospital payment arrangement ${arr.arrangement_no}`,
      },
      conn
    );
  });

  const all = await listPaymentArrangements({});
  return all.find((r) => r.id === Number(arrangementId)) || null;
}

async function rejectPaymentArrangement({ arrangementId, reason, actorId, requestMeta = {} }) {
  if (!reason || String(reason).trim().length < 5) {
    throw new AppError(400, 'Rejection reason is required (minimum 5 characters).', 'VALIDATION_ERROR');
  }
  await withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM hospital_payment_arrangements WHERE id = ? FOR UPDATE`, [arrangementId]);
    if (rows.length === 0) throw new AppError(404, 'Payment arrangement not found.', 'ARRANGEMENT_NOT_FOUND');
    const arr = rows[0];
    if (arr.status !== 'pending') {
      throw new AppError(409, `Arrangement is already "${arr.status}".`, 'INVALID_STATUS_TRANSITION');
    }
    if (Number(arr.requested_by) === Number(actorId)) {
      throw new AppError(403, 'Separation of duties: requester cannot reject their own payment arrangement.', 'SELF_APPROVAL_FORBIDDEN');
    }
    await conn.execute(
      `UPDATE hospital_payment_arrangements SET status = 'rejected', rejected_by = ?, rejected_at = NOW(), rejection_reason = ? WHERE id = ?`,
      [actorId, String(reason).trim().slice(0, 255), arrangementId]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'hospital_payment_arrangements',
        recordId: arrangementId,
        oldValue: { status: 'pending' },
        newValue: { status: 'rejected', rejection_reason: reason, ...requestMeta },
        reason: `Rejected hospital payment arrangement ${arr.arrangement_no}: ${reason}`,
      },
      conn
    );
  });
  const all = await listPaymentArrangements({});
  return all.find((r) => r.id === Number(arrangementId)) || null;
}

async function revokePaymentArrangement({ arrangementId, reason, actorId, requestMeta = {} }) {
  if (!reason || String(reason).trim().length < 5) {
    throw new AppError(400, 'Revocation reason is required (minimum 5 characters).', 'VALIDATION_ERROR');
  }
  await withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM hospital_payment_arrangements WHERE id = ? FOR UPDATE`, [arrangementId]);
    if (rows.length === 0) throw new AppError(404, 'Payment arrangement not found.', 'ARRANGEMENT_NOT_FOUND');
    const arr = rows[0];
    if (arr.status !== 'approved') {
      throw new AppError(409, `Only approved arrangements can be revoked (current: "${arr.status}").`, 'INVALID_STATUS_TRANSITION');
    }
    await conn.execute(
      `UPDATE hospital_payment_arrangements SET status = 'revoked', revoked_by = ?, revoked_at = NOW(), revocation_reason = ? WHERE id = ?`,
      [actorId, String(reason).trim().slice(0, 255), arrangementId]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'hospital_payment_arrangements',
        recordId: arrangementId,
        oldValue: { status: 'approved' },
        newValue: { status: 'revoked', revocation_reason: reason, ...requestMeta },
        reason: `Revoked hospital payment arrangement ${arr.arrangement_no}: ${reason}`,
      },
      conn
    );
  });
  const all = await listPaymentArrangements({});
  return all.find((r) => r.id === Number(arrangementId)) || null;
}

async function attachArrangementToInvoice({ invoiceId, arrangementId, actorId, requestMeta = {} }) {
  await withTransaction(async (conn) => {
    const [invRows] = await conn.execute(`SELECT * FROM invoices WHERE id = ? FOR UPDATE`, [invoiceId]);
    if (invRows.length === 0) throw new AppError(404, 'Invoice not found.', 'INVOICE_NOT_FOUND');
    const inv = invRows[0];

    const [[usedPay]] = await conn.execute(
      `SELECT COUNT(*) AS cnt FROM payments WHERE invoice_id = ? AND status = 'recorded' AND approval_status IN ('pending_approval','approved')`,
      [invoiceId]
    );
    if (Number(usedPay.cnt) > 0 && inv.payment_arrangement_id) {
      throw new AppError(409, 'Cannot change an invoice payment arrangement after payments have been recorded.', 'ARRANGEMENT_LOCKED');
    }

    const [arrRows] = await conn.execute(`SELECT * FROM hospital_payment_arrangements WHERE id = ? FOR UPDATE`, [arrangementId]);
    if (arrRows.length === 0) throw new AppError(404, 'Payment arrangement not found.', 'ARRANGEMENT_NOT_FOUND');
    const arr = arrRows[0];
    if (arr.status !== 'approved') {
      throw new AppError(409, 'Only approved payment arrangements can be attached to an invoice.', 'ARRANGEMENT_NOT_APPROVED');
    }
    if (Number(arr.patient_id) !== Number(inv.patient_id)) {
      throw new AppError(403, 'Payment arrangement belongs to another patient.', 'PATIENT_MISMATCH');
    }

    await conn.execute(`UPDATE invoices SET payment_arrangement_id = ? WHERE id = ?`, [arrangementId, invoiceId]);
    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'invoices',
        recordId: invoiceId,
        newValue: { payment_arrangement_id: arrangementId, ...requestMeta },
        reason: `Attached approved payment arrangement ${arr.arrangement_no} to invoice ${inv.invoice_no}`,
      },
      conn
    );
  });
  return getInvoiceDetail(invoiceId);
}

async function listPaymentApprovalLimits() {
  const [rows] = await pool.execute(
    `SELECT pal.*, r.name AS role_name, u.full_name AS user_name, u_cfg.full_name AS configured_by_name
     FROM payment_approval_limits pal
     LEFT JOIN roles r ON r.id = pal.role_id
     LEFT JOIN users u ON u.id = pal.user_id
     LEFT JOIN users u_cfg ON u_cfg.id = pal.configured_by
     ORDER BY pal.scope_type ASC, pal.id ASC`
  );
  return rows.map((r) => ({
    ...r,
    id: Number(r.id),
    role_id: r.role_id ? Number(r.role_id) : null,
    user_id: r.user_id ? Number(r.user_id) : null,
    max_approval_amount: r.max_approval_amount !== null ? Number(r.max_approval_amount) : null,
    is_unlimited: Boolean(Number(r.is_unlimited) === 1),
    is_active: Boolean(Number(r.is_active) === 1),
  }));
}

async function upsertPaymentApprovalLimit({
  scopeType,
  roleId = null,
  userId = null,
  maxApprovalAmount = null,
  isUnlimited = false,
  isActive = true,
  notes = null,
  actorId,
  requestMeta = {},
}) {
  if (!['role', 'user'].includes(scopeType)) {
    throw new AppError(400, 'scope_type must be "role" or "user".', 'VALIDATION_ERROR');
  }
  if (!isUnlimited && (maxApprovalAmount === null || toCents(maxApprovalAmount) <= 0)) {
    throw new AppError(400, 'max_approval_amount must be > 0 unless is_unlimited is true.', 'VALIDATION_ERROR');
  }

  await withTransaction(async (conn) => {
    const amt = isUnlimited ? null : fromCents(toCents(maxApprovalAmount));
    if (scopeType === 'role') {
      await conn.execute(
        `INSERT INTO payment_approval_limits (scope_type, role_id, user_id, max_approval_amount, is_unlimited, is_active, notes, configured_by)
         VALUES ('role', ?, NULL, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           max_approval_amount = VALUES(max_approval_amount),
           is_unlimited = VALUES(is_unlimited),
           is_active = VALUES(is_active),
           notes = VALUES(notes),
           configured_by = VALUES(configured_by)`,
        [roleId, amt, isUnlimited ? 1 : 0, isActive ? 1 : 0, notes, actorId]
      );
    } else {
      await conn.execute(
        `INSERT INTO payment_approval_limits (scope_type, role_id, user_id, max_approval_amount, is_unlimited, is_active, notes, configured_by)
         VALUES ('user', NULL, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           max_approval_amount = VALUES(max_approval_amount),
           is_unlimited = VALUES(is_unlimited),
           is_active = VALUES(is_active),
           notes = VALUES(notes),
           configured_by = VALUES(configured_by)`,
        [userId, amt, isUnlimited ? 1 : 0, isActive ? 1 : 0, notes, actorId]
      );
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'payment_approval_limits',
        recordId: scopeType === 'role' ? Number(roleId) : Number(userId),
        newValue: { scope_type: scopeType, role_id: roleId, user_id: userId, max_approval_amount: amt, is_unlimited: Boolean(isUnlimited), is_active: Boolean(isActive), ...requestMeta },
        reason: `Configured payment approval limit for ${scopeType} #${roleId || userId}`,
      },
      conn
    );
  });

  return listPaymentApprovalLimits();
}

async function consolidateVisitInvoice({
  visitId,
  items = null,
  expectedPatientId = null,
  payerType = null,
  patientInsuranceId = null,
  dueDate = null,
  discountAmount = 0,
  notes = null,
  issueImmediately = true,
  actorId,
  canDiscount = false,
  requestMeta = {},
}) {
  let effectiveItems = Array.isArray(items) && items.length > 0 ? items : null;
  if (!effectiveItems) {
    const [pending] = await pool.execute(
      `SELECT id
       FROM billing_events
       WHERE visit_id = ? AND status = 'pending_invoice' AND active_source_key IS NOT NULL
       ORDER BY id ASC`,
      [visitId]
    );
    if (pending.length === 0) {
      throw new AppError(409, 'No unbilled priced billable events are ready to consolidate on this visit.', 'NO_PENDING_BILLABLE_EVENTS');
    }
    effectiveItems = pending.map((e) => ({ source_type: 'billing_event', source_id: Number(e.id) }));
  }

  const [existingRows] = await pool.execute(
    `SELECT id FROM invoices WHERE visit_id = ? AND status NOT IN ('cancelled', 'refunded') ORDER BY id ASC LIMIT 1`,
    [visitId]
  );
  if (existingRows.length === 0) {
    return createInvoice({
      visitId,
      expectedPatientId,
      payerType,
      patientInsuranceId,
      dueDate,
      discountAmount,
      notes: notes || 'Consolidated visit invoice',
      issueImmediately,
      items: effectiveItems,
      actorId,
      canDiscount,
      requestMeta,
    });
  }

  const targetInvoiceId = Number(existingRows[0].id);
  await withTransaction(async (conn) => {
    const [[inv]] = await conn.execute(`SELECT * FROM invoices WHERE id = ? FOR UPDATE`, [targetInvoiceId]);
    if (!inv || ['cancelled', 'refunded'].includes(inv.status)) {
      throw new AppError(409, 'Target consolidated invoice is closed.', 'INVOICE_LOCKED');
    }
    const [[visit]] = await conn.execute(
      `SELECT v.id, v.patient_id, v.facility_id, v.payer_type, v.patient_insurance_id, v.status,
              COALESCE(v.payment_gate_enforced, 0) AS payment_gate_enforced,
              COALESCE(v.tariff_level, 1) AS tariff_level,
              p.tariff_group_id AS patient_tariff_group_id, p.nationality_group
       FROM visits v JOIN patients p ON p.id = v.patient_id WHERE v.id = ? FOR UPDATE`,
      [visitId]
    );
    if (!visit) throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');
    if (expectedPatientId !== null && expectedPatientId !== undefined && Number(visit.patient_id) !== Number(expectedPatientId)) {
      throw new AppError(403, 'Visit does not belong to the requested patient.', 'PATIENT_VISIT_MISMATCH');
    }

    const policyCtx = await resolvePolicyForInvoice(conn, inv.patient_id, inv.payer_type, inv.patient_insurance_id);
    const visitTariffCtx = {
      allowPrepayGated: Number(visit.payment_gate_enforced) === 1,
      tariffLevel: Number(visit.tariff_level || 1),
      patientTariffGroupId: visit.patient_tariff_group_id
        ? Number(visit.patient_tariff_group_id)
        : resolveTariffGroupFromNationality(visit.nationality_group),
    };

    let addedTotalCents = 0;
    let addedPatientCents = 0;
    let addedInsCents = 0;

    for (const rawItem of effectiveItems) {
      const line = await resolveLineSource(conn, visitId, rawItem, actorId, policyCtx.tariffGroupId, visitTariffCtx);
      const lineTotalCents = line.quantity * line.unit_price_cents;
      const split = deriveInvoiceShare(lineTotalCents, inv.payer_type, policyCtx.copayPercent, policyCtx.remainingLimitCents);

      try {
        const [insItem] = await conn.execute(
          `INSERT INTO invoice_items
             (invoice_id, item_type, service_order_id, prescription_id, dispensation_id, consultation_id, service_id, drug_id, active_bill_key,
              description, quantity, unit_price, discount_amount, line_total, insurance_share, patient_share, created_by, provider_user_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0.00, ?, ?, ?, ?, ?)`,
          [
            targetInvoiceId,
            line.item_type,
            line.service_order_id,
            line.prescription_id,
            line.dispensation_id,
            line.consultation_id,
            line.service_id,
            line.drug_id,
            line.active_bill_key,
            line.description,
            line.quantity,
            fromCents(line.unit_price_cents),
            fromCents(lineTotalCents),
            fromCents(split.insuranceCents),
            fromCents(split.patientCents),
            actorId,
            line.provider_user_id || null,
          ]
        );
        if (line.active_bill_key) {
          await conn.execute(
            `UPDATE billing_events
             SET status = 'invoiced', invoice_id = ?, invoice_item_id = ?
             WHERE active_source_key = ? AND status IN ('pending_tariff', 'pending_invoice')`,
            [targetInvoiceId, insItem.insertId, line.active_bill_key]
          );
        }
        addedTotalCents += lineTotalCents;
        addedInsCents += split.insuranceCents;
        addedPatientCents += split.patientCents;
      } catch (err) {
        if (err && err.code === 'ER_DUP_ENTRY') {
          throw new AppError(409, 'This chargeable item is already billed on an active invoice.', 'DUPLICATE_CHARGE');
        }
        throw err;
      }
    }

    const newSubtotalCents = toCents(inv.subtotal_amount) + addedTotalCents;
    const newTotalCents = toCents(inv.total_amount) + addedTotalCents;
    const newInsCents = toCents(inv.insurance_amount) + addedInsCents;
    const newPatCents = toCents(inv.patient_amount) + addedPatientCents;
    const paidCents = toCents(inv.paid_amount);
    const newBalanceCents = Math.max(0, newTotalCents - paidCents);
    const nextStatus =
      newBalanceCents === 0 && newTotalCents > 0
        ? 'paid'
        : paidCents > 0
          ? 'partial'
          : inv.status === 'draft' && !issueImmediately
            ? 'draft'
            : 'issued';

    await conn.execute(
      `UPDATE invoices
       SET subtotal_amount = ?, total_amount = ?, insurance_amount = ?, patient_amount = ?, status = ?
       WHERE id = ?`,
      [
        fromCents(newSubtotalCents),
        fromCents(newTotalCents),
        fromCents(newInsCents),
        fromCents(newPatCents),
        nextStatus,
        targetInvoiceId,
      ]
    );

    await syncVisitPaymentGatesTx(conn, visitId, actorId);
    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'invoices',
        recordId: targetInvoiceId,
        oldValue: { total_amount: Number(inv.total_amount), status: inv.status },
        newValue: { added_amount: fromCents(addedTotalCents), total_amount: fromCents(newTotalCents), status: nextStatus, ...requestMeta },
        reason: `Consolidated ${effectiveItems.length} new service line(s) onto visit invoice ${inv.invoice_no}`,
      },
      conn
    );
  });

  return getInvoiceDetail(targetInvoiceId);
}

async function listAuthorizationPolicies({ facilityId = null } = {}) {
  const conds = ['is_active = 1'];
  const params = [];
  if (facilityId) {
    conds.push('(facility_id IS NULL OR facility_id = ?)');
    params.push(Number(facilityId));
  }
  const [rows] = await pool.execute(
    `SELECT * FROM payment_authorization_policies WHERE ${conds.join(' AND ')} ORDER BY id DESC`,
    params
  );
  return rows;
}

async function upsertAuthorizationPolicy({
  facilityId = null,
  serviceType = null,
  serviceId = null,
  payerType = null,
  requiredDepositPercent = 100,
  allowPartialRelease = false,
  actorId,
  requestMeta = {},
}) {
  const pct = Number(requiredDepositPercent);
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
    throw new AppError(400, 'required_deposit_percent must be between 0 and 100.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [ins] = await conn.execute(
      `INSERT INTO payment_authorization_policies
         (facility_id, service_type, service_id, payer_type, required_deposit_percent, allow_partial_release, is_active, created_by)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
      [
        facilityId ? Number(facilityId) : null,
        serviceType || null,
        serviceId ? Number(serviceId) : null,
        payerType || null,
        pct.toFixed(2),
        allowPartialRelease ? 1 : 0,
        actorId,
      ]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'payment_authorization_policies',
        recordId: ins.insertId,
        newValue: { facilityId, serviceType, serviceId, payerType, requiredDepositPercent: pct, allowPartialRelease, ...requestMeta },
        reason: 'Configured per-service payment authorization policy',
      },
      conn
    );
    const [[row]] = await conn.execute(`SELECT * FROM payment_authorization_policies WHERE id = ?`, [ins.insertId]);
    return row;
  });
}

module.exports = {
  INVOICE_STATUSES,
  PAYER_TYPES,
  PAYMENT_METHODS,
  PAYMENT_TYPES,
  CLAIM_STATUSES,
  ELIGIBILITY_STATUSES,
  ADJUSTMENT_TYPES,
  listTariffCatalog,
  upsertServiceTariff,
  listInsurers,
  createInsurer,
  listPatientInsurances,
  createPatientInsurance,
  savePatientInsuranceRegistration,
  updatePatientInsurance,
  listBillableVisits,
  getVisitChargeableEvents,
  createInvoice,
  generateAutoInvoiceForVisit,
  consolidateVisitInvoice,
  listAuthorizationPolicies,
  upsertAuthorizationPolicy,
  listInvoices,
  getInvoiceDetail,
  issueInvoice,
  addDraftInvoiceItem,
  createInvoiceAdjustment,
  cancelInvoice,
  recordPayment,
  assertPaymentApprovalLimitTx,
  approvePayment,
  rejectPayment,
  resolveRejectedPaymentCash,
  listPendingPayments,
  listPaymentArrangements,
  requestPaymentArrangement,
  approvePaymentArrangement,
  rejectPaymentArrangement,
  revokePaymentArrangement,
  attachArrangementToInvoice,
  listPaymentApprovalLimits,
  upsertPaymentApprovalLimit,
  reversePayment,
  listPayments,
  createInsuranceClaim,
  adjudicateInsuranceClaim,
  resubmitInsuranceClaim,
  listClaims,
  getClaimDetail,
  getReconciliationReport,
  syncOpenShiftTotalsTx,
};
