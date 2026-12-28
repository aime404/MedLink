const { pool } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const {
  sanitizeString,
  parsePositiveInt,
  validateEnum,
  validateDate,
  validatePagination,
} = require('../utils/validation');
const { extractRequestMeta } = require('../services/audit.service');
const {
  resolveAppointmentScope,
  assertPatientFacilityScope,
} = require('../services/reportScope.service');
const patientsService = require('../services/patients.service');

const PHONE_REGEX = /^[+0-9()\-\s]{6,25}$/;
const NATIONAL_ID_REGEX = /^[A-Za-z0-9\-\s]{5,30}$/;

function validatePhoneOptional(rawPhone) {
  if (rawPhone === undefined) return undefined;
  if (rawPhone === null || String(rawPhone).trim() === '') return null;
  const cleaned = sanitizeString(rawPhone, { maxLength: 25 });
  if (!cleaned || !PHONE_REGEX.test(cleaned)) {
    throw new AppError(
      400,
      'Phone number must be 6–25 characters using digits, +, spaces, hyphens, or parentheses.',
      'VALIDATION_ERROR'
    );
  }
  return cleaned;
}

function validateNationalIdOptional(rawId) {
  if (rawId === undefined) return undefined;
  if (rawId === null || String(rawId).trim() === '') return null;
  const cleaned = sanitizeString(rawId, { maxLength: 30 });
  if (!cleaned || !NATIONAL_ID_REGEX.test(cleaned)) {
    throw new AppError(
      400,
      'National ID / Passport must be 5–30 alphanumeric characters.',
      'VALIDATION_ERROR'
    );
  }
  return cleaned;
}

function validateOptionalShortText(raw, fieldLabel, maxLength = 60) {
  if (raw === undefined) return undefined;
  if (raw === null || String(raw).trim() === '') return null;
  const cleaned = sanitizeString(raw, { maxLength });
  if (!cleaned) {
    throw new AppError(
      400,
      `${fieldLabel} must not exceed ${maxLength} characters.`,
      'VALIDATION_ERROR'
    );
  }
  return cleaned;
}

function validateBirthDate(rawDob) {
  const validDate = validateDate(rawDob);
  if (!validDate) {
    throw new AppError(400, 'date_of_birth must be a valid YYYY-MM-DD date.', 'VALIDATION_ERROR');
  }
  const todayStr = new Date().toISOString().slice(0, 10);
  if (validDate > todayStr) {
    throw new AppError(400, 'date_of_birth cannot be in the future.', 'VALIDATION_ERROR');
  }
  if (validDate < '1900-01-01') {
    throw new AppError(400, 'date_of_birth must be on or after 1900-01-01.', 'VALIDATION_ERROR');
  }
  return validDate;
}

function validateEmergencyContactPayload(raw, { partial = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(400, 'Emergency contact payload must be an object.', 'VALIDATION_ERROR');
  }

  let fullName;
  if (raw.full_name !== undefined || !partial) {
    fullName = sanitizeString(raw.full_name, { maxLength: 150 });
    if (!fullName || fullName.length < 2) {
      throw new AppError(
        400,
        'Emergency contact full_name is required (2–150 characters).',
        'VALIDATION_ERROR'
      );
    }
  }

  let relationship;
  if (raw.relationship !== undefined || !partial) {
    relationship = sanitizeString(raw.relationship, { maxLength: 60 });
    if (!relationship || relationship.length < 2) {
      throw new AppError(
        400,
        'Emergency contact relationship is required (2–60 characters).',
        'VALIDATION_ERROR'
      );
    }
  }

  let phone;
  if (raw.phone !== undefined || !partial) {
    phone = validatePhoneOptional(raw.phone);
    if (!phone) {
      throw new AppError(
        400,
        'Emergency contact phone number is required (6–25 characters).',
        'VALIDATION_ERROR'
      );
    }
  }

  const altPhone = validatePhoneOptional(raw.alt_phone);
  const address = validateOptionalShortText(raw.address, 'Emergency contact address', 150);
  const notes = validateOptionalShortText(raw.notes, 'Emergency contact notes', 255);
  const isPrimary =
    raw.is_primary === undefined ? undefined : Boolean(raw.is_primary);

  return {
    fullName,
    relationship,
    phone,
    altPhone,
    address,
    notes,
    isPrimary,
  };
}

