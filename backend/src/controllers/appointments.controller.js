const { AppError } = require('../middleware/error.middleware');
const {
  sanitizeString,
  parsePositiveInt,
  validateEnum,
  validateDateRange,
  validatePagination,
} = require('../utils/validation');
const { extractRequestMeta } = require('../services/audit.service');
const appointmentsService = require('../services/appointments.service');
const visitsService = require('../services/visits.service');
const { resolveAppointmentScope } = require('../services/reportScope.service');

function getTodayDateString() {
  return new Date().toISOString().slice(0, 10);
}

function validateAppointmentDate(raw, { required = false, allowPast = false } = {}) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    if (required) {
      throw new AppError(400, 'appointment_date is required (YYYY-MM-DD).', 'VALIDATION_ERROR');
    }
    return undefined;
  }
  const str = String(raw).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    throw new AppError(400, 'appointment_date must be formatted as YYYY-MM-DD.', 'VALIDATION_ERROR');
  }
  const parsed = new Date(`${str}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== str) {
    throw new AppError(400, 'appointment_date is not a valid calendar date.', 'VALIDATION_ERROR');
  }
  if (!allowPast && str < getTodayDateString()) {
    throw new AppError(400, 'appointment_date cannot be in the past.', 'VALIDATION_ERROR');
  }
  return str;
}

function validateOptionalAppointmentTime(raw) {
  if (raw === undefined) return undefined;
  if (raw === null || String(raw).trim() === '') return null;
  const str = String(raw).trim();
  const match = str.match(/^(\d{2}):(\d{2})(?::\d{2})?$/);
  if (!match) {
    throw new AppError(400, 'appointment_time must be formatted as HH:MM.', 'VALIDATION_ERROR');
  }
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    throw new AppError(400, 'appointment_time has invalid hours or minutes.', 'VALIDATION_ERROR');
  }
  return `${match[1]}:${match[2]}`;
}

async function getReferenceOptions(req, res, next) {
  try {
    const data = await appointmentsService.getAppointmentReferenceOptions();
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function listAppointments(req, res, next) {
  try {
    const { page, limit } = validatePagination(req.query, { defaultLimit: 20, maxLimit: 100 });
    const search = sanitizeString(req.query.search, { maxLength: 100 });

    let status = null;
    if (req.query.status !== undefined && req.query.status !== '') {
      status = validateEnum(req.query.status, appointmentsService.APPOINTMENT_STATUSES);
      if (!status) {
        throw new AppError(400, 'Invalid appointment status filter.', 'VALIDATION_ERROR');
      }
    }

    let departmentId = null;
    if (req.query.department_id !== undefined && req.query.department_id !== '') {
      departmentId = parsePositiveInt(req.query.department_id);
      if (!departmentId) {
        throw new AppError(400, 'Invalid department_id filter.', 'VALIDATION_ERROR');
      }
    }

    let doctorId = null;
    if (req.query.doctor_id !== undefined && req.query.doctor_id !== '') {
      doctorId = parsePositiveInt(req.query.doctor_id);
      if (!doctorId) {
        throw new AppError(400, 'Invalid doctor_id filter.', 'VALIDATION_ERROR');
      }
    }

    let patientId = null;
    if (req.query.patient_id !== undefined && req.query.patient_id !== '') {
      patientId = parsePositiveInt(req.query.patient_id);
      if (!patientId) {
        throw new AppError(400, 'Invalid patient_id filter.', 'VALIDATION_ERROR');
      }
    }

    const range = validateDateRange(req.query.date_from, req.query.date_to);
    if (range.error) {
      throw new AppError(400, range.error, 'VALIDATION_ERROR');
    }

    const scope = resolveAppointmentScope(
      req.user,
      ['appointments.view', 'appointments.manage', 'appointments.create'],
      req.query.facility_id,
      departmentId
    );

    const result = await appointmentsService.listAppointments({
      search,
      status,
      departmentId,
      doctorId,
      patientId,
      dateFrom: range.from || null,
      dateTo: range.to || null,
      facilityIds: scope.effectiveFacilityIds,
      allowedDepartmentIds: scope.allowedDepartmentIds,
      page,
      limit,
    });

    return res.status(200).json({ success: true, data: result });
  } catch (err) {
    return next(err);
  }
}

async function getAppointmentById(req, res, next) {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      throw new AppError(400, 'Invalid appointment ID.', 'VALIDATION_ERROR');
    }
    const scope = resolveAppointmentScope(req.user, ['appointments.view', 'appointments.manage']);
    const appointment = await appointmentsService.getAppointmentById(id, {
      facilityIds: scope.effectiveFacilityIds,
      allowedDepartmentIds: scope.allowedDepartmentIds,
    });
    return res.status(200).json({ success: true, data: { appointment } });
  } catch (err) {
    return next(err);
  }
}

async function createAppointment(req, res, next) {
  try {
    const body = req.body || {};
    const patientId = parsePositiveInt(body.patient_id);
    if (!patientId) {
      throw new AppError(400, 'patient_id is required.', 'VALIDATION_ERROR');
    }

    const departmentId = parsePositiveInt(body.department_id);
    if (!departmentId) {
      throw new AppError(400, 'department_id is required.', 'VALIDATION_ERROR');
    }

    let doctorId = null;
    if (body.doctor_id !== undefined && body.doctor_id !== null && body.doctor_id !== '') {
      doctorId = parsePositiveInt(body.doctor_id);
      if (!doctorId) {
        throw new AppError(400, 'Invalid doctor_id.', 'VALIDATION_ERROR');
      }
    }

    let serviceId = null;
    if (body.service_id !== undefined && body.service_id !== null && body.service_id !== '') {
      serviceId = parsePositiveInt(body.service_id);
      if (!serviceId) {
        throw new AppError(400, 'Invalid service_id.', 'VALIDATION_ERROR');
      }
    }

    const appointmentDate = validateAppointmentDate(body.appointment_date, { required: true });
    const appointmentTime = validateOptionalAppointmentTime(body.appointment_time) ?? null;

    let status = 'scheduled';
    if (body.status !== undefined && body.status !== null && body.status !== '') {
      status = validateEnum(body.status, ['requested', 'pending_confirmation', 'scheduled', 'confirmed']);
      if (!status) {
        throw new AppError(
          400,
          'Initial appointment status must be requested, pending_confirmation, scheduled, or confirmed.',
          'VALIDATION_ERROR'
        );
      }
    }

    let consultationMode = 'in_person';
    if (body.consultation_mode !== undefined && body.consultation_mode !== null && body.consultation_mode !== '') {
      consultationMode = validateEnum(body.consultation_mode, ['in_person', 'virtual']);
      if (!consultationMode) {
        throw new AppError(400, 'consultation_mode must be in_person or virtual.', 'VALIDATION_ERROR');
      }
    }

    const reason =
      body.reason !== undefined && body.reason !== null && String(body.reason).trim() !== ''
        ? sanitizeString(body.reason, { maxLength: 255 })
        : null;
    const notes =
      body.notes !== undefined && body.notes !== null && String(body.notes).trim() !== ''
        ? sanitizeString(body.notes, { maxLength: 2000 })
        : null;

    const scope = resolveAppointmentScope(
      req.user,
      ['appointments.create', 'appointments.manage'],
      body.facility_id,
      departmentId
    );

    const appointment = await appointmentsService.createAppointment({
      patientId,
      departmentId,
      doctorId,
      serviceId,
      consultationMode,
      preparationInstructions: body.preparation_instructions || null,
      appointmentDate,
      appointmentTime,
      status,
      reason,
      notes,
      targetFacilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      allowedDepartmentIds: scope.allowedDepartmentIds,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(201).json({ success: true, data: { appointment } });
  } catch (err) {
    return next(err);
  }
}

async function updateAppointment(req, res, next) {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      throw new AppError(400, 'Invalid appointment ID.', 'VALIDATION_ERROR');
    }
    const body = req.body || {};
    const updates = {};

    if (body.department_id !== undefined) {
      const parsed = parsePositiveInt(body.department_id);
      if (!parsed) throw new AppError(400, 'Invalid department_id.', 'VALIDATION_ERROR');
      updates.departmentId = parsed;
    }

    if (body.doctor_id !== undefined) {
      if (body.doctor_id === null || body.doctor_id === '') {
        updates.doctorId = null;
      } else {
        const parsed = parsePositiveInt(body.doctor_id);
        if (!parsed) throw new AppError(400, 'Invalid doctor_id.', 'VALIDATION_ERROR');
        updates.doctorId = parsed;
      }
    }

    if (body.service_id !== undefined) {
      if (body.service_id === null || body.service_id === '') {
        updates.serviceId = null;
      } else {
        const parsed = parsePositiveInt(body.service_id);
        if (!parsed) throw new AppError(400, 'Invalid service_id.', 'VALIDATION_ERROR');
        updates.serviceId = parsed;
      }
    }

    if (body.appointment_date !== undefined) {
      updates.appointmentDate = validateAppointmentDate(body.appointment_date, { required: true });
    }
    if (body.appointment_time !== undefined) {
      updates.appointmentTime = validateOptionalAppointmentTime(body.appointment_time);
    }
    if (body.status !== undefined && body.status !== null && body.status !== '') {
      const nextStatus = validateEnum(body.status, ['requested', 'pending_confirmation', 'scheduled', 'confirmed', 'rescheduled', 'completed', 'no_show']);
      if (!nextStatus) {
        throw new AppError(
          400,
          'Status must be requested, pending_confirmation, scheduled, confirmed, rescheduled, completed, or no_show (use /cancel or /check-in for cancellation or arrival).',
          'VALIDATION_ERROR'
        );
      }
      updates.status = nextStatus;
    }
    if (body.reason !== undefined) {
      updates.reason =
        body.reason === null || String(body.reason).trim() === ''
          ? null
          : sanitizeString(body.reason, { maxLength: 255 });
    }
    if (body.notes !== undefined) {
      updates.notes =
        body.notes === null || String(body.notes).trim() === ''
          ? null
          : sanitizeString(body.notes, { maxLength: 2000 });
    }
    if (body.audit_reason !== undefined && body.audit_reason !== null) {
      updates.auditReason = sanitizeString(body.audit_reason, { maxLength: 255 });
    }

    if (Object.keys(updates).length === 0) {
      throw new AppError(400, 'Specify at least one appointment field to update.', 'VALIDATION_ERROR');
    }

    const scope = resolveAppointmentScope(
      req.user,
      ['appointments.update', 'appointments.manage'],
      body.facility_id,
      updates.departmentId || null
    );
    const requestedFacilityId =
      body.facility_id !== undefined && body.facility_id !== null && body.facility_id !== ''
        ? parsePositiveInt(body.facility_id)
        : null;

    const appointment = await appointmentsService.updateAppointment({
      appointmentId: id,
      updates,
      requestedFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      allowedDepartmentIds: scope.allowedDepartmentIds,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({ success: true, data: { appointment } });
  } catch (err) {
    return next(err);
  }
}

async function cancelAppointment(req, res, next) {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      throw new AppError(400, 'Invalid appointment ID.', 'VALIDATION_ERROR');
    }
    const reasonRaw = sanitizeString(req.body?.reason || req.body?.cancellation_reason, {
      maxLength: 255,
    });
    if (!reasonRaw || reasonRaw.length < 3) {
      throw new AppError(
        400,
        'Cancellation reason is required (minimum 3 characters).',
        'VALIDATION_ERROR'
      );
    }

    const scope = resolveAppointmentScope(req.user, ['appointments.cancel', 'appointments.manage']);
    const appointment = await appointmentsService.cancelAppointment({
      appointmentId: id,
      cancellationReason: reasonRaw,
      facilityIds: scope.effectiveFacilityIds,
      allowedDepartmentIds: scope.allowedDepartmentIds,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(200).json({ success: true, data: { appointment } });
  } catch (err) {
    return next(err);
  }
}

async function checkInAppointment(req, res, next) {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      throw new AppError(400, 'Invalid appointment ID.', 'VALIDATION_ERROR');
    }
    const body = req.body || {};

    let visitType = 'OPD';
    if (body.visit_type !== undefined && body.visit_type !== null && body.visit_type !== '') {
      visitType = validateEnum(String(body.visit_type).trim().toUpperCase(), visitsService.VISIT_TYPES);
      if (!visitType) {
        throw new AppError(400, 'visit_type must be OPD, IPD, or EMERGENCY.', 'VALIDATION_ERROR');
      }
    }

    let departmentId = null;
    if (body.department_id !== undefined && body.department_id !== null && body.department_id !== '') {
      departmentId = parsePositiveInt(body.department_id);
      if (!departmentId) throw new AppError(400, 'Invalid department_id.', 'VALIDATION_ERROR');
    }

    let assignedDoctorId = null;
    if (body.assigned_doctor_id !== undefined && body.assigned_doctor_id !== null && body.assigned_doctor_id !== '') {
      assignedDoctorId = parsePositiveInt(body.assigned_doctor_id);
      if (!assignedDoctorId) throw new AppError(400, 'Invalid assigned_doctor_id.', 'VALIDATION_ERROR');
    }

    let serviceId = null;
    if (body.service_id !== undefined && body.service_id !== null && body.service_id !== '') {
      serviceId = parsePositiveInt(body.service_id);
      if (!serviceId) throw new AppError(400, 'Invalid service_id.', 'VALIDATION_ERROR');
    }

    let payerType = 'self_pay';
    if (body.payer_type !== undefined && body.payer_type !== null && body.payer_type !== '') {
      payerType = validateEnum(body.payer_type, visitsService.PAYER_TYPES || ['self_pay', 'insurance', 'shared_payment', 'institutional_sponsor', 'approved_credit']);
      if (!payerType) throw new AppError(400, 'Invalid payer_type.', 'VALIDATION_ERROR');
    }

    let patientInsuranceId = null;
    if (body.patient_insurance_id !== undefined && body.patient_insurance_id !== null && body.patient_insurance_id !== '') {
      patientInsuranceId = parsePositiveInt(body.patient_insurance_id);
      if (!patientInsuranceId) throw new AppError(400, 'Invalid patient_insurance_id.', 'VALIDATION_ERROR');
    }

    let initialQueueStatus = 'waiting_triage';
    if (body.initial_queue_status !== undefined && body.initial_queue_status !== null && body.initial_queue_status !== '') {
      initialQueueStatus = validateEnum(body.initial_queue_status, visitsService.INITIAL_QUEUE_STATUSES);
      if (!initialQueueStatus) {
        throw new AppError(400, 'Invalid initial_queue_status.', 'VALIDATION_ERROR');
      }
    }

    const handoffNotes =
      body.handoff_notes !== undefined && body.handoff_notes !== null && String(body.handoff_notes).trim() !== ''
        ? sanitizeString(body.handoff_notes, { maxLength: 255 })
        : null;

    const scope = resolveAppointmentScope(req.user, ['visits.create'], body.facility_id, departmentId);
    const result = await appointmentsService.checkInAppointment({
      appointmentId: id,
      visitType,
      departmentId,
      assignedDoctorId,
      serviceId,
      payerType,
      patientInsuranceId,
      initialQueueStatus,
      isNewCase: body.is_new_case === undefined ? true : Boolean(body.is_new_case),
      handoffNotes,
      facilityIds: scope.effectiveFacilityIds,
      allowedDepartmentIds: scope.allowedDepartmentIds,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });

    return res.status(201).json({ success: true, data: result });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  getReferenceOptions,
  listAppointments,
  getAppointmentById,
  createAppointment,
  updateAppointment,
  cancelAppointment,
  checkInAppointment,
};
