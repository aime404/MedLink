const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const { toCents, fromCents, formatDateOnly } = require('../utils/money');

const SCHEME_TYPES = ['public', 'cbhi', 'private', 'employer', 'travel', 'institutional', 'other'];
const PLAN_APPROVAL_STATUSES = ['draft', 'approved', 'inactive'];
const COVERAGE_TYPES = ['percentage', 'fixed_benefit'];
const RULE_CATEGORIES = ['all', 'consultation', 'lab', 'imaging', 'pharmacy', 'procedure', 'hospitalization', 'nursing', 'service'];
const RELATIONSHIPS = ['self', 'spouse', 'child', 'dependant', 'parent', 'other'];
const PREAUTH_STATUSES = ['not_required', 'pending', 'approved', 'rejected'];

/**
 * Authoritative Rwanda health-insurance regulatory reference (distinguished explicitly from
 * facility-specific negotiated contracts, which must be configured by authorized staff).
 */
function getRegulatoryFrameworkSummary() {
  return [
    {
      code: 'RSSB_RAMA',
      name: 'RSSB Medical Scheme (formerly RAMA)',
      authority: 'Rwanda Social Security Board (RSSB)',
      verified_statutory_summary: 'Formal sector scheme (7.5% employer + 7.5% employee contribution); baseline 85% RSSB / 15% patient copay on eligible covered benefits at accredited providers.',
      contract_status: 'Facility contract & service exclusions require facility configuration',
    },
    {
      code: 'CBHI_MUTUELLE',
      name: 'CBHI / Mutuelle de Santé',
      authority: 'Rwanda Social Security Board (RSSB) / MINISANTE',
      verified_statutory_summary: 'Household-tiered scheme requiring sequential public referral (Health Center -> District/Provincial Hospital -> Referral Hospital) with applicable ticket modérateur by facility tier.',
      contract_status: 'Referral & ticket modérateur rules depend on facility tier configuration',
    },
    {
      code: 'BNR_REGULATION',
      name: 'BNR Health Insurance Supervision (Law No 030/2021)',
      authority: 'National Bank of Rwanda (BNR)',
      verified_statutory_summary: 'Private insurers subject to BNR regulation: complete claims settled within 30 days; written rejection/partial-decision reasons required within 10 working days; approved claims do not constitute collected cash until reimbursed.',
      contract_status: 'Private contracts (e.g. Sanlam, Britam, Prime, Radiant) must be configured per plan',
    },
  ];
}

async function listInsuranceCatalog({ activeOnly = false } = {}) {
  const insWhere = activeOnly ? 'WHERE i.is_active = 1' : '';
  const [insurers] = await pool.execute(
    `SELECT
       i.*, tg.code AS tariff_group_code, tg.name AS tariff_group_name
     FROM insurers i
     LEFT JOIN tariff_groups tg ON tg.id = i.tariff_group_id
     ${insWhere}
     ORDER BY i.is_active DESC, i.name ASC`
  );

  const planWhere = activeOnly ? 'WHERE ip.is_active = 1' : '';
  const [plans] = await pool.execute(
    `SELECT ip.*, ins.name AS insurer_name
     FROM insurance_plans ip
     INNER JOIN insurers ins ON ins.id = ip.insurer_id
     ${planWhere}
     ORDER BY ip.insurer_id ASC, ip.plan_name ASC`
  );

  const ruleWhere = activeOnly ? 'WHERE r.is_active = 1' : '';
  const [rules] = await pool.execute(
    `SELECT
       r.*,
       s.name AS service_name,
       d.name AS drug_name
     FROM insurance_coverage_rules r
     LEFT JOIN services s ON s.id = r.service_id
     LEFT JOIN drugs d ON d.id = r.drug_id
     ${ruleWhere}
     ORDER BY r.plan_id ASC, r.priority ASC, r.id ASC`
  );

  const rulesByPlan = new Map();
  for (const r of rules) {
    const pid = Number(r.plan_id);
    if (!rulesByPlan.has(pid)) rulesByPlan.set(pid, []);
    rulesByPlan.get(pid).push({
      id: Number(r.id),
      plan_id: pid,
      rule_code: r.rule_code || null,
      item_category: r.item_category,
      service_id: r.service_id ? Number(r.service_id) : null,
      service_name: r.service_name || null,
      drug_id: r.drug_id ? Number(r.drug_id) : null,
      drug_name: r.drug_name || null,
      is_excluded: Boolean(Number(r.is_excluded) === 1),
      coverage_type: r.coverage_type || 'percentage',
      coverage_percent: r.coverage_percent !== null ? Number(r.coverage_percent) : null,
      copay_percent: r.copay_percent !== null ? Number(r.copay_percent) : null,
      fixed_benefit_amount: r.fixed_benefit_amount !== null ? Number(r.fixed_benefit_amount) : null,
      negotiated_tariff: r.negotiated_tariff !== null ? Number(r.negotiated_tariff) : null,
      per_service_limit: r.per_service_limit !== null ? Number(r.per_service_limit) : null,
      requires_preauthorization: Boolean(Number(r.requires_preauthorization) === 1),
      effective_from: formatDateOnly(r.effective_from),
      effective_to: formatDateOnly(r.effective_to),
      priority: Number(r.priority || 100),
      is_active: Boolean(Number(r.is_active) === 1),
      notes: r.notes || null,
    });
  }

  const plansByInsurer = new Map();
  for (const p of plans) {
    const iid = Number(p.insurer_id);
    if (!plansByInsurer.has(iid)) plansByInsurer.set(iid, []);
    plansByInsurer.get(iid).push({
      id: Number(p.id),
      insurer_id: iid,
      insurer_name: p.insurer_name,
      plan_code: p.plan_code,
      plan_name: p.plan_name,
      scheme_category: p.scheme_category || null,
      default_copay_percent: Number(p.default_copay_percent || 0),
      annual_limit: p.annual_limit !== null ? Number(p.annual_limit) : null,
      per_visit_limit: p.per_visit_limit !== null ? Number(p.per_visit_limit) : null,
      deductible_amount: Number(p.deductible_amount || 0),
      requires_preauthorization: Boolean(Number(p.requires_preauthorization) === 1),
      preauth_threshold_amount: p.preauth_threshold_amount !== null ? Number(p.preauth_threshold_amount) : null,
      effective_from: formatDateOnly(p.effective_from),
      effective_to: formatDateOnly(p.effective_to),
      approval_status: p.approval_status || 'approved',
      authoritative_source: p.authoritative_source || null,
      version: Number(p.version || 1),
      is_active: Boolean(Number(p.is_active) === 1),
      rules: rulesByPlan.get(Number(p.id)) || [],
    });
  }

  return {
    regulatory_reference: getRegulatoryFrameworkSummary(),
    insurers: insurers.map((i) => ({
      id: Number(i.id),
      code: i.code || null,
      name: i.name,
      scheme_type: i.scheme_type || 'private',
      tariff_group_id: Number(i.tariff_group_id),
      tariff_group_code: i.tariff_group_code || null,
      tariff_group_name: i.tariff_group_name || null,
      copay_percent: Number(i.copay_percent || 0),
      requires_preauth_over_amount: i.requires_preauth_over_amount !== null ? Number(i.requires_preauth_over_amount) : null,
      contact_phone: i.contact_phone || null,
      contact_email: i.contact_email || null,
      contract_ref: i.contract_ref || null,
      contract_start: formatDateOnly(i.contract_start),
      contract_end: formatDateOnly(i.contract_end),
      authoritative_source: i.authoritative_source || null,
      is_active: Boolean(Number(i.is_active) === 1),
      plans: plansByInsurer.get(Number(i.id)) || [],
    })),
  };
}

