const crypto = require('node:crypto');
const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const { generateCode } = require('../utils/money');
const { emitBillingEventTx, resolveEffectiveUnitPriceTx } = require('./billingEngine.service');
const { evaluateItemPaymentGateTx } = require('./paymentGate.service');

const ROOM_ALLOWED_TRANSITIONS = {
  scheduled: ['waiting', 'cancelled', 'expired', 'no_show'],
  waiting: ['admitted', 'cancelled', 'expired', 'no_show'],
  admitted: ['in_progress', 'completed', 'cancelled', 'expired'],
  in_progress: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
  expired: [],
  no_show: [],
};

const DEFAULT_TELEHEALTH_CONSENT_VERSION = 'v1.0';
const DEFAULT_TELEHEALTH_CONSENT_TEXT =
  'I consent to receive a remote virtual medical consultation via MEDLINK. I understand the clinical scope, privacy safeguards, and that no automatic audio or video recording occurs.';

function generateRoomCode() {
  return `VCR-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
}

async function logRoomAccessTx(conn, { roomId, actorUserId, eventType, details = null, ipAddress = null }) {
  await conn.execute(
    `INSERT INTO virtual_consultation_access_logs (room_id, actor_user_id, event_type, details_json, ip_address)
     VALUES (?, ?, ?, ?, ?)`,
    [Number(roomId), Number(actorUserId), String(eventType), details ? JSON.stringify(details) : null, ipAddress]
  );
}

/**
 * Creates a linked virtual visit (status='pending', consultation_mode='virtual'),
 * emits a deduplicated consultation billing event from configured service_prices
 * (failing closed if no tariff is configured), and creates a virtual_consultation_rooms record.
 */
async function createVirtualRoomForAppointmentTx(
  conn,
  {
    appointmentId,
    patientId,
    doctorId,
    departmentId,
    facilityId,
    serviceId,
    preparationInstructions = null,
    payerType = 'self_pay',
    patientInsuranceId = null,
    actorId,
    ipAddress = null,
  }
) {
  if (!appointmentId || !patientId || !doctorId || !departmentId || !facilityId || !serviceId) {
    throw new AppError(
      400,
      'Virtual consultation requires facility, department, doctor, and configured virtual consultation service.',
      'VALIDATION_ERROR'
    );
  }

  const [[svc]] = await conn.execute(
    `SELECT id, name, service_type, is_active, facility_id FROM services WHERE id = ? LIMIT 1`,
    [Number(serviceId)]
  );
  if (!svc || Number(svc.is_active) !== 1) {
    throw new AppError(404, 'Selected virtual consultation service is inactive or not found.', 'SERVICE_NOT_FOUND');
  }
  if (svc.facility_id && Number(svc.facility_id) !== Number(facilityId)) {
    throw new AppError(403, 'Selected virtual consultation service belongs to another facility.', 'FORBIDDEN');
  }

  // Verify configured tariff exists (never invent a price)
  const resolved = await resolveEffectiveUnitPriceTx(conn, {
    serviceId: Number(serviceId),
  });
  if (!resolved || Number(resolved.unitPriceCents || 0) <= 0) {
    throw new AppError(
      422,
      `No configured tariff found for virtual consultation service "${svc.name}". Facility tariff configuration is required.`,
      'TARIFF_NOT_CONFIGURED'
    );
  }

  // Create linked pending visit with consultation_mode = 'virtual' & payment_gate_enforced = 1
  const visitNo = generateCode('VST');
  const [vIns] = await conn.execute(
    `INSERT INTO visits
       (visit_no, patient_id, facility_id, visit_type, consultation_mode, service_id, payer_type, patient_insurance_id,
        status, payment_gate_enforced, created_by)
     VALUES (?, ?, ?, 'OPD', 'virtual', ?, ?, ?, 'pending', 1, ?)`,
    [
      visitNo,
      Number(patientId),
      Number(facilityId),
      Number(serviceId),
      payerType || 'self_pay',
      patientInsuranceId ? Number(patientInsuranceId) : null,
      Number(actorId),
    ]
  );
  const visitId = vIns.insertId;

  await emitBillingEventTx(conn, {
    patientId: Number(patientId),
    visitId,
    departmentId: Number(departmentId),
    sourceModule: 'doctor',
    sourceType: 'consultation',
    sourceId: Number(appointmentId),
    activeSourceKey: `vcon:${visitId}`,
    serviceId: Number(serviceId),
    description: `${svc.name} (Virtual Consultation #${appointmentId})`,
    quantity: 1,
    performedBy: Number(doctorId),
    actorId: Number(actorId),
  });

  const roomCode = generateRoomCode();
  let rIns;
  try {
    [rIns] = await conn.execute(
      `INSERT INTO virtual_consultation_rooms
         (room_code, appointment_id, visit_id, patient_id, doctor_id, department_id, facility_id, service_id,
          status, preparation_instructions, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?)`,
      [
        roomCode,
        Number(appointmentId),
        visitId,
        Number(patientId),
        Number(doctorId),
        Number(departmentId),
        Number(facilityId),
        Number(serviceId),
        preparationInstructions ? String(preparationInstructions).trim().slice(0, 1000) : null,
        Number(actorId),
      ]
    );
  } catch (err) {
    if (err && err.code === 'ER_DUP_ENTRY' && String(err.message || '').includes('uq_vcr_active_appt')) {
      throw new AppError(409, 'An active virtual consultation room already exists for this appointment.', 'DUPLICATE_VIRTUAL_ROOM');
    }
    throw err;
  }

  await logRoomAccessTx(conn, {
    roomId: rIns.insertId,
    actorUserId: actorId,
    eventType: 'room_created',
    details: { appointment_id: Number(appointmentId), visit_id: visitId, service_id: Number(serviceId) },
    ipAddress,
  });

  await logAuditEvent(
    {
      userId: actorId,
      action: 'create',
      tableName: 'virtual_consultation_rooms',
      recordId: rIns.insertId,
      newValue: {
        room_code: roomCode,
        appointment_id: Number(appointmentId),
        visit_id: visitId,
        patient_id: Number(patientId),
        doctor_id: Number(doctorId),
        facility_id: Number(facilityId),
        service_id: Number(serviceId),
      },
      reason: 'Virtual consultation room created',
    },
    conn
  );

  return { id: rIns.insertId, room_code: roomCode, visit_id: visitId, status: 'scheduled' };
}

