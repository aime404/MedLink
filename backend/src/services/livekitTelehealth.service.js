const crypto = require('node:crypto');
const { AccessToken } = require('livekit-server-sdk');
const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const { evaluateItemPaymentGateTx } = require('./paymentGate.service');
const patientDocsSvc = require('./patientDocuments.service');
const virtualConsultSvc = require('./virtualConsultation.service');

function getLiveKitConfig() {
  const url = (process.env.LIVEKIT_URL || '').trim();
  const apiKey = (process.env.LIVEKIT_API_KEY || '').trim();
  const apiSecret = (process.env.LIVEKIT_API_SECRET || '').trim();
  const missing = [];
  if (!url) missing.push('LIVEKIT_URL');
  if (!apiKey) missing.push('LIVEKIT_API_KEY');
  if (!apiSecret) missing.push('LIVEKIT_API_SECRET');
  return {
    configured: missing.length === 0,
    url: url || null,
    apiKey: apiKey || null,
    apiSecret: apiSecret || null,
    missing_env_keys: missing,
  };
}

function getLiveKitPublicStatus() {
  const cfg = getLiveKitConfig();
  return {
    configured: cfg.configured,
    livekit_url: cfg.configured ? cfg.url : null,
    missing_env_keys: cfg.missing_env_keys,
    recording_enabled: false,
  };
}

async function assertRoomParticipantAccess(
  conn,
  { roomId, actorId, participantRole, actorRoles = [], facilityIds = null, allowedDepartmentIds = null, authorizedPatientIds = null }
) {
  const [[user]] = await conn.execute(
    `SELECT id, full_name, is_active, account_status FROM users WHERE id = ? LIMIT 1`,
    [Number(actorId)]
  );
  if (!user || Number(user.is_active) !== 1 || (user.account_status && user.account_status !== 'active')) {
    throw new AppError(403, 'Account is inactive or unavailable.', 'FORBIDDEN');
  }

  const [[room]] = await conn.execute(
    `SELECT * FROM virtual_consultation_rooms WHERE id = ? FOR UPDATE`,
    [Number(roomId)]
  );
  if (!room) throw new AppError(404, 'Virtual consultation room not found.', 'ROOM_NOT_FOUND');

  if (participantRole === 'doctor') {
    if (Array.isArray(facilityIds) && facilityIds.length > 0 && !facilityIds.includes(Number(room.facility_id))) {
      throw new AppError(403, 'Access denied to virtual consultation outside your facility scope.', 'FORBIDDEN');
    }
    if (Array.isArray(allowedDepartmentIds) && allowedDepartmentIds.length > 0 && !allowedDepartmentIds.includes(Number(room.department_id))) {
      throw new AppError(403, 'Access denied to virtual consultation outside your department scope.', 'FORBIDDEN');
    }
    const isCoveringLead = actorRoles.some((r) => ['clinical_director', 'admin'].includes(String(r).toLowerCase()));
    if (!isCoveringLead && Number(room.doctor_id) !== Number(actorId)) {
      throw new AppError(403, 'Only the assigned doctor or Clinical Director may access this consultation room.', 'UNAUTHORIZED_DOCTOR');
    }
  } else {
    if (!Array.isArray(authorizedPatientIds) || !authorizedPatientIds.includes(Number(room.patient_id))) {
      throw new AppError(403, 'Access denied to virtual consultation room outside your authorized patient scope.', 'CROSS_PATIENT_FORBIDDEN');
    }
  }

  return { room, user };
}