async function createPlan({
  insurerId,
  planCode,
  planName,
  schemeCategory = null,
  defaultCopayPercent = 0,
  annualLimit = null,
  perVisitLimit = null,
  deductibleAmount = 0,
  requiresPreauthorization = false,
  preauthThresholdAmount = null,
  effectiveFrom = null,
  effectiveTo = null,
  authoritativeSource = null,
  actorId,
  requestMeta = {},
}) {
  const newId = await withTransaction(async (conn) => {
    const [insRows] = await conn.execute(`SELECT id, name FROM insurers WHERE id = ? LIMIT 1`, [insurerId]);
    if (insRows.length === 0) throw new AppError(404, 'Insurance provider not found.', 'INSURER_NOT_FOUND');

    const [dup] = await conn.execute(
      `SELECT id FROM insurance_plans WHERE insurer_id = ? AND plan_code = ? LIMIT 1`,
      [insurerId, planCode]
    );
    if (dup.length > 0) throw new AppError(409, `Plan code "${planCode}" already exists for this insurer.`, 'DUPLICATE_PLAN_CODE');

    const [ins] = await conn.execute(
      `INSERT INTO insurance_plans
         (insurer_id, plan_code, plan_name, scheme_category, default_copay_percent,
          annual_limit, per_visit_limit, deductible_amount, requires_preauthorization,
          preauth_threshold_amount, effective_from, effective_to, approval_status, authoritative_source, version, is_active, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, 1, 1, ?)`,
      [
        insurerId,
        planCode,
        planName,
        schemeCategory,
        Number(defaultCopayPercent || 0),
        annualLimit,
        perVisitLimit,
        Number(deductibleAmount || 0),
        requiresPreauthorization ? 1 : 0,
        preauthThresholdAmount,
        effectiveFrom,
        effectiveTo,
        authoritativeSource,
        actorId,
      ]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'insurance_plans',
        recordId: ins.insertId,
        newValue: {
          insurer_id: insurerId,
          plan_code: planCode,
          plan_name: planName,
          default_copay_percent: Number(defaultCopayPercent || 0),
          annual_limit: annualLimit,
          per_visit_limit: perVisitLimit,
          deductible_amount: Number(deductibleAmount || 0),
          ...requestMeta,
        },
        reason: `Configured insurance plan "${planName}" (${planCode})`,
      },
      conn
    );

    return ins.insertId;
  });

  const { insurers } = await listInsuranceCatalog();
  for (const ins of insurers) {
    const p = ins.plans.find((pl) => pl.id === Number(newId));
    if (p) return p;
  }
  return null;
}

