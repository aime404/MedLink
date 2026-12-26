const svc = require('../services/patientPortal.service');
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

module.exports = {
  activateAccount,
  setAccountStatus,
  getDashboard,
  getBookingOptions,
  getAvailableSlots,
  bookAppointment,
  rescheduleAppointment,
  cancelAppointment,
  downloadDocument,
  getIps,
  exportIpsPdf,
};