async function getRoomWithContext(roomId, executor = pool) {
  const [[row]] = await executor.execute(
    `SELECT r.id, r.room_code, r.appointment_id, r.visit_id, r.consultation_id,
            r.patient_id, r.doctor_id, r.department_id, r.facility_id, r.service_id,
            r.status, r.waiting_entered_at, r.admitted_at, r.admitted_by,
            r.started_at, r.started_by, r.ended_at, r.ended_by,
            r.cancelled_at, r.cancelled_by, r.cancellation_reason, r.expired_at,
            r.preparation_instructions, r.created_at,
            a.appointment_no, DATE_FORMAT(a.appointment_date, '%Y-%m-%d') AS appointment_date,
            TIME_FORMAT(a.appointment_time, '%H:%i:%s') AS appointment_time, a.status AS appointment_status,
            p.patient_no, p.full_name AS patient_name,
            u_doc.full_name AS doctor_name,
            d.name AS department_name,
            f.name AS facility_name,
            s.name AS service_name,
            v.visit_no, v.payer_type, v.is_emergency_exception
     FROM virtual_consultation_rooms r
     JOIN appointments a ON a.id = r.appointment_id
     JOIN patients p ON p.id = r.patient_id
     JOIN users u_doc ON u_doc.id = r.doctor_id
     JOIN departments d ON d.id = r.department_id
     JOIN facilities f ON f.id = r.facility_id
     JOIN services s ON s.id = r.service_id
     LEFT JOIN visits v ON v.id = r.visit_id
     WHERE r.id = ?
     LIMIT 1`,
    [Number(roomId)]
  );
  return row || null;
}