async function listPatients(req, res, next) {
  try {
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.query.facility_id
    );
    const { page, limit } = validatePagination(req.query, { defaultLimit: 20, maxLimit: 100 });
    const search = sanitizeString(req.query.search, { maxLength: 100 });

    let sex = null;
    if (req.query.sex !== undefined && req.query.sex !== '') {
      sex = validateEnum(String(req.query.sex).toUpperCase(), patientsService.SEX_VALUES);
      if (!sex) {
        throw new AppError(400, 'Invalid sex filter. Allowed: M, F.', 'VALIDATION_ERROR');
      }
    }

    let bloodGroup = null;
    if (req.query.blood_group !== undefined && req.query.blood_group !== '') {
      bloodGroup = validateEnum(req.query.blood_group, patientsService.BLOOD_GROUPS);
      if (!bloodGroup) {
        throw new AppError(400, 'Invalid blood_group filter.', 'VALIDATION_ERROR');
      }
    }

    let nationalityGroup = null;
    if (req.query.nationality_group !== undefined && req.query.nationality_group !== '') {
      nationalityGroup = validateEnum(
        req.query.nationality_group,
        patientsService.NATIONALITY_GROUPS
      );
      if (!nationalityGroup) {
        throw new AppError(400, 'Invalid nationality_group filter.', 'VALIDATION_ERROR');
      }
    }

    let inCatchmentArea = null;
    if (req.query.in_catchment_area !== undefined && req.query.in_catchment_area !== '') {
      if (req.query.in_catchment_area === '1' || req.query.in_catchment_area === 'true') {
        inCatchmentArea = true;
      } else if (req.query.in_catchment_area === '0' || req.query.in_catchment_area === 'false') {
        inCatchmentArea = false;
      } else {
        throw new AppError(400, 'Invalid in_catchment_area filter.', 'VALIDATION_ERROR');
      }
    }

    const result = await patientsService.listPatients({
      search,
      sex,
      bloodGroup,
      nationalityGroup,
      inCatchmentArea,
      facilityIds: scope.effectiveFacilityIds,
      page,
      limit,
    });

    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (err) {
    return next(err);
  }
}

async function checkDuplicates(req, res, next) {
  try {
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    const nationalId = validateNationalIdOptional(req.body?.national_id);
    const fullName = validateOptionalShortText(req.body?.full_name, 'full_name', 150);
    const phone = validatePhoneOptional(req.body?.phone);
    let dateOfBirth = null;
    if (req.body?.date_of_birth !== undefined && req.body?.date_of_birth !== null && String(req.body.date_of_birth).trim() !== '') {
      dateOfBirth = validateBirthDate(req.body.date_of_birth);
    }
    const excludePatientId =
      req.body?.exclude_patient_id !== undefined && req.body?.exclude_patient_id !== null
        ? parsePositiveInt(req.body.exclude_patient_id)
        : null;
    if (excludePatientId) {
      await assertPatientFacilityScope(pool, excludePatientId, scope.effectiveFacilityIds);
    }

    const result = await patientsService.checkDuplicates({
      nationalId,
      fullName,
      dateOfBirth,
      phone,
      excludePatientId,
      facilityIds: scope.effectiveFacilityIds,
    });

    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (err) {
    return next(err);
  }
}

async function getPatientById(req, res, next) {
  try {
    const patientId = parsePositiveInt(req.params.id);
    if (!patientId) {
      throw new AppError(400, 'Invalid patient ID.', 'VALIDATION_ERROR');
    }

    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.query?.facility_id
    );
    await assertPatientFacilityScope(pool, patientId, scope.effectiveFacilityIds);

    const patient = await patientsService.getPatientById(patientId);
    return res.status(200).json({
      success: true,
      data: { patient },
    });
  } catch (err) {
    return next(err);
  }
}

