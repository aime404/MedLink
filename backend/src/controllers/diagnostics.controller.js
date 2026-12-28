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
  assertOrderFacilityScope,
  assertReportFacilityScope,
  assertSpecimenFacilityScope,
} = require('../services/reportScope.service');
const diagnosticsService = require('../services/diagnostics.service');

function parseOptionalNumeric(val) {
  if (val === undefined || val === null || String(val).trim() === '') {
    return { valid: true, value: null };
  }
  const n = Number(val);
  if (!Number.isFinite(n)) {
    return { valid: false, value: null };
  }
  return { valid: true, value: Number(n.toFixed(4)) };
}

function parseOptionalDateTime(val) {
  if (val === undefined || val === null || String(val).trim() === '') {
    return { valid: true, value: null };
  }
  const parsed = new Date(val);
  if (Number.isNaN(parsed.getTime())) {
    return { valid: false, value: null };
  }
  return { valid: true, value: parsed.toISOString().slice(0, 19).replace('T', ' ') };
}

async function getDashboard(req, res, next) {
  try {
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.query?.facility_id
    );
    const perms = new Set(req.user?.permissions || []);
    const data = await diagnosticsService.getDiagnosticsDashboard({
      canViewLab: perms.has('lab.view'),
      canViewImaging: perms.has('imaging.view'),
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function listOrders(modality, req, res, next) {
  try {
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.query?.facility_id
    );
    const { page, limit } = validatePagination(req.query, { defaultLimit: 20, maxLimit: 100 });
    const search = sanitizeString(req.query.search, { maxLength: 100 });

    let workflowStage = null;
    if (req.query.workflow_stage !== undefined && req.query.workflow_stage !== '') {
      workflowStage = validateEnum(req.query.workflow_stage, diagnosticsService.WORKFLOW_STAGES);
      if (!workflowStage) {
        throw new AppError(400, 'Invalid workflow_stage filter.', 'VALIDATION_ERROR');
      }
    }

    let priority = null;
    if (req.query.priority !== undefined && req.query.priority !== '') {
      priority = validateEnum(req.query.priority, diagnosticsService.ORDER_PRIORITIES);
      if (!priority) {
        throw new AppError(400, 'Invalid priority filter.', 'VALIDATION_ERROR');
      }
    }

    const openOnly = req.query.open_only === '1' || req.query.open_only === 'true';

    const data = await diagnosticsService.listDiagnosticOrders({
      modality,
      search,
      workflowStage,
      priority,
      facilityIds: scope.effectiveFacilityIds,
      openOnly,
      page,
      limit,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getOrderDetail(modality, req, res, next) {
  try {
    const orderId = parsePositiveInt(req.params.id);
    if (!orderId) {
      throw new AppError(400, 'Invalid diagnostic order ID.', 'VALIDATION_ERROR');
    }
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.query?.facility_id
    );
    await assertOrderFacilityScope(pool, orderId, scope.effectiveFacilityIds);
    const data = await diagnosticsService.getDiagnosticOrderDetail(orderId, {
      expectedModality: modality,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function updatePriority(modality, req, res, next) {
  try {
    const orderId = parsePositiveInt(req.params.id);
    if (!orderId) {
      throw new AppError(400, 'Invalid order ID.', 'VALIDATION_ERROR');
    }
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertOrderFacilityScope(pool, orderId, scope.effectiveFacilityIds);
    const priority = validateEnum(req.body?.priority, diagnosticsService.ORDER_PRIORITIES);
    if (!priority) {
      throw new AppError(400, 'Priority must be routine, urgent, or stat.', 'VALIDATION_ERROR');
    }
    const data = await diagnosticsService.updateOrderPriority({
      orderId,
      priority,
      expectedModality: modality,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, message: 'Order priority updated.', data });
  } catch (err) {
    return next(err);
  }
}

async function registerSpecimen(req, res, next) {
  try {
    const orderId = parsePositiveInt(req.params.id);
    if (!orderId) {
      throw new AppError(400, 'Invalid laboratory order ID.', 'VALIDATION_ERROR');
    }
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertOrderFacilityScope(pool, orderId, scope.effectiveFacilityIds);
    const body = req.body || {};
    const specimenType = sanitizeString(body.specimen_type, { maxLength: 80 });
    if (!specimenType || specimenType.length < 2) {
      throw new AppError(400, 'specimen_type is required (2–80 characters).', 'VALIDATION_ERROR');
    }
    const containerCode = sanitizeString(body.container_code, { maxLength: 64 }) || null;
    const notes = sanitizeString(body.notes, { maxLength: 255 }) || null;
    const collectedCheck = parseOptionalDateTime(body.collected_at);
    if (!collectedCheck.valid) {
      throw new AppError(400, 'Invalid collected_at datetime.', 'VALIDATION_ERROR');
    }

    const data = await diagnosticsService.registerSpecimen({
      orderId,
      specimenType,
      containerCode,
      notes,
      collectedAt: collectedCheck.value,
      equipmentId: body.equipment_id ? Number(body.equipment_id) : null,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({
      success: true,
      message: 'Laboratory specimen registered and collected.',
      data,
    });
  } catch (err) {
    return next(err);
  }
}

async function rejectSpecimen(req, res, next) {
  try {
    const specimenId = parsePositiveInt(req.params.specimenId);
    if (!specimenId) {
      throw new AppError(400, 'Invalid specimen ID.', 'VALIDATION_ERROR');
    }
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertSpecimenFacilityScope(pool, specimenId, scope.effectiveFacilityIds);
    const body = req.body || {};
    const rejectionReason = sanitizeString(body.rejection_reason, { maxLength: 255 });
    if (!rejectionReason || rejectionReason.length < 3) {
      throw new AppError(
        400,
        'rejection_reason is required (3–255 characters).',
        'VALIDATION_ERROR'
      );
    }
    const notes = sanitizeString(body.notes, { maxLength: 255 }) || null;

    const data = await diagnosticsService.rejectSpecimen({
      specimenId,
      rejectionReason,
      notes,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({
      success: true,
      message: 'Specimen rejected cleanly.',
      data,
    });
  } catch (err) {
    return next(err);
  }
}

async function enterLabResult(req, res, next) {
  try {
    const orderId = parsePositiveInt(req.params.id);
    if (!orderId) {
      throw new AppError(400, 'Invalid laboratory order ID.', 'VALIDATION_ERROR');
    }
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertOrderFacilityScope(pool, orderId, scope.effectiveFacilityIds);
    const body = req.body || {};
    const numericCheck = parseOptionalNumeric(body.numeric_value);
    if (!numericCheck.valid) {
      throw new AppError(400, 'numeric_value must be a valid finite number.', 'VALIDATION_ERROR');
    }

    const unit = sanitizeString(body.unit, { maxLength: 40 }) || null;
    const referenceRange = sanitizeString(body.reference_range, { maxLength: 100 }) || null;
    const abnormalFlag = body.abnormal_flag
      ? validateEnum(body.abnormal_flag, diagnosticsService.ABNORMAL_FLAGS)
      : 'normal';
    if (!abnormalFlag) {
      throw new AppError(
        400,
        'abnormal_flag must be normal, low, high, critical, or abnormal.',
        'VALIDATION_ERROR'
      );
    }

    const resultText = sanitizeString(body.result_text, { maxLength: 4000 });
    if (!resultText && numericCheck.value === null) {
      throw new AppError(
        400,
        'Enter either a numeric_value or textual result_text.',
        'VALIDATION_ERROR'
      );
    }
    const effectiveText = resultText || `${numericCheck.value}${unit ? ` ${unit}` : ''}`;
    const resultNotes = sanitizeString(body.result_notes, { maxLength: 2000 }) || null;

    const data = await diagnosticsService.upsertLabResult({
      orderId,
      numericValue: numericCheck.value,
      unit,
      referenceRange,
      abnormalFlag,
      resultText: effectiveText,
      resultNotes,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({
      success: true,
      message: 'Draft laboratory result saved.',
      data,
    });
  } catch (err) {
    return next(err);
  }
}

async function verifyLabResult(req, res, next) {
  try {
    const orderId = parsePositiveInt(req.params.id);
    if (!orderId) {
      throw new AppError(400, 'Invalid laboratory order ID.', 'VALIDATION_ERROR');
    }
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertOrderFacilityScope(pool, orderId, scope.effectiveFacilityIds);
    const verificationNotes = sanitizeString(req.body?.verification_notes, { maxLength: 255 }) || null;

    const data = await diagnosticsService.verifyLabResult({
      orderId,
      verificationNotes,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({
      success: true,
      message: 'Laboratory result verified cleanly.',
      data,
    });
  } catch (err) {
    return next(err);
  }
}

async function releaseLabResult(req, res, next) {
  try {
    const orderId = parsePositiveInt(req.params.id);
    if (!orderId) {
      throw new AppError(400, 'Invalid laboratory order ID.', 'VALIDATION_ERROR');
    }
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertOrderFacilityScope(pool, orderId, scope.effectiveFacilityIds);
    const data = await diagnosticsService.releaseLabResult({
      orderId,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({
      success: true,
      message: 'Laboratory result released to clinical care.',
      data,
    });
  } catch (err) {
    return next(err);
  }
}

async function scheduleImagingOrder(req, res, next) {
  try {
    const orderId = parsePositiveInt(req.params.id);
    if (!orderId) {
      throw new AppError(400, 'Invalid imaging order ID.', 'VALIDATION_ERROR');
    }
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertOrderFacilityScope(pool, orderId, scope.effectiveFacilityIds);
    const body = req.body || {};
    const dtCheck = parseOptionalDateTime(body.scheduled_for);
    if (!dtCheck.valid || !dtCheck.value) {
      throw new AppError(400, 'Valid scheduled_for datetime is required.', 'VALIDATION_ERROR');
    }
    const notes = sanitizeString(body.notes, { maxLength: 2000 }) || null;

    const data = await diagnosticsService.scheduleImagingOrder({
      orderId,
      scheduledFor: dtCheck.value,
      notes,
      equipmentId: body.equipment_id ? Number(body.equipment_id) : null,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({
      success: true,
      message: 'Imaging procedure scheduled.',
      data,
    });
  } catch (err) {
    return next(err);
  }
}

async function enterImagingReport(req, res, next) {
  try {
    const orderId = parsePositiveInt(req.params.id);
    if (!orderId) {
      throw new AppError(400, 'Invalid imaging order ID.', 'VALIDATION_ERROR');
    }
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertOrderFacilityScope(pool, orderId, scope.effectiveFacilityIds);
    const body = req.body || {};
    const dtCheck = parseOptionalDateTime(body.scheduled_for);
    if (!dtCheck.valid) {
      throw new AppError(400, 'Invalid scheduled_for datetime.', 'VALIDATION_ERROR');
    }
    const findings = sanitizeString(body.findings ?? body.result_text, { maxLength: 4000 });
    if (!findings || findings.length < 3) {
      throw new AppError(400, 'Imaging findings (result_text) are required.', 'VALIDATION_ERROR');
    }
    const impression = sanitizeString(body.impression, { maxLength: 2000 }) || null;
    const abnormalFlag = body.abnormal_flag
      ? validateEnum(body.abnormal_flag, diagnosticsService.ABNORMAL_FLAGS)
      : 'normal';
    if (!abnormalFlag) {
      throw new AppError(400, 'Invalid abnormal_flag value.', 'VALIDATION_ERROR');
    }
    const resultNotes = sanitizeString(body.result_notes, { maxLength: 2000 }) || null;

    const data = await diagnosticsService.upsertImagingReport({
      orderId,
      scheduledFor: dtCheck.value,
      findings,
      impression,
      abnormalFlag,
      resultNotes,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({
      success: true,
      message: 'Draft imaging findings saved.',
      data,
    });
  } catch (err) {
    return next(err);
  }
}

async function verifyAndReleaseImagingReport(req, res, next) {
  try {
    const orderId = parsePositiveInt(req.params.id);
    if (!orderId) {
      throw new AppError(400, 'Invalid imaging order ID.', 'VALIDATION_ERROR');
    }
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertOrderFacilityScope(pool, orderId, scope.effectiveFacilityIds);
    const body = req.body || {};
    const verificationNotes = sanitizeString(body.verification_notes, { maxLength: 255 }) || null;
    const releaseNow = body.release_now !== false;

    const data = await diagnosticsService.verifyAndReleaseImagingReport({
      orderId,
      verificationNotes,
      releaseNow,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({
      success: true,
      message: releaseNow ? 'Imaging report verified and released.' : 'Imaging report verified.',
      data,
    });
  } catch (err) {
    return next(err);
  }
}

async function startImagingExam(req, res, next) {
  try {
    const orderId = parsePositiveInt(req.params.id);
    if (!orderId) {
      throw new AppError(400, 'Invalid imaging order ID.', 'VALIDATION_ERROR');
    }
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertOrderFacilityScope(pool, orderId, scope.effectiveFacilityIds);
    const body = req.body || {};
    const notes = sanitizeString(body.notes, { maxLength: 500 }) || null;
    const patientIdentityVerified = Boolean(body.patient_identity_verified);
    const prepSafetyChecklist = sanitizeString(body.prep_safety_checklist, { maxLength: 1000 }) || null;
    const data = await diagnosticsService.startImagingExam({
      orderId,
      patientIdentityVerified,
      prepSafetyChecklist,
      notes,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({
      success: true,
      message: 'Imaging examination marked in progress.',
      data,
    });
  } catch (err) {
    return next(err);
  }
}

async function completeImagingExam(req, res, next) {
  try {
    const orderId = parsePositiveInt(req.params.id);
    if (!orderId) {
      throw new AppError(400, 'Invalid imaging order ID.', 'VALIDATION_ERROR');
    }
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertOrderFacilityScope(pool, orderId, scope.effectiveFacilityIds);
    const notes = sanitizeString(req.body?.notes, { maxLength: 500 }) || null;
    const data = await diagnosticsService.completeImagingExam({
      orderId,
      notes,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({
      success: true,
      message: 'Imaging examination completed.',
      data,
    });
  } catch (err) {
    return next(err);
  }
}

async function cancelOrder(modality, req, res, next) {
  try {
    const orderId = parsePositiveInt(req.params.id);
    if (!orderId) {
      throw new AppError(400, 'Invalid diagnostic order ID.', 'VALIDATION_ERROR');
    }
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertOrderFacilityScope(pool, orderId, scope.effectiveFacilityIds);
    const body = req.body || {};
    const reason = sanitizeString(body.reason, { maxLength: 255 });
    if (!reason || reason.length < 3) {
      throw new AppError(400, 'A cancellation reason (3–255 characters) is required.', 'VALIDATION_ERROR');
    }
    const mode = body.mode ? validateEnum(body.mode, ['cancelled', 'not_performed']) : 'cancelled';
    if (!mode) {
      throw new AppError(400, 'mode must be cancelled or not_performed.', 'VALIDATION_ERROR');
    }
    const data = await diagnosticsService.cancelDiagnosticOrder({
      orderId,
      expectedModality: modality,
      mode,
      reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({
      success: true,
      message: `Diagnostic order marked ${mode}.`,
      data,
    });
  } catch (err) {
    return next(err);
  }
}

async function acknowledgeCriticalResult(req, res, next) {
  try {
    const reportId = parsePositiveInt(req.params.id);
    if (!reportId) {
      throw new AppError(400, 'Invalid diagnostic report ID.', 'VALIDATION_ERROR');
    }
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertReportFacilityScope(pool, reportId, scope.effectiveFacilityIds);
    const data = await diagnosticsService.acknowledgeCriticalResult({
      reportId,
      escalationNotes: sanitizeString(req.body?.escalation_notes, { maxLength: 1000 }) || null,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function amendDiagnosticReport(req, res, next) {
  try {
    const reportId = parsePositiveInt(req.params.id);
    if (!reportId) {
      throw new AppError(400, 'Invalid diagnostic report ID.', 'VALIDATION_ERROR');
    }
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertReportFacilityScope(pool, reportId, scope.effectiveFacilityIds);
    const body = req.body || {};
    const amendmentReason = sanitizeString(body.amendment_reason, { maxLength: 500 });
    if (!amendmentReason || amendmentReason.length < 5) {
      throw new AppError(400, 'amendment_reason is required (5–500 characters).', 'VALIDATION_ERROR');
    }

    let numericValue;
    if (body.numeric_value !== undefined) {
      const numericCheck = parseOptionalNumeric(body.numeric_value);
      if (!numericCheck.valid) {
        throw new AppError(400, 'numeric_value must be a valid finite number.', 'VALIDATION_ERROR');
      }
      numericValue = numericCheck.value;
    }

    let abnormalFlag;
    if (body.abnormal_flag !== undefined && body.abnormal_flag !== null && body.abnormal_flag !== '') {
      abnormalFlag = validateEnum(body.abnormal_flag, diagnosticsService.ABNORMAL_FLAGS);
      if (!abnormalFlag) {
        throw new AppError(400, 'Invalid abnormal_flag value.', 'VALIDATION_ERROR');
      }
    }

    const data = await diagnosticsService.amendDiagnosticReport({
      reportId,
      numericValue,
      unit: body.unit !== undefined ? sanitizeString(body.unit, { maxLength: 40 }) || null : undefined,
      referenceRange: body.reference_range !== undefined ? sanitizeString(body.reference_range, { maxLength: 100 }) || null : undefined,
      abnormalFlag,
      resultText: (body.findings ?? body.result_text) !== undefined
        ? sanitizeString(body.findings ?? body.result_text, { maxLength: 4000 })
        : undefined,
      impression: body.impression !== undefined ? sanitizeString(body.impression, { maxLength: 2000 }) || null : undefined,
      resultNotes: body.result_notes !== undefined ? sanitizeString(body.result_notes, { maxLength: 2000 }) || null : undefined,
      amendmentReason,
      callerPermissions: req.user?.permissions || [],
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({
      success: true,
      message: 'Released diagnostic report formally amended.',
      data,
    });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  getDashboard,
  listLabOrders: (req, res, next) => listOrders('lab', req, res, next),
  getLabOrderDetail: (req, res, next) => getOrderDetail('lab', req, res, next),
  updateLabPriority: (req, res, next) => updatePriority('lab', req, res, next),
  registerSpecimen,
  rejectSpecimen,
  enterLabResult,
  verifyLabResult,
  releaseLabResult,
  cancelLabOrder: (req, res, next) => cancelOrder('lab', req, res, next),
  listImagingOrders: (req, res, next) => listOrders('imaging', req, res, next),
  getImagingOrderDetail: (req, res, next) => getOrderDetail('imaging', req, res, next),
  updateImagingPriority: (req, res, next) => updatePriority('imaging', req, res, next),
  scheduleImagingOrder,
  startImagingExam,
  completeImagingExam,
  enterImagingReport,
  verifyAndReleaseImagingReport,
  cancelImagingOrder: (req, res, next) => cancelOrder('imaging', req, res, next),
  acknowledgeCriticalResult,
  amendDiagnosticReport,
};
