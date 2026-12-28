const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const { generateCode } = require('../utils/money');
const docSvc = require('./patientDocuments.service');
const notifSvc = require('./stage5fNotifications.service');
const availSvc = require('./appointmentAvailability.service');
const virtualConsultSvc = require('./virtualConsultation.service');
const livekitSvc = require('./livekitTelehealth.service');

async function resolveAuthorizedPatientScope(userId, requestedPatientId = null) {
  const [ownRows] = await pool.execute(
    `SELECT ppa.id AS portal_account_id, ppa.patient_id, ppa.is_active, p.patient_no, p.full_name
     FROM patient_portal_accounts ppa
     JOIN patients p ON p.id = ppa.patient_id
     WHERE ppa.user_id = ? AND ppa.is_active = 1`,
    [Number(userId)]
  );

  const [depRows] = await pool.execute(
    `SELECT pg.patient_id, pg.relationship, p.patient_no, p.full_name
     FROM patient_guardians pg
     JOIN patients p ON p.id = pg.patient_id
     WHERE pg.guardian_user_id = ?
       AND pg.consent_status = 'active'
       AND pg.valid_from <= NOW()
       AND (pg.expires_at IS NULL OR pg.expires_at > NOW())`,
    [Number(userId)]
  );

  const authorizedIds = new Set([
    ...ownRows.map((r) => Number(r.patient_id)),
    ...depRows.map((r) => Number(r.patient_id)),
  ]);

  if (authorizedIds.size === 0) {
    throw new AppError(403, 'No active patient portal account or guardian authorization found.', 'PORTAL_ACCOUNT_INACTIVE');
  }

  let targetPatientId = ownRows[0]?.patient_id || depRows[0]?.patient_id;
  if (requestedPatientId !== null && requestedPatientId !== undefined) {
    const reqId = Number(requestedPatientId);
    if (!authorizedIds.has(reqId)) {
      throw new AppError(403, 'Access denied to another patient record.', 'CROSS_PATIENT_FORBIDDEN');
    }
    targetPatientId = reqId;
  }

  return {
    targetPatientId: Number(targetPatientId),
    authorizedIds: Array.from(authorizedIds),
    ownPatientId: ownRows[0]?.patient_id ? Number(ownRows[0].patient_id) : null,
    dependents: depRows,
  };
}

// ============================================================================
// STAFF ACCOUNT ACTIVATION / SUSPENSION
// ============================================================================

async function activatePortalAccount({ patientId, userId, verificationMethod = 'staff_kyc', actorId, requestMeta = {} }) {
  if (!patientId || !userId || !['staff_kyc', 'nida_otp', 'upid_otp'].includes(verificationMethod)) {
    throw new AppError(400, 'patient_id, user_id, and valid verification_method are required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [[pat]] = await conn.execute(`SELECT id FROM patients WHERE id = ?`, [Number(patientId)]);
    if (!pat) throw new AppError(404, 'Patient not found.', 'PATIENT_NOT_FOUND');
    const [[usr]] = await conn.execute(`SELECT id FROM users WHERE id = ?`, [Number(userId)]);
    if (!usr) throw new AppError(404, 'User not found.', 'USER_NOT_FOUND');
    const [[patRole]] = await conn.execute(`SELECT id FROM roles WHERE name = 'patient' LIMIT 1`);
    if (!patRole) throw new AppError(500, 'Patient role is missing.', 'CONFIG_ERROR');

    await conn.execute(
      `INSERT INTO patient_portal_accounts (user_id, patient_id, verification_method, verified_by, verified_at, is_active)
       VALUES (?, ?, ?, ?, NOW(), 1)
       ON DUPLICATE KEY UPDATE
         verification_method = VALUES(verification_method),
         verified_by = VALUES(verified_by),
         verified_at = NOW(),
         is_active = 1,
         suspended_at = NULL,
         suspension_reason = NULL`,
      [Number(userId), Number(patientId), verificationMethod, actorId]
    );

    await conn.execute(
      `INSERT IGNORE INTO user_roles (user_id, role_id, scope_type, is_active) VALUES (?, ?, 'own', 1)`,
      [Number(userId), patRole.id]
    );

    const [[acc]] = await conn.execute(`SELECT * FROM patient_portal_accounts WHERE user_id = ?`, [Number(userId)]);
    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'patient_portal_accounts', recordId: acc.id, newValue: { patient_id: patientId, user_id: userId, verification_method: verificationMethod }, ...requestMeta },
      conn
    );
    return acc;
  });
}

