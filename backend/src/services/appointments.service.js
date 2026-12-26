const crypto = require('crypto');
const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { escapeLikePattern } = require('../utils/validation');
const { logAuditEvent } = require('./audit.service');
const visitsService = require('./visits.service');

const APPOINTMENT_STATUSES = [
  'scheduled',
  'confirmed',
  'checked_in',
  'completed',
  'cancelled',
  'no_show',
];

const ACTIVE_APPOINTMENT_STATUSES = ['scheduled', 'confirmed', 'checked_in'];

const ALLOWED_APPOINTMENT_TRANSITIONS = {
  scheduled: ['scheduled', 'confirmed', 'no_show'],
  confirmed: ['confirmed', 'scheduled', 'no_show'],
  checked_in: ['checked_in', 'completed'],
  completed: ['completed'],
  cancelled: ['cancelled'],
  no_show: ['no_show'],
};

function generateAppointmentNoCandidate() {
  const year = new Date().getUTCFullYear();
  const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `APT-${year}-${suffix}`; // 15 chars, fits VARCHAR(24)
}

function formatDateOnly(val) {
  if (!val) return null;
  if (typeof val === 'string') return val.slice(0, 10);
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(val).slice(0, 10);
}

function formatTimeOnly(val) {
  if (!val) return null;
  const s = String(val).trim();
  return s.length >= 5 ? s.slice(0, 5) : s;
}