async function createPatient(req, res, next) {
  try {
    const fullName = sanitizeString(req.body?.full_name, { maxLength: 150 });
    if (!fullName || fullName.length < 2) {
      throw new AppError(
        400,
        'Patient full_name is required and must be 2–150 characters.',
        'VALIDATION_ERROR'
      );
    }

    const sex = validateEnum(
      typeof req.body?.sex === 'string' ? req.body.sex.trim().toUpperCase() : '',
      patientsService.SEX_VALUES
    );
    if (!sex) {
      throw new AppError(400, 'sex is required and must be M or F.', 'VALIDATION_ERROR');
    }

    const dateOfBirth = validateBirthDate(req.body?.date_of_birth);
    const nationalId = validateNationalIdOptional(req.body?.national_id);
    const phone = validatePhoneOptional(req.body?.phone);
    const district = validateOptionalShortText(req.body?.district, 'district', 60);
    const sector = validateOptionalShortText(req.body?.sector, 'sector', 60);
    const cell = validateOptionalShortText(req.body?.cell, 'cell', 60);
    const village = validateOptionalShortText(req.body?.village, 'village', 60);

    let nationalityGroup = 'RWANDAN';
    if (req.body?.nationality_group !== undefined && req.body?.nationality_group !== null && req.body?.nationality_group !== '') {
      nationalityGroup = validateEnum(
        req.body.nationality_group,
        patientsService.NATIONALITY_GROUPS
      );
      if (!nationalityGroup) {
        throw new AppError(400, 'Invalid nationality_group.', 'VALIDATION_ERROR');
      }
    }

    let bloodGroup = null;
    if (req.body?.blood_group !== undefined && req.body?.blood_group !== null && req.body?.blood_group !== '') {
      bloodGroup = validateEnum(req.body.blood_group, patientsService.BLOOD_GROUPS);
      if (!bloodGroup) {
        throw new AppError(400, 'Invalid blood_group.', 'VALIDATION_ERROR');
      }
    }

    const allergies = validateOptionalShortText(req.body?.allergies, 'allergies', 2000);
    const chronicDiseases = validateOptionalShortText(
      req.body?.chronic_diseases,
      'chronic_diseases',
      2000
    );
    const inCatchmentArea =
      req.body?.in_catchment_area === undefined ? true : Boolean(req.body.in_catchment_area);

    let registeredFacilityId = null;
    if (req.body?.registered_facility_id !== undefined && req.body?.registered_facility_id !== null) {
      registeredFacilityId = parsePositiveInt(req.body.registered_facility_id);
      if (!registeredFacilityId) {
        throw new AppError(400, 'Invalid registered_facility_id.', 'VALIDATION_ERROR');
      }
    }
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      registeredFacilityId ?? req.body?.facility_id ?? null
    );
    if (!registeredFacilityId && scope.effectiveFacilityId) {
      registeredFacilityId = scope.effectiveFacilityId;
    }

    let emergencyContact = null;
    if (req.body?.emergency_contact) {
      const ec = req.body.emergency_contact;
      const hasAnyValue = [ec.full_name, ec.relationship, ec.phone, ec.alt_phone, ec.address, ec.notes].some(
        (v) => v !== undefined && v !== null && String(v).trim() !== ''
      );
      if (hasAnyValue) {
        emergencyContact = validateEmergencyContactPayload(ec, { partial: false });
      }
    }

    const patient = await patientsService.createPatient({
      fullName,
      sex,
      dateOfBirth,
      nationalId,
      phone,
      district,
      sector,
      cell,
      village,
      nationalityGroup,
      inCatchmentArea,
      bloodGroup,
      allergies,
      chronicDiseases,
      registeredFacilityId,
      emergencyContact,
      confirmNotDuplicate: Boolean(req.body?.confirm_not_duplicate),
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(201).json({
      success: true,
      data: { patient },
    });
  } catch (err) {
    return next(err);
  }
}

async function updatePatient(req, res, next) {
  try {
    const patientId = parsePositiveInt(req.params.id);
    if (!patientId) {
      throw new AppError(400, 'Invalid patient ID.', 'VALIDATION_ERROR');
    }

    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.registered_facility_id ?? req.body?.facility_id ?? req.query?.facility_id
    );
    await assertPatientFacilityScope(pool, patientId, scope.effectiveFacilityIds);

    const body = req.body || {};
    const updates = {};

    if (body.full_name !== undefined) {
      const fullName = sanitizeString(body.full_name, { maxLength: 150 });
      if (!fullName || fullName.length < 2) {
        throw new AppError(400, 'full_name must be 2–150 characters.', 'VALIDATION_ERROR');
      }
      updates.fullName = fullName;
    }

    if (body.sex !== undefined) {
      const sex = validateEnum(
        typeof body.sex === 'string' ? body.sex.trim().toUpperCase() : '',
        patientsService.SEX_VALUES
      );
      if (!sex) {
        throw new AppError(400, 'sex must be M or F.', 'VALIDATION_ERROR');
      }
      updates.sex = sex;
    }

    if (body.date_of_birth !== undefined) {
      updates.dateOfBirth = validateBirthDate(body.date_of_birth);
    }

    if (body.national_id !== undefined) {
      updates.nationalId = validateNationalIdOptional(body.national_id);
    }

    if (body.phone !== undefined) {
      updates.phone = validatePhoneOptional(body.phone);
    }

    if (body.district !== undefined) {
      updates.district = validateOptionalShortText(body.district, 'district', 60);
    }
    if (body.sector !== undefined) {
      updates.sector = validateOptionalShortText(body.sector, 'sector', 60);
    }
    if (body.cell !== undefined) {
      updates.cell = validateOptionalShortText(body.cell, 'cell', 60);
    }
    if (body.village !== undefined) {
      updates.village = validateOptionalShortText(body.village, 'village', 60);
    }

    if (body.nationality_group !== undefined) {
      const ng = validateEnum(body.nationality_group, patientsService.NATIONALITY_GROUPS);
      if (!ng) {
        throw new AppError(400, 'Invalid nationality_group.', 'VALIDATION_ERROR');
      }
      updates.nationalityGroup = ng;
    }

    if (body.in_catchment_area !== undefined) {
      updates.inCatchmentArea = Boolean(body.in_catchment_area);
    }

    if (body.blood_group !== undefined) {
      if (body.blood_group === null || body.blood_group === '') {
        updates.bloodGroup = null;
      } else {
        const bg = validateEnum(body.blood_group, patientsService.BLOOD_GROUPS);
        if (!bg) {
          throw new AppError(400, 'Invalid blood_group.', 'VALIDATION_ERROR');
        }
        updates.bloodGroup = bg;
      }
    }

    if (body.allergies !== undefined) {
      updates.allergies = validateOptionalShortText(body.allergies, 'allergies', 2000);
    }

    if (body.chronic_diseases !== undefined) {
      updates.chronicDiseases = validateOptionalShortText(
        body.chronic_diseases,
        'chronic_diseases',
        2000
      );
    }

    if (Object.keys(updates).length === 0) {
      throw new AppError(400, 'At least one updatable patient field is required.', 'VALIDATION_ERROR');
    }

    const patient = await patientsService.updatePatient({
      patientId,
      updates,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({
      success: true,
      data: { patient },
    });
  } catch (err) {
    return next(err);
  }
}

async function listEmergencyContacts(req, res, next) {
  try {
    const patientId = parsePositiveInt(req.params.id);
    if (!patientId) {
      throw new AppError(400, 'Invalid patient ID.', 'VALIDATION_ERROR');
    }

    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.query?.facility_id
    );
    await assertPatientFacilityScope(pool, patientId, scope.effectiveFacilityIds);

    const contacts = await patientsService.listEmergencyContacts(patientId);
    return res.status(200).json({
      success: true,
      data: { contacts, total: contacts.length },
    });
  } catch (err) {
    return next(err);
  }
}

async function addEmergencyContact(req, res, next) {
  try {
    const patientId = parsePositiveInt(req.params.id);
    if (!patientId) {
      throw new AppError(400, 'Invalid patient ID.', 'VALIDATION_ERROR');
    }

    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertPatientFacilityScope(pool, patientId, scope.effectiveFacilityIds);

    const parsed = validateEmergencyContactPayload(req.body, { partial: false });
    const contact = await patientsService.addEmergencyContact({
      patientId,
      ...parsed,
      isPrimary: Boolean(parsed.isPrimary),
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(201).json({
      success: true,
      data: { contact },
    });
  } catch (err) {
    return next(err);
  }
}

async function updateEmergencyContact(req, res, next) {
  try {
    const patientId = parsePositiveInt(req.params.id);
    const contactId = parsePositiveInt(req.params.contactId);
    if (!patientId || !contactId) {
      throw new AppError(400, 'Invalid patient ID or contact ID.', 'VALIDATION_ERROR');
    }

    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertPatientFacilityScope(pool, patientId, scope.effectiveFacilityIds);

    const parsed = validateEmergencyContactPayload(req.body, { partial: true });
    const updates = {};
    if (req.body?.full_name !== undefined) updates.fullName = parsed.fullName;
    if (req.body?.relationship !== undefined) updates.relationship = parsed.relationship;
    if (req.body?.phone !== undefined) updates.phone = parsed.phone;
    if (req.body?.alt_phone !== undefined) updates.altPhone = parsed.altPhone;
    if (req.body?.address !== undefined) updates.address = parsed.address;
    if (req.body?.notes !== undefined) updates.notes = parsed.notes;
    if (req.body?.is_primary !== undefined) updates.isPrimary = parsed.isPrimary;

    if (Object.keys(updates).length === 0) {
      throw new AppError(400, 'At least one emergency contact field is required.', 'VALIDATION_ERROR');
    }

    const contact = await patientsService.updateEmergencyContact({
      patientId,
      contactId,
      updates,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({
      success: true,
      data: { contact },
    });
  } catch (err) {
    return next(err);
  }
}

async function deleteEmergencyContact(req, res, next) {
  try {
    const patientId = parsePositiveInt(req.params.id);
    const contactId = parsePositiveInt(req.params.contactId);
    if (!patientId || !contactId) {
      throw new AppError(400, 'Invalid patient ID or contact ID.', 'VALIDATION_ERROR');
    }

    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.query?.facility_id
    );
    await assertPatientFacilityScope(pool, patientId, scope.effectiveFacilityIds);

    const result = await patientsService.deleteEmergencyContact({
      patientId,
      contactId,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (err) {
    return next(err);
  }
}

async function getPatientHistory(req, res, next) {
  try {
    const patientId = parsePositiveInt(req.params.id);
    if (!patientId) {
      throw new AppError(400, 'Invalid patient ID.', 'VALIDATION_ERROR');
    }

    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.query?.facility_id
    );
    await assertPatientFacilityScope(pool, patientId, scope.effectiveFacilityIds);

    const userPerms = new Set(req.user.permissions || []);
    const includeBilling =
      userPerms.has('billing.manage') ||
      userPerms.has('finance.invoices.view') ||
      userPerms.has('finance.patient_ar.view');
    const includeInsuranceDetails =
      userPerms.has('insurance.view') ||
      userPerms.has('patients.insurance.manage') ||
      userPerms.has('insurance.claims.approve') ||
      userPerms.has('billing.manage');
    const includeTriage = userPerms.has('triage.view') || userPerms.has('triage.record');
    const includeConsultations =
      userPerms.has('consultations.view') || userPerms.has('consultations.create');

    const history = await patientsService.getPatientHistory(patientId, {
      includeBilling,
      includeInsuranceDetails,
      includeTriage,
      includeConsultations,
      canInvestigateIncidents: userPerms.has('incidents.investigate'),
    });
    return res.status(200).json({
      success: true,
      data: { history },
    });
  } catch (err) {
    return next(err);
  }
}

async function listImmunizations(req, res, next) {
  try {
    const immSvc = require('../services/immunizations.service');
    const { resolveReportFacilityScope } = require('../services/reportScope.service');
    const scope = resolveReportFacilityScope(req.user, ['patients.view', 'patients.update']);
    const data = await immSvc.listPatientImmunizations({ patientId: req.params.id, facilityIds: scope.allowedFacilityIds });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function recordImmunization(req, res, next) {
  try {
    const immSvc = require('../services/immunizations.service');
    const { resolveReportFacilityScope } = require('../services/reportScope.service');
    const scope = resolveReportFacilityScope(req.user, ['patients.update', 'patients.view'], req.body?.facility_id);
    const data = await immSvc.recordImmunization({
      patientId: req.params.id,
      facilityId: scope.requestedFacilityId || scope.effectiveFacilityId || null,
      visitId: req.body?.visit_id || null,
      vaccineName: req.body?.vaccine_name,
      vaccineCode: req.body?.vaccine_code || null,
      doseNumber: req.body?.dose_number || 1,
      lotNumber: req.body?.lot_number || null,
      administeredDate: req.body?.administered_date,
      site: req.body?.site || null,
      route: req.body?.route || null,
      nextDueDate: req.body?.next_due_date || null,
      notes: req.body?.notes || null,
      actorId: req.user.id,
      facilityIds: scope.allowedFacilityIds,
      requestMeta: { ipAddress: req.ip || null, userAgent: req.get('user-agent') || null },
    });
    res.status(201).json({ success: true, message: 'Immunization recorded.', data });
  } catch (err) {
    next(err);
  }
}

async function cancelImmunization(req, res, next) {
  try {
    const immSvc = require('../services/immunizations.service');
    const { resolveReportFacilityScope } = require('../services/reportScope.service');
    const scope = resolveReportFacilityScope(req.user, ['patients.update']);
    const data = await immSvc.cancelImmunization({
      immunizationId: req.params.immId,
      reason: req.body?.cancellation_reason || req.body?.reason,
      actorId: req.user.id,
      facilityIds: scope.allowedFacilityIds,
      requestMeta: { ipAddress: req.ip || null, userAgent: req.get('user-agent') || null },
    });
    res.json({ success: true, message: 'Immunization cancelled.', data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  listPatients,
  checkDuplicates,
  getPatientById,
  createPatient,
  updatePatient,
  listEmergencyContacts,
  addEmergencyContact,
  updateEmergencyContact,
  deleteEmergencyContact,
  getPatientHistory,
  listImmunizations,
  recordImmunization,
  cancelImmunization,
};