async function getActiveConsentForRoom(roomId, executor = pool) {
  const [[consent]] = await executor.execute(
    `SELECT id, room_id, appointment_id, patient_id, facility_id, patient_consent_id,
            consent_version, consent_status, consented_by_user_id, consented_by_name,
            relationship, consented_at, withdrawn_at, withdrawal_reason
     FROM virtual_consultation_consents
     WHERE room_id = ?
     ORDER BY id DESC
     LIMIT 1`,
    [Number(roomId)]
  );
  return consent || null;
}

async function evaluateRoomGateStatus(room, executor = pool) {
  if (!room.visit_id) {
    return { cleared: false, status: 'awaiting_payment', block_reason: 'No linked visit for billing.' };
  }
  return evaluateItemPaymentGateTx(executor, {
    orderType: 'visit_consultation',
    visitId: Number(room.visit_id),
    reserve: false,
  });
}

function computePatientUiState(room, consent, gate) {
  if (['cancelled', 'expired', 'no_show', 'completed'].includes(room.status)) return room.status;
  if (!consent || consent.consent_status !== 'consented') return 'awaiting_consent';
  if (!gate?.cleared) return 'awaiting_payment';
  if (room.status === 'scheduled') return 'ready_to_wait';
  return room.status;
}

async function listPortalVirtualRooms({ authorizedPatientIds = [] }) {
  if (!Array.isArray(authorizedPatientIds) || authorizedPatientIds.length === 0) return [];
  const ph = authorizedPatientIds.map(() => '?').join(',');
  const [rows] = await pool.execute(
    `SELECT r.id, r.room_code, r.appointment_id, r.visit_id, r.patient_id, r.doctor_id,
            r.department_id, r.facility_id, r.service_id, r.status,
            r.waiting_entered_at, r.admitted_at, r.started_at, r.ended_at,
            r.cancelled_at, r.cancellation_reason, r.expired_at, r.preparation_instructions,
            a.appointment_no, DATE_FORMAT(a.appointment_date, '%Y-%m-%d') AS appointment_date,
            TIME_FORMAT(a.appointment_time, '%H:%i:%s') AS appointment_time, a.status AS appointment_status,
            p.full_name AS patient_name,
            u_doc.full_name AS doctor_name,
            d.name AS department_name,
            f.name AS facility_name,
            s.name AS service_name
     FROM virtual_consultation_rooms r
     JOIN appointments a ON a.id = r.appointment_id
     JOIN patients p ON p.id = r.patient_id
     JOIN users u_doc ON u_doc.id = r.doctor_id
     JOIN departments d ON d.id = r.department_id
     JOIN facilities f ON f.id = r.facility_id
     JOIN services s ON s.id = r.service_id
     WHERE r.patient_id IN (${ph})
     ORDER BY a.appointment_date DESC, a.appointment_time DESC, r.id DESC
     LIMIT 30`,
    authorizedPatientIds.map(Number)
  );

  const enriched = [];
  for (const r of rows) {
    const consent = await getActiveConsentForRoom(r.id);
    const gate = await evaluateRoomGateStatus(r);
    enriched.push({
      ...r,
      consent_status: consent?.consent_status || 'missing',
      consent_version: consent?.consent_version || null,
      consented_at: consent?.consented_at || null,
      payment_cleared: Boolean(gate?.cleared),
      payment_status: gate?.status || 'awaiting_payment',
      patient_ui_state: computePatientUiState(r, consent, gate),
    });
  }
  return enriched;
}