function parseJsonSafe(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function formatAppointmentRow(row) {
  return {
    id: Number(row.id),
    appointment_no: row.appointment_no || `APT-BASE-${String(row.id).padStart(4, '0')}`,
    patient_id: row.patient_id ? Number(row.patient_id) : null,
    patient_no: row.patient_no || null,
    patient_name: row.patient_name || null,
    patient_phone: row.patient_phone || null,
    patient_sex: row.patient_sex || null,
    patient_dob: formatDateOnly(row.patient_dob),
    department_id: row.department_id ? Number(row.department_id) : null,
    department_name: row.department_name || null,
    doctor_id: row.doctor_id ? Number(row.doctor_id) : null,
    doctor_name: row.doctor_name || null,
    service_id: row.service_id ? Number(row.service_id) : null,
    service_name: row.service_name || null,
    service_type: row.service_type || null,
    appointment_date: formatDateOnly(row.appointment_date),
    appointment_time: formatTimeOnly(row.appointment_time),
    status: row.status || 'scheduled',
    reason: row.reason || null,
    notes: row.notes || null,
    cancellation_reason: row.cancellation_reason || null,
    linked_visit_id: row.linked_visit_id ? Number(row.linked_visit_id) : null,
    linked_visit_no: row.linked_visit_no || null,
    linked_queue_status: row.linked_queue_status || null,
    facility_id: row.facility_id ?? null,
    created_by: row.created_by ?? null,
    created_by_name: row.created_by_name || null,
    updated_by: row.updated_by ?? null,
    created_at: row.created_at || null,
    updated_at: row.updated_at || null,
  };
}

async function getAppointmentReferenceOptions() {
  const opts = await visitsService.getReferenceOptions();
  return {
    departments: opts.departments,
    doctors: opts.clinicians,
    services: opts.services,
  };
}

async function listAppointments({
  search = null,
  status = null,
  departmentId = null,
  doctorId = null,
  patientId = null,
  dateFrom = null,
  dateTo = null,
  page = 1,
  limit = 20,
} = {}) {
  const conditions = [];
  const params = [];

  if (search) {
    const escaped = `%${escapeLikePattern(search)}%`;
    conditions.push(
      "(COALESCE(a.appointment_no, '') LIKE ? ESCAPE '\\\\' OR COALESCE(p.patient_no, '') LIKE ? ESCAPE '\\\\' OR COALESCE(p.full_name, '') LIKE ? ESCAPE '\\\\' OR COALESCE(p.phone, '') LIKE ? ESCAPE '\\\\')"
    );
    params.push(escaped, escaped, escaped, escaped);
  }
  if (status) {
    conditions.push('a.status = ?');
    params.push(status);
  }
  if (departmentId) {
    conditions.push('a.department_id = ?');
    params.push(departmentId);
  }
  if (doctorId) {
    conditions.push('a.doctor_id = ?');
    params.push(doctorId);
  }
  if (patientId) {
    conditions.push('a.patient_id = ?');
    params.push(patientId);
  }
  if (dateFrom) {
    conditions.push('a.appointment_date >= ?');
    params.push(dateFrom);
  }
  if (dateTo) {
    conditions.push('a.appointment_date <= ?');
    params.push(dateTo);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const offset = (page - 1) * limit;

  const [[countRow]] = await pool.execute(
    `SELECT COUNT(*) AS total
     FROM appointments a
     LEFT JOIN patients p ON p.id = a.patient_id
     ${whereClause}`,
    params
  );
  const total = Number(countRow.total || 0);

  const [rows] = await pool.execute(
    `SELECT
       a.id,
       a.appointment_no,
       a.patient_id,
       p.patient_no,
       p.full_name AS patient_name,
       p.phone AS patient_phone,
       p.sex AS patient_sex,
       DATE_FORMAT(p.date_of_birth, '%Y-%m-%d') AS patient_dob,
       a.department_id,
       d.name AS department_name,
       a.doctor_id,
       u_doc.full_name AS doctor_name,
       a.service_id,
       srv.name AS service_name,
       srv.service_type,
       DATE_FORMAT(a.appointment_date, '%Y-%m-%d') AS appointment_date,
       TIME_FORMAT(a.appointment_time, '%H:%i') AS appointment_time,
       a.status,
       a.reason,
       a.notes,
       a.cancellation_reason,
       vq.visit_id AS linked_visit_id,
       v.visit_no AS linked_visit_no,
       vq.queue_status AS linked_queue_status,
       a.facility_id,
       a.created_by,
       u_cre.full_name AS created_by_name,
       a.updated_by,
       a.created_at,
       a.updated_at
     FROM appointments a
     LEFT JOIN patients p ON p.id = a.patient_id
     LEFT JOIN departments d ON d.id = a.department_id
     LEFT JOIN users u_doc ON u_doc.id = a.doctor_id
     LEFT JOIN services srv ON srv.id = a.service_id
     LEFT JOIN visit_queues vq ON vq.appointment_id = a.id
     LEFT JOIN visits v ON v.id = vq.visit_id
     LEFT JOIN users u_cre ON u_cre.id = a.created_by
     ${whereClause}
     ORDER BY
       CASE WHEN a.status IN ('scheduled', 'confirmed') THEN 0 ELSE 1 END ASC,
       a.appointment_date ASC,
       COALESCE(a.appointment_time, '23:59:59') ASC,
       a.id DESC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );

  const [summaryRows] = await pool.execute(
    `SELECT status, COUNT(*) AS cnt FROM appointments GROUP BY status`
  );
  const summary = {
    scheduled: 0,
    confirmed: 0,
    checked_in: 0,
    completed: 0,
    cancelled: 0,
    no_show: 0,
    total: 0,
  };
  for (const s of summaryRows) {
    if (s.status && Object.prototype.hasOwnProperty.call(summary, s.status)) {
      const cnt = Number(s.cnt || 0);
      summary[s.status] = cnt;
      summary.total += cnt;
    }
  }

  return {
    appointments: rows.map(formatAppointmentRow),
    summary,
    pagination: {
      page,
      limit,
      total,
      total_pages: Math.max(1, Math.ceil(total / limit)),
    },
  };
}

async function getAppointmentById(appointmentId) {
  const [rows] = await pool.execute(
    `SELECT
       a.id,
       a.appointment_no,
       a.patient_id,
       p.patient_no,
       p.full_name AS patient_name,
       p.phone AS patient_phone,
       p.sex AS patient_sex,
       DATE_FORMAT(p.date_of_birth, '%Y-%m-%d') AS patient_dob,
       a.department_id,
       d.name AS department_name,
       a.doctor_id,
       u_doc.full_name AS doctor_name,
       a.service_id,
       srv.name AS service_name,
       srv.service_type,
       DATE_FORMAT(a.appointment_date, '%Y-%m-%d') AS appointment_date,
       TIME_FORMAT(a.appointment_time, '%H:%i') AS appointment_time,
       a.status,
       a.reason,
       a.notes,
       a.cancellation_reason,
       vq.visit_id AS linked_visit_id,
       v.visit_no AS linked_visit_no,
       vq.queue_status AS linked_queue_status,
       a.facility_id,
       a.created_by,
       u_cre.full_name AS created_by_name,
       a.updated_by,
       a.created_at,
       a.updated_at
     FROM appointments a
     LEFT JOIN patients p ON p.id = a.patient_id
     LEFT JOIN departments d ON d.id = a.department_id
     LEFT JOIN users u_doc ON u_doc.id = a.doctor_id
     LEFT JOIN services srv ON srv.id = a.service_id
     LEFT JOIN visit_queues vq ON vq.appointment_id = a.id
     LEFT JOIN visits v ON v.id = vq.visit_id
     LEFT JOIN users u_cre ON u_cre.id = a.created_by
     WHERE a.id = ?
     LIMIT 1`,
    [appointmentId]
  );

  if (rows.length === 0) {
    throw new AppError(404, 'Appointment not found.', 'APPOINTMENT_NOT_FOUND');
  }

  const [auditRows] = await pool.execute(
    `SELECT
       al.id,
       al.action,
       al.reason,
       al.old_value,
       al.new_value,
       al.created_at,
       u.full_name AS actor_name
     FROM audit_logs al
     LEFT JOIN users u ON u.id = al.user_id
     WHERE al.table_name = 'appointments' AND al.record_id = ?
     ORDER BY al.created_at DESC, al.id DESC
     LIMIT 25`,
    [appointmentId]
  );

  return {
    ...formatAppointmentRow(rows[0]),
    audit_history: auditRows.map((a) => ({
      id: Number(a.id),
      action: a.action,
      reason: a.reason || null,
      old_value: parseJsonSafe(a.old_value),
      new_value: parseJsonSafe(a.new_value),
      actor_name: a.actor_name || 'System',
      created_at: a.created_at,
    })),
  };
}

async function checkSlotConflicts(
  conn,
  { patientId, departmentId, doctorId = null, appointmentDate, appointmentTime = null, excludeId = 0 }
) {
  const timeNormalized = appointmentTime
    ? appointmentTime.length === 5
      ? `${appointmentTime}:00`
      : appointmentTime
    : null;

  const [patRows] = await conn.execute(
    `SELECT id, appointment_no, department_id, TIME_FORMAT(appointment_time, '%H:%i:%s') AS appointment_time
     FROM appointments
     WHERE patient_id = ?
       AND appointment_date = ?
       AND status IN ('scheduled', 'confirmed', 'checked_in')
       AND id <> ?
     FOR UPDATE`,
    [patientId, appointmentDate, excludeId]
  );

  for (const row of patRows) {
    const existingTime = row.appointment_time || null;
    if (timeNormalized && existingTime && existingTime === timeNormalized) {
      throw new AppError(
        409,
        `Patient already has an active appointment (${row.appointment_no || `#${row.id}`}) at ${formatTimeOnly(existingTime)} on ${appointmentDate}.`,
        'APPOINTMENT_CONFLICT'
      );
    }
    if (
      Number(row.department_id) === Number(departmentId) &&
      (!timeNormalized || !existingTime)
    ) {
      throw new AppError(
        409,
        `Patient already has an active appointment (${row.appointment_no || `#${row.id}`}) for this department on ${appointmentDate}.`,
        'APPOINTMENT_CONFLICT'
      );
    }
  }

  if (doctorId && timeNormalized) {
    const [docRows] = await conn.execute(
      `SELECT id, appointment_no, patient_id
       FROM appointments
       WHERE doctor_id = ?
         AND appointment_date = ?
         AND appointment_time = ?
         AND status IN ('scheduled', 'confirmed', 'checked_in')
         AND id <> ?
       FOR UPDATE`,
      [doctorId, appointmentDate, timeNormalized, excludeId]
    );
    if (docRows.length > 0) {
      throw new AppError(
        409,
        `Selected clinician already has a booking (${docRows[0].appointment_no || `#${docRows[0].id}`}) at ${formatTimeOnly(timeNormalized)} on ${appointmentDate}.`,
        'DOCTOR_SLOT_CONFLICT'
      );
    }
  }

  return timeNormalized;
}

async function validateAppointmentRefs(conn, { patientId, departmentId, doctorId = null, serviceId = null }) {
  const [patients] = await conn.execute(
    `SELECT id, registered_facility_id FROM patients WHERE id = ? FOR UPDATE`,
    [patientId]
  );
  if (patients.length === 0) {
    throw new AppError(404, 'Patient not found.', 'PATIENT_NOT_FOUND');
  }

  const [depts] = await conn.execute(
    `SELECT id, is_active FROM departments WHERE id = ? LIMIT 1`,
    [departmentId]
  );
  if (depts.length === 0) {
    throw new AppError(404, 'Department not found.', 'DEPARTMENT_NOT_FOUND');
  }
  if (Number(depts[0].is_active) !== 1) {
    throw new AppError(400, 'Selected department is inactive.', 'DEPARTMENT_INACTIVE');
  }

  if (doctorId) {
    const [docs] = await conn.execute(
      `SELECT u.id, u.is_active
       FROM users u
       INNER JOIN user_roles ur ON ur.user_id = u.id
       INNER JOIN roles r ON r.id = ur.role_id
       WHERE u.id = ?
         AND ur.is_active = 1
         AND LOWER(r.name) IN ('doctor', 'clinical_director')
       LIMIT 1`,
      [doctorId]
    );
    if (docs.length === 0 || Number(docs[0].is_active) !== 1) {
      throw new AppError(400, 'Selected doctor does not exist or is inactive.', 'VALIDATION_ERROR');
    }
  }

  if (serviceId) {
    const [services] = await conn.execute(`SELECT id FROM services WHERE id = ? LIMIT 1`, [serviceId]);
    if (services.length === 0) {
      throw new AppError(404, 'Selected service not found.', 'SERVICE_NOT_FOUND');
    }
  }

  return { patientFacilityId: patients[0].registered_facility_id ?? null };
}

async function createAppointment({
  patientId,
  departmentId,
  doctorId = null,
  serviceId = null,
  appointmentDate,
  appointmentTime = null,
  status = 'scheduled',
  reason = null,
  notes = null,
  actorId,
  requestMeta = {},
}) {
  const createdId = await withTransaction(async (conn) => {
    const { patientFacilityId } = await validateAppointmentRefs(conn, {
      patientId,
      departmentId,
      doctorId,
      serviceId,
    });

    const timeNormalized = await checkSlotConflicts(conn, {
      patientId,
      departmentId,
      doctorId,
      appointmentDate,
      appointmentTime,
    });

    let insertedId = null;
    let appointmentNo = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      appointmentNo = generateAppointmentNoCandidate();
      try {
        const [insRes] = await conn.execute(
          `INSERT INTO appointments
             (appointment_no, patient_id, department_id, doctor_id, service_id,
              appointment_date, appointment_time, status, reason, notes, facility_id, created_by, updated_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            appointmentNo,
            patientId,
            departmentId,
            doctorId || null,
            serviceId || null,
            appointmentDate,
            timeNormalized,
            status,
            reason,
            notes,
            patientFacilityId,
            actorId,
            actorId,
          ]
        );
        insertedId = insRes.insertId;
        break;
      } catch (err) {
        if (err && err.code === 'ER_DUP_ENTRY' && attempt < 4) continue;
        throw err;
      }
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'appointments',
        recordId: insertedId,
        newValue: {
          id: insertedId,
          appointment_no: appointmentNo,
          patient_id: patientId,
          department_id: departmentId,
          doctor_id: doctorId || null,
          service_id: serviceId || null,
          appointment_date: appointmentDate,
          appointment_time: formatTimeOnly(timeNormalized),
          status,
          reason,
          ...requestMeta,
        },
        reason: 'Appointment scheduled',
      },
      conn
    );

    return insertedId;
  });

  try {
    const gcal = require('./googleCalendar.service');
    await gcal.syncAppointmentToGoogle({ appointmentId: createdId, actorId });
  } catch {
    // Non-blocking external calendar sync
  }

  return getAppointmentById(createdId);
}

