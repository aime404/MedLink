const svc = require('../services/ips.service');
const { AppError } = require('../middleware/error.middleware');
const { resolveReportFacilityScope } = require('../services/reportScope.service');

function parsePositiveInt(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function getPatientIps(req, res, next) {
  try {
    const patientId = parsePositiveInt(req.params.patientId);
    if (!patientId) throw new AppError(400, 'Invalid patient ID.', 'VALIDATION_ERROR');
    const scope = resolveReportFacilityScope(req.user, ['ips.view'], req.query?.facility_id);
    const data = await svc.getPatientIps({
      patientId,
      facilityIds: scope.effectiveFacilityIds,
      actorId: req.user?.id,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function generateDraft(req, res, next) {
  try {
    const patientId = parsePositiveInt(req.params.patientId);
    if (!patientId) throw new AppError(400, 'Invalid patient ID.', 'VALIDATION_ERROR');
    const scope = resolveReportFacilityScope(req.user, ['ips.manage'], req.body?.facility_id);
    const data = await svc.generateIpsDraft({
      patientId,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
      actorId: req.user.id,
      amendmentReason: req.body?.amendment_reason || null,
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function approveVersion(req, res, next) {
  try {
    const versionId = parsePositiveInt(req.params.versionId);
    if (!versionId) throw new AppError(400, 'Invalid IPS version ID.', 'VALIDATION_ERROR');
    const scope = resolveReportFacilityScope(req.user, ['ips.approve'], req.body?.facility_id);
    const data = await svc.approveIpsVersion({
      versionId,
      facilityIds: scope.effectiveFacilityIds,
      actorId: req.user.id,
      approvalNotes: req.body?.approval_notes || null,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function exportPdf(req, res, next) {
  try {
    const versionId = parsePositiveInt(req.params.versionId);
    const patientId = parsePositiveInt(req.params.patientId);
    const scope = resolveReportFacilityScope(req.user, ['ips.view'], req.query?.facility_id);
    const pdf = await svc.exportIpsPdf({
      versionId,
      patientId,
      facilityIds: scope.effectiveFacilityIds,
      actorId: req.user?.id,
    });
    res.setHeader('Content-Type', pdf.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${pdf.filename}"`);
    return res.status(200).send(pdf.body);
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  getPatientIps,
  generateDraft,
  approveVersion,
  exportPdf,
};