async function setPortalAccountStatus({ accountId, isActive, reason = null, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [[acc]] = await conn.execute(`SELECT * FROM patient_portal_accounts WHERE id = ? FOR UPDATE`, [Number(accountId)]);
    if (!acc) throw new AppError(404, 'Portal account not found.', 'PORTAL_ACCOUNT_NOT_FOUND');
    if (!isActive && (!reason || String(reason).trim().length < 3)) {
      throw new AppError(400, 'A suspension/revocation reason is required.', 'REASON_REQUIRED');
    }
    await conn.execute(
      `UPDATE patient_portal_accounts
       SET is_active = ?,
           suspended_at = CASE WHEN ? = 0 THEN NOW() ELSE NULL END,
           suspension_reason = CASE WHEN ? = 0 THEN ? ELSE NULL END
       WHERE id = ?`,
      [isActive ? 1 : 0, isActive ? 1 : 0, isActive ? 1 : 0, reason || null, acc.id]
    );
    if (!isActive) {
      await conn.execute(`UPDATE user_sessions SET status = 'revoked', revoked_at = NOW() WHERE user_id = ? AND status = 'active'`, [acc.user_id]);
    }
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'patient_portal_accounts', recordId: acc.id, newValue: { is_active: Boolean(isActive), reason }, ...requestMeta },
      conn
    );
    const [[updated]] = await conn.execute(`SELECT * FROM patient_portal_accounts WHERE id = ?`, [acc.id]);
    return updated;
  });
}

// ============================================================================
// PATIENT PORTAL DASHBOARD & CLINICAL VIEW (READ-ONLY CLINICAL DATA)
// ============================================================================

async function getPortalDashboard({ userId, requestedPatientId = null }) {
  const scope = await resolveAuthorizedPatientScope(userId, requestedPatientId);
  const pid = scope.targetPatientId;

  const [[profile]] = await pool.execute(
    `SELECT id, patient_no, full_name, date_of_birth, sex, phone, district, sector, cell, village, blood_group, allergies
     FROM patients WHERE id = ?`,
    [pid]
  );

  const [appointments] = await pool.execute(
    `SELECT a.id, a.appointment_no, a.facility_id, f.name AS facility_name,
            a.department_id, d.name AS department_name,
            a.doctor_id, u_doc.full_name AS doctor_name,
            a.service_id, s.name AS service_name,
            DATE_FORMAT(a.appointment_date, '%Y-%m-%d') AS appointment_date,
            TIME_FORMAT(a.appointment_time, '%H:%i:%s') AS appointment_time,
            a.status, a.reason, a.cancellation_reason,
            a.booking_source,
            DATE_FORMAT(a.previous_appointment_date, '%Y-%m-%d') AS previous_appointment_date,
            TIME_FORMAT(a.previous_appointment_time, '%H:%i:%s') AS previous_appointment_time,
            a.reschedule_reason
     FROM appointments a
     LEFT JOIN facilities f ON f.id = a.facility_id
     LEFT JOIN departments d ON d.id = a.department_id
     LEFT JOIN users u_doc ON u_doc.id = a.doctor_id
     LEFT JOIN services s ON s.id = a.service_id
     WHERE a.patient_id = ?
     ORDER BY a.appointment_date DESC, a.appointment_time DESC
     LIMIT 30`,
    [pid]
  );

  const [visits] = await pool.execute(
    `SELECT v.id, v.visit_no, v.visit_type, v.payer_type, v.status, v.created_at, f.name AS facility_name
     FROM visits v
     LEFT JOIN facilities f ON f.id = v.facility_id
     WHERE v.patient_id = ?
     ORDER BY v.id DESC LIMIT 20`,
    [pid]
  );

  // Strictly released diagnostic reports ONLY (never draft or verified-unreleased)
  const [releasedResults] = await pool.execute(
    `SELECT dr.id, dr.modality, dr.result_status, dr.result_text, dr.impression, dr.abnormal_flag, dr.released_at,
            s.name AS test_name, so.visit_id
     FROM diagnostic_reports dr
     JOIN service_orders so ON so.id = dr.service_order_id
     JOIN visits v ON v.id = so.visit_id
     JOIN services s ON s.id = so.service_id
     WHERE v.patient_id = ? AND dr.result_status = 'released'
     ORDER BY dr.released_at DESC
     LIMIT 30`,
    [pid]
  );

  const [prescriptions] = await pool.execute(
    `SELECT pr.id, pr.visit_id, pr.dose, pr.frequency, pr.duration_days, pr.instructions, pr.status, pr.created_at,
            d.name AS drug_name
     FROM prescriptions pr
     JOIN visits v ON v.id = pr.visit_id
     JOIN drugs d ON d.id = pr.drug_id
     WHERE v.patient_id = ?
     ORDER BY pr.id DESC LIMIT 30`,
    [pid]
  );

  const [invoices] = await pool.execute(
    `SELECT i.id, i.invoice_no, i.visit_id, i.total_amount, i.patient_amount, i.insurance_amount,
            COALESCE((
              SELECT SUM(p.amount) FROM payments p
              WHERE p.invoice_id = i.id AND p.approval_status = 'approved'
                AND p.transaction_kind IN ('payment', 'advance_allocation')
            ), 0) AS paid_amount,
            i.status, i.created_at
     FROM invoices i
     JOIN visits v ON v.id = i.visit_id
     WHERE v.patient_id = ?
     ORDER BY i.id DESC LIMIT 30`,
    [pid]
  );

  // Permitted patient documents ONLY (exclude restricted & sealed)
  const [documents] = await pool.execute(
    `SELECT id, visit_id, service_order_id, doc_type, title, description, original_filename, mime_type, file_size_bytes, confidentiality_level, created_at
     FROM patient_documents
     WHERE patient_id = ? AND is_archived = 0
       AND (confidentiality_level IS NULL OR confidentiality_level NOT IN ('restricted', 'sealed'))
     ORDER BY created_at DESC LIMIT 30`,
    [pid]
  );

  const notifications = await notifSvc.listMyNotifications({ userId, limit: 15 });

  return {
    profile,
    authorized_patients: scope.authorizedIds,
    dependents: scope.dependents,
    appointments,
    visits,
    released_results: releasedResults,
    prescriptions,
    invoices,
    documents,
    notifications,
  };
}