async function updateAppointment({
  appointmentId,
  updates,
  actorId,
  requestMeta = {},
}) {
  await withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT
         id, appointment_no, patient_id, department_id, doctor_id, service_id,
         DATE_FORMAT(appointment_date, '%Y-%m-%d') AS appointment_date,
         TIME_FORMAT(appointment_time, '%H:%i:%s') AS appointment_time,
         status, reason, notes
       FROM appointments
       WHERE id = ?
       FOR UPDATE`,
      [appointmentId]
    );
    if (rows.length === 0) {
      throw new AppError(404, 'Appointment not found.', 'APPOINTMENT_NOT_FOUND');
    }
    const current = rows[0];

    const isReschedulingOrReassigning =
      updates.departmentId !== undefined ||
      updates.doctorId !== undefined ||
      updates.serviceId !== undefined ||
      updates.appointmentDate !== undefined ||
      updates.appointmentTime !== undefined;

    if (isReschedulingOrReassigning && !['scheduled', 'confirmed'].includes(current.status)) {
      throw new AppError(
        409,
        `Cannot reschedule or modify clinician/department when appointment is "${current.status}".`,
        'INVALID_STATUS_TRANSITION'
      );
    }

    let nextStatus = current.status;
    if (updates.status !== undefined && updates.status !== current.status) {
      const allowed = ALLOWED_APPOINTMENT_TRANSITIONS[current.status] || [];
      if (!allowed.includes(updates.status)) {
        throw new AppError(
          409,
          `Invalid appointment status transition from "${current.status}" to "${updates.status}".`,
          'INVALID_STATUS_TRANSITION'
        );
      }
      nextStatus = updates.status;
    }

    const nextDeptId = updates.departmentId !== undefined ? updates.departmentId : current.department_id;
    const nextDoctorId = updates.doctorId !== undefined ? updates.doctorId : current.doctor_id;
    const nextServiceId = updates.serviceId !== undefined ? updates.serviceId : current.service_id;
    const nextDate = updates.appointmentDate !== undefined ? updates.appointmentDate : formatDateOnly(current.appointment_date);
    const nextTimeRaw = updates.appointmentTime !== undefined ? updates.appointmentTime : current.appointment_time;

    await validateAppointmentRefs(conn, {
      patientId: current.patient_id,
      departmentId: nextDeptId,
      doctorId: nextDoctorId,
      serviceId: nextServiceId,
    });

    const timeNormalized = await checkSlotConflicts(conn, {
      patientId: current.patient_id,
      departmentId: nextDeptId,
      doctorId: nextDoctorId,
      appointmentDate: nextDate,
      appointmentTime: nextTimeRaw,
      excludeId: appointmentId,
    });

    const nextReason = updates.reason !== undefined ? updates.reason : current.reason;
    const nextNotes = updates.notes !== undefined ? updates.notes : current.notes;

    await conn.execute(
      `UPDATE appointments
       SET department_id = ?,
           doctor_id = ?,
           service_id = ?,
           appointment_date = ?,
           appointment_time = ?,
           status = ?,
           reason = ?,
           notes = ?,
           updated_by = ?
       WHERE id = ?`,
      [
        nextDeptId,
        nextDoctorId || null,
        nextServiceId || null,
        nextDate,
        timeNormalized,
        nextStatus,
        nextReason,
        nextNotes,
        actorId,
        appointmentId,
      ]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'appointments',
        recordId: appointmentId,
        oldValue: {
          department_id: current.department_id,
          doctor_id: current.doctor_id,
          service_id: current.service_id,
          appointment_date: formatDateOnly(current.appointment_date),
          appointment_time: formatTimeOnly(current.appointment_time),
          status: current.status,
          reason: current.reason,
        },
        newValue: {
          department_id: nextDeptId,
          doctor_id: nextDoctorId || null,
          service_id: nextServiceId || null,
          appointment_date: nextDate,
          appointment_time: formatTimeOnly(timeNormalized),
          status: nextStatus,
          reason: nextReason,
          ...requestMeta,
        },
        reason: updates.auditReason || 'Appointment updated / rescheduled',
      },
      conn
    );
  });

  try {
    const gcal = require('./googleCalendar.service');
    await gcal.syncAppointmentToGoogle({ appointmentId, actorId });
  } catch {
    // Non-blocking external calendar sync
  }

  return getAppointmentById(appointmentId);
}

async function cancelAppointment({
  appointmentId,
  cancellationReason,
  actorId,
  requestMeta = {},
}) {
  await withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT id, appointment_no, status, cancellation_reason
       FROM appointments
       WHERE id = ?
       FOR UPDATE`,
      [appointmentId]
    );
    if (rows.length === 0) {
      throw new AppError(404, 'Appointment not found.', 'APPOINTMENT_NOT_FOUND');
    }
    const current = rows[0];
    if (!['scheduled', 'confirmed'].includes(current.status)) {
      throw new AppError(
        409,
        `Cannot cancel appointment from status "${current.status}".`,
        'INVALID_STATUS_TRANSITION'
      );
    }

    await conn.execute(
      `UPDATE appointments
       SET status = 'cancelled',
           cancellation_reason = ?,
           updated_by = ?
       WHERE id = ?`,
      [cancellationReason, actorId, appointmentId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'appointments',
        recordId: appointmentId,
        oldValue: { status: current.status, cancellation_reason: current.cancellation_reason },
        newValue: { status: 'cancelled', cancellation_reason: cancellationReason, ...requestMeta },
        reason: `Appointment cancelled: ${cancellationReason}`,
      },
      conn
    );
  });

  try {
    const gcal = require('./googleCalendar.service');
    await gcal.syncAppointmentToGoogle({ appointmentId, actorId });
  } catch {
    // Non-blocking external calendar sync
  }

  return getAppointmentById(appointmentId);
}