async function createCoverageRule({
  planId,
  ruleCode = null,
  itemCategory = 'all',
  serviceId = null,
  drugId = null,
  isExcluded = false,
  coverageType = 'percentage',
  coveragePercent = null,
  copayPercent = null,
  fixedBenefitAmount = null,
  negotiatedTariff = null,
  perServiceLimit = null,
  requiresPreauthorization = false,
  effectiveFrom = null,
  effectiveTo = null,
  priority = 100,
  notes = null,
  actorId,
  requestMeta = {},
}) {
  const newId = await withTransaction(async (conn) => {
    const [pRows] = await conn.execute(`SELECT id, plan_name FROM insurance_plans WHERE id = ? LIMIT 1`, [planId]);
    if (pRows.length === 0) throw new AppError(404, 'Insurance plan not found.', 'PLAN_NOT_FOUND');

    let finalCopay = copayPercent;
    let finalCovPct = coveragePercent;
    if (!isExcluded && coverageType === 'percentage') {
      if (finalCovPct !== null && finalCopay === null) {
        finalCopay = Math.max(0, 100 - Number(finalCovPct));
      } else if (finalCopay !== null && finalCovPct === null) {
        finalCovPct = Math.max(0, 100 - Number(finalCopay));
      }
    }

    const [ins] = await conn.execute(
      `INSERT INTO insurance_coverage_rules
         (plan_id, rule_code, item_category, service_id, drug_id, is_excluded,
          coverage_type, coverage_percent, copay_percent, fixed_benefit_amount,
          negotiated_tariff, per_service_limit, requires_preauthorization,
          effective_from, effective_to, priority, is_active, notes, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [
        planId,
        ruleCode,
        itemCategory,
        serviceId,
        drugId,
        isExcluded ? 1 : 0,
        coverageType,
        finalCovPct,
        finalCopay,
        fixedBenefitAmount,
        negotiatedTariff,
        perServiceLimit,
        requiresPreauthorization ? 1 : 0,
        effectiveFrom,
        effectiveTo,
        Number(priority || 100),
        notes,
        actorId,
      ]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'insurance_coverage_rules',
        recordId: ins.insertId,
        newValue: {
          plan_id: planId,
          item_category: itemCategory,
          service_id: serviceId,
          drug_id: drugId,
          is_excluded: isExcluded,
          coverage_type: coverageType,
          coverage_percent: finalCovPct,
          fixed_benefit_amount: fixedBenefitAmount,
          per_service_limit: perServiceLimit,
          requires_preauthorization: requiresPreauthorization,
          ...requestMeta,
        },
        reason: `Added coverage rule on plan #${planId}`,
      },
      conn
    );

    return ins.insertId;
  });

  const { insurers } = await listInsuranceCatalog();
  for (const ins of insurers) {
    for (const pl of ins.plans) {
      const r = pl.rules.find((x) => x.id === Number(newId));
      if (r) return r;
    }
  }
  return null;
}

/**
 * Pure deterministic rules evaluator (integer-cent arithmetic only).
 * Supports service/drug overrides > category rules > plan defaults, exclusions,
 * fixed benefits, per-service ceilings, deductibles, per-visit limits, and policy limits.
 */