// ============================================================================
// PATIENT PORTAL APPOINTMENTS
// ============================================================================

async function notifyFacilityReceptionAndDoctor({ facilityId, doctorId = null, appointmentId, eventKeyPrefix, title, message }) {
  if (doctorId) {
    await notifSvc.createNotification({
      recipientUserId: Number(doctorId),
      facilityId: facilityId ? Number(facilityId) : null,
      category: 'appointments',
      severity: 'low',
      title,
      message,
      sourceModule: 'appointments',
      sourceTable: 'appointments',
      sourceId: appointmentId,
      actionUrl: '/appointments',
      eventKey: `${eventKeyPrefix}_doc_${doctorId}_${appointmentId}`,
      isMandatory: true,
    }).catch(() => {});
  }
  if (facilityId) {
    try {
      const [recRows] = await pool.execute(
        `SELECT DISTINCT u.id
         FROM users u
         JOIN user_roles ur ON ur.user_id = u.id AND ur.is_active = 1
         JOIN roles r ON r.id = ur.role_id
         WHERE u.is_active = 1
           AND LOWER(r.name) = 'receptionist'
           AND (ur.scope_type = 'org_wide' OR ur.facility_id = ? OR u.primary_facility_id = ?)
         LIMIT 10`,
        [Number(facilityId), Number(facilityId)]
      );
      for (const rec of recRows) {
        await notifSvc.createNotification({
          recipientUserId: Number(rec.id),
          facilityId: Number(facilityId),
          category: 'appointments',
          severity: 'low',
          title,
          message,
          sourceModule: 'appointments',
          sourceTable: 'appointments',
          sourceId: appointmentId,
          actionUrl: '/appointments',
          eventKey: `${eventKeyPrefix}_rec_${rec.id}_${appointmentId}`,
          isMandatory: true,
        }).catch(() => {});
      }
    } catch {
      // Non-blocking staff notification
    }
  }
}

async function getPortalBookingOptions({ userId, patientId = null, facilityId = null, departmentId = null }) {
  await resolveAuthorizedPatientScope(userId, patientId);
  return availSvc.getBookingDiscoveryOptions({ facilityId, departmentId });
}

async function getPortalAvailableSlots({ userId, patientId = null, facilityId, departmentId = null, doctorId, appointmentDate }) {
  await resolveAuthorizedPatientScope(userId, patientId);
  return availSvc.getAvailableSlots({ facilityId, departmentId, doctorId, appointmentDate });
}

async function validatePortalBookingRefsTx(conn, { facilityId, departmentId = null, doctorId = null, serviceId = null }) {
  const [[fac]] = await conn.execute(`SELECT id, is_active FROM facilities WHERE id = ? LIMIT 1`, [Number(facilityId)]);
  if (!fac || Number(fac.is_active) !== 1) {
    throw new AppError(404, 'Selected facility not found or inactive.', 'FACILITY_NOT_FOUND');
  }
  if (departmentId) {
    const [[dept]] = await conn.execute(`SELECT id, facility_id, is_active FROM departments WHERE id = ? LIMIT 1`, [Number(departmentId)]);
    if (!dept || Number(dept.is_active) !== 1) {
      throw new AppError(404, 'Selected department not found or inactive.', 'DEPARTMENT_NOT_FOUND');
    }
    if (dept.facility_id && Number(dept.facility_id) !== Number(facilityId)) {
      throw new AppError(403, 'Selected department does not belong to the chosen facility.', 'FORBIDDEN');
    }
  }
  if (doctorId) {
    const [docRows] = await conn.execute(
      `SELECT u.id, u.is_active, u.primary_facility_id, ur.facility_id, ur.scope_type
       FROM users u
       JOIN user_roles ur ON ur.user_id = u.id AND ur.is_active = 1
       JOIN roles r ON r.id = ur.role_id
       WHERE u.id = ? AND LOWER(r.name) IN ('doctor', 'clinical_director')`,
      [Number(doctorId)]
    );
    if (docRows.length === 0 || Number(docRows[0].is_active) !== 1) {
      throw new AppError(404, 'Selected doctor not found or inactive.', 'DOCTOR_NOT_FOUND');
    }
    const hasOrgWide = docRows.some((r) => r.scope_type === 'org_wide');
    const docFacs = new Set([
      ...docRows.filter((r) => r.primary_facility_id).map((r) => Number(r.primary_facility_id)),
      ...docRows.filter((r) => r.facility_id).map((r) => Number(r.facility_id)),
    ]);
    if (!hasOrgWide && docFacs.size > 0 && !docFacs.has(Number(facilityId))) {
      throw new AppError(403, 'Selected doctor is not authorized for the chosen facility.', 'FORBIDDEN');
    }
  }
  if (serviceId) {
    const [[svc]] = await conn.execute(`SELECT id, facility_id, is_active FROM services WHERE id = ? LIMIT 1`, [Number(serviceId)]);
    if (!svc || Number(svc.is_active) !== 1) {
      throw new AppError(404, 'Selected service not found or inactive.', 'SERVICE_NOT_FOUND');
    }
    if (svc.facility_id && Number(svc.facility_id) !== Number(facilityId)) {
      throw new AppError(403, 'Selected service does not belong to the chosen facility.', 'FORBIDDEN');
    }
  }
}

