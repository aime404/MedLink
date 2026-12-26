const svc = require('../services/virtualConsultation.service');
const livekitSvc = require('../services/livekitTelehealth.service');
const { AppError } = require('../middleware/error.middleware');
const { resolveAppointmentScope, getUserRoleNames } = require('../services/reportScope.service');

function parsePositiveInt(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function listRooms(req, res, next) {
  try {
    const scope = resolveAppointmentScope(
      req.user,
      ['virtual_consultations.view', 'virtual_consultations.manage', 'consultations.view'],
      req.query?.facility_id,
      req.query?.department_id
    );
    const data = await svc.listDoctorVirtualRooms({
      actorId: req.user.id,
      actorRoles: getUserRoleNames(req.user),
      facilityIds: scope.effectiveFacilityIds,
      allowedDepartmentIds: scope.allowedDepartmentIds,
      status: req.query?.status || null,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

function makeTransitionHandler(action) {
  return async (req, res, next) => {
    try {
      const roomId = parsePositiveInt(req.params.roomId);
      if (!roomId) throw new AppError(400, 'Invalid virtual consultation room ID.', 'VALIDATION_ERROR');
      const scope = resolveAppointmentScope(
        req.user,
        ['virtual_consultations.manage', 'consultations.update']
      );
      const data = await svc.doctorTransitionRoom({
        roomId,
        action,
        reason: req.body?.reason || null,
        actorId: req.user.id,
        actorRoles: getUserRoleNames(req.user),
        facilityIds: scope.effectiveFacilityIds,
        allowedDepartmentIds: scope.allowedDepartmentIds,
        ipAddress: req.ip,
      });
      return res.status(200).json({ success: true, data });
    } catch (err) {
      return next(err);
    }
  };
}

async function consumeJoinToken(req, res, next) {
  try {
    const roomId = parsePositiveInt(req.params.roomId);
    if (!roomId) throw new AppError(400, 'Invalid virtual consultation room ID.', 'VALIDATION_ERROR');
    const data = await svc.consumeJoinToken({
      roomId,
      joinToken: req.body?.join_token,
      actorUserId: req.user.id,
      ipAddress: req.ip,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getLiveKitStatus(req, res) {
  return res.status(200).json({ success: true, data: livekitSvc.getLiveKitPublicStatus() });
}

async function issueDoctorLiveKitToken(req, res, next) {
  try {
    const roomId = parsePositiveInt(req.params.roomId);
    if (!roomId) throw new AppError(400, 'Invalid virtual consultation room ID.', 'VALIDATION_ERROR');
    const scope = resolveAppointmentScope(req.user, ['virtual_consultations.manage', 'consultations.update']);
    const data = await livekitSvc.issueLiveKitParticipantToken({
      roomId,
      actorId: req.user.id,
      participantRole: 'doctor',
      actorRoles: getUserRoleNames(req.user),
      facilityIds: scope.effectiveFacilityIds,
      allowedDepartmentIds: scope.allowedDepartmentIds,
      ipAddress: req.ip,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function listDoctorRoomMessages(req, res, next) {
  try {
    const roomId = parsePositiveInt(req.params.roomId);
    if (!roomId) throw new AppError(400, 'Invalid virtual consultation room ID.', 'VALIDATION_ERROR');
    const scope = resolveAppointmentScope(req.user, ['virtual_consultations.view', 'virtual_consultations.manage', 'consultations.view']);
    const data = await livekitSvc.listRoomMessages({
      roomId,
      actorId: req.user.id,
      participantRole: 'doctor',
      actorRoles: getUserRoleNames(req.user),
      facilityIds: scope.effectiveFacilityIds,
      allowedDepartmentIds: scope.allowedDepartmentIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function sendDoctorRoomMessage(req, res, next) {
  try {
    const roomId = parsePositiveInt(req.params.roomId);
    if (!roomId) throw new AppError(400, 'Invalid virtual consultation room ID.', 'VALIDATION_ERROR');
    const scope = resolveAppointmentScope(req.user, ['virtual_consultations.manage', 'consultations.update']);
    const data = await livekitSvc.sendRoomMessage({
      roomId,
      actorId: req.user.id,
      participantRole: 'doctor',
      actorRoles: getUserRoleNames(req.user),
      facilityIds: scope.effectiveFacilityIds,
      allowedDepartmentIds: scope.allowedDepartmentIds,
      messageText: req.body?.message_text,
      clientMessageId: req.body?.client_message_id || null,
      ipAddress: req.ip,
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function listDoctorRoomDocuments(req, res, next) {
  try {
    const roomId = parsePositiveInt(req.params.roomId);
    if (!roomId) throw new AppError(400, 'Invalid virtual consultation room ID.', 'VALIDATION_ERROR');
    const scope = resolveAppointmentScope(req.user, ['virtual_consultations.view', 'virtual_consultations.manage', 'consultations.view']);
    const data = await livekitSvc.listRoomDocuments({
      roomId,
      actorId: req.user.id,
      participantRole: 'doctor',
      actorRoles: getUserRoleNames(req.user),
      facilityIds: scope.effectiveFacilityIds,
      allowedDepartmentIds: scope.allowedDepartmentIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function uploadDoctorRoomDocument(req, res, next) {
  try {
    const roomId = parsePositiveInt(req.params.roomId);
    if (!roomId) throw new AppError(400, 'Invalid virtual consultation room ID.', 'VALIDATION_ERROR');
    const scope = resolveAppointmentScope(req.user, ['virtual_consultations.manage', 'consultations.update']);
    const data = await livekitSvc.uploadAndShareRoomDocument({
      roomId,
      actorId: req.user.id,
      participantRole: 'doctor',
      actorRoles: getUserRoleNames(req.user),
      facilityIds: scope.effectiveFacilityIds,
      allowedDepartmentIds: scope.allowedDepartmentIds,
      docType: req.body?.doc_type || 'clinical_attachment',
      title: req.body?.title,
      description: req.body?.description || null,
      originalFilename: req.body?.original_filename,
      contentBase64: req.body?.content_base64,
      ipAddress: req.ip,
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function downloadDoctorRoomDocument(req, res, next) {
  try {
    const roomId = parsePositiveInt(req.params.roomId);
    const documentId = parsePositiveInt(req.params.documentId);
    if (!roomId || !documentId) throw new AppError(400, 'Invalid room or document ID.', 'VALIDATION_ERROR');
    const scope = resolveAppointmentScope(req.user, ['virtual_consultations.view', 'virtual_consultations.manage', 'consultations.view']);
    const { doc, buffer } = await livekitSvc.downloadRoomDocument({
      roomId,
      documentId,
      actorId: req.user.id,
      participantRole: 'doctor',
      actorRoles: getUserRoleNames(req.user),
      facilityIds: scope.effectiveFacilityIds,
      allowedDepartmentIds: scope.allowedDepartmentIds,
      ipAddress: req.ip,
    });
    res.setHeader('Content-Type', doc.mime_type || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${doc.original_filename || `document-${doc.id}`}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(buffer);
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  listRooms,
  getLiveKitStatus,
  issueDoctorLiveKitToken,
  listDoctorRoomMessages,
  sendDoctorRoomMessage,
  listDoctorRoomDocuments,
  uploadDoctorRoomDocument,
  downloadDoctorRoomDocument,
  admitPatient: makeTransitionHandler('admit'),
  startConsultation: makeTransitionHandler('start'),
  endConsultation: makeTransitionHandler('end'),
  rejectPatient: makeTransitionHandler('reject'),
  cancelRoom: makeTransitionHandler('cancel'),
  markNoShow: makeTransitionHandler('no_show'),
  expireRoom: makeTransitionHandler('expire'),
  consumeJoinToken,
};