async function recordPortalVirtualConsent({
  roomId,
  authorizedPatientIds,
  actorUserId,
  consentedByName,
  relationship = 'self',
  consentVersion = DEFAULT_TELEHEALTH_CONSENT_VERSION,
  consentText = DEFAULT_TELEHEALTH_CONSENT_TEXT,
  ipAddress = null,
}) {
  return withTransaction(async (conn) => {
    const room = await getRoomWithContext(roomId, conn);
    if (!room) throw new AppError(404, 'Virtual consultation room not found.', 'ROOM_NOT_FOUND');
    if (!authorizedPatientIds.includes(Number(room.patient_id))) {
      throw new AppError(403, 'Access denied to virtual consultation outside your authorized scope.', 'CROSS_PATIENT_FORBIDDEN');
    }
    if (['completed', 'cancelled', 'expired', 'no_show'].includes(room.status)) {
      throw new AppError(409, `Cannot record consent for room in status '${room.status}'.`, 'INVALID_STATUS');
    }

    const consentNo = generateCode('CNS');
    const [pcIns] = await conn.execute(
      `INSERT INTO patient_consents
         (consent_no, patient_id, visit_id, procedure_name, consent_status, explanation_summary,
          patient_or_guardian_name, signature_method, recorded_by)
       VALUES (?, ?, ?, 'Virtual Telehealth Consultation', 'consented', ?, ?, 'digital', ?)`,
      [consentNo, room.patient_id, room.visit_id || null, String(consentText).slice(0, 1000), String(consentedByName || 'Patient').slice(0, 150), actorUserId]
    );

    const [vccIns] = await conn.execute(
      `INSERT INTO virtual_consultation_consents
         (room_id, appointment_id, patient_id, facility_id, patient_consent_id, consent_version, consent_text,
          consent_status, consented_by_user_id, consented_by_name, relationship)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'consented', ?, ?, ?)`,
      [
        room.id,
        room.appointment_id,
        room.patient_id,
        room.facility_id,
        pcIns.insertId,
        String(consentVersion).slice(0, 40),
        String(consentText),
        actorUserId,
        String(consentedByName || 'Patient').slice(0, 150),
        String(relationship || 'self').slice(0, 60),
      ]
    );

    await logRoomAccessTx(conn, {
      roomId: room.id,
      actorUserId,
      eventType: 'consent_recorded',
      details: { consent_id: vccIns.insertId, patient_consent_id: pcIns.insertId, relationship },
      ipAddress,
    });
    await logAuditEvent(
      {
        userId: actorUserId,
        action: 'create',
        tableName: 'virtual_consultation_consents',
        recordId: vccIns.insertId,
        newValue: { room_id: room.id, patient_id: room.patient_id, consent_status: 'consented', relationship },
        reason: 'Virtual consultation consent recorded',
      },
      conn
    );

    return getActiveConsentForRoom(room.id, conn);
  });
}

async function withdrawPortalVirtualConsent({ roomId, authorizedPatientIds, actorUserId, reason, ipAddress = null }) {
  if (!reason || String(reason).trim().length < 3) {
    throw new AppError(400, 'Withdrawal reason is required (min 3 characters).', 'REASON_REQUIRED');
  }
  return withTransaction(async (conn) => {
    const room = await getRoomWithContext(roomId, conn);
    if (!room) throw new AppError(404, 'Virtual consultation room not found.', 'ROOM_NOT_FOUND');
    if (!authorizedPatientIds.includes(Number(room.patient_id))) {
      throw new AppError(403, 'Access denied to virtual consultation outside your authorized scope.', 'CROSS_PATIENT_FORBIDDEN');
    }

    const latest = await getActiveConsentForRoom(room.id, conn);
    if (!latest || latest.consent_status !== 'consented') {
      throw new AppError(409, 'No active consent to withdraw.', 'CONSENT_NOT_ACTIVE');
    }

    await conn.execute(
      `UPDATE virtual_consultation_consents
       SET consent_status = 'withdrawn', withdrawn_at = NOW(), withdrawn_by = ?, withdrawal_reason = ?
       WHERE id = ?`,
      [actorUserId, String(reason).trim().slice(0, 500), latest.id]
    );

    if (room.status === 'waiting') {
      await conn.execute(
        `UPDATE virtual_consultation_rooms SET status = 'scheduled', waiting_entered_at = NULL WHERE id = ?`,
        [room.id]
      );
    }

    await logRoomAccessTx(conn, {
      roomId: room.id,
      actorUserId,
      eventType: 'consent_withdrawn',
      details: { consent_id: latest.id, reason: String(reason).trim() },
      ipAddress,
    });
    await logAuditEvent(
      {
        userId: actorUserId,
        action: 'update',
        tableName: 'virtual_consultation_consents',
        recordId: latest.id,
        oldValue: { consent_status: 'consented' },
        newValue: { consent_status: 'withdrawn', withdrawal_reason: String(reason).trim() },
        reason: 'Virtual consultation consent withdrawn',
      },
      conn
    );

    return getActiveConsentForRoom(room.id, conn);
  });
}