async function bookPortalAppointment({ userId, patientId = null, facilityId, departmentId = null, doctorId = null, serviceId = null, consultationMode = 'in_person', preparationInstructions = null, appointmentDate, appointmentTime, reason = null, requestMeta = {} }) {
  const scope = await resolveAuthorizedPatientScope(userId, patientId);
  const pid = scope.targetPatientId;
  const effMode = consultationMode === 'virtual' ? 'virtual' : 'in_person';
  if (!facilityId || !appointmentDate || !appointmentTime) {
    throw new AppError(400, 'facility_id, appointment_date, and appointment_time are required.', 'VALIDATION_ERROR');
  }
  if (effMode === 'virtual' && (!departmentId || !doctorId || !serviceId)) {
    throw new AppError(400, 'Virtual consultation booking requires department_id, doctor_id, and service_id.', 'VALIDATION_ERROR');
  }
  const timeNorm = String(appointmentTime).trim().length === 5 ? `${String(appointmentTime).trim()}:00` : String(appointmentTime).trim();

  const created = await withTransaction(async (conn) => {
    await validatePortalBookingRefsTx(conn, { facilityId, departmentId, doctorId, serviceId });

    const [patOverlap] = await conn.execute(
      `SELECT id FROM appointments
       WHERE patient_id = ? AND appointment_date = ? AND appointment_time = ?
         AND status IN ('requested', 'pending_confirmation', 'scheduled', 'confirmed', 'rescheduled', 'checked_in')
       LIMIT 1 FOR UPDATE`,
      [pid, appointmentDate, timeNorm]
    );
    if (patOverlap.length > 0) {
      throw new AppError(409, 'Patient already has an appointment at this date and time.', 'PATIENT_APPOINTMENT_CONFLICT');
    }

    if (doctorId) {
      await availSvc.assertDoctorScheduleAndLeaveTx(conn, {
        facilityId,
        departmentId,
        doctorId,
        appointmentDate,
        appointmentTime: timeNorm,
        enforceSchedule: true,
      });

      const [docOverlap] = await conn.execute(
        `SELECT id FROM appointments
         WHERE doctor_id = ? AND appointment_date = ? AND appointment_time = ?
           AND status IN ('requested', 'pending_confirmation', 'scheduled', 'confirmed', 'rescheduled', 'checked_in')
         LIMIT 1 FOR UPDATE`,
        [Number(doctorId), appointmentDate, timeNorm]
      );
      if (docOverlap.length > 0) {
        throw new AppError(409, 'Selected doctor slot is already booked.', 'SLOT_CONFLICT');
      }
    }

    const apptNo = generateCode('APT');
    let ins;
    try {
      [ins] = await conn.execute(
        `INSERT INTO appointments
           (appointment_no, patient_id, facility_id, department_id, doctor_id, service_id, consultation_mode,
            appointment_date, appointment_time, status, reason, booking_source, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'requested', ?, 'patient_portal', ?)`,
        [
          apptNo,
          pid,
          Number(facilityId),
          departmentId ? Number(departmentId) : null,
          doctorId ? Number(doctorId) : null,
          serviceId ? Number(serviceId) : null,
          effMode,
          appointmentDate,
          timeNorm,
          reason || (effMode === 'virtual' ? 'Virtual consultation booking' : 'Portal booking'),
          userId,
        ]
      );
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY' && String(err.message || '').includes('uq_appt_active_doctor_slot')) {
        throw new AppError(409, 'Selected doctor slot is already booked.', 'SLOT_CONFLICT');
      }
      throw err;
    }

    if (effMode === 'virtual') {
      await virtualConsultSvc.createVirtualRoomForAppointmentTx(conn, {
        appointmentId: ins.insertId,
        patientId: pid,
        doctorId: Number(doctorId),
        departmentId: Number(departmentId),
        facilityId: Number(facilityId),
        serviceId: Number(serviceId),
        preparationInstructions,
        actorId: userId,
        ipAddress: requestMeta?.ipAddress || null,
      });
    }

    await logAuditEvent(
      {
        userId,
        action: 'create',
        tableName: 'appointments',
        recordId: ins.insertId,
        newValue: {
          patient_id: pid,
          facility_id: Number(facilityId),
          department_id: departmentId ? Number(departmentId) : null,
          doctor_id: doctorId ? Number(doctorId) : null,
          service_id: serviceId ? Number(serviceId) : null,
          appointment_date: appointmentDate,
          appointment_time: timeNorm,
          status: 'requested',
          booking_source: 'patient_portal',
        },
        ...requestMeta,
      },
      conn
    );

    const [[row]] = await conn.execute(
      `SELECT *,
              DATE_FORMAT(appointment_date, '%Y-%m-%d') AS appointment_date,
              DATE_FORMAT(previous_appointment_date, '%Y-%m-%d') AS previous_appointment_date
       FROM appointments WHERE id = ?`,
      [ins.insertId]
    );
    return row;
  });

  await notifSvc.createNotification({
    recipientUserId: userId,
    facilityId: Number(facilityId),
    category: 'appointments',
    severity: 'low',
    title: 'Appointment Request Received',
    message: `Appointment ${created.appointment_no} requested for ${appointmentDate} at ${timeNorm.slice(0, 5)}.`,
    sourceModule: 'portal',
    sourceTable: 'appointments',
    sourceId: created.id,
    actionUrl: '/patient-portal',
    eventKey: `portal_appt_${created.id}`,
    isMandatory: true,
  }).catch(() => {});

  await notifyFacilityReceptionAndDoctor({
    facilityId,
    doctorId,
    appointmentId: created.id,
    eventKeyPrefix: 'portal_new_booking',
    title: 'New Patient Portal Appointment Request',
    message: `Appointment ${created.appointment_no} requested for ${appointmentDate} at ${timeNorm.slice(0, 5)}.`,
  });

  try {
    const gcal = require('./googleCalendar.service');
    await gcal.syncAppointmentToGoogle({ appointmentId: created.id, actorId: userId });
  } catch {
    // Non-blocking external calendar sync
  }

  return created;
}

