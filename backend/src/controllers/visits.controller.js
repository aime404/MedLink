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
  assertPatientFacilityScope,
  assertVisitFacilityScope,
} = require('../services/reportScope.service');
const visitsService = require('../services/visits.service');

function validateOptionalIntRange(raw, fieldLabel, minVal, maxVal) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return null;
  }
  const num = Number(raw);
  if (!Number.isInteger(num) || num < minVal || num > maxVal) {
    throw new AppError(
      400,
      `${fieldLabel} must be an integer between ${minVal} and ${maxVal}.`,
      'VALIDATION_ERROR'
    );
  }
  return num;
}

function validateOptionalDecimalRange(raw, fieldLabel, minVal, maxVal) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return null;
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num < minVal || num > maxVal) {
    throw new AppError(
      400,
      `${fieldLabel} must be a number between ${minVal} and ${maxVal}.`,
      'VALIDATION_ERROR'
    );
  }
  return Math.round(num * 10) / 10;
}

async function getReferenceOptions(req, res, next) {
  try {
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.query.facility_id
    );
    let patientId = null;
    if (req.query.patient_id !== undefined && req.query.patient_id !== '') {
      patientId = parsePositiveInt(req.query.patient_id);
      if (!patientId) {
        throw new AppError(400, 'Invalid patient_id.', 'VALIDATION_ERROR');
      }
      await assertPatientFacilityScope(pool, patientId, scope.effectiveFacilityIds);
    }
    const data = await visitsService.getReferenceOptions({
      patientId,
      facilityIds: scope.effectiveFacilityIds,
      allowedDepartmentIds: scope.allowedDepartmentIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function listEligibleAppointments(req, res, next) {
  try {
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.query.facility_id
    );
    let patientId = null;
    if (req.query.patient_id !== undefined && req.query.patient_id !== '') {
      patientId = parsePositiveInt(req.query.patient_id);
      if (!patientId) {
        throw new AppError(400, 'Invalid patient_id filter.', 'VALIDATION_ERROR');
      }
      await assertPatientFacilityScope(pool, patientId, scope.effectiveFacilityIds);
    }
    const appointments = await visitsService.listEligibleAppointments({
      patientId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.status(200).json({
      success: true,
      data: { appointments, total: appointments.length },
    });
  } catch (err) {
    return next(err);
  }
}

async function listVisits(req, res, next) {
  try {
    const { page, limit } = validatePagination(req.query, { defaultLimit: 20, maxLimit: 100 });
    const search = sanitizeString(req.query.search, { maxLength: 100 });

    let status = null;
    if (req.query.status !== undefined && req.query.status !== '') {
      status = validateEnum(req.query.status, visitsService.VISIT_STATUSES);
      if (!status) {
        throw new AppError(400, 'Invalid visit status filter.', 'VALIDATION_ERROR');
      }
    }

    let queueStatus = null;
    if (req.query.queue_status !== undefined && req.query.queue_status !== '') {
      queueStatus = validateEnum(req.query.queue_status, visitsService.QUEUE_STATUSES);
      if (!queueStatus) {
        throw new AppError(400, 'Invalid queue_status filter.', 'VALIDATION_ERROR');
      }
    }

    let visitType = null;
    if (req.query.visit_type !== undefined && req.query.visit_type !== '') {
      visitType = validateEnum(String(req.query.visit_type).toUpperCase(), visitsService.VISIT_TYPES);
      if (!visitType) {
        throw new AppError(400, 'Invalid visit_type filter.', 'VALIDATION_ERROR');
      }
    }

    let visitSource = null;
    if (req.query.visit_source !== undefined && req.query.visit_source !== '') {
      visitSource = validateEnum(req.query.visit_source, visitsService.VISIT_SOURCES);
      if (!visitSource) {
        throw new AppError(400, 'Invalid visit_source filter.', 'VALIDATION_ERROR');
      }
    }

    let departmentId = null;
    if (req.query.department_id !== undefined && req.query.department_id !== '') {
      departmentId = parsePositiveInt(req.query.department_id);
      if (!departmentId) {
        throw new AppError(400, 'Invalid department_id filter.', 'VALIDATION_ERROR');
      }
    }

    let patientId = null;
    if (req.query.patient_id !== undefined && req.query.patient_id !== '') {
      patientId = parsePositiveInt(req.query.patient_id);
      if (!patientId) {
        throw new AppError(400, 'Invalid patient_id filter.', 'VALIDATION_ERROR');
      }
    }

    const activeOnly = req.query.active_only === '1' || req.query.active_only === 'true';
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.query.facility_id,
      departmentId
    );

    const result = await visitsService.listVisits({
      search,
      status,
      queueStatus,
      visitType,
      departmentId,
      visitSource,
      patientId,
      facilityIds: scope.effectiveFacilityIds,
      allowedDepartmentIds: scope.allowedDepartmentIds,
      activeOnly,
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

async function getVisitById(req, res, next) {
  try {
    const visitId = parsePositiveInt(req.params.id);
    if (!visitId) {
      throw new AppError(400, 'Invalid visit ID.', 'VALIDATION_ERROR');
    }

    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.query.facility_id
    );
    await assertVisitFacilityScope(pool, visitId, scope.effectiveFacilityIds);

    const perms = new Set(req.user.permissions || []);
    const includeTriage = perms.has('triage.view') || perms.has('triage.record');

    const visit = await visitsService.getVisitById(visitId, { includeTriage });
    return res.status(200).json({
      success: true,
      data: { visit },
    });
  } catch (err) {
    return next(err);
  }
}

async function openVisit(req, res, next) {
  try {
    const body = req.body || {};
    const patientId = parsePositiveInt(body.patient_id);
    if (!patientId) {
      throw new AppError(400, 'patient_id is required.', 'VALIDATION_ERROR');
    }

    let departmentId = null;
    if (body.department_id !== undefined && body.department_id !== null && body.department_id !== '') {
      departmentId = parsePositiveInt(body.department_id);
      if (!departmentId) {
        throw new AppError(400, 'Invalid department_id.', 'VALIDATION_ERROR');
      }
    }

    let appointmentId = null;
    if (body.appointment_id !== undefined && body.appointment_id !== null && body.appointment_id !== '') {
      appointmentId = parsePositiveInt(body.appointment_id);
      if (!appointmentId) {
        throw new AppError(400, 'Invalid appointment_id.', 'VALIDATION_ERROR');
      }
    }

    let assignedDoctorId = null;
    if (body.assigned_doctor_id !== undefined && body.assigned_doctor_id !== null && body.assigned_doctor_id !== '') {
      assignedDoctorId = parsePositiveInt(body.assigned_doctor_id);
      if (!assignedDoctorId) {
        throw new AppError(400, 'Invalid assigned_doctor_id.', 'VALIDATION_ERROR');
      }
    }

    let patientInsuranceId = null;
    if (body.patient_insurance_id !== undefined && body.patient_insurance_id !== null && body.patient_insurance_id !== '') {
      patientInsuranceId = parsePositiveInt(body.patient_insurance_id);
      if (!patientInsuranceId) {
        throw new AppError(400, 'Invalid patient_insurance_id.', 'VALIDATION_ERROR');
      }
    }

    let serviceId = null;
    if (body.service_id !== undefined && body.service_id !== null && body.service_id !== '') {
      serviceId = parsePositiveInt(body.service_id);
      if (!serviceId) {
        throw new AppError(400, 'Invalid service_id.', 'VALIDATION_ERROR');
      }
    }

    let payerType = 'self_pay';
    if (body.payer_type !== undefined && body.payer_type !== null && body.payer_type !== '') {
      payerType = validateEnum(body.payer_type, visitsService.PAYER_TYPES);
      if (!payerType) {
        throw new AppError(400, 'Invalid payer_type.', 'VALIDATION_ERROR');
      }
    }

    const handoffNotes =
      body.handoff_notes !== undefined && body.handoff_notes !== null && String(body.handoff_notes).trim() !== ''
        ? sanitizeString(body.handoff_notes, { maxLength: 255 })
        : null;

    let visitType = 'OPD';
    if (body.visit_type !== undefined && body.visit_type !== null && body.visit_type !== '') {
      visitType = validateEnum(String(body.visit_type).trim().toUpperCase(), visitsService.VISIT_TYPES);
      if (!visitType) {
        throw new AppError(400, 'visit_type must be OPD, IPD, or EMERGENCY.', 'VALIDATION_ERROR');
      }
    }

    let visitSource = appointmentId ? 'appointment' : 'walk_in';
    if (body.visit_source !== undefined && body.visit_source !== null && body.visit_source !== '') {
      visitSource = validateEnum(body.visit_source, visitsService.VISIT_SOURCES);
      if (!visitSource) {
        throw new AppError(400, 'visit_source must be walk_in or appointment.', 'VALIDATION_ERROR');
      }
    }

    let initialQueueStatus = null;
    if (body.initial_queue_status !== undefined && body.initial_queue_status !== null && body.initial_queue_status !== '') {
      initialQueueStatus = validateEnum(
        body.initial_queue_status,
        visitsService.INITIAL_QUEUE_STATUSES
      );
      if (!initialQueueStatus) {
        throw new AppError(
          400,
          'initial_queue_status must be waiting_reception, checked_in, or waiting_triage.',
          'VALIDATION_ERROR'
        );
      }
    }

    const isNewCase = body.is_new_case === undefined ? true : Boolean(body.is_new_case);

    const tariffLevelRaw = req.body?.tariff_level !== undefined ? Number(req.body.tariff_level) : 1;
    const tariffLevel = [1, 2, 3].includes(tariffLevelRaw) ? tariffLevelRaw : 1;
    // Stage 3 Closure: Payment gates are mandatory on every newly opened visit; staff cannot disable via API.
    const paymentGateEnforced = true;

    const requestedFacilityId = parsePositiveInt(body.facility_id);
    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      requestedFacilityId,
      departmentId
    );
    await assertPatientFacilityScope(pool, patientId, scope.effectiveFacilityIds);

    const facilityId = requestedFacilityId || scope.effectiveFacilityId || parsePositiveInt(req.user?.facility_id) || null;
    const visit = await visitsService.openVisit({
      patientId,
      facilityId,
      departmentId,
      visitType,
      visitSource,
      appointmentId,
      assignedDoctorId,
      serviceId,
      payerType,
      patientInsuranceId,
      tariffLevel,
      paymentGateEnforced,
      isNewCase,
      initialQueueStatus,
      handoffNotes,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(201).json({
      success: true,
      data: { visit },
    });
  } catch (err) {
    return next(err);
  }
}

async function updateVisitQueue(req, res, next) {
  try {
    const visitId = parsePositiveInt(req.params.id);
    if (!visitId) {
      throw new AppError(400, 'Invalid visit ID.', 'VALIDATION_ERROR');
    }

    const body = req.body || {};
    let queueStatus;
    if (body.queue_status !== undefined && body.queue_status !== null && body.queue_status !== '') {
      queueStatus = validateEnum(body.queue_status, visitsService.QUEUE_STATUSES);
      if (!queueStatus) {
        throw new AppError(400, 'Invalid queue_status.', 'VALIDATION_ERROR');
      }
    }

    let departmentId;
    if (body.department_id !== undefined && body.department_id !== null && body.department_id !== '') {
      departmentId = parsePositiveInt(body.department_id);
      if (!departmentId) {
        throw new AppError(400, 'Invalid department_id.', 'VALIDATION_ERROR');
      }
    }

    let assignedDoctorId;
    if (body.assigned_doctor_id !== undefined) {
      if (body.assigned_doctor_id === null || body.assigned_doctor_id === '') {
        assignedDoctorId = null;
      } else {
        assignedDoctorId = parsePositiveInt(body.assigned_doctor_id);
        if (!assignedDoctorId) {
          throw new AppError(400, 'Invalid assigned_doctor_id.', 'VALIDATION_ERROR');
        }
      }
    }

    let handoffNotes;
    if (body.handoff_notes !== undefined) {
      handoffNotes =
        body.handoff_notes === null || String(body.handoff_notes).trim() === ''
          ? null
          : sanitizeString(body.handoff_notes, { maxLength: 255 });
    }

    const reason =
      body.reason !== undefined && body.reason !== null
        ? sanitizeString(body.reason, { maxLength: 255 })
        : null;

    if (
      queueStatus === undefined &&
      departmentId === undefined &&
      assignedDoctorId === undefined &&
      handoffNotes === undefined
    ) {
      throw new AppError(
        400,
        'Specify queue_status, department_id, assigned_doctor_id, or handoff_notes to update.',
        'VALIDATION_ERROR'
      );
    }

    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      body.facility_id ?? req.query?.facility_id,
      departmentId
    );
    await assertVisitFacilityScope(pool, visitId, scope.effectiveFacilityIds);

    const visit = await visitsService.updateVisitQueueStatus({
      visitId,
      queueStatus,
      departmentId,
      assignedDoctorId,
      handoffNotes,
      reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({
      success: true,
      data: { visit },
    });
  } catch (err) {
    return next(err);
  }
}

async function listVisitTriage(req, res, next) {
  try {
    const visitId = parsePositiveInt(req.params.id);
    if (!visitId) {
      throw new AppError(400, 'Invalid visit ID.', 'VALIDATION_ERROR');
    }

    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.query?.facility_id
    );
    await assertVisitFacilityScope(pool, visitId, scope.effectiveFacilityIds);

    const triageHistory = await visitsService.listVisitTriageHistory(visitId);
    return res.status(200).json({
      success: true,
      data: {
        visit_id: visitId,
        triage_history: triageHistory,
        total: triageHistory.length,
      },
    });
  } catch (err) {
    return next(err);
  }
}

async function recordTriage(req, res, next) {
  try {
    const visitId = parsePositiveInt(req.params.id);
    if (!visitId) {
      throw new AppError(400, 'Invalid visit ID.', 'VALIDATION_ERROR');
    }

    const scope = await resolveAppointmentScope(
      req.user,
      req.user?.permissions || [],
      req.body?.facility_id ?? req.query?.facility_id
    );
    await assertVisitFacilityScope(pool, visitId, scope.effectiveFacilityIds);

    const body = req.body || {};
    const bpSystolic = validateOptionalIntRange(body.bp_systolic, 'bp_systolic', 30, 300);
    const bpDiastolic = validateOptionalIntRange(body.bp_diastolic, 'bp_diastolic', 20, 200);
    const heartRate = validateOptionalIntRange(body.heart_rate, 'heart_rate', 20, 260);
    const respRate = validateOptionalIntRange(body.resp_rate, 'resp_rate', 5, 80);
    const temperature = validateOptionalDecimalRange(body.temperature, 'temperature', 30.0, 45.0);
    const spo2 = validateOptionalIntRange(body.spo2, 'spo2', 40, 100);
    const weightKg = validateOptionalDecimalRange(body.weight_kg, 'weight_kg', 0.3, 400);
    const heightCm = validateOptionalDecimalRange(body.height_cm, 'height_cm', 20, 260);
    const painScore = validateOptionalIntRange(body.pain_score, 'pain_score', 0, 10);

    let presentingSymptoms = null;
    if (
      body.presenting_symptoms !== undefined &&
      body.presenting_symptoms !== null &&
      String(body.presenting_symptoms).trim() !== ''
    ) {
      presentingSymptoms = sanitizeString(body.presenting_symptoms, { maxLength: 2000 });
      if (!presentingSymptoms) {
        throw new AppError(400, 'Presenting symptoms must not exceed 2000 characters.', 'VALIDATION_ERROR');
      }
    }

    let notes = null;
    if (body.notes !== undefined && body.notes !== null && String(body.notes).trim() !== '') {
      notes = sanitizeString(body.notes, { maxLength: 2000 });
      if (!notes) {
        throw new AppError(400, 'Triage notes must not exceed 2000 characters.', 'VALIDATION_ERROR');
      }
    }

    let urgencyCategory = null;
    if (
      body.urgency_category !== undefined &&
      body.urgency_category !== null &&
      String(body.urgency_category).trim() !== ''
    ) {
      urgencyCategory = validateEnum(
        String(body.urgency_category).trim().toLowerCase(),
        visitsService.URGENCY_CATEGORIES
      );
      if (!urgencyCategory) {
        throw new AppError(
          400,
          'urgency_category must be emergency, urgent, or routine.',
          'VALIDATION_ERROR'
        );
      }
    }

    const hasAnyInput = [
      bpSystolic,
      bpDiastolic,
      heartRate,
      respRate,
      temperature,
      spo2,
      weightKg,
      heightCm,
      painScore,
      presentingSymptoms,
      notes,
    ].some((v) => v !== null);
    if (!hasAnyInput) {
      throw new AppError(
        400,
        'Record at least one vital sign, pain score, presenting symptom, or assessment observation.',
        'VALIDATION_ERROR'
      );
    }

    let sentToDoctorId = null;
    if (body.sent_to_doctor_id !== undefined && body.sent_to_doctor_id !== null && body.sent_to_doctor_id !== '') {
      sentToDoctorId = parsePositiveInt(body.sent_to_doctor_id);
      if (!sentToDoctorId) {
        throw new AppError(400, 'Invalid sent_to_doctor_id.', 'VALIDATION_ERROR');
      }
    }

    let referredDepartmentId = null;
    if (
      body.referred_department_id !== undefined &&
      body.referred_department_id !== null &&
      body.referred_department_id !== ''
    ) {
      referredDepartmentId = parsePositiveInt(body.referred_department_id);
      if (!referredDepartmentId) {
        throw new AppError(400, 'Invalid referred_department_id.', 'VALIDATION_ERROR');
      }
    }

    const result = await visitsService.recordTriage({
      visitId,
      bpSystolic,
      bpDiastolic,
      heartRate,
      respRate,
      temperature,
      spo2,
      weightKg,
      heightCm,
      painScore,
      presentingSymptoms,
      notes,
      urgent: Boolean(body.urgent),
      urgencyCategory,
      sentToDoctorId,
      referredDepartmentId,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(201).json({
      success: true,
      data: result,
    });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  getReferenceOptions,
  listEligibleAppointments,
  listVisits,
  getVisitById,
  openVisit,
  updateVisitQueue,
  listVisitTriage,
  recordTriage,
};
