const { AppError } = require('../middleware/error.middleware');
const {
  sanitizeString,
  parsePositiveInt,
  validateEnum,
  validatePagination,
  validateDate,
  validateDateRange,
  validateEmail,
} = require('../utils/validation');
const { logSensitiveReportEvent, extractRequestMeta } = require('../services/audit.service');
const { resolveReportFacilityScope, getUserRoleNames } = require('../services/reportScope.service');
const billingService = require('../services/billing.service');
const billingEngineService = require('../services/billingEngine.service');
const insuranceEngineService = require('../services/insuranceEngine.service');
const financeOpsService = require('../services/financeOps.service');

function parseOptionalMoney(value, { allowZero = true, allowNull = false } = {}) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return allowNull ? { valid: true, value: null } : { valid: allowZero, value: 0 };
  }
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || (!allowZero && num <= 0) || num > 1000000000) {
    return { valid: false, value: null };
  }
  return { valid: true, value: Math.round(num * 100) / 100 };
}

function parseOptionalPatientGuard(src = {}) {
  if (src.patient_id !== undefined && src.patient_id !== null && String(src.patient_id).trim() !== '') {
    const pid = parsePositiveInt(src.patient_id);
    if (!pid) {
      throw new AppError(400, 'Invalid patient_id filter.', 'VALIDATION_ERROR');
    }
    return pid;
  }
  return null;
}

