const { pool } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const {
  sanitizeString,
  parsePositiveInt,
  validateEnum,
  validatePagination,
} = require('../utils/validation');
const { extractRequestMeta } = require('../services/audit.service');
const {
  resolveAppointmentScope,
  assertVisitFacilityScope,
  assertConsultationFacilityScope,
  assertOrderFacilityScope,
  assertPrescriptionFacilityScope,
} = require('../services/reportScope.service');
const consultationsService = require('../services/consultations.service');
const billingEngineService = require('../services/billingEngine.service');
const visitsService = require('../services/visits.service');

function parseOptionalPatientOrVisitGuard(queryOrBody = {}) {
  let expectedPatientId = null;
  if (queryOrBody.patient_id !== undefined && queryOrBody.patient_id !== null && queryOrBody.patient_id !== '') {
    expectedPatientId = parsePositiveInt(queryOrBody.patient_id);
    if (!expectedPatientId) {
      throw new AppError(400, 'Invalid patient_id parameter.', 'VALIDATION_ERROR');
    }
  }
  let expectedVisitId = null;
  if (queryOrBody.visit_id !== undefined && queryOrBody.visit_id !== null && queryOrBody.visit_id !== '') {
    expectedVisitId = parsePositiveInt(queryOrBody.visit_id);
    if (!expectedVisitId) {
      throw new AppError(400, 'Invalid visit_id parameter.', 'VALIDATION_ERROR');
    }
  }
  return { expectedPatientId, expectedVisitId };
}

const STRUCTURED_CONSULT_KEY_MAP = [
  ['complaints', 'complaints', 4000, 'Presenting complaints'],
  ['history_of_present_illness', 'historyOfPresentIllness', 4000, 'History of present illness'],
  ['medical_history', 'medicalHistory', 4000, 'Medical history'],
  ['surgical_history', 'surgicalHistory', 4000, 'Surgical history'],
  ['family_history', 'familyHistory', 4000, 'Family history'],
  ['current_medications', 'currentMedications', 4000, 'Current medications'],
  ['clinical_findings', 'clinicalFindings', 4000, 'Clinical findings'],
  ['clinical_notes', 'clinicalNotes', 5000, 'Clinical notes'],
  ['assessment', 'assessment', 4000, 'Clinical assessment'],
  ['treatment_plan', 'treatmentPlan', 4000, 'Treatment plan'],
  ['followup_instructions', 'followupInstructions', 3000, 'Follow-up instructions'],
];

function extractStructuredConsultationFields(body = {}, { forCreate = false } = {}) {
  const out = {};
  for (const [bodyKey, svcKey, maxLen, label] of STRUCTURED_CONSULT_KEY_MAP) {
    if (body[bodyKey] !== undefined) {
      if (body[bodyKey] === null || String(body[bodyKey]).trim() === '') {
        out[svcKey] = null;
      } else {
        const sanitized = sanitizeString(body[bodyKey], { maxLength: maxLen });
        if (!sanitized) {
          throw new AppError(400, `${label} exceeds allowed length (${maxLen} chars).`, 'VALIDATION_ERROR');
        }
        out[svcKey] = sanitized;
      }
    } else if (forCreate) {
      out[svcKey] = null;
    }
  }
  if (body.physical_exam !== undefined) {
    out.physicalExam = body.physical_exam;
  } else if (forCreate) {
    out.physicalExam = null;
  }
  return out;
}

async function getClinicalCatalogs(req, res, next) {
  try {
    const diagSearch = sanitizeString(req.query.diag_search, { maxLength: 100 });
    const catalogs = await consultationsService.getClinicalCatalogs({ diagSearch });
    return res.status(200).json({ success: true, data: catalogs });
  } catch (err) {
    return next(err);
  }
}