function evaluateCoverageLines({
  payerType = 'self_pay',
  policy = null,
  plan = null,
  rules = [],
  lines = [],
  eligibilityStatus = 'verified',
  preauthStatus = 'not_required',
}) {
  const isInsuredPayer = ['insurance', 'shared_payment'].includes(payerType);
  const serviceDate = new Date().toISOString().slice(0, 10);

  if (!isInsuredPayer || !policy) {
    let grossTotalCents = 0;
    const evaluated = lines.map((l) => {
      const grossCents = toCents(l.line_total ?? (Number(l.quantity || 1) * Number(l.unit_price || 0)));
      grossTotalCents += grossCents;
      return {
        ...l,
        gross_amount: fromCents(grossCents),
        eligible_amount: 0,
        insurance_share: 0,
        patient_share: fromCents(grossCents),
        uncovered_amount: payerType === 'self_pay' ? 0 : fromCents(grossCents),
        is_excluded: false,
        preauth_required: false,
        rule_applied: null,
      };
    });
    return {
      is_estimate_only: false,
      coverage_state: payerType === 'self_pay' ? 'self_pay' : payerType,
      gross_total: fromCents(grossTotalCents),
      eligible_total: 0,
      insurance_total: 0,
      patient_total: fromCents(grossTotalCents),
      uncovered_total: 0,
      preauth_required: false,
      lines: evaluated,
    };
  }

  // Active effective rules sorted by specificity: exact service/drug > category > all, then priority ASC
  const activeRules = (rules || [])
    .filter((r) => {
      if (r.is_active === false || Number(r.is_active) === 0) return false;
      const rf = formatDateOnly(r.effective_from);
      const rt = formatDateOnly(r.effective_to);
      if (rf && rf > serviceDate) return false;
      if (rt && rt < serviceDate) return false;
      return true;
    })
    .sort((a, b) => {
      const specA = a.service_id || a.drug_id ? 0 : a.item_category !== 'all' ? 1 : 2;
      const specB = b.service_id || b.drug_id ? 0 : b.item_category !== 'all' ? 1 : 2;
      if (specA !== specB) return specA - specB;
      return Number(a.priority || 100) - Number(b.priority || 100);
    });

  const defaultCopayPct = plan?.default_copay_percent ?? policy.copay_percent ?? 0;
  let deductibleRemainingCents = toCents(plan?.deductible_amount || 0);
  let remainingPerVisitCents =
    plan?.per_visit_limit !== null && plan?.per_visit_limit !== undefined
      ? toCents(plan.per_visit_limit)
      : null;
  let remainingPolicyLimitCents =
    policy.amount_limit !== null && policy.amount_limit !== undefined
      ? toCents(policy.amount_limit)
      : plan?.annual_limit !== null && plan?.annual_limit !== undefined
        ? toCents(plan.annual_limit)
        : null;

  let grossTotalCents = 0;
  let eligibleTotalCents = 0;
  let insuranceTotalCents = 0;
  let patientTotalCents = 0;
  let uncoveredTotalCents = 0;
  let anyPreauthRequired = Boolean(plan?.requires_preauthorization);

  const preauthThresholdCents =
    plan?.preauth_threshold_amount !== null && plan?.preauth_threshold_amount !== undefined
      ? toCents(plan.preauth_threshold_amount)
      : policy.requires_preauth_over_amount !== null && policy.requires_preauth_over_amount !== undefined
        ? toCents(policy.requires_preauth_over_amount)
        : null;

  const evaluatedLines = lines.map((l) => {
    const qty = Math.max(1, Number(l.quantity || 1));
    const unitPriceCents = toCents(l.unit_price || 0);
    const grossCents = toCents(l.line_total ?? fromCents(qty * unitPriceCents));
    grossTotalCents += grossCents;

    const matchRule =
      activeRules.find((r) => l.service_id && Number(r.service_id) === Number(l.service_id)) ||
      activeRules.find((r) => l.drug_id && Number(r.drug_id) === Number(l.drug_id)) ||
      activeRules.find((r) => !r.service_id && !r.drug_id && r.item_category === l.item_type) ||
      activeRules.find((r) => !r.service_id && !r.drug_id && r.item_category === 'all') ||
      null;

    if (matchRule && Boolean(Number(matchRule.is_excluded) === 1 || matchRule.is_excluded === true)) {
      uncoveredTotalCents += grossCents;
      patientTotalCents += grossCents;
      return {
        ...l,
        gross_amount: fromCents(grossCents),
        eligible_amount: 0,
        insurance_share: 0,
        patient_share: fromCents(grossCents),
        uncovered_amount: fromCents(grossCents),
        is_excluded: true,
        preauth_required: false,
        rule_applied: matchRule.rule_code || `Rule #${matchRule.id} (Excluded)`,
      };
    }

    if (matchRule?.requires_preauthorization) anyPreauthRequired = true;

    // Eligible tariff base (respect negotiated_tariff cap if configured on rule)
    let eligibleCents = grossCents;
    if (matchRule?.negotiated_tariff !== null && matchRule?.negotiated_tariff !== undefined && Number(matchRule.negotiated_tariff) > 0) {
      const capTotal = toCents(matchRule.negotiated_tariff) * qty;
      eligibleCents = Math.min(grossCents, capTotal);
    }

    // Apply deductible first
    let afterDeductibleCents = eligibleCents;
    if (deductibleRemainingCents > 0) {
      const dedUsed = Math.min(deductibleRemainingCents, afterDeductibleCents);
      deductibleRemainingCents -= dedUsed;
      afterDeductibleCents -= dedUsed;
    }

    let rawInsCents = 0;
    if (matchRule && matchRule.coverage_type === 'fixed_benefit' && matchRule.fixed_benefit_amount !== null) {
      const fixedTotal = toCents(matchRule.fixed_benefit_amount) * qty;
      rawInsCents = Math.min(afterDeductibleCents, fixedTotal);
    } else {
      const copayPct =
        matchRule && matchRule.copay_percent !== null && matchRule.copay_percent !== undefined
          ? Number(matchRule.copay_percent)
          : matchRule && matchRule.coverage_percent !== null && matchRule.coverage_percent !== undefined
            ? Math.max(0, 100 - Number(matchRule.coverage_percent))
            : Number(defaultCopayPct || 0);
      const safeCopay = Math.min(100, Math.max(0, copayPct));
      const rawPatientCents = Math.round((afterDeductibleCents * safeCopay) / 100);
      rawInsCents = Math.max(0, afterDeductibleCents - rawPatientCents);
    }

    if (matchRule?.per_service_limit !== null && matchRule?.per_service_limit !== undefined) {
      rawInsCents = Math.min(rawInsCents, toCents(matchRule.per_service_limit));
    }
    if (remainingPerVisitCents !== null) {
      rawInsCents = Math.min(rawInsCents, Math.max(0, remainingPerVisitCents));
      remainingPerVisitCents -= rawInsCents;
    }
    if (remainingPolicyLimitCents !== null) {
      rawInsCents = Math.min(rawInsCents, Math.max(0, remainingPolicyLimitCents));
      remainingPolicyLimitCents -= rawInsCents;
    }

    const uncoveredLineCents = Math.max(0, grossCents - eligibleCents);
    const patLineCents = Math.max(0, grossCents - rawInsCents);

    eligibleTotalCents += eligibleCents;
    insuranceTotalCents += rawInsCents;
    patientTotalCents += patLineCents;
    uncoveredTotalCents += uncoveredLineCents;

    return {
      ...l,
      gross_amount: fromCents(grossCents),
      eligible_amount: fromCents(eligibleCents),
      insurance_share: fromCents(rawInsCents),
      patient_share: fromCents(patLineCents),
      uncovered_amount: fromCents(uncoveredLineCents),
      is_excluded: false,
      preauth_required: Boolean(matchRule?.requires_preauthorization),
      rule_applied: matchRule ? matchRule.rule_code || `Rule #${matchRule.id}` : 'Plan Default Copay',
    };
  });

  if (preauthThresholdCents !== null && grossTotalCents > preauthThresholdCents) {
    anyPreauthRequired = true;
  }

  const isVerified = eligibilityStatus === 'verified';
  const isPreauthBlocked = anyPreauthRequired && preauthStatus !== 'approved';
  const coverageState = !isVerified
    ? 'coverage_estimate_eligibility_pending'
    : isPreauthBlocked
      ? 'authorization_pending'
      : 'eligibility_confirmed';

  return {
    is_estimate_only: !isVerified || isPreauthBlocked,
    coverage_state: coverageState,
    eligibility_status: eligibilityStatus,
    preauth_required: anyPreauthRequired,
    preauth_status: preauthStatus,
    gross_total: fromCents(grossTotalCents),
    eligible_total: fromCents(eligibleTotalCents),
    insurance_total: fromCents(insuranceTotalCents),
    patient_total: fromCents(patientTotalCents),
    uncovered_total: fromCents(uncoveredTotalCents),
    remaining_policy_limit: remainingPolicyLimitCents !== null ? fromCents(remainingPolicyLimitCents) : null,
    lines: evaluatedLines,
  };
}