async function listTariffs(req, res, next) {
  try {
    const search = sanitizeString(req.query.search, { maxLength: 100 });
    const data = await billingService.listTariffCatalog({ search });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function listServiceCatalog(req, res, next) {
  try {
    const search = sanitizeString(req.query.search, { maxLength: 100 });
    let serviceType = null;
    if (req.query.service_type) {
      serviceType = validateEnum(req.query.service_type, billingEngineService.SERVICE_TYPES);
      if (!serviceType) throw new AppError(400, 'Invalid service_type filter.', 'VALIDATION_ERROR');
    }
    const activeOnly = req.query.active_only === 'true' || req.query.active_only === '1';
    const data = await billingEngineService.listServiceCatalog({ search, serviceType, activeOnly });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createService(req, res, next) {
  try {
    const body = req.body || {};
    const rhicCode = sanitizeString(body.rhic_code, { maxLength: 30 });
    const name = sanitizeString(body.name, { maxLength: 255 });
    if (!rhicCode || !name || name.length < 2) {
      throw new AppError(400, 'rhic_code and service name are required.', 'VALIDATION_ERROR');
    }
    const serviceType = body.service_type
      ? validateEnum(body.service_type, billingEngineService.SERVICE_TYPES)
      : 'other';
    if (!serviceType) throw new AppError(400, 'Invalid service_type.', 'VALIDATION_ERROR');
    const billingTrigger = body.billing_trigger
      ? validateEnum(body.billing_trigger, billingEngineService.BILLING_TRIGGERS)
      : 'on_completion';
    if (!billingTrigger) throw new AppError(400, 'Invalid billing_trigger.', 'VALIDATION_ERROR');
    let departmentId = null;
    if (body.department_id) {
      departmentId = parsePositiveInt(body.department_id);
      if (!departmentId) throw new AppError(400, 'Invalid department_id.', 'VALIDATION_ERROR');
    }
    const data = await billingEngineService.createCatalogService({
      rhicCode,
      ichiCode: body.ichi_code ? sanitizeString(body.ichi_code, { maxLength: 30 }) : null,
      speciality: body.speciality ? sanitizeString(body.speciality, { maxLength: 80 }) : null,
      departmentId,
      name,
      description: body.description ? sanitizeString(body.description, { maxLength: 255 }) : null,
      serviceType,
      unit: body.unit ? sanitizeString(body.unit, { maxLength: 40 }) : 'service',
      billingTrigger,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data: { service: data } });
  } catch (err) {
    return next(err);
  }
}

async function updateService(req, res, next) {
  try {
    const serviceId = parsePositiveInt(req.params.id);
    if (!serviceId) throw new AppError(400, 'Invalid service ID.', 'VALIDATION_ERROR');
    const body = req.body || {};
    let billingTrigger = null;
    if (body.billing_trigger !== undefined) {
      billingTrigger = validateEnum(body.billing_trigger, billingEngineService.BILLING_TRIGGERS);
      if (!billingTrigger) throw new AppError(400, 'Invalid billing_trigger.', 'VALIDATION_ERROR');
    }
    let departmentId = undefined;
    if (body.department_id !== undefined) {
      departmentId = body.department_id === null || body.department_id === '' ? null : parsePositiveInt(body.department_id);
      if (body.department_id && !departmentId) throw new AppError(400, 'Invalid department_id.', 'VALIDATION_ERROR');
    }
    const data = await billingEngineService.updateCatalogService({
      serviceId,
      name: body.name !== undefined ? sanitizeString(body.name, { maxLength: 255 }) : null,
      description: body.description !== undefined ? sanitizeString(body.description, { maxLength: 255 }) : null,
      departmentId,
      unit: body.unit !== undefined ? sanitizeString(body.unit, { maxLength: 40 }) : null,
      billingTrigger,
      isActive: body.is_active !== undefined ? Boolean(body.is_active) : undefined,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data: { service: data } });
  } catch (err) {
    return next(err);
  }
}

async function listVisitBillingEvents(req, res, next) {
  try {
    const visitId = parsePositiveInt(req.params.visitId);
    if (!visitId) throw new AppError(400, 'Invalid visitId.', 'VALIDATION_ERROR');
    const data = await billingEngineService.listVisitBillingEvents(visitId);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function upsertTariff(req, res, next) {
  try {
    const roles = Array.isArray(req.user?.roles) ? req.user.roles : [];
    if (!roles.includes('admin') && !roles.includes('director_of_finance')) {
      throw new AppError(
        403,
        'Tariff price changes require Director of Finance approval. Submit a tariff change request via POST /api/finance/tariff-requests.',
        'DIRECTOR_APPROVAL_REQUIRED'
      );
    }
    const serviceId = parsePositiveInt(req.body?.service_id);
    const tariffGroupId = parsePositiveInt(req.body?.tariff_group_id);
    if (!serviceId || !tariffGroupId) {
      throw new AppError(400, 'Valid service_id and tariff_group_id are required.', 'VALIDATION_ERROR');
    }
    const hasP1 = req.body?.price_level1 !== undefined && req.body?.price_level1 !== null && String(req.body.price_level1).trim() !== '';
    const hasP2 = req.body?.price_level2 !== undefined && req.body?.price_level2 !== null && String(req.body.price_level2).trim() !== '';
    const hasP3 = req.body?.price_level3 !== undefined && req.body?.price_level3 !== null && String(req.body.price_level3).trim() !== '';
    const p1 = hasP1 ? parseOptionalMoney(req.body.price_level1, { allowZero: true }) : { valid: true, value: undefined };
    const p2 = hasP2 ? parseOptionalMoney(req.body.price_level2, { allowZero: true }) : { valid: true, value: undefined };
    const p3 = hasP3 ? parseOptionalMoney(req.body.price_level3, { allowZero: true }) : { valid: true, value: undefined };
    if (!p1.valid || !p2.valid || !p3.valid) {
      throw new AppError(400, 'Tariff prices must be valid non-negative numbers.', 'VALIDATION_ERROR');
    }
    if (p1.value === undefined && p2.value === undefined && p3.value === undefined) {
      throw new AppError(400, 'At least one tariff price level must be provided.', 'VALIDATION_ERROR');
    }
    const reason = req.body?.reason ? sanitizeString(req.body.reason, { maxLength: 255 }) : null;
    const data = await billingService.upsertServiceTariff({
      serviceId,
      tariffGroupId,
      priceLevel1: p1.value,
      priceLevel2: p2.value,
      priceLevel3: p3.value,
      reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Service tariff saved.', data });
  } catch (err) {
    return next(err);
  }
}

async function listInsurers(req, res, next) {
  try {
    const activeOnly = req.query.active_only === 'true' || req.query.active_only === '1';
    const data = await billingService.listInsurers({ activeOnly });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createInsurer(req, res, next) {
  try {
    const body = req.body || {};
    const name = sanitizeString(body.name, { maxLength: 80 });
    if (!name || name.length < 2) {
      throw new AppError(400, 'Insurer name (2–80 characters) is required.', 'VALIDATION_ERROR');
    }
    const tariffGroupId = parsePositiveInt(body.tariff_group_id);
    if (!tariffGroupId) {
      throw new AppError(400, 'Valid tariff_group_id is required.', 'VALIDATION_ERROR');
    }
    const code = body.code ? sanitizeString(body.code, { maxLength: 30 }) : null;
    const copay = Number(body.copay_percent ?? 0);
    if (!Number.isFinite(copay) || copay < 0 || copay > 100) {
      throw new AppError(400, 'copay_percent must be between 0 and 100.', 'VALIDATION_ERROR');
    }
    const contactPhone = body.contact_phone ? sanitizeString(body.contact_phone, { maxLength: 40 }) : null;
    let contactEmail = null;
    if (body.contact_email !== undefined && body.contact_email !== null && String(body.contact_email).trim() !== '') {
      contactEmail = validateEmail(body.contact_email);
      if (!contactEmail) {
        throw new AppError(400, 'Invalid insurer contact_email.', 'VALIDATION_ERROR');
      }
    }

    const schemeType = body.scheme_type
      ? validateEnum(body.scheme_type, insuranceEngineService.SCHEME_TYPES)
      : 'private';
    if (!schemeType) {
      throw new AppError(400, 'Invalid insurer scheme_type.', 'VALIDATION_ERROR');
    }
    const preauthLimit = parseOptionalMoney(body.requires_preauth_over_amount, { allowZero: true, allowNull: true });
    if (!preauthLimit.valid) throw new AppError(400, 'Invalid requires_preauth_over_amount.', 'VALIDATION_ERROR');
    const contractStart = body.contract_start ? validateDate(body.contract_start) : null;
    const contractEnd = body.contract_end ? validateDate(body.contract_end) : null;

    const insurer = await billingService.createInsurer({
      code,
      name,
      schemeType,
      tariffGroupId,
      copayPercent: Math.round(copay * 100) / 100,
      requiresPreauthOverAmount: preauthLimit.value,
      contactPhone,
      contactEmail,
      contractRef: body.contract_ref ? sanitizeString(body.contract_ref, { maxLength: 80 }) : null,
      contractStart,
      contractEnd,
      authoritativeSource: body.authoritative_source ? sanitizeString(body.authoritative_source, { maxLength: 255 }) : null,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data: { insurer } });
  } catch (err) {
    return next(err);
  }
}

async function listPatientInsurances(req, res, next) {
  try {
    const patientId = parseOptionalPatientGuard(req.query || {});
    const search = sanitizeString(req.query.search, { maxLength: 100 });
    const data = await billingService.listPatientInsurances({ patientId, search });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createPatientInsurance(req, res, next) {
  try {
    const body = req.body || {};
    const patientId = parsePositiveInt(body.patient_id);
    const insurerId = parsePositiveInt(body.insurer_id);
    const cardNumber = sanitizeString(body.card_number, { maxLength: 50 });
    if (!patientId || !insurerId || !cardNumber || cardNumber.length < 2) {
      throw new AppError(400, 'patient_id, insurer_id, and card_number are required.', 'VALIDATION_ERROR');
    }
    const principalName = body.principal_name ? sanitizeString(body.principal_name, { maxLength: 120 }) : null;
    const limitCheck = parseOptionalMoney(body.amount_limit, { allowZero: true, allowNull: true });
    if (!limitCheck.valid) {
      throw new AppError(400, 'amount_limit must be a valid non-negative number.', 'VALIDATION_ERROR');
    }
    const validFrom = body.valid_from ? validateDate(body.valid_from) : null;
    if (body.valid_from && !validFrom) {
      throw new AppError(400, 'valid_from must be YYYY-MM-DD.', 'VALIDATION_ERROR');
    }
    const validTo = body.valid_to ? validateDate(body.valid_to) : null;
    if (body.valid_to && !validTo) {
      throw new AppError(400, 'valid_to must be YYYY-MM-DD.', 'VALIDATION_ERROR');
    }
    let eligibilityStatus = 'verified';
    if (body.eligibility_status) {
      eligibilityStatus = validateEnum(body.eligibility_status, billingService.ELIGIBILITY_STATUSES);
      if (!eligibilityStatus) {
        throw new AppError(400, 'Invalid eligibility_status.', 'VALIDATION_ERROR');
      }
    }
    const notes = body.notes ? sanitizeString(body.notes, { maxLength: 255 }) : null;
    const planId = body.plan_id ? parsePositiveInt(body.plan_id) : null;
    if (body.plan_id && !planId) throw new AppError(400, 'Invalid plan_id.', 'VALIDATION_ERROR');
    const guardianPatientId = body.guardian_patient_id ? parsePositiveInt(body.guardian_patient_id) : null;
    if (body.guardian_patient_id && !guardianPatientId) throw new AppError(400, 'Invalid guardian_patient_id.', 'VALIDATION_ERROR');
    const rel = body.relationship_to_principal
      ? validateEnum(body.relationship_to_principal, insuranceEngineService.RELATIONSHIPS)
      : 'self';
    if (!rel) throw new AppError(400, 'Invalid relationship_to_principal.', 'VALIDATION_ERROR');
    const preauthStatus = body.preauth_status
      ? validateEnum(body.preauth_status, insuranceEngineService.PREAUTH_STATUSES)
      : 'not_required';
    if (!preauthStatus) throw new AppError(400, 'Invalid preauth_status.', 'VALIDATION_ERROR');

    const policy = await billingService.createPatientInsurance({
      patientId,
      insurerId,
      planId,
      schemeName: body.scheme_name ? sanitizeString(body.scheme_name, { maxLength: 100 }) : null,
      planCategory: body.plan_category ? sanitizeString(body.plan_category, { maxLength: 80 }) : null,
      cardNumber,
      policyNumber: body.policy_number ? sanitizeString(body.policy_number, { maxLength: 80 }) : null,
      principalName,
      relationshipToPrincipal: rel,
      dependantNumber: body.dependant_number ? sanitizeString(body.dependant_number, { maxLength: 60 }) : null,
      guardianPatientId,
      amountLimit: limitCheck.value,
      validFrom,
      validTo,
      eligibilityStatus,
      supportingDocRef: body.supporting_doc_ref ? sanitizeString(body.supporting_doc_ref, { maxLength: 255 }) : null,
      preauthRequired: Boolean(body.preauth_required),
      preauthStatus,
      preauthReference: body.preauth_reference ? sanitizeString(body.preauth_reference, { maxLength: 80 }) : null,
      notes,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data: { policy } });
  } catch (err) {
    return next(err);
  }
}

async function savePatientInsuranceRegistration(req, res, next) {
  try {
    const body = req.body || {};
    const patientId = parsePositiveInt(body.patient_id);
    const policyId = req.params.id ? parsePositiveInt(req.params.id) : null;
    const insurerId = parsePositiveInt(body.insurer_id);
    const cardNumber = sanitizeString(body.card_number, { maxLength: 50 }) || null;
    const policyNumber = sanitizeString(body.policy_number, { maxLength: 80 });
    if (!patientId || !insurerId) {
      throw new AppError(400, 'patient_id and insurer_id are required.', 'VALIDATION_ERROR');
    }
    if (cardNumber && cardNumber.length < 2) {
      throw new AppError(400, 'Membership/card number must be at least 2 characters.', 'VALIDATION_ERROR');
    }
    if (!policyNumber) {
      throw new AppError(400, 'Insurance/policy number is required.', 'VALIDATION_ERROR');
    }
    if (req.params.id && !policyId) {
      throw new AppError(400, 'Invalid policy ID.', 'VALIDATION_ERROR');
    }

    const planId = body.plan_id ? parsePositiveInt(body.plan_id) : null;
    if (body.plan_id && !planId) {
      throw new AppError(400, 'Invalid plan_id.', 'VALIDATION_ERROR');
    }
    const validFrom = validateDate(body.valid_from);
    if (!validFrom) {
      throw new AppError(400, 'A valid start date (valid_from) in YYYY-MM-DD format is required.', 'VALIDATION_ERROR');
    }
    const validTo = validateDate(body.valid_to);
    if (!validTo) {
      throw new AppError(400, 'A valid expiry date (valid_to) in YYYY-MM-DD format is required.', 'VALIDATION_ERROR');
    }
    if (validTo <= validFrom) {
      throw new AppError(400, 'valid_to must be later than valid_from.', 'VALIDATION_ERROR');
    }
    let eligibilityStatus = null;
    if (body.eligibility_status !== undefined && body.eligibility_status !== null && body.eligibility_status !== '') {
      eligibilityStatus = validateEnum(
        body.eligibility_status,
        billingService.ELIGIBILITY_STATUSES
      );
      if (!eligibilityStatus) {
        throw new AppError(400, 'Invalid eligibility_status.', 'VALIDATION_ERROR');
      }
    }
    const canVerifyEligibility =
      req.user.permissions?.includes('insurance.claims.approve') ||
      req.user.permissions?.includes('billing.manage');
    if (
      eligibilityStatus &&
      eligibilityStatus !== 'pending' &&
      !canVerifyEligibility
    ) {
      throw new AppError(
        403,
        'Only an insurance verifier may set a non-pending eligibility status.',
        'FORBIDDEN'
      );
    }
    const relationshipToPrincipal = validateEnum(
      body.relationship_to_principal || 'self',
      insuranceEngineService.RELATIONSHIPS
    );
    if (!relationshipToPrincipal) {
      throw new AppError(400, 'Invalid relationship_to_principal.', 'VALIDATION_ERROR');
    }

    const result = await billingService.savePatientInsuranceRegistration({
      patientId,
      policyId,
      insurerId,
      planId,
      schemeName: body.scheme_name ? sanitizeString(body.scheme_name, { maxLength: 100 }) : null,
      cardNumber,
      policyNumber,
      principalName: body.principal_name ? sanitizeString(body.principal_name, { maxLength: 120 }) : null,
      principalMemberNumber: body.principal_member_number
        ? sanitizeString(body.principal_member_number, { maxLength: 80 })
        : null,
      relationshipToPrincipal,
      dependantNumber: body.dependant_number
        ? sanitizeString(body.dependant_number, { maxLength: 60 })
        : null,
      validFrom,
      validTo,
      eligibilityStatus,
      canVerifyEligibility,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(result.created ? 201 : 200).json({ success: true, data: { policy: result.policy } });
  } catch (err) {
    return next(err);
  }
}

async function updatePatientInsurance(req, res, next) {
  try {
    const policyId = parsePositiveInt(req.params.id);
    if (!policyId) {
      throw new AppError(400, 'Invalid policy ID.', 'VALIDATION_ERROR');
    }
    const body = req.body || {};
    let eligibilityStatus;
    if (body.eligibility_status !== undefined) {
      eligibilityStatus = validateEnum(body.eligibility_status, billingService.ELIGIBILITY_STATUSES);
      if (!eligibilityStatus) {
        throw new AppError(400, 'Invalid eligibility_status.', 'VALIDATION_ERROR');
      }
    }
    let amountLimit;
    if (body.amount_limit !== undefined) {
      const check = parseOptionalMoney(body.amount_limit, { allowZero: true, allowNull: true });
      if (!check.valid) throw new AppError(400, 'Invalid amount_limit.', 'VALIDATION_ERROR');
      amountLimit = check.value;
    }
    let validFrom;
    if (body.valid_from !== undefined) {
      validFrom = body.valid_from ? validateDate(body.valid_from) : null;
      if (body.valid_from && !validFrom) throw new AppError(400, 'Invalid valid_from date.', 'VALIDATION_ERROR');
    }
    let validTo;
    if (body.valid_to !== undefined) {
      validTo = body.valid_to ? validateDate(body.valid_to) : null;
      if (body.valid_to && !validTo) throw new AppError(400, 'Invalid valid_to date.', 'VALIDATION_ERROR');
    }
    const isActive = body.is_active !== undefined ? Boolean(body.is_active) : undefined;
    const notes = body.notes !== undefined ? (sanitizeString(body.notes, { maxLength: 255 }) || null) : undefined;
    let preauthStatus;
    if (body.preauth_status !== undefined) {
      preauthStatus = validateEnum(body.preauth_status, insuranceEngineService.PREAUTH_STATUSES);
      if (!preauthStatus) throw new AppError(400, 'Invalid preauth_status.', 'VALIDATION_ERROR');
    }
    const preauthReference = body.preauth_reference !== undefined
      ? (sanitizeString(body.preauth_reference, { maxLength: 80 }) || null)
      : undefined;

    const policy = await billingService.updatePatientInsurance({
      policyId,
      eligibilityStatus,
      preauthStatus,
      preauthReference,
      amountLimit,
      validFrom,
      validTo,
      isActive,
      notes,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data: { policy } });
  } catch (err) {
    return next(err);
  }
}

async function listBillableVisits(req, res, next) {
  try {
    const search = sanitizeString(req.query.search, { maxLength: 100 });
    const limit = Math.min(Math.max(parsePositiveInt(req.query.limit) || 40, 1), 100);
    const data = await billingService.listBillableVisits({ search, limit });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getVisitChargeableEvents(req, res, next) {
  try {
    const visitId = parsePositiveInt(req.params.visitId);
    if (!visitId) throw new AppError(400, 'Invalid visit ID.', 'VALIDATION_ERROR');
    const data = await billingService.getVisitChargeableEvents(visitId);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function listInsuranceCatalog(req, res, next) {
  try {
    const activeOnly = req.query.active_only === 'true' || req.query.active_only === '1';
    const data = await insuranceEngineService.listInsuranceCatalog({ activeOnly });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createInsurancePlan(req, res, next) {
  try {
    const body = req.body || {};
    const insurerId = parsePositiveInt(body.insurer_id);
    const planCode = sanitizeString(body.plan_code, { maxLength: 40 });
    const planName = sanitizeString(body.plan_name, { maxLength: 120 });
    if (!insurerId || !planCode || !planName) {
      throw new AppError(400, 'insurer_id, plan_code, and plan_name are required.', 'VALIDATION_ERROR');
    }
    const copay = Number(body.default_copay_percent ?? 0);
    if (!Number.isFinite(copay) || copay < 0 || copay > 100) {
      throw new AppError(400, 'default_copay_percent must be 0–100.', 'VALIDATION_ERROR');
    }
    const annual = parseOptionalMoney(body.annual_limit, { allowZero: true, allowNull: true });
    const perVisit = parseOptionalMoney(body.per_visit_limit, { allowZero: true, allowNull: true });
    const ded = parseOptionalMoney(body.deductible_amount, { allowZero: true });
    const preauthThres = parseOptionalMoney(body.preauth_threshold_amount, { allowZero: true, allowNull: true });
    if (!annual.valid || !perVisit.valid || !ded.valid || !preauthThres.valid) {
      throw new AppError(400, 'Invalid monetary limits on insurance plan.', 'VALIDATION_ERROR');
    }
    const plan = await insuranceEngineService.createPlan({
      insurerId,
      planCode,
      planName,
      schemeCategory: body.scheme_category ? sanitizeString(body.scheme_category, { maxLength: 60 }) : null,
      defaultCopayPercent: copay,
      annualLimit: annual.value,
      perVisitLimit: perVisit.value,
      deductibleAmount: ded.value,
      requiresPreauthorization: Boolean(body.requires_preauthorization),
      preauthThresholdAmount: preauthThres.value,
      effectiveFrom: body.effective_from ? validateDate(body.effective_from) : null,
      effectiveTo: body.effective_to ? validateDate(body.effective_to) : null,
      authoritativeSource: body.authoritative_source ? sanitizeString(body.authoritative_source, { maxLength: 255 }) : null,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data: { plan } });
  } catch (err) {
    return next(err);
  }
}

async function updateInsurancePlan(req, res, next) {
  try {
    const planId = parsePositiveInt(req.params.id);
    if (!planId) throw new AppError(400, 'Invalid plan ID.', 'VALIDATION_ERROR');
    const body = req.body || {};
    const copay = body.default_copay_percent !== undefined ? Number(body.default_copay_percent) : undefined;
    if (copay !== undefined && (!Number.isFinite(copay) || copay < 0 || copay > 100)) {
      throw new AppError(400, 'default_copay_percent must be 0–100.', 'VALIDATION_ERROR');
    }
    const annual = body.annual_limit !== undefined ? parseOptionalMoney(body.annual_limit, { allowZero: true, allowNull: true }) : { valid: true, value: undefined };
    const perVisit = body.per_visit_limit !== undefined ? parseOptionalMoney(body.per_visit_limit, { allowZero: true, allowNull: true }) : { valid: true, value: undefined };
    const ded = body.deductible_amount !== undefined ? parseOptionalMoney(body.deductible_amount, { allowZero: true }) : { valid: true, value: undefined };
    const preauthThres = body.preauth_threshold_amount !== undefined ? parseOptionalMoney(body.preauth_threshold_amount, { allowZero: true, allowNull: true }) : { valid: true, value: undefined };
    if (!annual.valid || !perVisit.valid || !ded.valid || !preauthThres.valid) {
      throw new AppError(400, 'Invalid monetary limits on insurance plan.', 'VALIDATION_ERROR');
    }
    const plan = await insuranceEngineService.updatePlan(planId, {
      planCode: body.plan_code !== undefined ? sanitizeString(body.plan_code, { maxLength: 40 }) : undefined,
      planName: body.plan_name !== undefined ? sanitizeString(body.plan_name, { maxLength: 120 }) : undefined,
      schemeCategory: body.scheme_category !== undefined ? (body.scheme_category ? sanitizeString(body.scheme_category, { maxLength: 60 }) : null) : undefined,
      defaultCopayPercent: copay,
      annualLimit: annual.value,
      perVisitLimit: perVisit.value,
      deductibleAmount: ded.value,
      requiresPreauthorization: body.requires_preauthorization !== undefined ? Boolean(body.requires_preauthorization) : undefined,
      preauthThresholdAmount: preauthThres.value,
      effectiveFrom: body.effective_from !== undefined ? (body.effective_from ? validateDate(body.effective_from) : null) : undefined,
      effectiveTo: body.effective_to !== undefined ? (body.effective_to ? validateDate(body.effective_to) : null) : undefined,
      isActive: body.is_active !== undefined ? Boolean(body.is_active) : undefined,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.json({ success: true, data: { plan } });
  } catch (err) {
    return next(err);
  }
}

async function updateCoverageRule(req, res, next) {
  try {
    const ruleId = parsePositiveInt(req.params.id);
    if (!ruleId) throw new AppError(400, 'Invalid coverage rule ID.', 'VALIDATION_ERROR');
    const body = req.body || {};
    const itemCategory = body.item_category !== undefined ? validateEnum(body.item_category, insuranceEngineService.RULE_CATEGORIES) : undefined;
    if (body.item_category !== undefined && !itemCategory) throw new AppError(400, 'Invalid item_category.', 'VALIDATION_ERROR');
    const coverageType = body.coverage_type !== undefined ? validateEnum(body.coverage_type, insuranceEngineService.COVERAGE_TYPES) : undefined;
    if (body.coverage_type !== undefined && !coverageType) throw new AppError(400, 'Invalid coverage_type.', 'VALIDATION_ERROR');
    const fixedAmt = body.fixed_benefit_amount !== undefined ? parseOptionalMoney(body.fixed_benefit_amount, { allowZero: true, allowNull: true }) : { valid: true, value: undefined };
    const negTariff = body.negotiated_tariff !== undefined ? parseOptionalMoney(body.negotiated_tariff, { allowZero: true, allowNull: true }) : { valid: true, value: undefined };
    const svcLimit = body.per_service_limit !== undefined ? parseOptionalMoney(body.per_service_limit, { allowZero: true, allowNull: true }) : { valid: true, value: undefined };
    if (!fixedAmt.valid || !negTariff.valid || !svcLimit.valid) {
      throw new AppError(400, 'Invalid rule monetary limits.', 'VALIDATION_ERROR');
    }
    const rule = await insuranceEngineService.updateCoverageRule(ruleId, {
      itemCategory,
      serviceId: body.service_id !== undefined ? (body.service_id ? parsePositiveInt(body.service_id) : null) : undefined,
      drugId: body.drug_id !== undefined ? (body.drug_id ? parsePositiveInt(body.drug_id) : null) : undefined,
      isExcluded: body.is_excluded !== undefined ? Boolean(body.is_excluded) : undefined,
      coverageType,
      coveragePercent: body.coverage_percent !== undefined ? (body.coverage_percent === null || body.coverage_percent === '' ? null : Number(body.coverage_percent)) : undefined,
      copayPercent: body.copay_percent !== undefined ? (body.copay_percent === null || body.copay_percent === '' ? null : Number(body.copay_percent)) : undefined,
      fixedBenefitAmount: fixedAmt.value,
      negotiatedTariff: negTariff.value,
      perServiceLimit: svcLimit.value,
      requiresPreauthorization: body.requires_preauthorization !== undefined ? Boolean(body.requires_preauthorization) : undefined,
      effectiveFrom: body.effective_from !== undefined ? (body.effective_from ? validateDate(body.effective_from) : null) : undefined,
      effectiveTo: body.effective_to !== undefined ? (body.effective_to ? validateDate(body.effective_to) : null) : undefined,
      priority: body.priority !== undefined ? parsePositiveInt(body.priority) || 100 : undefined,
      isActive: body.is_active !== undefined ? Boolean(body.is_active) : undefined,
      notes: body.notes !== undefined ? (body.notes ? sanitizeString(body.notes, { maxLength: 255 }) : null) : undefined,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.json({ success: true, data: { rule } });
  } catch (err) {
    return next(err);
  }
}

async function createCoverageRule(req, res, next) {
  try {
    const planId = parsePositiveInt(req.params.planId);
    if (!planId) throw new AppError(400, 'Invalid planId.', 'VALIDATION_ERROR');
    const body = req.body || {};
    const itemCategory = body.item_category
      ? validateEnum(body.item_category, insuranceEngineService.RULE_CATEGORIES)
      : 'all';
    if (!itemCategory) throw new AppError(400, 'Invalid item_category.', 'VALIDATION_ERROR');
    const coverageType = body.coverage_type
      ? validateEnum(body.coverage_type, insuranceEngineService.COVERAGE_TYPES)
      : 'percentage';
    if (!coverageType) throw new AppError(400, 'Invalid coverage_type.', 'VALIDATION_ERROR');

    const serviceId = body.service_id ? parsePositiveInt(body.service_id) : null;
    const drugId = body.drug_id ? parsePositiveInt(body.drug_id) : null;
    const covPct = body.coverage_percent !== undefined && body.coverage_percent !== null && body.coverage_percent !== ''
      ? Number(body.coverage_percent) : null;
    const copayPct = body.copay_percent !== undefined && body.copay_percent !== null && body.copay_percent !== ''
      ? Number(body.copay_percent) : null;
    const fixedAmt = parseOptionalMoney(body.fixed_benefit_amount, { allowZero: true, allowNull: true });
    const negTariff = parseOptionalMoney(body.negotiated_tariff, { allowZero: true, allowNull: true });
    const svcLimit = parseOptionalMoney(body.per_service_limit, { allowZero: true, allowNull: true });
    if (!fixedAmt.valid || !negTariff.valid || !svcLimit.valid) {
      throw new AppError(400, 'Invalid rule monetary limits.', 'VALIDATION_ERROR');
    }

    const rule = await insuranceEngineService.createCoverageRule({
      planId,
      ruleCode: body.rule_code ? sanitizeString(body.rule_code, { maxLength: 40 }) : null,
      itemCategory,
      serviceId,
      drugId,
      isExcluded: Boolean(body.is_excluded),
      coverageType,
      coveragePercent: covPct,
      copayPercent: copayPct,
      fixedBenefitAmount: fixedAmt.value,
      negotiatedTariff: negTariff.value,
      perServiceLimit: svcLimit.value,
      requiresPreauthorization: Boolean(body.requires_preauthorization),
      effectiveFrom: body.effective_from ? validateDate(body.effective_from) : null,
      effectiveTo: body.effective_to ? validateDate(body.effective_to) : null,
      priority: parsePositiveInt(body.priority) || 100,
      notes: body.notes ? sanitizeString(body.notes, { maxLength: 255 }) : null,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data: { rule } });
  } catch (err) {
    return next(err);
  }
}

async function confirmVisitInsurance(req, res, next) {
  try {
    const visitId = parsePositiveInt(req.params.visitId);
    if (!visitId) throw new AppError(400, 'Invalid visitId.', 'VALIDATION_ERROR');
    const body = req.body || {};
    const payerType = validateEnum(body.payer_type, billingService.PAYER_TYPES);
    if (!payerType) throw new AppError(400, 'Valid payer_type is required.', 'VALIDATION_ERROR');
    const patientInsuranceId = body.patient_insurance_id ? parsePositiveInt(body.patient_insurance_id) : null;
    if (body.patient_insurance_id && !patientInsuranceId) {
      throw new AppError(400, 'Invalid patient_insurance_id.', 'VALIDATION_ERROR');
    }
    const data = await insuranceEngineService.confirmVisitInsurance({
      visitId,
      payerType,
      patientInsuranceId,
      verificationEvidenceRef: body.verification_evidence_ref ? sanitizeString(body.verification_evidence_ref, { maxLength: 255 }) : null,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function previewVisitCoverage(req, res, next) {
  try {
    const visitId = parsePositiveInt(req.params.visitId);
    if (!visitId) throw new AppError(400, 'Invalid visitId.', 'VALIDATION_ERROR');
    const data = await insuranceEngineService.previewVisitCoverageEstimate(visitId);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function autoGenerateVisitInvoice(req, res, next) {
  try {
    const visitId = parsePositiveInt(req.params.visitId);
    if (!visitId) throw new AppError(400, 'Invalid visitId.', 'VALIDATION_ERROR');
    const body = req.body || {};
    const expectedPatientId = parseOptionalPatientGuard(body);
    let payerType = null;
    if (body.payer_type) {
      payerType = validateEnum(body.payer_type, billingService.PAYER_TYPES);
      if (!payerType) throw new AppError(400, 'Invalid payer_type.', 'VALIDATION_ERROR');
    }
    const patientInsuranceId = body.patient_insurance_id ? parsePositiveInt(body.patient_insurance_id) : null;
    if (body.patient_insurance_id && !patientInsuranceId) {
      throw new AppError(400, 'Invalid patient_insurance_id.', 'VALIDATION_ERROR');
    }
    const discCheck = parseOptionalMoney(body.discount_amount, { allowZero: true });
    if (!discCheck.valid) throw new AppError(400, 'Invalid discount_amount.', 'VALIDATION_ERROR');
    const perms = new Set(req.user?.permissions || []);
    const canDiscount = perms.has('billing.manage') || perms.has('finance.approve');

    const data = await billingService.generateAutoInvoiceForVisit({
      visitId,
      expectedPatientId,
      payerType,
      patientInsuranceId,
      dueDate: body.due_date ? validateDate(body.due_date) : null,
      discountAmount: discCheck.value,
      notes: body.notes ? sanitizeString(body.notes, { maxLength: 500 }) : null,
      issueImmediately: body.issue_immediately !== false,
      actorId: req.user.id,
      canDiscount,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function listInvoices(req, res, next) {
  try {
    const { page, limit } = validatePagination(req.query, { defaultLimit: 20, maxLimit: 100 });
    const search = sanitizeString(req.query.search, { maxLength: 100 });
    let status = null;
    if (req.query.status) {
      status = validateEnum(req.query.status, billingService.INVOICE_STATUSES);
      if (!status) throw new AppError(400, 'Invalid invoice status filter.', 'VALIDATION_ERROR');
    }
    let payerType = null;
    if (req.query.payer_type) {
      payerType = validateEnum(req.query.payer_type, billingService.PAYER_TYPES);
      if (!payerType) throw new AppError(400, 'Invalid payer_type filter.', 'VALIDATION_ERROR');
    }
    const patientId = parseOptionalPatientGuard(req.query || {});
    let visitId = null;
    if (req.query.visit_id) {
      visitId = parsePositiveInt(req.query.visit_id);
      if (!visitId) throw new AppError(400, 'Invalid visit_id filter.', 'VALIDATION_ERROR');
    }
    const outstandingOnly = req.query.outstanding_only === 'true' || req.query.outstanding_only === '1';
    const range = validateDateRange(req.query.from, req.query.to);
    if (!range.valid) throw new AppError(400, range.message, 'VALIDATION_ERROR');

    const data = await billingService.listInvoices({
      search,
      status,
      payerType,
      patientId,
      visitId,
      outstandingOnly,
      from: range.from,
      to: range.to,
      page,
      limit,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getInvoiceDetail(req, res, next) {
  try {
    const invoiceId = parsePositiveInt(req.params.id);
    if (!invoiceId) throw new AppError(400, 'Invalid invoice ID.', 'VALIDATION_ERROR');
    const expectedPatientId = parseOptionalPatientGuard(req.query || {});
    const data = await billingService.getInvoiceDetail(invoiceId, { expectedPatientId });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createInvoice(req, res, next) {
  try {
    const body = req.body || {};
    const visitId = parsePositiveInt(body.visit_id);
    if (!visitId) throw new AppError(400, 'Valid visit_id is required.', 'VALIDATION_ERROR');
    const expectedPatientId = parseOptionalPatientGuard(body);

    let payerType = null;
    if (body.payer_type) {
      payerType = validateEnum(body.payer_type, billingService.PAYER_TYPES);
      if (!payerType) throw new AppError(400, 'Invalid payer_type.', 'VALIDATION_ERROR');
    }
    let patientInsuranceId = null;
    if (body.patient_insurance_id !== undefined && body.patient_insurance_id !== null && String(body.patient_insurance_id).trim() !== '') {
      patientInsuranceId = parsePositiveInt(body.patient_insurance_id);
      if (!patientInsuranceId) throw new AppError(400, 'Invalid patient_insurance_id.', 'VALIDATION_ERROR');
    }
    let dueDate = null;
    if (body.due_date) {
      dueDate = validateDate(body.due_date);
      if (!dueDate) throw new AppError(400, 'due_date must be YYYY-MM-DD.', 'VALIDATION_ERROR');
    }
    const discCheck = parseOptionalMoney(body.discount_amount, { allowZero: true });
    if (!discCheck.valid) throw new AppError(400, 'Invalid discount_amount.', 'VALIDATION_ERROR');

    const notes = body.notes ? sanitizeString(body.notes, { maxLength: 500 }) : null;
    const issueImmediately = body.issue_immediately !== false;
    const perms = new Set(req.user?.permissions || []);
    const canDiscount = perms.has('billing.manage') || perms.has('finance.approve');
    const canAuthorCustomInvoice = perms.has('finance.invoices.create') || perms.has('billing.manage');

    let sanitizedItems = body.items;
    if (!canAuthorCustomInvoice) {
      const allowedCashierSources = new Set([
        'service_order',
        'prescription',
        'dispensation',
        'visit_consultation',
        'visit_service',
        'billing_event',
      ]);
      if (!Array.isArray(body.items) || body.items.length === 0) {
        throw new AppError(400, 'Select at least one pending clinical service or prescription to invoice.', 'VALIDATION_ERROR');
      }
      sanitizedItems = body.items.map((it) => {
        if (!it || !allowedCashierSources.has(it.source_type)) {
          throw new AppError(
            403,
            'Cashier checkout can only invoice ordered clinical services and prescriptions at locked official tariffs.',
            'FORBIDDEN'
          );
        }
        return {
          source_type: it.source_type,
          source_id: it.source_id,
          quantity: it.quantity,
        };
      });
    }

    const data = await billingService.createInvoice({
      visitId,
      expectedPatientId,
      payerType,
      patientInsuranceId,
      dueDate,
      discountAmount: canDiscount ? discCheck.value : 0,
      notes,
      issueImmediately: canAuthorCustomInvoice ? issueImmediately : true,
      items: sanitizedItems,
      actorId: req.user.id,
      canDiscount,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function issueInvoice(req, res, next) {
  try {
    const invoiceId = parsePositiveInt(req.params.id);
    if (!invoiceId) throw new AppError(400, 'Invalid invoice ID.', 'VALIDATION_ERROR');
    let dueDate = null;
    if (req.body?.due_date) {
      dueDate = validateDate(req.body.due_date);
      if (!dueDate) throw new AppError(400, 'due_date must be YYYY-MM-DD.', 'VALIDATION_ERROR');
    }
    const data = await billingService.issueInvoice({
      invoiceId,
      dueDate,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Invoice issued cleanly.', data });
  } catch (err) {
    return next(err);
  }
}

async function addDraftItem(req, res, next) {
  try {
    const invoiceId = parsePositiveInt(req.params.id);
    if (!invoiceId) throw new AppError(400, 'Invalid invoice ID.', 'VALIDATION_ERROR');
    const data = await billingService.addDraftInvoiceItem({
      invoiceId,
      item: req.body || {},
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function adjustInvoice(req, res, next) {
  try {
    const invoiceId = parsePositiveInt(req.params.id);
    if (!invoiceId) throw new AppError(400, 'Invalid invoice ID.', 'VALIDATION_ERROR');
    const body = req.body || {};
    const adjustmentType = validateEnum(body.adjustment_type, billingService.ADJUSTMENT_TYPES);
    if (!adjustmentType) {
      throw new AppError(400, 'adjustment_type must be credit_note, debit_adjustment, or discount.', 'VALIDATION_ERROR');
    }
    const amtCheck = parseOptionalMoney(body.amount, { allowZero: false });
    if (!amtCheck.valid) throw new AppError(400, 'Adjustment amount must be > 0.', 'VALIDATION_ERROR');
    const reason = sanitizeString(body.reason, { maxLength: 255 });
    if (!reason || reason.length < 3) {
      throw new AppError(400, 'A documented reason (3–255 characters) is required.', 'VALIDATION_ERROR');
    }
    const data = await billingService.createInvoiceAdjustment({
      invoiceId,
      adjustmentType,
      amount: amtCheck.value,
      reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, message: 'Invoice adjustment recorded cleanly.', data });
  } catch (err) {
    return next(err);
  }
}

async function cancelInvoice(req, res, next) {
  try {
    const invoiceId = parsePositiveInt(req.params.id);
    if (!invoiceId) throw new AppError(400, 'Invalid invoice ID.', 'VALIDATION_ERROR');
    const reason = sanitizeString(req.body?.reason, { maxLength: 255 });
    if (!reason || reason.length < 3) {
      throw new AppError(400, 'A cancellation reason (3–255 characters) is required.', 'VALIDATION_ERROR');
    }
    const data = await billingService.cancelInvoice({
      invoiceId,
      reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Invoice cancelled cleanly.', data });
  } catch (err) {
    return next(err);
  }
}

async function recordPayment(req, res, next) {
  try {
    const invoiceId = parsePositiveInt(req.params.id);
    if (!invoiceId) throw new AppError(400, 'Invalid invoice ID.', 'VALIDATION_ERROR');
    const body = req.body || {};
    const expectedPatientId = parseOptionalPatientGuard(body);
    const amtCheck = parseOptionalMoney(body.amount, { allowZero: false });
    if (!amtCheck.valid) {
      throw new AppError(400, 'Payment amount must be a valid positive number.', 'VALIDATION_ERROR');
    }
    const method = validateEnum(body.method, billingService.PAYMENT_METHODS);
    if (!method) {
      throw new AppError(400, 'method must be cash, momo, mtn_momo_code, airtel, card, bank, or insurance.', 'VALIDATION_ERROR');
    }
    let paymentType = body.payment_type
      ? validateEnum(body.payment_type, billingService.PAYMENT_TYPES)
      : method === 'insurance'
        ? 'insurance'
        : 'patient';
    if (!paymentType) {
      throw new AppError(400, 'payment_type must be patient, insurance, or sponsor.', 'VALIDATION_ERROR');
    }
    let claimId = null;
    if (body.claim_id !== undefined && body.claim_id !== null && String(body.claim_id).trim() !== '') {
      claimId = parsePositiveInt(body.claim_id);
      if (!claimId) throw new AppError(400, 'Invalid claim_id.', 'VALIDATION_ERROR');
    }
    const paymentReference = body.payment_reference ? sanitizeString(body.payment_reference, { maxLength: 80 }) : null;
    const payerName = body.payer_name ? sanitizeString(body.payer_name, { maxLength: 120 }) : null;
    const notes = body.notes ? sanitizeString(body.notes, { maxLength: 255 }) : null;
    let clientRequestId = null;
    if (body.client_request_id !== undefined && body.client_request_id !== null && String(body.client_request_id).trim() !== '') {
      clientRequestId = sanitizeString(body.client_request_id, { maxLength: 64 });
      if (!clientRequestId || clientRequestId.length < 4) {
        throw new AppError(400, 'client_request_id must be 4–64 characters when provided.', 'VALIDATION_ERROR');
      }
    }

    const data = await billingService.recordPayment({
      invoiceId,
      expectedPatientId,
      paymentType,
      claimId,
      amount: amtCheck.value,
      method,
      paymentReference,
      payerName,
      notes,
      clientRequestId,
      itemAllocations: Array.isArray(body.item_allocations)
        ? body.item_allocations
        : Array.isArray(body.allocations)
          ? body.allocations
          : null,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(201).json({
      success: true,
      message: `Payment receipt ${data.payment?.receipt_no || ''} recorded cleanly.`,
      data,
    });
  } catch (err) {
    return next(err);
  }
}

async function reversePayment(req, res, next) {
  try {
    const paymentId = parsePositiveInt(req.params.id);
    if (!paymentId) throw new AppError(400, 'Invalid payment ID.', 'VALIDATION_ERROR');
    const reason = sanitizeString(req.body?.reason, { maxLength: 255 });
    if (!reason || reason.length < 3) {
      throw new AppError(400, 'A reversal reason (3–255 characters) is required.', 'VALIDATION_ERROR');
    }
    const data = await billingService.reversePayment({
      paymentId,
      reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Payment reversed cleanly.', data });
  } catch (err) {
    return next(err);
  }
}

async function listPayments(req, res, next) {
  try {
    const { page, limit } = validatePagination(req.query, { defaultLimit: 20, maxLimit: 100 });
    const search = sanitizeString(req.query.search, { maxLength: 100 });
    let method = null;
    if (req.query.method) {
      method = validateEnum(req.query.method, billingService.PAYMENT_METHODS);
      if (!method) throw new AppError(400, 'Invalid method filter.', 'VALIDATION_ERROR');
    }
    let status = null;
    if (req.query.status) {
      status = validateEnum(req.query.status, ['recorded', 'reversed']);
      if (!status) throw new AppError(400, 'Invalid status filter.', 'VALIDATION_ERROR');
    }
    let paymentType = null;
    if (req.query.payment_type) {
      paymentType = validateEnum(req.query.payment_type, billingService.PAYMENT_TYPES);
      if (!paymentType) throw new AppError(400, 'Invalid payment_type filter.', 'VALIDATION_ERROR');
    }
    const range = validateDateRange(req.query.from, req.query.to);
    if (!range.valid) throw new AppError(400, range.message, 'VALIDATION_ERROR');

    const data = await billingService.listPayments({
      search,
      method,
      status,
      paymentType,
      from: range.from,
      to: range.to,
      page,
      limit,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createClaim(req, res, next) {
  try {
    const body = req.body || {};
    const invoiceId = parsePositiveInt(body.invoice_id);
    if (!invoiceId) throw new AppError(400, 'Valid invoice_id is required.', 'VALIDATION_ERROR');
    const amtCheck = parseOptionalMoney(body.claimed_amount, { allowZero: false, allowNull: true });
    if (!amtCheck.valid) throw new AppError(400, 'claimed_amount must be > 0 when provided.', 'VALIDATION_ERROR');
    const claimReference = body.claim_reference ? sanitizeString(body.claim_reference, { maxLength: 80 }) : null;
    const supportingDocRef = body.supporting_doc_ref ? sanitizeString(body.supporting_doc_ref, { maxLength: 255 }) : null;
    const preauthReference = body.preauth_reference ? sanitizeString(body.preauth_reference, { maxLength: 80 }) : null;
    const submissionNotes = body.submission_notes ? sanitizeString(body.submission_notes, { maxLength: 255 }) : null;

    const data = await billingService.createInsuranceClaim({
      invoiceId,
      claimedAmount: amtCheck.value,
      claimReference,
      supportingDocRef,
      preauthReference,
      submissionNotes,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function adjudicateClaim(req, res, next) {
  try {
    const claimId = parsePositiveInt(req.params.id);
    if (!claimId) throw new AppError(400, 'Invalid claim ID.', 'VALIDATION_ERROR');
    const body = req.body || {};
    const decision = validateEnum(body.decision, ['under_review', 'approved', 'partially_approved', 'rejected', 'cancelled']);
    if (!decision) throw new AppError(400, 'Invalid claim decision.', 'VALIDATION_ERROR');
    const amtCheck = parseOptionalMoney(body.approved_amount, { allowZero: true, allowNull: true });
    if (!amtCheck.valid) throw new AppError(400, 'Invalid approved_amount.', 'VALIDATION_ERROR');
    const claimReference = body.claim_reference ? sanitizeString(body.claim_reference, { maxLength: 80 }) : null;
    const decisionReason = body.decision_reason ? sanitizeString(body.decision_reason, { maxLength: 255 }) : null;

    const data = await billingService.adjudicateInsuranceClaim({
      claimId,
      decision,
      approvedAmount: amtCheck.value,
      claimReference,
      decisionReason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function listClaims(req, res, next) {
  try {
    const { page, limit } = validatePagination(req.query, { defaultLimit: 20, maxLimit: 100 });
    const search = sanitizeString(req.query.search, { maxLength: 100 });
    let status = null;
    if (req.query.status) {
      status = validateEnum(req.query.status, billingService.CLAIM_STATUSES);
      if (!status) throw new AppError(400, 'Invalid claim status filter.', 'VALIDATION_ERROR');
    }
    let insurerId = null;
    if (req.query.insurer_id) {
      insurerId = parsePositiveInt(req.query.insurer_id);
      if (!insurerId) throw new AppError(400, 'Invalid insurer_id.', 'VALIDATION_ERROR');
    }
    const patientId = parseOptionalPatientGuard(req.query || {});
    const range = validateDateRange(req.query.from, req.query.to);
    if (!range.valid) throw new AppError(400, range.message, 'VALIDATION_ERROR');

    const data = await billingService.listClaims({
      search,
      status,
      insurerId,
      patientId,
      from: range.from,
      to: range.to,
      page,
      limit,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getClaimDetail(req, res, next) {
  try {
    const claimId = parsePositiveInt(req.params.id);
    if (!claimId) throw new AppError(400, 'Invalid claim ID.', 'VALIDATION_ERROR');
    // Derive ownership strictly from authenticated server-side identity, never user-supplied query/body params
    const hasServerPatientId =
      req.user && req.user.patient_id !== undefined && req.user.patient_id !== null && String(req.user.patient_id).trim() !== '';
    const expectedPatientId = hasServerPatientId ? parsePositiveInt(req.user.patient_id) : null;
    if (hasServerPatientId && !expectedPatientId) {
      throw new AppError(403, 'Authenticated patient identity is invalid.', 'PATIENT_CLAIM_MISMATCH');
    }
    const data = await billingService.getClaimDetail(claimId, {
      expectedPatientId,
      actorUser: req.user || null,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getReconciliationReport(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(
      req.user,
      ['finance.reports.view', 'finance.approve', 'billing.manage'],
      req.query.facility_id
    );
    const range = validateDateRange(req.query.from, req.query.to);
    if (!range.valid) throw new AppError(400, range.message, 'VALIDATION_ERROR');
    let method = null;
    if (req.query.method) {
      method = validateEnum(req.query.method, billingService.PAYMENT_METHODS);
      if (!method) throw new AppError(400, 'Invalid method filter.', 'VALIDATION_ERROR');
    }
    await logSensitiveReportEvent({
      userId: req.user.id,
      roles: getUserRoleNames(req.user),
      action: 'view',
      reportType: 'billing_reconciliation_report',
      facilityScope: scope.effectiveFacilityIds || 'org_wide',
      filters: { from: range.from, to: range.to, method, facility_id: req.query.facility_id || null },
      requestMeta: extractRequestMeta(req),
    });
    const data = await financeOpsService.getExtendedReconciliationReport({
      from: range.from,
      to: range.to,
      method,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function resubmitClaim(req, res, next) {
  try {
    const claimId = parsePositiveInt(req.params.id);
    if (!claimId) throw new AppError(400, 'Invalid claim ID.', 'VALIDATION_ERROR');
    const body = req.body || {};
    const amtCheck = parseOptionalMoney(body.claimed_amount, { allowZero: false, allowNull: true });
    if (!amtCheck.valid) throw new AppError(400, 'Invalid claimed_amount.', 'VALIDATION_ERROR');
    const claimReference = body.claim_reference ? sanitizeString(body.claim_reference, { maxLength: 80 }) : null;
    const supportingDocRef = body.supporting_doc_ref ? sanitizeString(body.supporting_doc_ref, { maxLength: 255 }) : null;
    const submissionNotes = body.submission_notes ? sanitizeString(body.submission_notes, { maxLength: 255 }) : null;
    const data = await billingService.resubmitInsuranceClaim({
      claimId,
      claimedAmount: amtCheck.value,
      claimReference,
      supportingDocRef,
      submissionNotes,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function listDeposits(req, res, next) {
  try {
    const patientId = parseOptionalPatientGuard(req.query || {});
    let visitId = null;
    if (req.query.visit_id) {
      visitId = parsePositiveInt(req.query.visit_id);
      if (!visitId) throw new AppError(400, 'Invalid visit_id filter.', 'VALIDATION_ERROR');
    }
    const status = req.query.status ? validateEnum(req.query.status, ['active', 'exhausted', 'refunded', 'reversed']) : null;
    if (req.query.status && !status) throw new AppError(400, 'Invalid deposit status filter.', 'VALIDATION_ERROR');
    const data = await financeOpsService.listPatientDeposits({ patientId, visitId, status });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function recordDeposit(req, res, next) {
  try {
    const body = req.body || {};
    const patientId = parsePositiveInt(body.patient_id);
    if (!patientId) throw new AppError(400, 'Valid patient_id is required.', 'VALIDATION_ERROR');
    let visitId = null;
    if (body.visit_id !== undefined && body.visit_id !== null && String(body.visit_id).trim() !== '') {
      visitId = parsePositiveInt(body.visit_id);
      if (!visitId) throw new AppError(400, 'Invalid visit_id.', 'VALIDATION_ERROR');
    }
    let admissionId = null;
    if (body.admission_id !== undefined && body.admission_id !== null && String(body.admission_id).trim() !== '') {
      admissionId = parsePositiveInt(body.admission_id);
      if (!admissionId) throw new AppError(400, 'Invalid admission_id.', 'VALIDATION_ERROR');
    }
    const amtCheck = parseOptionalMoney(body.amount, { allowZero: false });
    if (!amtCheck.valid) throw new AppError(400, 'Deposit amount must be > 0.', 'VALIDATION_ERROR');
    const method = body.method ? validateEnum(body.method, financeOpsService.DEPOSIT_METHODS) : 'cash';
    if (!method) throw new AppError(400, 'Invalid deposit method.', 'VALIDATION_ERROR');
    const deposit = await financeOpsService.recordPatientDeposit({
      patientId,
      visitId,
      admissionId,
      amount: amtCheck.value,
      method,
      paymentReference: body.payment_reference ? sanitizeString(body.payment_reference, { maxLength: 80 }) : null,
      notes: body.notes ? sanitizeString(body.notes, { maxLength: 255 }) : null,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data: { deposit } });
  } catch (err) {
    return next(err);
  }
}

async function allocateDeposit(req, res, next) {
  try {
    const depositId = parsePositiveInt(req.params.id);
    if (!depositId) throw new AppError(400, 'Invalid deposit ID.', 'VALIDATION_ERROR');
    const body = req.body || {};
    const invoiceId = parsePositiveInt(body.invoice_id);
    if (!invoiceId) throw new AppError(400, 'Valid invoice_id is required.', 'VALIDATION_ERROR');
    const amtCheck = parseOptionalMoney(body.amount, { allowZero: false, allowNull: true });
    if (!amtCheck.valid) throw new AppError(400, 'Invalid allocation amount.', 'VALIDATION_ERROR');
    const data = await financeOpsService.allocateDepositToInvoice({
      depositId,
      invoiceId,
      amount: amtCheck.value,
      notes: body.notes ? sanitizeString(body.notes, { maxLength: 255 }) : null,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function refundPayment(req, res, next) {
  return next(
    new AppError(
      403,
      'Direct unapproved refunds are disabled. Submit a refund request, obtain Director of Finance approval, and execute via /api/billing/refund-requests/:id/execute.',
      'REFUND_APPROVAL_REQUIRED'
    )
  );
}

async function listRefundRequests(req, res, next) {
  try {
    const status = req.query.status
      ? validateEnum(req.query.status, ['pending_approval', 'approved', 'rejected', 'executed', 'cancelled'])
      : null;
    if (req.query.status && !status) throw new AppError(400, 'Invalid refund request status filter.', 'VALIDATION_ERROR');
    const paymentId = req.query.payment_id ? parsePositiveInt(req.query.payment_id) : null;
    const invoiceId = req.query.invoice_id ? parsePositiveInt(req.query.invoice_id) : null;
    const patientId = req.query.patient_id ? parsePositiveInt(req.query.patient_id) : null;
    if ((req.query.payment_id && !paymentId) || (req.query.invoice_id && !invoiceId) || (req.query.patient_id && !patientId)) {
      throw new AppError(400, 'Invalid filter ID.', 'VALIDATION_ERROR');
    }
    const data = await financeOpsService.listRefundRequests({
      status,
      paymentId,
      invoiceId,
      patientId,
      limit: req.query.limit,
      offset: req.query.offset,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getRefundRequestDetail(req, res, next) {
  try {
    const requestId = parsePositiveInt(req.params.id);
    if (!requestId) throw new AppError(400, 'Invalid refund request ID.', 'VALIDATION_ERROR');
    const refund_request = await financeOpsService.getRefundRequestDetail(requestId);
    return res.status(200).json({ success: true, data: { refund_request } });
  } catch (err) {
    return next(err);
  }
}

async function createRefundRequest(req, res, next) {
  try {
    const body = req.body || {};
    const paymentId = parsePositiveInt(body.payment_id);
    if (!paymentId) throw new AppError(400, 'Valid payment_id is required.', 'VALIDATION_ERROR');
    const invoiceId = body.invoice_id ? parsePositiveInt(body.invoice_id) : null;
    const patientId = body.patient_id ? parsePositiveInt(body.patient_id) : null;
    if ((body.invoice_id && !invoiceId) || (body.patient_id && !patientId)) {
      throw new AppError(400, 'Invalid invoice_id or patient_id.', 'VALIDATION_ERROR');
    }
    const reason = sanitizeString(body.reason, { maxLength: 255 });
    if (!reason || reason.length < 3) {
      throw new AppError(400, 'A mandatory refund reason (3–255 characters) is required.', 'VALIDATION_ERROR');
    }
    const amtCheck = parseOptionalMoney(body.amount, { allowZero: false, allowNull: true });
    if (!amtCheck.valid) throw new AppError(400, 'Invalid requested refund amount.', 'VALIDATION_ERROR');
    let method = null;
    if (body.method) {
      method = validateEnum(body.method, financeOpsService.DEPOSIT_METHODS);
      if (!method) throw new AppError(400, 'Invalid refund method.', 'VALIDATION_ERROR');
    }
    const supportingInfo = body.supporting_info ? sanitizeString(body.supporting_info, { maxLength: 2000 }) : null;
    const clientRequestId = body.client_request_id ? sanitizeString(body.client_request_id, { maxLength: 64 }) : null;

    const refund_request = await financeOpsService.createRefundRequest({
      paymentId,
      invoiceId,
      patientId,
      amount: amtCheck.value,
      method,
      reason,
      supportingInfo,
      isExceptional: Boolean(body.is_exceptional),
      clientRequestId,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data: { refund_request } });
  } catch (err) {
    return next(err);
  }
}

async function reviewRefundRequest(req, res, next) {
  try {
    const requestId = parsePositiveInt(req.params.id);
    if (!requestId) throw new AppError(400, 'Invalid refund request ID.', 'VALIDATION_ERROR');
    const reviewNotes = sanitizeString(req.body?.review_notes, { maxLength: 500 });
    if (!reviewNotes || reviewNotes.length < 3) {
      throw new AppError(400, 'Review notes (3–500 characters) are required.', 'VALIDATION_ERROR');
    }
    const refund_request = await financeOpsService.reviewRefundRequest({
      requestId,
      reviewNotes,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data: { refund_request } });
  } catch (err) {
    return next(err);
  }
}

async function requestRefundChallenge(req, res, next) {
  try {
    const requestId = parsePositiveInt(req.params.id);
    if (!requestId) throw new AppError(400, 'Invalid refund request ID.', 'VALIDATION_ERROR');
    const action = validateEnum(req.body?.action || 'approve', ['approve', 'reject']);
    if (!action) throw new AppError(400, 'Invalid challenge action.', 'VALIDATION_ERROR');
    const data = await financeOpsService.requestRefundDecisionChallenge({
      requestId,
      action,
      actorId: req.user.id,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function approveRefundRequest(req, res, next) {
  try {
    const requestId = parsePositiveInt(req.params.id);
    if (!requestId) throw new AppError(400, 'Invalid refund request ID.', 'VALIDATION_ERROR');
    const body = req.body || {};
    const decisionReason = body.decision_reason ? sanitizeString(body.decision_reason, { maxLength: 500 }) : null;
    const isExceptional = body.is_exceptional !== undefined ? Boolean(body.is_exceptional) : null;
    const challengeToken = body.challenge_token ? sanitizeString(body.challenge_token, { maxLength: 128 }) : null;
    const totpCode = body.totp_code ? sanitizeString(body.totp_code, { maxLength: 16 }) : null;
    const recoveryCode = body.recovery_code ? sanitizeString(body.recovery_code, { maxLength: 32 }) : null;
    const refund_request = await financeOpsService.approveRefundRequest({
      requestId,
      decisionReason,
      isExceptional,
      challengeToken,
      totpCode,
      recoveryCode,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data: { refund_request } });
  } catch (err) {
    return next(err);
  }
}

async function rejectRefundRequest(req, res, next) {
  try {
    const requestId = parsePositiveInt(req.params.id);
    if (!requestId) throw new AppError(400, 'Invalid refund request ID.', 'VALIDATION_ERROR');
    const body = req.body || {};
    const decisionReason = sanitizeString(body.decision_reason, { maxLength: 500 });
    if (!decisionReason || decisionReason.length < 3) {
      throw new AppError(400, 'A mandatory rejection reason (3–500 characters) is required.', 'VALIDATION_ERROR');
    }
    const challengeToken = body.challenge_token ? sanitizeString(body.challenge_token, { maxLength: 128 }) : null;
    const totpCode = body.totp_code ? sanitizeString(body.totp_code, { maxLength: 16 }) : null;
    const recoveryCode = body.recovery_code ? sanitizeString(body.recovery_code, { maxLength: 32 }) : null;
    const refund_request = await financeOpsService.rejectRefundRequest({
      requestId,
      decisionReason,
      challengeToken,
      totpCode,
      recoveryCode,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data: { refund_request } });
  } catch (err) {
    return next(err);
  }
}

async function cancelRefundRequest(req, res, next) {
  try {
    const requestId = parsePositiveInt(req.params.id);
    if (!requestId) throw new AppError(400, 'Invalid refund request ID.', 'VALIDATION_ERROR');
    const reason = sanitizeString(req.body?.reason, { maxLength: 255 });
    if (!reason || reason.length < 3) {
      throw new AppError(400, 'A mandatory cancellation reason (3–255 characters) is required.', 'VALIDATION_ERROR');
    }
    const refund_request = await financeOpsService.cancelRefundRequest({
      requestId,
      reason,
      actorId: req.user.id,
      actorRoles: req.user.roles || [],
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data: { refund_request } });
  } catch (err) {
    return next(err);
  }
}

async function executeRefundRequest(req, res, next) {
  try {
    const requestId = parsePositiveInt(req.params.id);
    if (!requestId) throw new AppError(400, 'Invalid refund request ID.', 'VALIDATION_ERROR');
    const data = await financeOpsService.executeApprovedRefundRequest({
      requestId,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function listCashierShifts(req, res, next) {
  try {
    const status = req.query.status ? validateEnum(req.query.status, ['open', 'closed', 'reviewed']) : null;
    if (req.query.status && !status) throw new AppError(400, 'Invalid shift status filter.', 'VALIDATION_ERROR');
    let cashierId = null;
    if (req.query.cashier_id) {
      cashierId = parsePositiveInt(req.query.cashier_id);
      if (!cashierId) throw new AppError(400, 'Invalid cashier_id.', 'VALIDATION_ERROR');
    }
    const data = await financeOpsService.listCashierShifts({ cashierId, status });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function openCashierShift(req, res, next) {
  try {
    const amtCheck = parseOptionalMoney(req.body?.opening_balance, { allowZero: true, allowNull: false });
    if (!amtCheck.valid) throw new AppError(400, 'Invalid opening_balance.', 'VALIDATION_ERROR');
    const shift = await financeOpsService.openCashierShift({
      openingBalance: amtCheck.value,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data: { shift } });
  } catch (err) {
    return next(err);
  }
}

async function closeCashierShift(req, res, next) {
  try {
    const shiftId = parsePositiveInt(req.params.id);
    if (!shiftId) throw new AppError(400, 'Invalid shift ID.', 'VALIDATION_ERROR');
    const amtCheck = parseOptionalMoney(req.body?.actual_cash_closing, { allowZero: true, allowNull: false });
    if (!amtCheck.valid) throw new AppError(400, 'Valid actual_cash_closing is required.', 'VALIDATION_ERROR');
    const shift = await financeOpsService.closeCashierShift({
      shiftId,
      actualCashClosing: amtCheck.value,
      reviewNotes: req.body?.notes ? sanitizeString(req.body.notes, { maxLength: 255 }) : null,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data: { shift } });
  } catch (err) {
    return next(err);
  }
}

async function reviewCashierShift(req, res, next) {
  try {
    const shiftId = parsePositiveInt(req.params.id);
    if (!shiftId) throw new AppError(400, 'Invalid shift ID.', 'VALIDATION_ERROR');
    const shift = await financeOpsService.reviewCashierShift({
      shiftId,
      reviewNotes: req.body?.review_notes ? sanitizeString(req.body.review_notes, { maxLength: 255 }) : null,
      allowPendingDocumentation: Boolean(req.body?.allow_pending_documentation),
      pendingAcknowledgementNotes: req.body?.pending_acknowledgement_notes
        ? sanitizeString(req.body.pending_acknowledgement_notes, { maxLength: 500 })
        : null,
      investigationAcknowledgementNotes: req.body?.investigation_acknowledgement_notes
        ? sanitizeString(req.body.investigation_acknowledgement_notes, { maxLength: 500 })
        : null,
      exceptionalSignoff: Boolean(req.body?.exceptional_signoff),
      exceptionalSignoffReason: req.body?.exceptional_signoff_reason
        ? sanitizeString(req.body.exceptional_signoff_reason, { maxLength: 500 })
        : null,
      actorId: req.user.id,
      actorPermissions: req.user.permissions || [],
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data: { shift } });
  } catch (err) {
    return next(err);
  }
}

async function listWardsAndBeds(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['visits.view', 'consultations.view', 'finance.invoices.view', 'billing.manage'], req.query?.facility_id);
    const data = await financeOpsService.listWardsAndBeds({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createWard(req, res, next) {
  try {
    const body = req.body || {};
    const wardName = sanitizeString(body.ward_name, { maxLength: 100 });
    if (!wardName || wardName.length < 2) throw new AppError(400, 'ward_name is required.', 'VALIDATION_ERROR');
    let departmentId = null;
    if (body.department_id) {
      departmentId = parsePositiveInt(body.department_id);
      if (!departmentId) throw new AppError(400, 'Invalid department_id.', 'VALIDATION_ERROR');
    }
    const scope = resolveReportFacilityScope(req.user, ['billing.tariffs.manage', 'billing.manage'], body.facility_id);
    const ward = await financeOpsService.createWard({
      wardName,
      wardType: body.ward_type ? sanitizeString(body.ward_type, { maxLength: 50 }) : null,
      departmentId,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data: { ward } });
  } catch (err) {
    return next(err);
  }
}

async function createBed(req, res, next) {
  try {
    const body = req.body || {};
    const wardId = parsePositiveInt(body.ward_id);
    const bedNumber = sanitizeString(body.bed_number, { maxLength: 50 });
    if (!wardId || !bedNumber) throw new AppError(400, 'ward_id and bed_number are required.', 'VALIDATION_ERROR');
    const scope = resolveReportFacilityScope(req.user, ['billing.tariffs.manage', 'billing.manage']);
    const bed = await financeOpsService.createBed({
      wardId,
      bedNumber,
      facilityIds: scope.effectiveFacilityIds,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data: { bed } });
  } catch (err) {
    return next(err);
  }
}

async function listAdmissions(req, res, next) {
  try {
    const patientId = parseOptionalPatientGuard(req.query || {});
    let visitId = null;
    if (req.query.visit_id) {
      visitId = parsePositiveInt(req.query.visit_id);
      if (!visitId) throw new AppError(400, 'Invalid visit_id.', 'VALIDATION_ERROR');
    }
    const status = req.query.status ? validateEnum(req.query.status, ['admitted', 'discharged', 'transferred']) : null;
    if (req.query.status && !status) throw new AppError(400, 'Invalid admission status filter.', 'VALIDATION_ERROR');
    const scope = resolveReportFacilityScope(req.user, ['visits.view', 'consultations.view', 'finance.invoices.view', 'billing.manage'], req.query?.facility_id);
    const data = await financeOpsService.listAdmissions({
      visitId,
      patientId,
      status,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function admitVisitPatient(req, res, next) {
  try {
    const visitId = parsePositiveInt(req.params.visitId);
    const bedId = parsePositiveInt(req.body?.bed_id);
    if (!visitId || !bedId) throw new AppError(400, 'visitId and bed_id are required.', 'VALIDATION_ERROR');
    const rateCheck = parseOptionalMoney(req.body?.daily_bed_rate, { allowZero: true, allowNull: false });
    if (!rateCheck.valid) throw new AppError(400, 'Invalid daily_bed_rate.', 'VALIDATION_ERROR');
    const scope = resolveReportFacilityScope(req.user, ['visits.update', 'consultations.create', 'billing.manage']);
    const admission = await financeOpsService.admitVisitPatient({
      visitId,
      bedId,
      dailyBedRate: rateCheck.value,
      facilityIds: scope.effectiveFacilityIds,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data: { admission } });
  } catch (err) {
    return next(err);
  }
}

async function postDailyBedCharge(req, res, next) {
  try {
    const admissionId = parsePositiveInt(req.params.id);
    if (!admissionId) throw new AppError(400, 'Invalid admission ID.', 'VALIDATION_ERROR');
    const body = req.body || {};
    let chargeDate = null;
    if (body.charge_date) {
      chargeDate = validateDate(body.charge_date);
      if (!chargeDate) throw new AppError(400, 'Invalid charge_date (YYYY-MM-DD).', 'VALIDATION_ERROR');
    }
    const rateCheck = parseOptionalMoney(body.daily_rate, { allowZero: true, allowNull: true });
    if (!rateCheck.valid) throw new AppError(400, 'Invalid daily_rate.', 'VALIDATION_ERROR');
    let serviceId = null;
    if (body.service_id) {
      serviceId = parsePositiveInt(body.service_id);
      if (!serviceId) throw new AppError(400, 'Invalid service_id.', 'VALIDATION_ERROR');
    }
    const scope = resolveReportFacilityScope(req.user, ['finance.invoices.create', 'billing.manage', 'visits.update', 'nursing.procedures.record']);
    const data = await financeOpsService.postDailyBedCharge({
      admissionId,
      chargeDate,
      dailyRate: rateCheck.value,
      serviceId,
      facilityIds: scope.effectiveFacilityIds,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function dischargeAdmission(req, res, next) {
  try {
    const admissionId = parsePositiveInt(req.params.id);
    if (!admissionId) throw new AppError(400, 'Invalid admission ID.', 'VALIDATION_ERROR');
    const scope = resolveReportFacilityScope(req.user, ['consultations.create', 'visits.update', 'billing.manage', 'billing.clearance.approve', 'finance.payments.approve']);
    const perms = req.user.permissions || [];
    const canApproveException =
      perms.includes('billing.clearance.approve') || perms.includes('finance.payments.approve');
    const admission = await financeOpsService.dischargeAdmission({
      admissionId,
      exceptionReason: req.body?.exception_reason ? sanitizeString(req.body.exception_reason, { maxLength: 255 }) : null,
      canApproveException,
      facilityIds: scope.effectiveFacilityIds,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data: { admission } });
  } catch (err) {
    return next(err);
  }
}

async function approveDischargeBillingException(req, res, next) {
  try {
    const admissionId = parsePositiveInt(req.params.id);
    if (!admissionId) throw new AppError(400, 'Invalid admission ID.', 'VALIDATION_ERROR');
    const reason = sanitizeString(req.body?.reason, { maxLength: 255 });
    if (!reason || reason.length < 5) {
      throw new AppError(400, 'An exception reason (5–255 characters) is required.', 'VALIDATION_ERROR');
    }
    const scope = resolveReportFacilityScope(req.user, ['billing.clearance.approve', 'finance.payments.approve']);
    const admission = await financeOpsService.approveDischargeBillingException({
      admissionId,
      reason,
      facilityIds: scope.effectiveFacilityIds,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data: { admission } });
  } catch (err) {
    return next(err);
  }
}

async function attachArrangementToInvoice(req, res, next) {
  try {
    const invoiceId = parsePositiveInt(req.params.id);
    const arrangementId = parsePositiveInt(req.body?.arrangement_id);
    if (!invoiceId || !arrangementId) {
      throw new AppError(400, 'Valid invoice ID and arrangement_id are required.', 'VALIDATION_ERROR');
    }
    const data = await billingService.attachArrangementToInvoice({
      invoiceId,
      arrangementId,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Payment arrangement attached to invoice.', data });
  } catch (err) {
    return next(err);
  }
}

async function consolidateVisitInvoice(req, res, next) {
  try {
    const visitId = parsePositiveInt(req.params.visitId);
    if (!visitId) throw new AppError(400, 'Invalid visitId.', 'VALIDATION_ERROR');
    const body = req.body || {};
    const expectedPatientId = parseOptionalPatientGuard(body);
    const items = Array.isArray(body.items) && body.items.length > 0 ? body.items : null;
    const userPerms = new Set(req.user.permissions || []);
    const canDiscount = userPerms.has('billing.manage') || userPerms.has('finance.approve');
    const data = await billingService.consolidateVisitInvoice({
      visitId,
      items,
      expectedPatientId,
      payerType: body.payer_type || null,
      patientInsuranceId: body.patient_insurance_id ? parsePositiveInt(body.patient_insurance_id) : null,
      issueImmediately: body.issue_immediately !== false,
      notes: body.notes ? sanitizeString(body.notes, { maxLength: 255 }) : null,
      actorId: req.user.id,
      canDiscount,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function listAuthorizationPolicies(req, res, next) {
  try {
    const facilityId = req.query?.facility_id ? parsePositiveInt(req.query.facility_id) : null;
    const policies = await billingService.listAuthorizationPolicies({ facilityId });
    return res.status(200).json({ success: true, data: { policies } });
  } catch (err) {
    return next(err);
  }
}

async function upsertAuthorizationPolicy(req, res, next) {
  try {
    const body = req.body || {};
    const policy = await billingService.upsertAuthorizationPolicy({
      facilityId: body.facility_id ? parsePositiveInt(body.facility_id) : null,
      serviceType: body.service_type ? sanitizeString(body.service_type, { maxLength: 50 }) : null,
      serviceId: body.service_id ? parsePositiveInt(body.service_id) : null,
      payerType: body.payer_type || null,
      requiredDepositPercent: body.required_deposit_percent ?? 100,
      allowPartialRelease: Boolean(body.allow_partial_release),
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data: { policy } });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  listTariffs,
  listServiceCatalog,
  createService,
  updateService,
  listVisitBillingEvents,
  upsertTariff,
  listInsurers,
  createInsurer,
  listPatientInsurances,
  createPatientInsurance,
  savePatientInsuranceRegistration,
  updatePatientInsurance,
  listInsuranceCatalog,
  createInsurancePlan,
  updateInsurancePlan,
  createCoverageRule,
  updateCoverageRule,
  confirmVisitInsurance,
  previewVisitCoverage,
  autoGenerateVisitInvoice,
  listBillableVisits,
  getVisitChargeableEvents,
  listInvoices,
  getInvoiceDetail,
  createInvoice,
  consolidateVisitInvoice,
  listAuthorizationPolicies,
  upsertAuthorizationPolicy,
  issueInvoice,
  addDraftItem,
  adjustInvoice,
  cancelInvoice,
  recordPayment,
  reversePayment,
  refundPayment,
  listRefundRequests,
  getRefundRequestDetail,
  createRefundRequest,
  reviewRefundRequest,
  requestRefundChallenge,
  approveRefundRequest,
  rejectRefundRequest,
  cancelRefundRequest,
  executeRefundRequest,
  listPayments,
  listDeposits,
  recordDeposit,
  allocateDeposit,
  createClaim,
  adjudicateClaim,
  resubmitClaim,
  listClaims,
  getClaimDetail,
  getReconciliationReport,
  listCashierShifts,
  openCashierShift,
  closeCashierShift,
  reviewCashierShift,
  attachArrangementToInvoice,
  listWardsAndBeds,
  createWard,
  createBed,
  listAdmissions,
  admitVisitPatient,
  postDailyBedCharge,
  dischargeAdmission,
  approveDischargeBillingException,
};