async function enterPortalWaitingRoom({ roomId, authorizedPatientIds, actorUserId, ipAddress = null }) {
  return withTransaction(async (conn) => {
    const [[locked]] = await conn.execute(
      `SELECT * FROM virtual_consultation_rooms WHERE id = ? FOR UPDATE`,
      [Number(roomId)]
    );
    if (!locked) throw new AppError(404, 'Virtual consultation room not found.', 'ROOM_NOT_FOUND');
    if (!authorizedPatientIds.includes(Number(locked.patient_id))) {
      throw new AppError(403, 'Access denied to virtual consultation room.', 'CROSS_PATIENT_FORBIDDEN');
    }
    if (!['scheduled', 'waiting'].includes(locked.status)) {
      throw new AppError(409, `Cannot enter waiting room from status '${locked.status}'.`, 'INVALID_STATUS_TRANSITION');
    }

    const consent = await getActiveConsentForRoom(locked.id, conn);
    if (!consent || consent.consent_status !== 'consented') {
      throw new AppError(403, 'Explicit telehealth consent is required before entering the waiting room.', 'CONSENT_REQUIRED');
    }

    const gate = await evaluateRoomGateStatus(locked, conn);
    if (!gate?.cleared) {
      throw new AppError(
        402,
        gate?.block_reason || 'Payment or authorized exception is required before joining the virtual consultation.',
        'PAYMENT_CLEARANCE_REQUIRED'
      );
    }

    if (locked.status === 'scheduled') {
      await conn.execute(
        `UPDATE virtual_consultation_rooms
         SET status = 'waiting', waiting_entered_at = COALESCE(waiting_entered_at, NOW())
         WHERE id = ?`,
        [locked.id]
      );
      await logRoomAccessTx(conn, {
        roomId: locked.id,
        actorUserId,
        eventType: 'patient_entered_waiting',
        ipAddress,
      });
    }
    return getRoomWithContext(locked.id, conn);
  });
}

async function issuePortalJoinToken({ roomId, authorizedPatientIds, actorUserId, roleType = 'patient', ipAddress = null }) {
  return withTransaction(async (conn) => {
    const [[locked]] = await conn.execute(
      `SELECT * FROM virtual_consultation_rooms WHERE id = ? FOR UPDATE`,
      [Number(roomId)]
    );
    if (!locked) throw new AppError(404, 'Virtual consultation room not found.', 'ROOM_NOT_FOUND');
    if (!authorizedPatientIds.includes(Number(locked.patient_id))) {
      throw new AppError(403, 'Access denied to virtual consultation room.', 'CROSS_PATIENT_FORBIDDEN');
    }
    if (!['admitted', 'in_progress'].includes(locked.status)) {
      throw new AppError(409, 'Doctor admission is required before issuing join authorization.', 'ADMISSION_REQUIRED');
    }
    const consent = await getActiveConsentForRoom(locked.id, conn);
    if (!consent || consent.consent_status !== 'consented') {
      throw new AppError(403, 'Active telehealth consent is required.', 'CONSENT_REQUIRED');
    }
    const gate = await evaluateRoomGateStatus(locked, conn);
    if (!gate?.cleared) {
      throw new AppError(402, 'Payment clearance is required.', 'PAYMENT_CLEARANCE_REQUIRED');
    }

    const rawToken = crypto.randomBytes(24).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    await conn.execute(
      `INSERT INTO virtual_consultation_access_tokens (room_id, user_id, role_type, token_hash, expires_at)
       VALUES (?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 60 SECOND))`,
      [locked.id, actorUserId, roleType === 'guardian' ? 'guardian' : 'patient', tokenHash]
    );
    await logRoomAccessTx(conn, {
      roomId: locked.id,
      actorUserId,
      eventType: 'join_token_issued',
      details: { role_type: roleType, ttl_seconds: 60 },
      ipAddress,
    });
    return { room_code: locked.room_code, join_token: rawToken, expires_in_seconds: 60 };
  });
}