/**
 * Captures immutable visit-time insurance snapshot without allowing future profile edits
 * to rewrite historical visits or invoices (6H §4).
 */
async function captureVisitInsuranceSnapshotTx(conn, {
  visitId,
  patientId,
  patientInsuranceId,
  actorId,
  verificationEvidenceRef = null,
}) {
  if (!visitId || !patientId || !patientInsuranceId) return null;

  const [rows] = await conn.execute(
    `SELECT
       pi.*,
       ins.name AS insurer_name,
       ins.copay_percent AS insurer_copay,
       ip.plan_name,
       ip.default_copay_percent AS plan_copay,
       ip.annual_limit AS plan_annual_limit,
       ip.per_visit_limit AS plan_visit_limit,
       ip.deductible_amount AS plan_deductible
     FROM patient_insurances pi
     INNER JOIN insurers ins ON ins.id = pi.insurer_id
     LEFT JOIN insurance_plans ip ON ip.id = pi.plan_id
     WHERE pi.id = ?
     LIMIT 1`,
    [patientInsuranceId]
  );
  if (rows.length === 0) return null;
  const p = rows[0];
  if (Number(p.patient_id) !== Number(patientId)) {
    throw new AppError(403, 'Insurance policy does not belong to this patient.', 'PATIENT_POLICY_MISMATCH');
  }

  let rules = [];
  if (p.plan_id) {
    const [rRows] = await conn.execute(
      `SELECT id, rule_code, item_category, service_id, drug_id, is_excluded, coverage_type,
              coverage_percent, copay_percent, fixed_benefit_amount, negotiated_tariff,
              per_service_limit, requires_preauthorization, effective_from, effective_to, priority, is_active
       FROM insurance_coverage_rules
       WHERE plan_id = ? AND is_active = 1
       ORDER BY priority ASC, id ASC`,
      [p.plan_id]
    );
    rules = rRows;
  }

  const copaySnap = p.plan_copay !== null && p.plan_copay !== undefined
    ? Number(p.plan_copay)
    : Number(p.insurer_copay || 0);
  const annualLimitSnap = p.amount_limit !== null && p.amount_limit !== undefined
    ? Number(p.amount_limit)
    : p.plan_annual_limit !== null && p.plan_annual_limit !== undefined
      ? Number(p.plan_annual_limit)
      : null;

  await conn.execute(
    `INSERT INTO visit_insurance_snapshots
       (visit_id, patient_id, patient_insurance_id, insurer_id, insurer_name, plan_id, plan_name,
        card_number, policy_number, principal_member_number, relationship_to_principal, dependant_number,
        eligibility_status, preauth_status, preauth_reference, copay_percent_snapshot,
        annual_limit_snapshot, per_visit_limit_snapshot, deductible_snapshot,
        coverage_rules_snapshot_json, verification_evidence_ref, verified_by, verified_at, effective_date)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURDATE())
     ON DUPLICATE KEY UPDATE
       patient_insurance_id = VALUES(patient_insurance_id),
       insurer_id = VALUES(insurer_id),
       insurer_name = VALUES(insurer_name),
       plan_id = VALUES(plan_id),
       plan_name = VALUES(plan_name),
       card_number = VALUES(card_number),
       policy_number = VALUES(policy_number),
       principal_member_number = VALUES(principal_member_number),
       relationship_to_principal = VALUES(relationship_to_principal),
       dependant_number = VALUES(dependant_number),
       eligibility_status = VALUES(eligibility_status),
       preauth_status = VALUES(preauth_status),
       preauth_reference = VALUES(preauth_reference),
       copay_percent_snapshot = VALUES(copay_percent_snapshot),
       annual_limit_snapshot = VALUES(annual_limit_snapshot),
       per_visit_limit_snapshot = VALUES(per_visit_limit_snapshot),
       deductible_snapshot = VALUES(deductible_snapshot),
       coverage_rules_snapshot_json = VALUES(coverage_rules_snapshot_json),
       verification_evidence_ref = COALESCE(VALUES(verification_evidence_ref), verification_evidence_ref),
       verified_by = VALUES(verified_by),
       verified_at = VALUES(verified_at)`,
    [
      visitId,
      patientId,
      patientInsuranceId,
      p.insurer_id,
      p.insurer_name,
      p.plan_id || null,
      p.plan_name || null,
      p.card_number || null,
      p.policy_number || null,
      p.principal_member_number || null,
      p.relationship_to_principal || 'self',
      p.dependant_number || null,
      p.eligibility_status || 'pending',
      p.preauth_status || 'not_required',
      p.preauth_reference || null,
      copaySnap,
      annualLimitSnap,
      p.plan_visit_limit !== null && p.plan_visit_limit !== undefined ? Number(p.plan_visit_limit) : null,
      Number(p.plan_deductible || 0),
      JSON.stringify(rules),
      verificationEvidenceRef || p.supporting_doc_ref || null,
      p.eligibility_status === 'verified' ? (p.verified_by || actorId) : null,
      p.eligibility_status === 'verified' ? (p.verified_at || new Date()) : null,
    ]
  );

  return {
    visit_id: Number(visitId),
    patient_insurance_id: Number(patientInsuranceId),
    insurer_name: p.insurer_name,
    plan_name: p.plan_name || null,
    principal_member_number: p.principal_member_number || null,
    eligibility_status: p.eligibility_status || 'pending',
    copay_percent_snapshot: copaySnap,
  };
}