async function listDoctorQueue(req, res, next) {
  try {
    const { page, limit } = validatePagination(req.query, { defaultLimit: 20, maxLimit: 100 });
    const search = sanitizeString(req.query.search, { maxLength: 100 });

    let queueStatus = null;
    if (req.query.queue_status !== undefined && req.query.queue_status !== '') {
      queueStatus = validateEnum(req.query.queue_status, visitsService.QUEUE_STATUSES);
      if (!queueStatus) {
        throw new AppError(400, 'Invalid queue_status filter.', 'VALIDATION_ERROR');
      }
    }

    let departmentId = null;
    if (req.query.department_id !== undefined && req.query.department_id !== '') {
      departmentId = parsePositiveInt(req.query.department_id);
      if (!departmentId) {
        throw new AppError(400, 'Invalid department_id filter.', 'VALIDATION_ERROR');
      }
    }

    const includeCompleted =
      req.query.include_completed === '1' || req.query.include_completed === 'true';

    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.query.facility_id,
      departmentId
    );

    const data = await consultationsService.listDoctorQueue({
      search,
      queueStatus,
      departmentId,
      facilityIds: scope.effectiveFacilityIds,
      allowedDepartmentIds: scope.allowedDepartmentIds,
      includeCompleted,
      page,
      limit,
    });

    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getVisitClinicalWorkspace(req, res, next) {
  try {
    const visitId = parsePositiveInt(req.params.visitId);
    if (!visitId) {
      throw new AppError(400, 'Invalid visit ID.', 'VALIDATION_ERROR');
    }

    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.query?.facility_id
    );
    await assertVisitFacilityScope(pool, visitId, scope.effectiveFacilityIds);

    const { expectedPatientId } = parseOptionalPatientOrVisitGuard(req.query || {});
    const perms = new Set(req.user.permissions || []);
    const includeTriage = perms.has('triage.view') || perms.has('triage.record');
    const includeBillingSummary =
      perms.has('finance.invoices.view') || perms.has('billing.manage') || perms.has('finance.approve');

    const workspace = await consultationsService.getVisitClinicalWorkspace(visitId, {
      includeTriage,
      includeBillingSummary,
      expectedPatientId,
    });
    return res.status(200).json({ success: true, data: workspace });
  } catch (err) {
    return next(err);
  }
}

async function getConsultationById(req, res, next) {
  try {
    const consultationId = parsePositiveInt(req.params.id);
    if (!consultationId) {
      throw new AppError(400, 'Invalid consultation ID.', 'VALIDATION_ERROR');
    }
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.query?.facility_id
    );
    await assertConsultationFacilityScope(pool, consultationId, scope.effectiveFacilityIds);

    const { expectedPatientId, expectedVisitId } = parseOptionalPatientOrVisitGuard(req.query || {});
    const consultation = await consultationsService.getConsultationById(consultationId, {
      expectedVisitId,
      expectedPatientId,
    });
    return res.status(200).json({ success: true, data: { consultation } });
  } catch (err) {
    return next(err);
  }
}