async function requestPortalReschedule({ userId, appointmentId, appointmentDate, appointmentTime, reason, requestMeta = {} }) {
  const scope = await resolveAuthorizedPatientScope(userId, null);
  if (!appointmentDate || !appointmentTime) {
    throw new AppError(400, 'appointment_date and appointment_time are required.', 'VALIDATION_ERROR');
  }
  if (!reason || String(reason).trim().length < 3) {
    throw new AppError(400, 'Rescheduling reason is required (min 3 characters).', 'REASON_REQUIRED');
  }
  const timeNorm = String(appointmentTime).trim().length === 5 ? `${String(appointmentTime).trim()}:00` : String(appointmentTime).trim();

  const updated = await withTransaction(async (conn) => {
    const [[appt]] = await conn.execute(`SELECT * FROM appointments WHERE id = ? FOR UPDATE`, [Number(appointmentId)]);
    if (!appt) throw new AppError(404, 'Appointment not found.', 'APPOINTMENT_NOT_FOUND');
    if (!scope.authorizedIds.includes(Number(appt.patient_id))) {
      throw new AppError(403, 'Cannot reschedule another patient appointment.', 'CROSS_PATIENT_FORBIDDEN');
    }
    if (!['requested', 'pending_confirmation', 'scheduled', 'confirmed', 'rescheduled'].includes(appt.status)) {
      throw new AppError(409, `Appointment in status '${appt.status}' cannot be rescheduled via portal.`, 'INVALID_STATUS');
    }

    const [patOverlap] = await conn.execute(
      `SELECT id FROM appointments
       WHERE patient_id = ? AND appointment_date = ? AND appointment_time = ? AND id <> ?
         AND status IN ('requested', 'pending_confirmation', 'scheduled', 'confirmed', 'rescheduled', 'checked_in')
       LIMIT 1 FOR UPDATE`,
      [appt.patient_id, appointmentDate, timeNorm, appt.id]
    );
    if (patOverlap.length > 0) {
      throw new AppError(409, 'Patient already has an appointment at the requested date and time.', 'PATIENT_APPOINTMENT_CONFLICT');
    }

    if (appt.doctor_id) {
      await availSvc.assertDoctorScheduleAndLeaveTx(conn, {
        facilityId: appt.facility_id,
        departmentId: appt.department_id,
        doctorId: appt.doctor_id,
        appointmentDate,
        appointmentTime: timeNorm,
        enforceSchedule: true,
      });

      const [docOverlap] = await conn.execute(
        `SELECT id FROM appointments
         WHERE doctor_id = ? AND appointment_date = ? AND appointment_time = ? AND id <> ?
           AND status IN ('requested', 'pending_confirmation', 'scheduled', 'confirmed', 'rescheduled', 'checked_in')
         LIMIT 1 FOR UPDATE`,
        [Number(appt.doctor_id), appointmentDate, timeNorm, appt.id]
      );
      if (docOverlap.length > 0) {
        throw new AppError(409, 'Selected doctor slot is already booked.', 'SLOT_CONFLICT');
      }
    }

    try {
      await conn.execute(
        `UPDATE appointments
         SET previous_appointment_date = COALESCE(previous_appointment_date, appointment_date),
             previous_appointment_time = COALESCE(previous_appointment_time, appointment_time),
             appointment_date = ?,
             appointment_time = ?,
             reschedule_requested_date = ?,
             reschedule_requested_time = ?,
             reschedule_reason = ?,
             status = 'rescheduled',
             updated_by = ?
         WHERE id = ?`,
        [appointmentDate, timeNorm, appointmentDate, timeNorm, String(reason).trim().slice(0, 255), userId, appt.id]
      );
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY' && String(err.message || '').includes('uq_appt_active_doctor_slot')) {
        throw new AppError(409, 'Selected doctor slot is already booked.', 'SLOT_CONFLICT');
      }
      throw err;
    }

    await logAuditEvent(
      {
        userId,
        action: 'update',
        tableName: 'appointments',
        recordId: appt.id,
        oldValue: {
          appointment_date: appt.appointment_date,
          appointment_time: appt.appointment_time,
          status: appt.status,
        },
        newValue: {
          appointment_date: appointmentDate,
          appointment_time: timeNorm,
          status: 'rescheduled',
          reschedule_reason: String(reason).trim(),
        },
        ...requestMeta,
      },
      conn
    );

    const [[row]] = await conn.execute(
      `SELECT *,
              DATE_FORMAT(appointment_date, '%Y-%m-%d') AS appointment_date,
              DATE_FORMAT(previous_appointment_date, '%Y-%m-%d') AS previous_appointment_date
       FROM appointments WHERE id = ?`,
      [appt.id]
    );
    return row;
  });

  await notifSvc.createNotification({
    recipientUserId: userId,
    facilityId: updated.facility_id ? Number(updated.facility_id) : null,
    category: 'appointments',
    severity: 'low',
    title: 'Appointment Rescheduled',
    message: `Appointment ${updated.appointment_no} moved to ${appointmentDate} at ${timeNorm.slice(0, 5)} (awaiting confirmation).`,
    sourceModule: 'portal',
    sourceTable: 'appointments',
    sourceId: updated.id,
    actionUrl: '/patient-portal',
    eventKey: `portal_resched_${updated.id}_${appointmentDate}_${timeNorm}`,
    isMandatory: true,
  }).catch(() => {});

  await notifyFacilityReceptionAndDoctor({
    facilityId: updated.facility_id,
    doctorId: updated.doctor_id,
    appointmentId: updated.id,
    eventKeyPrefix: `portal_resched_${appointmentDate}`,
    title: 'Patient Requested Appointment Reschedule',
    message: `Appointment ${updated.appointment_no} rescheduled to ${appointmentDate} at ${timeNorm.slice(0, 5)}.`,
  });

  try {
    const gcal = require('./googleCalendar.service');
    await gcal.syncAppointmentToGoogle({ appointmentId: updated.id, actorId: userId });
  } catch {
    // Non-blocking external calendar sync
  }

  return updated;
}

