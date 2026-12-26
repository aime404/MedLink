const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const { generateCode } = require('../utils/money');
const docSvc = require('./patientDocuments.service');
const notifSvc = require('./stage5fNotifications.service');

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
    `SELECT a.id, a.appointment_no, a.facility_id, f.name AS facility_name, a.department_id, d.name AS department_name,
            a.appointment_date, a.appointment_time, a.status, a.reason, a.cancellation_reason
     FROM appointments a
     LEFT JOIN facilities f ON f.id = a.facility_id
     LEFT JOIN departments d ON d.id = a.department_id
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

async function bookPortalAppointment({ userId, patientId = null, facilityId, departmentId = null, doctorId = null, appointmentDate, appointmentTime, reason = null, requestMeta = {} }) {
  const scope = await resolveAuthorizedPatientScope(userId, patientId);
  const pid = scope.targetPatientId;
  if (!facilityId || !appointmentDate || !appointmentTime) {
    throw new AppError(400, 'facility_id, appointment_date, and appointment_time are required.', 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const [patOverlap] = await conn.execute(
      `SELECT id FROM appointments
       WHERE patient_id = ? AND appointment_date = ? AND appointment_time = ? AND status NOT IN ('cancelled', 'no_show')
       LIMIT 1 FOR UPDATE`,
      [pid, appointmentDate, appointmentTime]
    );
    if (patOverlap.length > 0) {
      throw new AppError(409, 'Patient already has an appointment at this date and time.', 'PATIENT_APPOINTMENT_CONFLICT');
    }

    if (doctorId) {
      const [docOverlap] = await conn.execute(
        `SELECT id FROM appointments
         WHERE doctor_id = ? AND appointment_date = ? AND appointment_time = ? AND status NOT IN ('cancelled', 'no_show')
         LIMIT 1 FOR UPDATE`,
        [Number(doctorId), appointmentDate, appointmentTime]
      );
      if (docOverlap.length > 0) {
        throw new AppError(409, 'Selected doctor slot is already booked.', 'SLOT_CONFLICT');
      }
    }

    const apptNo = generateCode('APT');
    const [ins] = await conn.execute(
      `INSERT INTO appointments (appointment_no, patient_id, facility_id, department_id, doctor_id, appointment_date, appointment_time, status, reason, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?)`,
      [apptNo, pid, Number(facilityId), departmentId ? Number(departmentId) : null, doctorId ? Number(doctorId) : null, appointmentDate, appointmentTime, reason || 'Portal booking', userId]
    );

    await logAuditEvent(
      { userId, action: 'create', tableName: 'appointments', recordId: ins.insertId, newValue: { patient_id: pid, appointment_date: appointmentDate, appointment_time: appointmentTime }, ...requestMeta },
      conn
    );

    await notifSvc.createNotification({
      recipientUserId: userId,
      facilityId: Number(facilityId),
      category: 'appointments',
      severity: 'low',
      title: 'Appointment Booked',
      message: `Appointment ${apptNo} scheduled for ${appointmentDate} at ${appointmentTime}.`,
      sourceModule: 'portal',
      sourceTable: 'appointments',
      sourceId: ins.insertId,
      actionUrl: '/patient-portal',
      eventKey: `portal_appt_${ins.insertId}`,
    }).catch(() => {});

    const [[created]] = await conn.execute(`SELECT * FROM appointments WHERE id = ?`, [ins.insertId]);
    return created;
  });
}

async function cancelPortalAppointment({ userId, appointmentId, reason, requestMeta = {} }) {
  const scope = await resolveAuthorizedPatientScope(userId, null);
  if (!reason || String(reason).trim().length < 3) {
    throw new AppError(400, 'Cancellation reason is required.', 'REASON_REQUIRED');
  }
  return withTransaction(async (conn) => {
    const [[appt]] = await conn.execute(`SELECT * FROM appointments WHERE id = ? FOR UPDATE`, [Number(appointmentId)]);
    if (!appt) throw new AppError(404, 'Appointment not found.', 'APPOINTMENT_NOT_FOUND');
    if (!scope.authorizedIds.includes(Number(appt.patient_id))) {
      throw new AppError(403, 'Cannot cancel another patient appointment.', 'CROSS_PATIENT_FORBIDDEN');
    }
    if (['cancelled', 'completed', 'checked_in'].includes(appt.status)) {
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

module.exports = {
  activatePortalAccount,
  setPortalAccountStatus,
  getPortalDashboard,
  bookPortalAppointment,
  cancelPortalAppointment,
  downloadPortalDocument,
  getPortalIps,
  exportPortalIpsPdf,
};