async function consumeJoinToken({ roomId, joinToken, actorUserId, ipAddress = null }) {
  if (!joinToken) throw new AppError(400, 'join_token is required.', 'VALIDATION_ERROR');
  const tokenHash = crypto.createHash('sha256').update(String(joinToken)).digest('hex');
  return withTransaction(async (conn) => {
    const [[tok]] = await conn.execute(
      `SELECT * FROM virtual_consultation_access_tokens
       WHERE room_id = ? AND token_hash = ? FOR UPDATE`,
      [Number(roomId), tokenHash]
    );
    if (!tok || Number(tok.user_id) !== Number(actorUserId)) {
      throw new AppError(403, 'Invalid join authorization token.', 'INVALID_JOIN_TOKEN');
    }
    if (tok.consumed_at) {
      throw new AppError(409, 'Join authorization token has already been used.', 'JOIN_TOKEN_REPLAYED');
    }
    if (new Date(tok.expires_at).getTime() <= Date.now()) {
      throw new AppError(403, 'Join authorization token has expired.', 'JOIN_TOKEN_EXPIRED');
    }
    await conn.execute(`UPDATE virtual_consultation_access_tokens SET consumed_at = NOW() WHERE id = ?`, [tok.id]);
    await logRoomAccessTx(conn, {
      roomId: Number(roomId),
      actorUserId,
      eventType: 'join_token_consumed',
      ipAddress,
    });
    return { verified: true, room_id: Number(roomId), role_type: tok.role_type };
  });
}