async function cancelPortalAppointment({ userId, appointmentId, reason, requestMeta = {} }) {
  const scope = await resolveAuthorizedPatientScope(userId, null);
  if (!reason || String(reason).trim().length < 3) {
    throw new AppError(400, 'Cancellation reason is required.', 'REASON_REQUIRED');
  }
  const cancelled = await withTransaction(async (conn) => {
    const [[appt]] = await conn.execute(`SELECT * FROM appointments WHERE id = ? FOR UPDATE`, [Number(appointmentId)]);
    if (!appt) throw new AppError(404, 'Appointment not found.', 'APPOINTMENT_NOT_FOUND');
    if (!scope.authorizedIds.includes(Number(appt.patient_id))) {
      throw new AppError(403, 'Cannot cancel another patient appointment.', 'CROSS_PATIENT_FORBIDDEN');
    }
    if (!['requested', 'pending_confirmation', 'scheduled', 'confirmed', 'rescheduled'].includes(appt.status)) {
      throw new AppError(409, `Appointment in status '${appt.status}' cannot be cancelled via portal.`, 'INVALID_STATUS');
    }
    await conn.execute(
      `UPDATE appointments SET status = 'cancelled', cancellation_reason = ?, updated_by = ? WHERE id = ?`,
      [String(reason).trim().slice(0, 255), userId, appt.id]
    );
    await logAuditEvent(
      { userId, action: 'update', tableName: 'appointments', recordId: appt.id, newValue: { status: 'cancelled', reason }, ...requestMeta },
      conn
    );
    const [[updated]] = await conn.execute(`SELECT * FROM appointments WHERE id = ?`, [appt.id]);
    return updated;
  });

  await notifyFacilityReceptionAndDoctor({
    facilityId: cancelled.facility_id,
    doctorId: cancelled.doctor_id,
    appointmentId: cancelled.id,
    eventKeyPrefix: 'portal_cancel',
    title: 'Patient Cancelled Appointment',
    message: `Appointment ${cancelled.appointment_no} was cancelled by the patient.`,
  });

  try {
    const gcal = require('./googleCalendar.service');
    await gcal.syncAppointmentToGoogle({ appointmentId: cancelled.id, actorId: userId });
  } catch {
    // Non-blocking external calendar sync
  }

  return cancelled;
}