async function issueLiveKitParticipantToken({
  roomId,
  actorId,
  participantRole = 'patient',
  actorRoles = [],
  facilityIds = null,
  allowedDepartmentIds = null,
  authorizedPatientIds = null,
  ipAddress = null,
}) {
  const cfg = getLiveKitConfig();
  if (!cfg.configured) {
    throw new AppError(
      503,
      `LiveKit telehealth server is not configured (${cfg.missing_env_keys.join(', ')} missing).`,
      'LIVEKIT_NOT_CONFIGURED'
    );
  }

  const effRole = participantRole === 'doctor' ? 'doctor' : participantRole === 'guardian' ? 'guardian' : 'patient';

  return withTransaction(async (conn) => {
    const { room, user } = await assertRoomParticipantAccess(conn, {
      roomId,
      actorId,
      participantRole: effRole,
      actorRoles,
      facilityIds,
      allowedDepartmentIds,
      authorizedPatientIds,
    });

    if (['completed', 'cancelled', 'expired', 'no_show'].includes(room.status)) {
      throw new AppError(409, `Virtual consultation room is '${room.status}' and cannot issue media tokens.`, 'ROOM_NOT_ACTIVE');
    }

    if (effRole !== 'doctor') {
      if (!['admitted', 'in_progress'].includes(room.status)) {
        throw new AppError(409, 'Doctor admission is required before joining the live consultation.', 'ADMISSION_REQUIRED');
      }
      const consent = await virtualConsultSvc.getActiveConsentForRoom(room.id, conn);
      if (!consent || consent.consent_status !== 'consented') {
        throw new AppError(403, 'Active telehealth consent is required before joining.', 'CONSENT_REQUIRED');
      }
      const gate = await evaluateItemPaymentGateTx(conn, {
        orderType: 'visit_consultation',
        visitId: Number(room.visit_id),
        reserve: false,
      });
      if (!gate?.cleared) {
        throw new AppError(402, gate?.block_reason || 'Payment clearance is required.', 'PAYMENT_CLEARANCE_REQUIRED');
      }
    } else if (!['waiting', 'admitted', 'in_progress'].includes(room.status)) {
      throw new AppError(409, `Doctor cannot join LiveKit room in status '${room.status}' (patient has not entered waiting room).`, 'ROOM_NOT_READY');
    }

    const identity = `${effRole}:${actorId}`;
    const at = new AccessToken(cfg.apiKey, cfg.apiSecret, {
      identity,
      name: effRole === 'doctor' ? `Dr. ${user.full_name}` : user.full_name,
      ttl: '15m',
      metadata: JSON.stringify({ role: effRole, room_id: room.id, nonce: crypto.randomUUID() }),
    });

    // Strict least-privilege grants; patients never get doctor/admin grants; recording always disabled
    at.addGrant({
      roomJoin: true,
      room: room.room_code,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
      roomAdmin: effRole === 'doctor',
      roomCreate: false,
      roomRecord: false,
    });

    const jwtToken = await at.toJwt();
    const tokenHash = crypto.createHash('sha256').update(jwtToken).digest('hex');

    await conn.execute(
      `INSERT INTO virtual_consultation_access_tokens (room_id, user_id, role_type, token_hash, expires_at)
       VALUES (?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 15 MINUTE))`,
      [room.id, actorId, effRole, tokenHash]
    );

    await conn.execute(
      `INSERT INTO virtual_consultation_access_logs (room_id, actor_user_id, event_type, details_json, ip_address)
       VALUES (?, ?, 'livekit_token_issued', ?, ?)`,
      [room.id, actorId, JSON.stringify({ participant_role: effRole, ttl_seconds: 900 }), ipAddress]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'virtual_consultation_access_tokens',
        recordId: room.id,
        newValue: { room_id: room.id, room_code: room.room_code, participant_role: effRole },
        reason: 'LiveKit participant token issued',
      },
      conn
    );

    return {
      livekit_url: cfg.url,
      room_code: room.room_code,
      token: jwtToken,
      expires_in_seconds: 900,
      participant_role: effRole,
      recording_enabled: false,
    };
  });
}

async function listRoomMessages({
  roomId,
  actorId,
  participantRole = 'patient',
  actorRoles = [],
  facilityIds = null,
  allowedDepartmentIds = null,
  authorizedPatientIds = null,
}) {
  return withTransaction(async (conn) => {
    const { room } = await assertRoomParticipantAccess(conn, {
      roomId,
      actorId,
      participantRole,
      actorRoles,
      facilityIds,
      allowedDepartmentIds,
      authorizedPatientIds,
    });

    const [rows] = await conn.execute(
      `SELECT m.id, m.room_id, m.sender_user_id, m.sender_role, m.message_text, m.client_message_id, m.created_at,
              u.full_name AS sender_name
       FROM virtual_consultation_messages m
       JOIN users u ON u.id = m.sender_user_id
       WHERE m.room_id = ?
       ORDER BY m.id ASC
       LIMIT 200`,
      [room.id]
    );
    return rows;
  });
}