async function createConsultation(req, res, next) {
  try {
    const visitId = parsePositiveInt(req.params.visitId);
    if (!visitId) {
      throw new AppError(400, 'Invalid visit ID.', 'VALIDATION_ERROR');
    }

    const body = req.body || {};
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      body.facility_id ?? req.query?.facility_id
    );
    await assertVisitFacilityScope(pool, visitId, scope.effectiveFacilityIds);

    const { expectedPatientId } = parseOptionalPatientOrVisitGuard(body);
    const structured = extractStructuredConsultationFields(body, { forCreate: true });

    let status = 'draft';
    if (body.status !== undefined && body.status !== null && body.status !== '') {
      status = validateEnum(body.status, ['draft', 'finalized']);
      if (!status) {
        throw new AppError(400, 'Initial consultation status must be "draft" or "finalized".', 'VALIDATION_ERROR');
      }
    }

    let diagnoses = [];
    if (body.diagnoses !== undefined) {
      if (!Array.isArray(body.diagnoses)) {
        throw new AppError(400, 'diagnoses must be an array.', 'VALIDATION_ERROR');
      }
      diagnoses = body.diagnoses.map((d) => {
        const diagnosisId = parsePositiveInt(d?.diagnosis_id);
        if (!diagnosisId) {
          throw new AppError(400, 'Each diagnosis item requires a valid diagnosis_id.', 'VALIDATION_ERROR');
        }
        let diagType = 'provisional';
        if (d?.diagnosis_type) {
          diagType = validateEnum(d.diagnosis_type, consultationsService.DIAGNOSIS_TYPES);
          if (!diagType) {
            throw new AppError(
              400,
              'diagnosis_type must be provisional, differential, or final.',
              'VALIDATION_ERROR'
            );
          }
        }
        const notes = d?.notes ? sanitizeString(d.notes, { maxLength: 500 }) : null;
        return {
          diagnosis_id: diagnosisId,
          is_primary: Boolean(d?.is_primary),
          diagnosis_type: diagType,
          notes,
        };
      });
    }

    const consultation = await consultationsService.createConsultation({
      visitId,
      expectedPatientId,
      ...structured,
      status,
      diagnoses,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(201).json({ success: true, data: { consultation } });
  } catch (err) {
    return next(err);
  }
}

async function updateConsultation(req, res, next) {
  try {
    const consultationId = parsePositiveInt(req.params.id);
    if (!consultationId) {
      throw new AppError(400, 'Invalid consultation ID.', 'VALIDATION_ERROR');
    }

    const body = req.body || {};
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      body.facility_id ?? req.query?.facility_id
    );
    await assertConsultationFacilityScope(pool, consultationId, scope.effectiveFacilityIds);

    const { expectedPatientId, expectedVisitId } = parseOptionalPatientOrVisitGuard({
      ...req.query,
      ...body,
    });
    const structured = extractStructuredConsultationFields(body, { forCreate: false });
    if (Object.keys(structured).length === 0) {
      throw new AppError(400, 'At least one consultation field is required to update.', 'VALIDATION_ERROR');
    }

    const consultation = await consultationsService.updateConsultation({
      consultationId,
      expectedVisitId,
      expectedPatientId,
      ...structured,
      actorId: req.user.id,
      actorRoles: req.user.roles || [],
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data: { consultation } });
  } catch (err) {
    return next(err);
  }
}

async function finalizeConsultation(req, res, next) {
  try {
    const consultationId = parsePositiveInt(req.params.id);
    if (!consultationId) {
      throw new AppError(400, 'Invalid consultation ID.', 'VALIDATION_ERROR');
    }
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertConsultationFacilityScope(pool, consultationId, scope.effectiveFacilityIds);

    const { expectedPatientId, expectedVisitId } = parseOptionalPatientOrVisitGuard({
      ...req.query,
      ...(req.body || {}),
    });

    const consultation = await consultationsService.finalizeConsultation({
      consultationId,
      expectedVisitId,
      expectedPatientId,
      actorId: req.user.id,
      actorRoles: req.user.roles || [],
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data: { consultation } });
  } catch (err) {
    return next(err);
  }
}

async function amendConsultation(req, res, next) {
  try {
    const consultationId = parsePositiveInt(req.params.id);
    if (!consultationId) {
      throw new AppError(400, 'Invalid consultation ID.', 'VALIDATION_ERROR');
    }
    const body = req.body || {};
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      body.facility_id ?? req.query?.facility_id
    );
    await assertConsultationFacilityScope(pool, consultationId, scope.effectiveFacilityIds);

    const { expectedPatientId, expectedVisitId } = parseOptionalPatientOrVisitGuard({
      ...req.query,
      ...body,
    });
    const reason = sanitizeString(body.reason, { maxLength: 500 });
    if (!reason || reason.trim().length < 5) {
      throw new AppError(400, 'Amendment reason is required (at least 5 characters).', 'VALIDATION_ERROR');
    }
    const structured = extractStructuredConsultationFields(body, { forCreate: false });
    if (Object.keys(structured).length === 0) {
      throw new AppError(400, 'Provide at least one clinical field to amend.', 'VALIDATION_ERROR');
    }

    const consultation = await consultationsService.amendConsultation({
      consultationId,
      expectedVisitId,
      expectedPatientId,
      reason: reason.trim(),
      ...structured,
      actorId: req.user.id,
      actorRoles: req.user.roles || [],
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data: { consultation } });
  } catch (err) {
    return next(err);
  }
}

