const svc = require('../services/patientPortal.service');
const livekitSvc = require('../services/livekitTelehealth.service');
const { AppError } = require('../middleware/error.middleware');

function extractRequestMeta(req) {
  return { ipAddress: req.ip, userAgent: req.headers['user-agent'] || null };
}

function parsePositiveInt(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function activateAccount(req, res, next) {
  try {
    const data = await svc.activatePortalAccount({
      patientId: parsePositiveInt(req.body?.patient_id),
      userId: parsePositiveInt(req.body?.user_id),
      verificationMethod: req.body?.verification_method || 'staff_kyc',
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function setAccountStatus(req, res, next) {
  try {
    const accountId = parsePositiveInt(req.params.id);
    if (!accountId) throw new AppError(400, 'Invalid portal account ID.', 'VALIDATION_ERROR');
    const data = await svc.setPortalAccountStatus({
      accountId,
      isActive: Boolean(req.body?.is_active),
      reason: req.body?.reason,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function getDashboard(req, res, next) {
  try {
    const data = await svc.getPortalDashboard({
      userId: req.user.id,
      requestedPatientId: parsePositiveInt(req.query.patient_id),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function getBookingOptions(req, res, next) {
  try {
    const data = await svc.getPortalBookingOptions({
      userId: req.user.id,
      patientId: parsePositiveInt(req.query.patient_id),
      facilityId: parsePositiveInt(req.query.facility_id),
      departmentId: parsePositiveInt(req.query.department_id),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function getAvailableSlots(req, res, next) {
  try {
    const data = await svc.getPortalAvailableSlots({
      userId: req.user.id,
      patientId: parsePositiveInt(req.query.patient_id),
      facilityId: parsePositiveInt(req.query.facility_id),
      departmentId: parsePositiveInt(req.query.department_id),
      doctorId: parsePositiveInt(req.query.doctor_id),
      appointmentDate: req.query.appointment_date,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function bookAppointment(req, res, next) {
  try {
    const data = await svc.bookPortalAppointment({
      userId: req.user.id,
      patientId: parsePositiveInt(req.body?.patient_id),
      facilityId: parsePositiveInt(req.body?.facility_id),
      departmentId: parsePositiveInt(req.body?.department_id),
      doctorId: parsePositiveInt(req.body?.doctor_id),
      serviceId: parsePositiveInt(req.body?.service_id),
      consultationMode: req.body?.consultation_mode || 'in_person',
      preparationInstructions: req.body?.preparation_instructions || null,
      appointmentDate: req.body?.appointment_date,
      appointmentTime: req.body?.appointment_time,
      reason: req.body?.reason,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function rescheduleAppointment(req, res, next) {
  try {
    const appointmentId = parsePositiveInt(req.params.id);
    if (!appointmentId) throw new AppError(400, 'Invalid appointment ID.', 'VALIDATION_ERROR');
    const data = await svc.requestPortalReschedule({
      userId: req.user.id,
      appointmentId,
      appointmentDate: req.body?.appointment_date,
      appointmentTime: req.body?.appointment_time,
      reason: req.body?.reason,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function cancelAppointment(req, res, next) {
  try {
    const appointmentId = parsePositiveInt(req.params.id);
    if (!appointmentId) throw new AppError(400, 'Invalid appointment ID.', 'VALIDATION_ERROR');
    const data = await svc.cancelPortalAppointment({
      userId: req.user.id,
      appointmentId,
      reason: req.body?.reason,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function downloadDocument(req, res, next) {
  try {
    const documentId = parsePositiveInt(req.params.id);
    if (!documentId) throw new AppError(400, 'Invalid document ID.', 'VALIDATION_ERROR');
    const { doc, buffer } = await svc.downloadPortalDocument({
      userId: req.user.id,
      documentId,
      requestMeta: extractRequestMeta(req),
    });
    res.setHeader('Content-Type', doc.mime_type || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${doc.original_filename || `document-${doc.id}`}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(buffer);
  } catch (err) { return next(err); }
}

async function getIps(req, res, next) {
  try {
    const data = await svc.getPortalIps({
      userId: req.user.id,
      requestedPatientId: parsePositiveInt(req.query.patient_id),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function exportIpsPdf(req, res, next) {
  try {
    const pdf = await svc.exportPortalIpsPdf({
      userId: req.user.id,
      requestedPatientId: parsePositiveInt(req.query.patient_id),
    });
    res.setHeader('Content-Type', pdf.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${pdf.filename}"`);
    return res.status(200).send(pdf.body);
  } catch (err) { return next(err); }
}

async function listVirtualConsultations(req, res, next) {
  try {
    const data = await svc.listPortalVirtualConsultations({
      userId: req.user.id,
      requestedPatientId: parsePositiveInt(req.query?.patient_id),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function recordVirtualConsent(req, res, next) {
  try {
    const roomId = parsePositiveInt(req.params.roomId);
    if (!roomId) throw new AppError(400, 'Invalid virtual consultation room ID.', 'VALIDATION_ERROR');
    const data = await svc.recordPortalVirtualConsent({
      userId: req.user.id,
      roomId,
      consentVersion: req.body?.consent_version,
      consentText: req.body?.consent_text,
      relationship: req.body?.relationship || 'self',
      consentedByName: req.body?.consented_by_name || null,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function withdrawVirtualConsent(req, res, next) {
  try {
    const roomId = parsePositiveInt(req.params.roomId);
    if (!roomId) throw new AppError(400, 'Invalid virtual consultation room ID.', 'VALIDATION_ERROR');
    const data = await svc.withdrawPortalVirtualConsent({
      userId: req.user.id,
      roomId,
      reason: req.body?.reason,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function enterVirtualWaitingRoom(req, res, next) {
  try {
    const roomId = parsePositiveInt(req.params.roomId);
    if (!roomId) throw new AppError(400, 'Invalid virtual consultation room ID.', 'VALIDATION_ERROR');
    const data = await svc.enterPortalVirtualWaitingRoom({
      userId: req.user.id,
      roomId,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function requestVirtualJoinToken(req, res, next) {
  try {
    const roomId = parsePositiveInt(req.params.roomId);
    if (!roomId) throw new AppError(400, 'Invalid virtual consultation room ID.', 'VALIDATION_ERROR');
    const data = await svc.requestPortalVirtualJoinToken({
      userId: req.user.id,
      roomId,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function getLiveKitStatus(req, res) {
  return res.status(200).json({ success: true, data: livekitSvc.getLiveKitPublicStatus() });
}

async function requestLiveKitToken(req, res, next) {
  try {
    const roomId = parsePositiveInt(req.params.roomId);
    if (!roomId) throw new AppError(400, 'Invalid virtual consultation room ID.', 'VALIDATION_ERROR');
    const data = await svc.issuePortalLiveKitToken({
      userId: req.user.id,
      roomId,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function listRoomMessages(req, res, next) {
  try {
    const roomId = parsePositiveInt(req.params.roomId);
    if (!roomId) throw new AppError(400, 'Invalid virtual consultation room ID.', 'VALIDATION_ERROR');
    const data = await svc.listPortalRoomMessages({ userId: req.user.id, roomId });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function sendRoomMessage(req, res, next) {
  try {
    const roomId = parsePositiveInt(req.params.roomId);
    if (!roomId) throw new AppError(400, 'Invalid virtual consultation room ID.', 'VALIDATION_ERROR');
    const data = await svc.sendPortalRoomMessage({
      userId: req.user.id,
      roomId,
      messageText: req.body?.message_text,
      clientMessageId: req.body?.client_message_id || null,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function listRoomDocuments(req, res, next) {
  try {
    const roomId = parsePositiveInt(req.params.roomId);
    if (!roomId) throw new AppError(400, 'Invalid virtual consultation room ID.', 'VALIDATION_ERROR');
    const data = await svc.listPortalRoomDocuments({ userId: req.user.id, roomId });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function uploadRoomDocument(req, res, next) {
  try {
    const roomId = parsePositiveInt(req.params.roomId);
    if (!roomId) throw new AppError(400, 'Invalid virtual consultation room ID.', 'VALIDATION_ERROR');
    const data = await svc.uploadPortalRoomDocument({
      userId: req.user.id,
      roomId,
      docType: req.body?.doc_type || 'clinical_attachment',
      title: req.body?.title,
      description: req.body?.description || null,
      originalFilename: req.body?.original_filename,
      contentBase64: req.body?.content_base64,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function downloadRoomDocument(req, res, next) {
  try {
    const roomId = parsePositiveInt(req.params.roomId);
    const documentId = parsePositiveInt(req.params.documentId);
    if (!roomId || !documentId) throw new AppError(400, 'Invalid room or document ID.', 'VALIDATION_ERROR');
    const { doc, buffer } = await svc.downloadPortalRoomDocument({
      userId: req.user.id,
      roomId,
      documentId,
      requestMeta: extractRequestMeta(req),
    });
    res.setHeader('Content-Type', doc.mime_type || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${doc.original_filename || `document-${doc.id}`}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(buffer);
  } catch (err) { return next(err); }
}

async function getBillingOverview(req, res, next) {
  try {
    const svc = require('../services/patientBillingPortal.service');
    const data = await svc.getPortalBillingOverview({ userId: req.user.id, requestedPatientId: req.query.patient_id || null });
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

async function getInvoiceDetail(req, res, next) {
  try {
    const svc = require('../services/patientBillingPortal.service');
    const data = await svc.getPortalInvoiceDetail({ userId: req.user.id, invoiceId: req.params.invoiceId, requestedPatientId: req.query.patient_id || null });
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

async function getReceipt(req, res, next) {
  try {
    const svc = require('../services/patientBillingPortal.service');
    const data = await svc.getPortalReceipt({ userId: req.user.id, paymentId: req.params.paymentId, requestedPatientId: req.query.patient_id || null });
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

async function submitBillingInquiry(req, res, next) {
  try {
    const svc = require('../services/patientBillingPortal.service');
    const data = await svc.submitBillingInquiry({
      userId: req.user.id,
      requestedPatientId: req.body?.patient_id || null,
      invoiceId: req.body?.invoice_id || null,
      subject: req.body?.subject,
      message: req.body?.message,
      clientRequestId: req.body?.client_request_id || null,
      requestMeta: { ipAddress: req.ip || null, userAgent: req.get('user-agent') || null },
    });
    res.status(201).json({ success: true, message: 'Billing inquiry submitted.', data });
  } catch (err) { next(err); }
}

async function listMyFeedback(req, res, next) {
  try {
    const svc = require('../services/customerFeedback.service');
    const data = await svc.listMyPortalFeedback({ userId: req.user.id, requestedPatientId: req.query.patient_id || null });
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

async function submitFeedback(req, res, next) {
  try {
    const svc = require('../services/customerFeedback.service');
    const data = await svc.submitPortalFeedback({
      userId: req.user.id,
      requestedPatientId: req.body?.patient_id || null,
      facilityId: req.body?.facility_id || null,
      departmentId: req.body?.department_id || null,
      visitId: req.body?.visit_id || null,
      isAnonymous: Boolean(req.body?.is_anonymous),
      serviceCategory: req.body?.service_category || 'other',
      rating: req.body?.rating,
      problemDescription: req.body?.problem_description || null,
      comments: req.body?.comments || null,
      suggestions: req.body?.suggestions || null,
      evidenceFilename: req.body?.evidence_filename || null,
      evidenceMimeType: req.body?.evidence_mime_type || null,
      evidenceBase64: req.body?.evidence_base64 || null,
      contactConsent: Boolean(req.body?.contact_consent),
      contactInfo: req.body?.contact_info || null,
      isConfidential: Boolean(req.body?.is_confidential),
      clientRequestId: req.body?.client_request_id || null,
      requestMeta: { ipAddress: req.ip || null, userAgent: req.get('user-agent') || null },
    });
    res.status(201).json({ success: true, message: 'Feedback submitted.', data });
  } catch (err) { next(err); }
}

module.exports = {
  activateAccount,
  setAccountStatus,
  getDashboard,
  getBookingOptions,
  getAvailableSlots,
  bookAppointment,
  rescheduleAppointment,
  cancelAppointment,
  listVirtualConsultations,
  recordVirtualConsent,
  withdrawVirtualConsent,
  enterVirtualWaitingRoom,
  requestVirtualJoinToken,
  getLiveKitStatus,
  requestLiveKitToken,
  listRoomMessages,
  sendRoomMessage,
  listRoomDocuments,
  uploadRoomDocument,
  downloadRoomDocument,
  downloadDocument,
  getIps,
  exportIpsPdf,
  getBillingOverview,
  getInvoiceDetail,
  getReceipt,
  submitBillingInquiry,
  listMyFeedback,
  submitFeedback,
};