/**
 * Reception / Insurance Officer confirm or update a visit's payer & insurance arrangement safely
 * before invoices are settled (never mutating issued invoices!).
 */
async function confirmVisitInsurance({
  visitId,
  payerType,
  patientInsuranceId = null,
  verificationEvidenceRef = null,
  actorId,
  requestMeta = {},
}) {
  const result = await withTransaction(async (conn) => {
    const [vRows] = await conn.execute(
      `SELECT id, patient_id, payer_type, patient_insurance_id, status FROM visits WHERE id = ? FOR UPDATE`,
      [visitId]
    );
    if (vRows.length === 0) throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');
    const visit = vRows[0];
    if (visit.status === 'cancelled') throw new AppError(409, 'Cannot update cancelled visit.', 'VISIT_CANCELLED');

    const [issuedRows] = await conn.execute(
      `SELECT id FROM invoices WHERE visit_id = ? AND status NOT IN ('draft', 'cancelled') LIMIT 1`,
      [visitId]
    );
    if (issuedRows.length > 0) {
      throw new AppError(
        409,
        'Cannot overwrite historical visit insurance after an invoice has already been issued. Use authorized adjustments or a new visit.',
        'VISIT_INSURANCE_LOCKED'
      );
    }

    await conn.execute(
      `UPDATE visits SET payer_type = ?, patient_insurance_id = ? WHERE id = ?`,
      [payerType, patientInsuranceId || null, visitId]
    );

    let snapshot = null;
    if (['insurance', 'shared_payment'].includes(payerType) && patientInsuranceId) {
      snapshot = await captureVisitInsuranceSnapshotTx(conn, {
        visitId,
        patientId: Number(visit.patient_id),
        patientInsuranceId,
        actorId,
        verificationEvidenceRef,
      });
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'visits',
        recordId: visitId,
        oldValue: { payer_type: visit.payer_type, patient_insurance_id: visit.patient_insurance_id },
        newValue: { payer_type: payerType, patient_insurance_id: patientInsuranceId || null, ...requestMeta },
        reason: 'Confirmed visit payer & captured insurance snapshot',
      },
      conn
    );

    return {
      visit_id: Number(visitId),
      payer_type: payerType,
      patient_insurance_id: patientInsuranceId ? Number(patientInsuranceId) : null,
      snapshot,
    };
  });

  return result;
}

/**
 * Estimates visit billing + coverage split BEFORE invoicing (Patient Financial Transparency §12).
 */