async function sendRoomMessage({
  roomId,
  actorId,
  participantRole = 'patient',
  actorRoles = [],
  facilityIds = null,
  allowedDepartmentIds = null,
  authorizedPatientIds = null,
  messageText,
  clientMessageId = null,
  ipAddress = null,
}) {
  const cleanText = String(messageText || '').trim();
  if (!cleanText || cleanText.length > 2000) {
    throw new AppError(400, 'message_text is required (1 to 2000 characters).', 'VALIDATION_ERROR');
  }
  const effRole = participantRole === 'doctor' ? 'doctor' : participantRole === 'guardian' ? 'guardian' : 'patient';

  return withTransaction(async (conn) => {
    const { room } = await assertRoomParticipantAccess(conn, {
      roomId,
      actorId,
      participantRole: effRole,
      actorRoles,
      facilityIds,
      allowedDepartmentIds,
      authorizedPatientIds,
    });

    if (['completed', 'cancelled', 'expired', 'no_show'].includes(room.status)) {
      throw new AppError(409, `Cannot send messages to a '${room.status}' consultation room.`, 'ROOM_NOT_ACTIVE');
    }
    if (effRole !== 'doctor' && !['waiting', 'admitted', 'in_progress'].includes(room.status)) {
      throw new AppError(409, 'Enter the waiting room before sending messages.', 'INVALID_STATUS');
    }

    if (clientMessageId) {
      const [[existing]] = await conn.execute(
        `SELECT m.id, m.room_id, m.sender_user_id, m.sender_role, m.message_text, m.client_message_id, m.created_at,
                u.full_name AS sender_name
         FROM virtual_consultation_messages m
         JOIN users u ON u.id = m.sender_user_id
         WHERE m.room_id = ? AND m.sender_user_id = ? AND m.client_message_id = ?
         LIMIT 1`,
        [room.id, actorId, String(clientMessageId).slice(0, 64)]
      );
      if (existing) return existing;
    }

    const [ins] = await conn.execute(
      `INSERT INTO virtual_consultation_messages
         (room_id, visit_id, facility_id, sender_user_id, sender_role, message_text, client_message_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [room.id, room.visit_id || null, room.facility_id, actorId, effRole, cleanText, clientMessageId ? String(clientMessageId).slice(0, 64) : null]
    );

    await conn.execute(
      `INSERT INTO virtual_consultation_access_logs (room_id, actor_user_id, event_type, details_json, ip_address)
       VALUES (?, ?, 'chat_message_sent', ?, ?)`,
      [room.id, actorId, JSON.stringify({ message_id: ins.insertId, sender_role: effRole }), ipAddress]
    );

    const [[created]] = await conn.execute(
      `SELECT m.id, m.room_id, m.sender_user_id, m.sender_role, m.message_text, m.client_message_id, m.created_at,
              u.full_name AS sender_name
       FROM virtual_consultation_messages m
       JOIN users u ON u.id = m.sender_user_id
       WHERE m.id = ?`,
      [ins.insertId]
    );
    return created;
  });
}

async function listRoomDocuments({
  roomId,
  actorId,
  participantRole = 'patient',
  actorRoles = [],
  facilityIds = null,
  allowedDepartmentIds = null,
  authorizedPatientIds = null,
}) {
  return withTransaction(async (conn) => {
    const { room } = await assertRoomParticipantAccess(conn, {
      roomId,
      actorId,
      participantRole,
      actorRoles,
      facilityIds,
      allowedDepartmentIds,
      authorizedPatientIds,
    });

    const hideRestricted = participantRole !== 'doctor'
      ? `AND (pd.confidentiality_level IS NULL OR pd.confidentiality_level NOT IN ('restricted', 'sealed'))`
      : '';

    const [rows] = await conn.execute(
      `SELECT vcd.id AS link_id, vcd.room_id, vcd.shared_by_role, vcd.created_at AS shared_at,
              pd.id AS document_id, pd.doc_type, pd.title, pd.description, pd.original_filename,
              pd.mime_type, pd.file_size_bytes, pd.confidentiality_level,
              u.full_name AS shared_by_name
       FROM virtual_consultation_documents vcd
       JOIN patient_documents pd ON pd.id = vcd.document_id
       JOIN users u ON u.id = vcd.shared_by_user_id
       WHERE vcd.room_id = ? AND pd.is_archived = 0 ${hideRestricted}
       ORDER BY vcd.id DESC`,
      [room.id]
    );
    return rows;
  });
}

async function uploadAndShareRoomDocument({
  roomId,
  actorId,
  participantRole = 'patient',
  actorRoles = [],
  facilityIds = null,
  allowedDepartmentIds = null,
  authorizedPatientIds = null,
  docType = 'clinical_attachment',
  title,
  description = null,
  originalFilename,
  contentBase64,
  ipAddress = null,
}) {
  const effRole = participantRole === 'doctor' ? 'doctor' : participantRole === 'guardian' ? 'guardian' : 'patient';

  const room = await withTransaction(async (conn) => {
    const res = await assertRoomParticipantAccess(conn, {
      roomId,
      actorId,
      participantRole: effRole,
      actorRoles,
      facilityIds,
      allowedDepartmentIds,
      authorizedPatientIds,
    });
    if (['completed', 'cancelled', 'expired', 'no_show'].includes(res.room.status)) {
      throw new AppError(409, `Cannot share documents in a '${res.room.status}' consultation room.`, 'ROOM_NOT_ACTIVE');
    }
    return res.room;
  });

  const doc = await patientDocsSvc.uploadPatientDocument({
    patientId: room.patient_id,
    visitId: room.visit_id || null,
    docType,
    title,
    description,
    originalFilename,
    contentBase64,
    confidentialityLevel: 'standard',
    facilityIds: effRole === 'doctor' ? facilityIds : null,
    actorId,
    requestMeta: { ipAddress },
  });

  await pool.execute(
    `INSERT IGNORE INTO virtual_consultation_documents (room_id, document_id, facility_id, shared_by_user_id, shared_by_role)
     VALUES (?, ?, ?, ?, ?)`,
    [room.id, doc.id, room.facility_id, actorId, effRole]
  );

  await pool.execute(
    `INSERT INTO virtual_consultation_access_logs (room_id, actor_user_id, event_type, details_json, ip_address)
     VALUES (?, ?, 'document_shared', ?, ?)`,
    [room.id, actorId, JSON.stringify({ document_id: doc.id, shared_by_role: effRole }), ipAddress]
  );

  return doc;
}

async function downloadRoomDocument({
  roomId,
  documentId,
  actorId,
  participantRole = 'patient',
  actorRoles = [],
  facilityIds = null,
  allowedDepartmentIds = null,
  authorizedPatientIds = null,
  ipAddress = null,
}) {
  const room = await withTransaction(async (conn) => {
    const res = await assertRoomParticipantAccess(conn, {
      roomId,
      actorId,
      participantRole,
      actorRoles,
      facilityIds,
      allowedDepartmentIds,
      authorizedPatientIds,
    });
    const [[linked]] = await conn.execute(
      `SELECT vcd.id, pd.confidentiality_level
       FROM virtual_consultation_documents vcd
       JOIN patient_documents pd ON pd.id = vcd.document_id
       WHERE vcd.room_id = ? AND vcd.document_id = ? AND pd.is_archived = 0
       LIMIT 1`,
      [res.room.id, Number(documentId)]
    );
    if (!linked) {
      throw new AppError(404, 'Document is not shared in this virtual consultation room.', 'DOCUMENT_NOT_FOUND');
    }
    if (participantRole !== 'doctor' && ['restricted', 'sealed'].includes(String(linked.confidentiality_level || '').toLowerCase())) {
      throw new AppError(403, 'Restricted clinical documents are not available for patient download.', 'RESTRICTED_DOCUMENT');
    }
    return res.room;
  });

  return patientDocsSvc.getDocumentContent({
    documentId: Number(documentId),
    facilityIds: participantRole === 'doctor' ? facilityIds : null,
    actorId,
    actorRoles: participantRole === 'doctor' ? actorRoles : ['patient'],
    requestMeta: { ipAddress, virtual_room_id: room.id },
  });
}

module.exports = {
  getLiveKitConfig,
  getLiveKitPublicStatus,
  issueLiveKitParticipantToken,
  listRoomMessages,
  sendRoomMessage,
  listRoomDocuments,
  uploadAndShareRoomDocument,
  downloadRoomDocument,
};