async function checkInAppointment({
  appointmentId,
  visitType = 'OPD',
  departmentId = null,
  assignedDoctorId = null,
  serviceId = null,
  payerType = 'self_pay',
  patientInsuranceId = null,
  initialQueueStatus = 'waiting_triage',
  isNewCase = true,
  handoffNotes = null,
  actorId,
  requestMeta = {},
}) {
  const appt = await getAppointmentById(appointmentId);
  if (!appt.patient_id) {
    throw new AppError(400, 'Appointment is not linked to a registered patient.', 'VALIDATION_ERROR');
  }

  const visit = await visitsService.openVisit({
    patientId: appt.patient_id,
    departmentId: departmentId || appt.department_id,
    visitType,
    visitSource: 'appointment',
    appointmentId: appt.id,
    assignedDoctorId: assignedDoctorId !== undefined && assignedDoctorId !== null ? assignedDoctorId : appt.doctor_id,
    serviceId: serviceId !== undefined && serviceId !== null ? serviceId : appt.service_id,
    payerType,
    patientInsuranceId,
    paymentGateEnforced: true,
    isNewCase,
    initialQueueStatus,
    handoffNotes,
    actorId,
    requestMeta,
  });

  const updatedAppt = await getAppointmentById(appointmentId);
  return {
    appointment: updatedAppt,
    visit,
  };
}

module.exports = {
  APPOINTMENT_STATUSES,
  ACTIVE_APPOINTMENT_STATUSES,
  ALLOWED_APPOINTMENT_TRANSITIONS,
  getAppointmentReferenceOptions,
  listAppointments,
  getAppointmentById,
  createAppointment,
  updateAppointment,
  cancelAppointment,
  checkInAppointment,
};