async function downloadPortalDocument({ userId, documentId, requestMeta = {} }) {
  const scope = await resolveAuthorizedPatientScope(userId, null);
  const [[doc]] = await pool.execute(`SELECT * FROM patient_documents WHERE id = ? AND is_archived = 0`, [Number(documentId)]);
  if (!doc) throw new AppError(404, 'Document not found.', 'DOCUMENT_NOT_FOUND');
  if (!scope.authorizedIds.includes(Number(doc.patient_id))) {
    throw new AppError(403, 'Access denied to another patient document.', 'CROSS_PATIENT_FORBIDDEN');
  }
  if (doc.confidentiality_level && ['restricted', 'sealed'].includes(doc.confidentiality_level)) {
    throw new AppError(403, 'Restricted or sealed documents are not available on the patient portal.', 'DOCUMENT_RESTRICTED');
  }
  return docSvc.getDocumentContent({
    documentId: doc.id,
    facilityIds: null,
    actorId: userId,
    actorRoles: ['patient'],
    requestMeta,
  });
}

async function getPortalIps({ userId, requestedPatientId = null } = {}) {
  const scope = await resolveAuthorizedPatientScope(userId, requestedPatientId);
  const ipsSvc = require('./ips.service');
  const data = await ipsSvc.getPatientIps({
    patientId: scope.targetPatientId,
    facilityIds: null,
    actorId: userId,
  });
  if (!data.latest_approved) {
    return {
      available: false,
      patient: data.patient,
      ips: null,
      message: 'No clinically approved International Patient Summary is available yet.',
    };
  }
  return {
    available: true,
    patient: data.patient,
    ips: data.latest_approved,
  };
}

async function exportPortalIpsPdf({ userId, requestedPatientId = null } = {}) {
  const scope = await resolveAuthorizedPatientScope(userId, requestedPatientId);
  const ipsSvc = require('./ips.service');
  const data = await ipsSvc.getPatientIps({
    patientId: scope.targetPatientId,
    facilityIds: null,
    actorId: userId,
    skipAudit: true,
  });
  if (!data.latest_approved) {
    throw new AppError(404, 'No clinically approved International Patient Summary is available for export.', 'NOT_FOUND');
  }
  return ipsSvc.exportIpsPdf({
    versionId: data.latest_approved.id,
    facilityIds: null,
    actorId: userId,
  });
}

async function listPortalVirtualConsultations({ userId, requestedPatientId = null }) {
  const scope = await resolveAuthorizedPatientScope(userId, requestedPatientId);
  return virtualConsultSvc.listPortalVirtualRooms({ authorizedPatientIds: [scope.targetPatientId] });
}

async function recordPortalVirtualConsent({ userId, roomId, consentVersion, consentText, relationship = 'self', consentedByName = null, requestMeta = {} }) {
  const scope = await resolveAuthorizedPatientScope(userId, null);
  const [[usr]] = await pool.execute(`SELECT full_name FROM users WHERE id = ? LIMIT 1`, [Number(userId)]);
  return virtualConsultSvc.recordPortalVirtualConsent({
    roomId,
    authorizedPatientIds: scope.authorizedIds,
    actorUserId: userId,
    consentedByName: consentedByName || usr?.full_name || 'Patient',
    relationship,
    consentVersion: consentVersion || virtualConsultSvc.DEFAULT_TELEHEALTH_CONSENT_VERSION,
    consentText: consentText || virtualConsultSvc.DEFAULT_TELEHEALTH_CONSENT_TEXT,
    ipAddress: requestMeta?.ipAddress || null,
  });
}

async function withdrawPortalVirtualConsent({ userId, roomId, reason, requestMeta = {} }) {
  const scope = await resolveAuthorizedPatientScope(userId, null);
  return virtualConsultSvc.withdrawPortalVirtualConsent({
    roomId,
    authorizedPatientIds: scope.authorizedIds,
    actorUserId: userId,
    reason,
    ipAddress: requestMeta?.ipAddress || null,
  });
}

async function enterPortalVirtualWaitingRoom({ userId, roomId, requestMeta = {} }) {
  const scope = await resolveAuthorizedPatientScope(userId, null);
  return virtualConsultSvc.enterPortalWaitingRoom({
    roomId,
    authorizedPatientIds: scope.authorizedIds,
    actorUserId: userId,
    ipAddress: requestMeta?.ipAddress || null,
  });
}