async function listDoctorVirtualRooms({ actorId, actorRoles = [], facilityIds = null, allowedDepartmentIds = null, status = null } = {}) {
  const isClinicalLead = actorRoles.some((r) => ['clinical_director', 'admin'].includes(String(r).toLowerCase()));
  const clauses = [];
  const params = [];

  if (Array.isArray(facilityIds) && facilityIds.length > 0) {
    clauses.push(`r.facility_id IN (${facilityIds.map(() => '?').join(',')})`);
    params.push(...facilityIds.map(Number));
  }
  if (Array.isArray(allowedDepartmentIds) && allowedDepartmentIds.length > 0) {
    clauses.push(`r.department_id IN (${allowedDepartmentIds.map(() => '?').join(',')})`);
    params.push(...allowedDepartmentIds.map(Number));
  }
  if (!isClinicalLead && actorId) {
    clauses.push(`r.doctor_id = ?`);
    params.push(Number(actorId));
  }
  if (status) {
    clauses.push(`r.status = ?`);
    params.push(String(status));
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const [rows] = await pool.execute(
    `SELECT r.id, r.room_code, r.appointment_id, r.visit_id, r.consultation_id,
            r.patient_id, r.doctor_id, r.department_id, r.facility_id, r.service_id,
            r.status, r.waiting_entered_at, r.admitted_at, r.started_at, r.ended_at,
            r.cancelled_at, r.cancellation_reason, r.expired_at,
            a.appointment_no, DATE_FORMAT(a.appointment_date, '%Y-%m-%d') AS appointment_date,
            TIME_FORMAT(a.appointment_time, '%H:%i:%s') AS appointment_time,
            p.patient_no, p.full_name AS patient_name,
            u_doc.full_name AS doctor_name,
            d.name AS department_name,
            s.name AS service_name
     FROM virtual_consultation_rooms r
     JOIN appointments a ON a.id = r.appointment_id
     JOIN patients p ON p.id = r.patient_id
     JOIN users u_doc ON u_doc.id = r.doctor_id
     JOIN departments d ON d.id = r.department_id
     JOIN services s ON s.id = r.service_id
     ${where}
     ORDER BY FIELD(r.status, 'waiting', 'admitted', 'in_progress', 'scheduled', 'completed', 'cancelled', 'expired', 'no_show'),
              a.appointment_date ASC, a.appointment_time ASC
     LIMIT 100`,
    params
  );

  const enriched = [];
  for (const r of rows) {
    const consent = await getActiveConsentForRoom(r.id);
    const gate = await evaluateRoomGateStatus(r);
    enriched.push({
      ...r,
      consent_status: consent?.consent_status || 'missing',
      payment_cleared: Boolean(gate?.cleared),
      payment_status: gate?.status || 'awaiting_payment',
    });
  }
  return enriched;
}

async function assertDoctorRoomAuthorityTx(conn, { roomId, actorId, actorRoles = [], facilityIds = null, allowedDepartmentIds = null }) {
  const [[room]] = await conn.execute(
    `SELECT * FROM virtual_consultation_rooms WHERE id = ? FOR UPDATE`,
    [Number(roomId)]
  );
  if (!room) throw new AppError(404, 'Virtual consultation room not found.', 'ROOM_NOT_FOUND');

  if (Array.isArray(facilityIds) && facilityIds.length > 0 && !facilityIds.includes(Number(room.facility_id))) {
    throw new AppError(403, 'Access denied to virtual consultation outside your facility scope.', 'FORBIDDEN');
  }
  if (Array.isArray(allowedDepartmentIds) && allowedDepartmentIds.length > 0 && !allowedDepartmentIds.includes(Number(room.department_id))) {
    throw new AppError(403, 'Access denied to virtual consultation outside your department scope.', 'FORBIDDEN');
  }

  const isCoveringLead = actorRoles.some((r) => ['clinical_director', 'admin'].includes(String(r).toLowerCase()));
  if (!isCoveringLead && Number(room.doctor_id) !== Number(actorId)) {
    throw new AppError(403, 'Only the assigned doctor or Clinical Director may manage this virtual consultation.', 'UNAUTHORIZED_DOCTOR');
  }
  return room;
}

async function doctorTransitionRoom({
  roomId,
  action,
  reason = null,
  actorId,
  actorRoles = [],
  facilityIds = null,
  allowedDepartmentIds = null,
  ipAddress = null,
}) {
  const targetByAction = {
    admit: 'admitted',
    start: 'in_progress',
    end: 'completed',
    reject: 'cancelled',
    cancel: 'cancelled',
    no_show: 'no_show',
    expire: 'expired',
  };
  const nextStatus = targetByAction[action];
  if (!nextStatus) {
    throw new AppError(400, 'Invalid room transition action.', 'VALIDATION_ERROR');
  }
  if (['reject', 'cancel'].includes(action) && (!reason || String(reason).trim().length < 3)) {
    throw new AppError(400, 'A reason (min 3 characters) is required when rejecting or cancelling.', 'REASON_REQUIRED');
  }

  return withTransaction(async (conn) => {
    const room = await assertDoctorRoomAuthorityTx(conn, { roomId, actorId, actorRoles, facilityIds, allowedDepartmentIds });
    const allowed = ROOM_ALLOWED_TRANSITIONS[room.status] || [];
    if (!allowed.includes(nextStatus)) {
      throw new AppError(409, `Invalid room transition from '${room.status}' to '${nextStatus}'.`, 'INVALID_STATUS_TRANSITION');
    }

    if (['admit', 'start'].includes(action)) {
      const consent = await getActiveConsentForRoom(room.id, conn);
      if (!consent || consent.consent_status !== 'consented') {
        throw new AppError(403, 'Patient telehealth consent is required before admission or consultation start.', 'CONSENT_REQUIRED');
      }
      const gate = await evaluateRoomGateStatus(room, conn);
      if (!gate?.cleared) {
        throw new AppError(402, 'Payment clearance or approved exception is required before admission.', 'PAYMENT_CLEARANCE_REQUIRED');
      }
    }

    if (action === 'admit') {
      await conn.execute(
        `UPDATE virtual_consultation_rooms SET status = 'admitted', admitted_at = NOW(), admitted_by = ? WHERE id = ?`,
        [actorId, room.id]
      );
    } else if (action === 'start') {
      await conn.execute(
        `UPDATE virtual_consultation_rooms SET status = 'in_progress', started_at = COALESCE(started_at, NOW()), started_by = COALESCE(started_by, ?) WHERE id = ?`,
        [actorId, room.id]
      );
      if (room.visit_id) {
        await conn.execute(`UPDATE visits SET status = 'in_progress' WHERE id = ? AND status = 'pending'`, [room.visit_id]);
      }
      await conn.execute(`UPDATE appointments SET status = 'checked_in' WHERE id = ? AND status IN ('requested','pending_confirmation','scheduled','confirmed','rescheduled')`, [room.appointment_id]);
    } else if (action === 'end') {
      await conn.execute(
        `UPDATE virtual_consultation_rooms SET status = 'completed', ended_at = NOW(), ended_by = ? WHERE id = ?`,
        [actorId, room.id]
      );
      await conn.execute(`UPDATE appointments SET status = 'completed' WHERE id = ? AND status <> 'cancelled'`, [room.appointment_id]);
    } else if (['reject', 'cancel'].includes(action)) {
      await conn.execute(
        `UPDATE virtual_consultation_rooms SET status = 'cancelled', cancelled_at = NOW(), cancelled_by = ?, cancellation_reason = ? WHERE id = ?`,
        [actorId, String(reason).trim().slice(0, 500), room.id]
      );
      await conn.execute(
        `UPDATE appointments SET status = 'cancelled', cancellation_reason = ? WHERE id = ? AND status NOT IN ('completed','cancelled')`,
        [String(reason).trim().slice(0, 255), room.appointment_id]
      );
    } else if (action === 'no_show') {
      await conn.execute(`UPDATE virtual_consultation_rooms SET status = 'no_show' WHERE id = ?`, [room.id]);
      await conn.execute(`UPDATE appointments SET status = 'no_show' WHERE id = ? AND status NOT IN ('completed','cancelled')`, [room.appointment_id]);
    } else if (action === 'expire') {
      await conn.execute(`UPDATE virtual_consultation_rooms SET status = 'expired', expired_at = NOW() WHERE id = ?`, [room.id]);
    }

    await logRoomAccessTx(conn, {
      roomId: room.id,
      actorUserId: actorId,
      eventType: `room_${action}`,
      details: { from: room.status, to: nextStatus, reason: reason || null },
      ipAddress,
    });
    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'virtual_consultation_rooms',
        recordId: room.id,
        oldValue: { status: room.status },
        newValue: { status: nextStatus, reason: reason || null },
        reason: `Virtual consultation room ${action}`,
      },
      conn
    );

    return getRoomWithContext(room.id, conn);
  });
}

module.exports = {
  ROOM_ALLOWED_TRANSITIONS,
  DEFAULT_TELEHEALTH_CONSENT_VERSION,
  DEFAULT_TELEHEALTH_CONSENT_TEXT,
  createVirtualRoomForAppointmentTx,
  getRoomWithContext,
  getActiveConsentForRoom,
  listPortalVirtualRooms,
  recordPortalVirtualConsent,
  withdrawPortalVirtualConsent,
  enterPortalWaitingRoom,
  issuePortalJoinToken,
  consumeJoinToken,
  listDoctorVirtualRooms,
  doctorTransitionRoom,
};