async function addDiagnosis(req, res, next) {
  try {
    const consultationId = parsePositiveInt(req.params.id);
    const diagnosisId = parsePositiveInt(req.body?.diagnosis_id);
    if (!consultationId || !diagnosisId) {
      throw new AppError(400, 'Valid consultation ID and diagnosis_id are required.', 'VALIDATION_ERROR');
    }
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertConsultationFacilityScope(pool, consultationId, scope.effectiveFacilityIds);
    const { expectedPatientId, expectedVisitId } = parseOptionalPatientOrVisitGuard(req.body || {});
    let diagnosisType = 'provisional';
    if (req.body?.diagnosis_type !== undefined && req.body?.diagnosis_type !== '') {
      diagnosisType = validateEnum(req.body.diagnosis_type, consultationsService.DIAGNOSIS_TYPES);
      if (!diagnosisType) {
        throw new AppError(400, 'diagnosis_type must be provisional, differential, or final.', 'VALIDATION_ERROR');
      }
    }
    const notes = req.body?.notes ? sanitizeString(req.body.notes, { maxLength: 500 }) : null;

    const consultation = await consultationsService.addDiagnosisToConsultation({
      consultationId,
      expectedVisitId,
      expectedPatientId,
      diagnosisId,
      isPrimary: Boolean(req.body?.is_primary),
      diagnosisType,
      notes,
      actorId: req.user.id,
      actorRoles: req.user.roles || [],
      requestMeta: extractRequestMeta(req),
    });

    return res.status(201).json({ success: true, data: { consultation } });
  } catch (err) {
    return next(err);
  }
}