async function previewVisitCoverageEstimate(visitId) {
  const [[visit]] = await pool.execute(
    `SELECT v.*, p.patient_no, p.full_name AS patient_name
     FROM visits v
     INNER JOIN patients p ON p.id = v.patient_id
     WHERE v.id = ?
     LIMIT 1`,
    [visitId]
  );
  if (!visit) throw new AppError(404, 'Visit not found.', 'VISIT_NOT_FOUND');

  const [eventRows] = await pool.execute(
    `SELECT be.*, s.service_type
     FROM billing_events be
     LEFT JOIN services s ON s.id = be.service_id
     WHERE be.visit_id = ? AND be.status IN ('pending_tariff', 'pending_invoice')
     ORDER BY be.id ASC`,
    [visitId]
  );

  const lines = eventRows.map((e) => ({
    billing_event_id: Number(e.id),
    source_type: e.source_type,
    item_type: e.service_id
      ? (['lab', 'imaging', 'procedure', 'consultation', 'nursing', 'hospitalization'].includes(e.service_type) ? e.service_type : 'service')
      : e.drug_id ? 'pharmacy' : 'service',
    service_id: e.service_id ? Number(e.service_id) : null,
    drug_id: e.drug_id ? Number(e.drug_id) : null,
    description: e.description,
    quantity: Number(e.quantity),
    unit_price: Number(e.unit_price),
    line_total: Number(e.gross_amount),
  }));

  const [[snap]] = await pool.execute(
    `SELECT * FROM visit_insurance_snapshots WHERE visit_id = ? LIMIT 1`,
    [visitId]
  );

  let policy = null;
  let plan = null;
  let rules = [];
  let eligibilityStatus = 'pending';
  let preauthStatus = 'not_required';

  if (snap) {
    eligibilityStatus = snap.eligibility_status;
    preauthStatus = snap.preauth_status;
    policy = {
      id: Number(snap.patient_insurance_id),
      insurer_name: snap.insurer_name,
      copay_percent: Number(snap.copay_percent_snapshot || 0),
      amount_limit: snap.annual_limit_snapshot !== null ? Number(snap.annual_limit_snapshot) : null,
    };
    plan = {
      id: snap.plan_id ? Number(snap.plan_id) : null,
      plan_name: snap.plan_name,
      default_copay_percent: Number(snap.copay_percent_snapshot || 0),
      annual_limit: snap.annual_limit_snapshot !== null ? Number(snap.annual_limit_snapshot) : null,
      per_visit_limit: snap.per_visit_limit_snapshot !== null ? Number(snap.per_visit_limit_snapshot) : null,
      deductible_amount: Number(snap.deductible_snapshot || 0),
    };
    rules = snap.coverage_rules_snapshot_json ? JSON.parse(snap.coverage_rules_snapshot_json) : [];
  } else if (visit.patient_insurance_id) {
    const [[pi]] = await pool.execute(
      `SELECT pi.*, ins.copay_percent AS ins_copay, ins.name AS ins_name, ins.requires_preauth_over_amount,
              ip.default_copay_percent, ip.annual_limit, ip.per_visit_limit, ip.deductible_amount, ip.requires_preauthorization, ip.preauth_threshold_amount, ip.plan_name
       FROM patient_insurances pi
       INNER JOIN insurers ins ON ins.id = pi.insurer_id
       LEFT JOIN insurance_plans ip ON ip.id = pi.plan_id
       WHERE pi.id = ? LIMIT 1`,
      [visit.patient_insurance_id]
    );
    if (pi) {
      eligibilityStatus = pi.eligibility_status;
      preauthStatus = pi.preauth_status || 'not_required';
      policy = {
        id: Number(pi.id),
        insurer_name: pi.ins_name,
        copay_percent: Number(pi.default_copay_percent ?? pi.ins_copay ?? 0),
        amount_limit: pi.amount_limit !== null ? Number(pi.amount_limit) : null,
        requires_preauth_over_amount: pi.requires_preauth_over_amount !== null ? Number(pi.requires_preauth_over_amount) : null,
      };
      plan = pi.plan_id ? {
        id: Number(pi.plan_id),
        plan_name: pi.plan_name,
        default_copay_percent: Number(pi.default_copay_percent || 0),
        annual_limit: pi.annual_limit !== null ? Number(pi.annual_limit) : null,
        per_visit_limit: pi.per_visit_limit !== null ? Number(pi.per_visit_limit) : null,
        deductible_amount: Number(pi.deductible_amount || 0),
        requires_preauthorization: Boolean(Number(pi.requires_preauthorization) === 1),
        preauth_threshold_amount: pi.preauth_threshold_amount !== null ? Number(pi.preauth_threshold_amount) : null,
      } : null;
      if (pi.plan_id) {
        const [rRows] = await pool.execute(
          `SELECT * FROM insurance_coverage_rules WHERE plan_id = ? AND is_active = 1 ORDER BY priority ASC, id ASC`,
          [pi.plan_id]
        );
        rules = rRows;
      }
    }
  }

  const estimate = evaluateCoverageLines({
    payerType: visit.payer_type,
    policy,
    plan,
    rules,
    lines,
    eligibilityStatus,
    preauthStatus,
  });

  return {
    visit: {
      id: Number(visit.id),
      visit_no: visit.visit_no,
      patient_id: Number(visit.patient_id),
      patient_no: visit.patient_no,
      patient_name: visit.patient_name,
      payer_type: visit.payer_type,
      patient_insurance_id: visit.patient_insurance_id ? Number(visit.patient_insurance_id) : null,
    },
    snapshot: snap || null,
    estimate,
  };
}

