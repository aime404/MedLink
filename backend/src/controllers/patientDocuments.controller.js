const svc = require('../services/patientDocuments.service');
const { AppError } = require('../middleware/error.middleware');
const { resolveReportFacilityScope } = require('../services/reportScope.service');

function extractRequestMeta(req) {
  return { ipAddress: req.ip, userAgent: req.headers['user-agent'] || null };
}

function parsePositiveInt(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function uploadDocument(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['documents.upload', 'patients.update', 'diagnostics.manage', 'consultations.update'], req.body?.facility_id);
    const data = await svc.uploadPatientDocument({
      patientId: parsePositiveInt(req.body?.patient_id),
      visitId: parsePositiveInt(req.body?.visit_id),
      serviceOrderId: parsePositiveInt(req.body?.service_order_id),
      docType: req.body?.doc_type,
      title: req.body?.title,
      description: req.body?.description,
      originalFilename: req.body?.original_filename,
      contentBase64: req.body?.content_base64,
      confidentialityLevel: req.body?.confidentiality_level || 'standard',
      facilityIds: scope.effectiveFacilityIds,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function listDocuments(req, res, next) {
  try {
    const scope = resolveReportFacilityScope(req.user, ['documents.view', 'patients.view', 'diagnostics.view', 'consultations.view'], req.query.facility_id);
    const data = await svc.listPatientDocuments({
      patientId: parsePositiveInt(req.query.patient_id),
      visitId: parsePositiveInt(req.query.visit_id),
      serviceOrderId: parsePositiveInt(req.query.service_order_id),
      docType: req.query.doc_type || null,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

async function downloadDocument(req, res, next) {
  try {
    const id = parsePositiveInt(req.params.id);
    if (!id) throw new AppError(400, 'Invalid document ID.', 'VALIDATION_ERROR');
    const scope = resolveReportFacilityScope(req.user, ['documents.view', 'patients.view', 'diagnostics.view', 'consultations.view'], null);
    const { doc, buffer } = await svc.getDocumentContent({
      documentId: id,
      facilityIds: scope.effectiveFacilityIds,
      actorId: req.user.id,
      actorRoles: req.user.roles || [req.user.role],
      requestMeta: extractRequestMeta(req),
    });
    const disposition = req.query.inline === '1' ? 'inline' : 'attachment';
    res.setHeader('Content-Type', doc.mime_type || 'application/octet-stream');
    res.setHeader('Content-Disposition', `${disposition}; filename="${doc.original_filename || `document-${doc.id}`}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(buffer);
  } catch (err) { return next(err); }
}

async function completeProcedure(req, res, next) {
  try {
    const orderId = parsePositiveInt(req.params.orderId);
    if (!orderId) throw new AppError(400, 'Invalid service order ID.', 'VALIDATION_ERROR');
    const data = await svc.completeProcedureWithDentalCheck({
      orderId,
      actorId: req.user.id,
      requestMeta: extractRequestMeta(req),
    });
    return res.status(200).json({ success: true, data });
  } catch (err) { return next(err); }
}

module.exports = {
  uploadDocument,
  listDocuments,
  downloadDocument,
  completeProcedure,
};