async function updateDiagnosis(req, res, next) {
  try {
    const consultationId = parsePositiveInt(req.params.id);
    const diagnosisId = parsePositiveInt(req.params.diagnosisId);
    if (!consultationId || !diagnosisId) {
      throw new AppError(400, 'Valid consultation ID and diagnosisId are required.', 'VALIDATION_ERROR');
    }
    const body = req.body || {};
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      body.facility_id ?? req.query?.facility_id
    );
    await assertConsultationFacilityScope(pool, consultationId, scope.effectiveFacilityIds);
    let diagnosisType = undefined;
    if (body.diagnosis_type !== undefined && body.diagnosis_type !== '') {
      diagnosisType = validateEnum(body.diagnosis_type, consultationsService.DIAGNOSIS_TYPES);
      if (!diagnosisType) {
        throw new AppError(400, 'diagnosis_type must be provisional, differential, or final.', 'VALIDATION_ERROR');
      }
    }
    const isPrimary = body.is_primary !== undefined ? Boolean(body.is_primary) : undefined;
    const notes =
      body.notes !== undefined
        ? body.notes === null || String(body.notes).trim() === ''
          ? null
          : sanitizeString(body.notes, { maxLength: 500 })
        : undefined;

    if (diagnosisType === undefined && isPrimary === undefined && notes === undefined) {
      throw new AppError(400, 'Provide diagnosis_type, is_primary, or notes to update.', 'VALIDATION_ERROR');
    }

    const consultation = await consultationsService.updateConsultationDiagnosis({
      consultationId,
      diagnosisId,
      isPrimary,
      diagnosisType,
      notes,
      actorId: req.user.id,
      actorRoles: req.user.roles || [],
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({ success: true, data: { consultation } });
  } catch (err) {
    return next(err);
  }
}

async function removeDiagnosis(req, res, next) {
  try {
    const consultationId = parsePositiveInt(req.params.id);
    const diagnosisId = parsePositiveInt(req.params.diagnosisId);
    if (!consultationId || !diagnosisId) {
      throw new AppError(400, 'Valid consultation ID and diagnosisId are required.', 'VALIDATION_ERROR');
    }

    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.query?.facility_id ?? req.body?.facility_id
    );
    await assertConsultationFacilityScope(pool, consultationId, scope.effectiveFacilityIds);

    const consultation = await consultationsService.removeDiagnosisFromConsultation({
      consultationId,
      diagnosisId,
      actorId: req.user.id,
      actorRoles: req.user.roles || [],
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({ success: true, data: { consultation } });
  } catch (err) {
    return next(err);
  }
}

async function createPrescription(req, res, next) {
  try {
    const visitId = parsePositiveInt(req.params.visitId);
    const drugId = parsePositiveInt(req.body?.drug_id);
    const quantity = parsePositiveInt(req.body?.quantity);
    if (!visitId || !drugId || !quantity) {
      throw new AppError(
        400,
        'visitId, drug_id, and positive integer quantity are required.',
        'VALIDATION_ERROR'
      );
    }

    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertVisitFacilityScope(pool, visitId, scope.effectiveFacilityIds);

    const dose = sanitizeString(req.body?.dose, { maxLength: 100 });
    const frequency = sanitizeString(req.body?.frequency, { maxLength: 100 });
    if (!dose || !frequency) {
      throw new AppError(400, 'dose and frequency are required (max 100 chars).', 'VALIDATION_ERROR');
    }

    let durationDays = null;
    if (
      req.body?.duration_days !== undefined &&
      req.body?.duration_days !== null &&
      req.body?.duration_days !== ''
    ) {
      durationDays = parsePositiveInt(req.body.duration_days);
      if (!durationDays || durationDays > 365) {
        throw new AppError(400, 'duration_days must be between 1 and 365.', 'VALIDATION_ERROR');
      }
    }

    const { expectedPatientId } = parseOptionalPatientOrVisitGuard(req.body || {});
    let consultationId = null;
    if (req.body?.consultation_id !== undefined && req.body?.consultation_id !== null && req.body?.consultation_id !== '') {
      consultationId = parsePositiveInt(req.body.consultation_id);
      if (!consultationId) {
        throw new AppError(400, 'Invalid consultation_id.', 'VALIDATION_ERROR');
      }
    }
    const instructions = req.body?.instructions ? sanitizeString(req.body.instructions, { maxLength: 500 }) : null;

    const prescription = await consultationsService.createPrescription({
      visitId,
      expectedPatientId,
      consultationId,
      drugId,
      dose,
      frequency,
      durationDays,
      instructions,
      quantity,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(201).json({ success: true, data: { prescription } });
  } catch (err) {
    return next(err);
  }
}

async function cancelPrescription(req, res, next) {
  try {
    const prescriptionId = parsePositiveInt(req.params.id);
    if (!prescriptionId) {
      throw new AppError(400, 'Invalid prescription ID.', 'VALIDATION_ERROR');
    }

    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertPrescriptionFacilityScope(pool, prescriptionId, scope.effectiveFacilityIds);

    const prescription = await consultationsService.cancelPrescription({
      prescriptionId,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({ success: true, data: { prescription } });
  } catch (err) {
    return next(err);
  }
}

async function createServiceOrder(req, res, next) {
  try {
    const visitId = parsePositiveInt(req.params.visitId);
    const serviceId = parsePositiveInt(req.body?.service_id);
    if (!visitId || !serviceId) {
      throw new AppError(400, 'Valid visitId and service_id are required.', 'VALIDATION_ERROR');
    }

    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertVisitFacilityScope(pool, visitId, scope.effectiveFacilityIds);

    let quantity = 1;
    if (req.body?.quantity !== undefined && req.body?.quantity !== null && req.body?.quantity !== '') {
      quantity = parsePositiveInt(req.body.quantity);
      if (!quantity || quantity > 100) {
        throw new AppError(400, 'quantity must be an integer between 1 and 100.', 'VALIDATION_ERROR');
      }
    }

    let priority = 'routine';
    if (req.body?.priority !== undefined && req.body?.priority !== null && req.body?.priority !== '') {
      priority = validateEnum(req.body.priority, ['routine', 'urgent', 'stat']);
      if (!priority) {
        throw new AppError(400, 'priority must be routine, urgent, or stat.', 'VALIDATION_ERROR');
      }
    }

    const { expectedPatientId } = parseOptionalPatientOrVisitGuard(req.body || {});
    let consultationId = null;
    if (req.body?.consultation_id !== undefined && req.body?.consultation_id !== null && req.body?.consultation_id !== '') {
      consultationId = parsePositiveInt(req.body.consultation_id);
      if (!consultationId) {
        throw new AppError(400, 'Invalid consultation_id.', 'VALIDATION_ERROR');
      }
    }
    const clinicalNotes = req.body?.clinical_notes
      ? sanitizeString(req.body.clinical_notes, { maxLength: 500 })
      : null;

    const serviceOrder = await consultationsService.createServiceOrder({
      visitId,
      expectedPatientId,
      consultationId,
      serviceId,
      departmentId: req.body?.department_id ? Number(req.body.department_id) : null,
      quantity,
      priority,
      clinicalNotes,
      allowDuplicate: Boolean(req.body?.allow_duplicate),
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(201).json({ success: true, data: { service_order: serviceOrder } });
  } catch (err) {
    return next(err);
  }
}

async function cancelServiceOrder(req, res, next) {
  try {
    const orderId = parsePositiveInt(req.params.id);
    if (!orderId) {
      throw new AppError(400, 'Invalid service order ID.', 'VALIDATION_ERROR');
    }

    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertOrderFacilityScope(pool, orderId, scope.effectiveFacilityIds);

    const reason =
      req.body?.reason !== undefined && req.body?.reason !== null
        ? sanitizeString(req.body.reason, { maxLength: 255 })
        : null;

    const serviceOrder = await consultationsService.cancelServiceOrder({
      orderId,
      reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({ success: true, data: { service_order: serviceOrder } });
  } catch (err) {
    return next(err);
  }
}

async function getReleasedServiceOrderReport(req, res, next) {
  try {
    const visitId = parsePositiveInt(req.params.visitId);
    const orderId = parsePositiveInt(req.params.orderId);
    if (!visitId || !orderId) {
      throw new AppError(400, 'Valid visitId and orderId are required.', 'VALIDATION_ERROR');
    }
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.query?.facility_id
    );
    await assertVisitFacilityScope(pool, visitId, scope.effectiveFacilityIds);
    await assertOrderFacilityScope(pool, orderId, scope.effectiveFacilityIds);
    const { expectedPatientId } = parseOptionalPatientOrVisitGuard(req.query || {});
    const data = await consultationsService.getReleasedOrderReportForVisit({
      visitId,
      orderId,
      expectedPatientId,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function reopenConsultation(req, res, next) {
  try {
    const consultationId = parsePositiveInt(req.params.id);
    if (!consultationId) {
      throw new AppError(400, 'Invalid consultation ID.', 'VALIDATION_ERROR');
    }
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertConsultationFacilityScope(pool, consultationId, scope.effectiveFacilityIds);

    const { expectedPatientId, expectedVisitId } = parseOptionalPatientOrVisitGuard(req.body || {});
    const reason = sanitizeString(req.body?.reason, { maxLength: 500 });
    const consultation = await consultationsService.reopenExpiredConsultation({
      consultationId,
      expectedVisitId,
      expectedPatientId,
      reason,
      actorId: req.user.id,
      actorRoles: (req.user.roles || []).map((r) => r.name || r),
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({
      success: true,
      message: 'Expired consultation reopened for a new 24-hour window.',
      data: { consultation },
    });
  } catch (err) {
    return next(err);
  }
}

async function getConsultationLifecycle(req, res, next) {
  try {
    const consultationId = parsePositiveInt(req.params.id);
    if (!consultationId) {
      throw new AppError(400, 'Invalid consultation ID.', 'VALIDATION_ERROR');
    }
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.query?.facility_id
    );
    await assertConsultationFacilityScope(pool, consultationId, scope.effectiveFacilityIds);

    const { expectedPatientId, expectedVisitId } = parseOptionalPatientOrVisitGuard(req.query || {});
    const events = await consultationsService.getConsultationLifecycle({
      consultationId,
      expectedVisitId,
      expectedPatientId,
    });
    return res.status(200).json({ success: true, data: { events } });
  } catch (err) {
    return next(err);
  }
}

async function completeConsultationVisit(req, res, next) {
  try {
    const visitId = parsePositiveInt(req.params.visitId);
    if (!visitId) {
      throw new AppError(400, 'Invalid visit ID.', 'VALIDATION_ERROR');
    }

    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertVisitFacilityScope(pool, visitId, scope.effectiveFacilityIds);

    let dischargeStatus = 'recovered';
    if (
      req.body?.discharge_status !== undefined &&
      req.body?.discharge_status !== null &&
      req.body?.discharge_status !== ''
    ) {
      dischargeStatus = validateEnum(
        req.body.discharge_status,
        consultationsService.DISCHARGE_STATUSES
      );
      if (!dischargeStatus) {
        throw new AppError(
          400,
          'discharge_status must be recovered, transferred, died, or absconded.',
          'VALIDATION_ERROR'
        );
      }
    }

    const workspace = await consultationsService.completeConsultationVisit({
      visitId,
      dischargeStatus,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({ success: true, data: workspace });
  } catch (err) {
    return next(err);
  }
}

async function recordNursingProcedure(req, res, next) {
  try {
    const visitId = parsePositiveInt(req.params.visitId);
    const serviceOrderId = req.body?.service_order_id ? parsePositiveInt(req.body.service_order_id) : null;
    const serviceId = req.body?.service_id ? parsePositiveInt(req.body.service_id) : null;
    if (!visitId || (!serviceId && !serviceOrderId)) {
      throw new AppError(400, 'Valid visitId and service_id (or service_order_id) are required.', 'VALIDATION_ERROR');
    }
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertVisitFacilityScope(pool, visitId, scope.effectiveFacilityIds);
    if (serviceOrderId) {
      await assertOrderFacilityScope(pool, serviceOrderId, scope.effectiveFacilityIds);
    }
    const mode = req.body?.mode === 'order' ? 'order' : 'deliver';
    let quantity = 1;
    if (req.body?.quantity !== undefined && req.body?.quantity !== null && req.body?.quantity !== '') {
      quantity = parsePositiveInt(req.body.quantity);
      if (!quantity || quantity > 100) {
        throw new AppError(400, 'quantity must be between 1 and 100.', 'VALIDATION_ERROR');
      }
    }
    const notes = req.body?.notes ? sanitizeString(req.body.notes, { maxLength: 500 }) : null;
    const data = await billingEngineService.recordNursingProcedure({
      visitId,
      serviceId,
      serviceOrderId,
      mode,
      quantity,
      notes,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function completeServiceOrderProcedure(req, res, next) {
  try {
    const orderId = parsePositiveInt(req.params.id);
    if (!orderId) {
      throw new AppError(400, 'Invalid service order ID.', 'VALIDATION_ERROR');
    }
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertOrderFacilityScope(pool, orderId, scope.effectiveFacilityIds);
    const expectedVisitId = req.body?.visit_id ? parsePositiveInt(req.body.visit_id) : null;
    const notes = req.body?.notes ? sanitizeString(req.body.notes, { maxLength: 500 }) : null;
    const data = await billingEngineService.completeServiceOrderProcedure({
      orderId,
      expectedVisitId,
      notes,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getDoctorDashboard(req, res, next) {
  try {
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.query?.facility_id,
      req.query?.department_id
    );
    const data = await consultationsService.getDoctorDashboard({
      actorId: req.user.id,
      facilityIds: scope.effectiveFacilityIds,
      allowedDepartmentIds: scope.allowedDepartmentIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  getClinicalCatalogs,
  listDoctorQueue,
  getDoctorDashboard,
  getVisitClinicalWorkspace,
  getConsultationById,
  createConsultation,
  updateConsultation,
  finalizeConsultation,
  amendConsultation,
  reopenConsultation,
  getConsultationLifecycle,
  addDiagnosis,
  updateDiagnosis,
  removeDiagnosis,
  createPrescription,
  cancelPrescription,
  createServiceOrder,
  cancelServiceOrder,
  getReleasedServiceOrderReport,
  completeConsultationVisit,
  recordNursingProcedure,
  completeServiceOrderProcedure,
};