async function updatePlan(planId, {
  planCode = undefined,
  planName = undefined,
  schemeCategory = undefined,
  defaultCopayPercent = undefined,
  annualLimit = undefined,
  perVisitLimit = undefined,
  deductibleAmount = undefined,
  requiresPreauthorization = undefined,
  preauthThresholdAmount = undefined,
  effectiveFrom = undefined,
  effectiveTo = undefined,
  isActive = undefined,
  actorId,
  requestMeta = {},
}) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM insurance_plans WHERE id = ? FOR UPDATE`, [planId]);
    if (rows.length === 0) throw new AppError(404, 'Insurance plan not found.', 'NOT_FOUND');
    const cur = rows[0];

    const nextCode = planCode !== undefined ? String(planCode).trim() : cur.plan_code;
    const nextName = planName !== undefined ? String(planName).trim() : cur.plan_name;
    if (!nextCode || !nextName) throw new AppError(400, 'plan_code and plan_name cannot be empty.', 'VALIDATION_ERROR');

    if (nextCode.toLowerCase() !== String(cur.plan_code).toLowerCase()) {
      const [dup] = await conn.execute(
        `SELECT id FROM insurance_plans WHERE insurer_id = ? AND LOWER(plan_code) = LOWER(?) AND id <> ? LIMIT 1`,
        [cur.insurer_id, nextCode, planId]
      );
      if (dup.length > 0) throw new AppError(409, 'A plan with this plan_code already exists for this insurer.', 'DUPLICATE_ENTRY');
    }

    const nextCopay = defaultCopayPercent !== undefined ? Number(defaultCopayPercent) : Number(cur.default_copay_percent);
    if (!Number.isFinite(nextCopay) || nextCopay < 0 || nextCopay > 100) {
      throw new AppError(400, 'default_copay_percent must be 0-100.', 'VALIDATION_ERROR');
    }

    await conn.execute(
      `UPDATE insurance_plans
       SET plan_code = ?, plan_name = ?, scheme_category = ?, default_copay_percent = ?,
           annual_limit = ?, per_visit_limit = ?, deductible_amount = ?,
           requires_preauthorization = ?, preauth_threshold_amount = ?,
           effective_from = ?, effective_to = ?, is_active = ?
       WHERE id = ?`,
      [
        nextCode,
        nextName,
        schemeCategory !== undefined ? schemeCategory : cur.scheme_category,
        nextCopay,
        annualLimit !== undefined ? annualLimit : cur.annual_limit,
        perVisitLimit !== undefined ? perVisitLimit : cur.per_visit_limit,
        deductibleAmount !== undefined ? Number(deductibleAmount || 0) : cur.deductible_amount,
        requiresPreauthorization !== undefined ? (requiresPreauthorization ? 1 : 0) : cur.requires_preauthorization,
        preauthThresholdAmount !== undefined ? preauthThresholdAmount : cur.preauth_threshold_amount,
        effectiveFrom !== undefined ? effectiveFrom : cur.effective_from,
        effectiveTo !== undefined ? effectiveTo : cur.effective_to,
        isActive !== undefined ? (isActive ? 1 : 0) : cur.is_active,
        planId,
      ]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'insurance_plans',
        recordId: planId,
        oldValue: { plan_code: cur.plan_code, plan_name: cur.plan_name, default_copay_percent: cur.default_copay_percent, is_active: cur.is_active },
        newValue: { plan_code: nextCode, plan_name: nextName, default_copay_percent: nextCopay, is_active: isActive !== undefined ? Boolean(isActive) : Boolean(cur.is_active), ...requestMeta },
        reason: `Updated insurance plan "${nextName}"`,
      },
      conn
    );

    const [updated] = await conn.execute(`SELECT * FROM insurance_plans WHERE id = ?`, [planId]);
    return updated[0];
  });
}

async function updateCoverageRule(ruleId, {
  itemCategory = undefined,
  serviceId = undefined,
  drugId = undefined,
  isExcluded = undefined,
  coverageType = undefined,
  coveragePercent = undefined,
  copayPercent = undefined,
  fixedBenefitAmount = undefined,
  negotiatedTariff = undefined,
  perServiceLimit = undefined,
  requiresPreauthorization = undefined,
  effectiveFrom = undefined,
  effectiveTo = undefined,
  priority = undefined,
  isActive = undefined,
  notes = undefined,
  actorId,
  requestMeta = {},
}) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM insurance_coverage_rules WHERE id = ? FOR UPDATE`, [ruleId]);
    if (rows.length === 0) throw new AppError(404, 'Coverage rule not found.', 'NOT_FOUND');
    const cur = rows[0];

    const nextCovPct = coveragePercent !== undefined ? coveragePercent : cur.coverage_percent;
    const nextCopayPct = copayPercent !== undefined ? copayPercent : cur.copay_percent;
    if (nextCovPct !== null && nextCovPct !== undefined && (!Number.isFinite(Number(nextCovPct)) || Number(nextCovPct) < 0 || Number(nextCovPct) > 100)) {
      throw new AppError(400, 'coverage_percent must be 0-100.', 'VALIDATION_ERROR');
    }
    if (nextCopayPct !== null && nextCopayPct !== undefined && (!Number.isFinite(Number(nextCopayPct)) || Number(nextCopayPct) < 0 || Number(nextCopayPct) > 100)) {
      throw new AppError(400, 'copay_percent must be 0-100.', 'VALIDATION_ERROR');
    }

    await conn.execute(
      `UPDATE insurance_coverage_rules
       SET item_category = ?, service_id = ?, drug_id = ?, is_excluded = ?, coverage_type = ?,
           coverage_percent = ?, copay_percent = ?, fixed_benefit_amount = ?, negotiated_tariff = ?,
           per_service_limit = ?, requires_preauthorization = ?, effective_from = ?, effective_to = ?,
           priority = ?, is_active = ?, notes = ?
       WHERE id = ?`,
      [
        itemCategory !== undefined ? itemCategory : cur.item_category,
        serviceId !== undefined ? serviceId : cur.service_id,
        drugId !== undefined ? drugId : cur.drug_id,
        isExcluded !== undefined ? (isExcluded ? 1 : 0) : cur.is_excluded,
        coverageType !== undefined ? coverageType : cur.coverage_type,
        nextCovPct,
        nextCopayPct,
        fixedBenefitAmount !== undefined ? fixedBenefitAmount : cur.fixed_benefit_amount,
        negotiatedTariff !== undefined ? negotiatedTariff : cur.negotiated_tariff,
        perServiceLimit !== undefined ? perServiceLimit : cur.per_service_limit,
        requiresPreauthorization !== undefined ? (requiresPreauthorization ? 1 : 0) : cur.requires_preauthorization,
        effectiveFrom !== undefined ? effectiveFrom : cur.effective_from,
        effectiveTo !== undefined ? effectiveTo : cur.effective_to,
        priority !== undefined ? Number(priority) : cur.priority,
        isActive !== undefined ? (isActive ? 1 : 0) : cur.is_active,
        notes !== undefined ? notes : cur.notes,
        ruleId,
      ]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'insurance_coverage_rules',
        recordId: ruleId,
        oldValue: cur,
        newValue: { item_category: itemCategory ?? cur.item_category, is_excluded: isExcluded ?? Boolean(cur.is_excluded), is_active: isActive ?? Boolean(cur.is_active), ...requestMeta },
        reason: 'Updated insurance coverage rule',
      },
      conn
    );

    const [updated] = await conn.execute(`SELECT * FROM insurance_coverage_rules WHERE id = ?`, [ruleId]);
    return updated[0];
  });
}

module.exports = {
  SCHEME_TYPES,
  PLAN_APPROVAL_STATUSES,
  COVERAGE_TYPES,
  RULE_CATEGORIES,
  RELATIONSHIPS,
  PREAUTH_STATUSES,
  getRegulatoryFrameworkSummary,
  listInsuranceCatalog,
  createPlan,
  updatePlan,
  createCoverageRule,
  updateCoverageRule,
  evaluateCoverageLines,
  captureVisitInsuranceSnapshotTx,
  confirmVisitInsurance,
  previewVisitCoverageEstimate,
};