async function requestPortalVirtualJoinToken({ userId, roomId, requestMeta = {} }) {
  const scope = await resolveAuthorizedPatientScope(userId, null);
  const [[room]] = await pool.execute(`SELECT patient_id FROM virtual_consultation_rooms WHERE id = ? LIMIT 1`, [Number(roomId)]);
  const roleType = room && scope.ownPatientId && Number(room.patient_id) === Number(scope.ownPatientId) ? 'patient' : 'guardian';
  return virtualConsultSvc.issuePortalJoinToken({
    roomId,
    authorizedPatientIds: scope.authorizedIds,
    actorUserId: userId,
    roleType,
    ipAddress: requestMeta?.ipAddress || null,
  });
}

async function issuePortalLiveKitToken({ userId, roomId, requestMeta = {} }) {
  const scope = await resolveAuthorizedPatientScope(userId, null);
  const [[room]] = await pool.execute(`SELECT patient_id FROM virtual_consultation_rooms WHERE id = ? LIMIT 1`, [Number(roomId)]);
  const roleType = room && scope.ownPatientId && Number(room.patient_id) === Number(scope.ownPatientId) ? 'patient' : 'guardian';
  return livekitSvc.issueLiveKitParticipantToken({
    roomId,
    actorId: userId,
    participantRole: roleType,
    authorizedPatientIds: scope.authorizedIds,
    ipAddress: requestMeta?.ipAddress || null,
  });
}

async function listPortalRoomMessages({ userId, roomId }) {
  const scope = await resolveAuthorizedPatientScope(userId, null);
  return livekitSvc.listRoomMessages({
    roomId,
    actorId: userId,
    participantRole: 'patient',
    authorizedPatientIds: scope.authorizedIds,
  });
}

async function sendPortalRoomMessage({ userId, roomId, messageText, clientMessageId = null, requestMeta = {} }) {
  const scope = await resolveAuthorizedPatientScope(userId, null);
  const [[room]] = await pool.execute(`SELECT patient_id FROM virtual_consultation_rooms WHERE id = ? LIMIT 1`, [Number(roomId)]);
  const roleType = room && scope.ownPatientId && Number(room.patient_id) === Number(scope.ownPatientId) ? 'patient' : 'guardian';
  return livekitSvc.sendRoomMessage({
    roomId,
    actorId: userId,
    participantRole: roleType,
    authorizedPatientIds: scope.authorizedIds,
    messageText,
    clientMessageId,
    ipAddress: requestMeta?.ipAddress || null,
  });
}

async function listPortalRoomDocuments({ userId, roomId }) {
  const scope = await resolveAuthorizedPatientScope(userId, null);
  return livekitSvc.listRoomDocuments({
    roomId,
    actorId: userId,
    participantRole: 'patient',
    authorizedPatientIds: scope.authorizedIds,
  });
}

async function uploadPortalRoomDocument({ userId, roomId, docType, title, description, originalFilename, contentBase64, requestMeta = {} }) {
  const scope = await resolveAuthorizedPatientScope(userId, null);
  const [[room]] = await pool.execute(`SELECT patient_id FROM virtual_consultation_rooms WHERE id = ? LIMIT 1`, [Number(roomId)]);
  const roleType = room && scope.ownPatientId && Number(room.patient_id) === Number(scope.ownPatientId) ? 'patient' : 'guardian';
  return livekitSvc.uploadAndShareRoomDocument({
    roomId,
    actorId: userId,
    participantRole: roleType,
    authorizedPatientIds: scope.authorizedIds,
    docType: docType || 'clinical_attachment',
    title,
    description,
    originalFilename,
    contentBase64,
    ipAddress: requestMeta?.ipAddress || null,
  });
}

async function downloadPortalRoomDocument({ userId, roomId, documentId, requestMeta = {} }) {
  const scope = await resolveAuthorizedPatientScope(userId, null);
  return livekitSvc.downloadRoomDocument({
    roomId,
    documentId,
    actorId: userId,
    participantRole: 'patient',
    authorizedPatientIds: scope.authorizedIds,
    ipAddress: requestMeta?.ipAddress || null,
  });
}

module.exports = {
  resolveAuthorizedPatientScope,
  activatePortalAccount,
  setPortalAccountStatus,
  getPortalDashboard,
  getPortalBookingOptions,
  getPortalAvailableSlots,
  bookPortalAppointment,
  requestPortalReschedule,
  cancelPortalAppointment,
  listPortalVirtualConsultations,
  recordPortalVirtualConsent,
  withdrawPortalVirtualConsent,
  enterPortalVirtualWaitingRoom,
  requestPortalVirtualJoinToken,
  issuePortalLiveKitToken,
  listPortalRoomMessages,
  sendPortalRoomMessage,
  listPortalRoomDocuments,
  uploadPortalRoomDocument,
  downloadPortalRoomDocument,
  downloadPortalDocument,
  getPortalIps,
  exportPortalIpsPdf,
};
