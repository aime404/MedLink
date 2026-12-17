const opsService = require('../services/hospitalOps.service');
const { AppError } = require('../middleware/error.middleware');

async function getWardsAndBeds(req, res, next) {
  try {
    const data = await opsService.listWardsAndBeds();
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function listAdmissions(req, res, next) {
  try {
    const data = await opsService.listAdmissions({
      status: req.query.status || null,
      visitId: req.query.visit_id || null,
      patientId: req.query.patient_id || null,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function getAdmission(req, res, next) {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new AppError(400, 'Invalid admission id.', 'VALIDATION_ERROR');
    const data = await opsService.getAdmissionDetail(id);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function createAdmission(req, res, next) {
  try {
    const data = await opsService.createInpatientAdmission({
      visitId: Number(req.body.visit_id),
      bedId: Number(req.body.bed_id),
      dailyBedRate: req.body.daily_bed_rate,
      admissionReason: req.body.admission_reason,
      admissionDiagnosis: req.body.admission_diagnosis,
      admissionNotes: req.body.admission_notes,
      actorId: req.user.id,
      req,
    });
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function transferBed(req, res, next) {
  try {
    const admissionId = Number(req.params.id);
    const data = await opsService.transferInpatientBed({
      admissionId,
      toBedId: Number(req.body.to_bed_id),
      transferReason: req.body.transfer_reason,
      actorId: req.user.id,
      req,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function addAdmissionNote(req, res, next) {
  try {
    const admissionId = Number(req.params.id);
    const data = await opsService.addAdmissionNote({
      admissionId,
      noteType: req.body.note_type || 'daily_round',
      clinicalNote: req.body.clinical_note,
      vitalsSnapshot: req.body.vitals_snapshot || null,
      actorId: req.user.id,
      req,
    });
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function dischargeAdmission(req, res, next) {
  try {
    const admissionId = Number(req.params.id);
    const data = await opsService.dischargeInpatient({
      admissionId,
      dischargeDiagnosis: req.body.discharge_diagnosis,
      dischargeSummary: req.body.discharge_summary,
      dischargeInstructions: req.body.discharge_instructions,
      actorId: req.user.id,
      req,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function listMar(req, res, next) {
  try {
    const data = await opsService.listMarForVisit(Number(req.params.visitId));
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function recordMar(req, res, next) {
  try {
    const data = await opsService.recordMar({
      visitId: Number(req.params.visitId),
      admissionId: req.body.admission_id ? Number(req.body.admission_id) : null,
      prescriptionId: req.body.prescription_id ? Number(req.body.prescription_id) : null,
      drugId: Number(req.body.drug_id),
      doseGiven: req.body.dose_given,
      route: req.body.route || 'oral',
      administrationStatus: req.body.administration_status || 'administered',
      notes: req.body.notes,
      actorId: req.user.id,
      req,
    });
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function listNursingAssessments(req, res, next) {
  try {
    const data = await opsService.listNursingAssessmentsForVisit(Number(req.params.visitId));
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function recordNursingAssessment(req, res, next) {
  try {
    const data = await opsService.recordNursingAssessment({
      visitId: Number(req.params.visitId),
      admissionId: req.body.admission_id ? Number(req.body.admission_id) : null,
      assessmentType: req.body.assessment_type || 'general',
      findings: req.body.findings,
      woundSite: req.body.wound_site,
      careProvided: req.body.care_provided,
      escalationRequired: Boolean(req.body.escalation_required),
      actorId: req.user.id,
      req,
    });
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function listReferrals(req, res, next) {
  try {
    const data = await opsService.listReferrals({
      patientId: req.query.patient_id || null,
      visitId: req.query.visit_id || null,
      scope: req.query.scope || null,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function createReferral(req, res, next) {
  try {
    const data = await opsService.createReferral({
      visitId: Number(req.body.visit_id),
      referralScope: req.body.referral_scope || 'internal',
      fromDepartmentId: req.body.from_department_id ? Number(req.body.from_department_id) : null,
      toDepartmentId: req.body.to_department_id ? Number(req.body.to_department_id) : null,
      receivingFacility: req.body.receiving_facility,
      receivingService: req.body.receiving_service,
      contactPerson: req.body.contact_person,
      contactPhone: req.body.contact_phone,
      urgency: req.body.urgency || 'routine',
      reason: req.body.reason,
      clinicalSummary: req.body.clinical_summary,
      treatmentReceived: req.body.treatment_received,
      actorId: req.user.id,
      req,
    });
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function updateReferralStatus(req, res, next) {
  try {
    const data = await opsService.updateReferralStatus({
      referralId: Number(req.params.id),
      status: req.body.status,
      actorId: req.user.id,
      req,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function listConsents(req, res, next) {
  try {
    const data = await opsService.listConsents({
      patientId: req.query.patient_id || null,
      visitId: req.query.visit_id || null,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function recordConsent(req, res, next) {
  try {
    const data = await opsService.recordConsent({
      patientId: Number(req.body.patient_id),
      visitId: req.body.visit_id ? Number(req.body.visit_id) : null,
      serviceOrderId: req.body.service_order_id ? Number(req.body.service_order_id) : null,
      procedureName: req.body.procedure_name,
      consentStatus: req.body.consent_status,
      explanationSummary: req.body.explanation_summary,
      refusalReason: req.body.refusal_reason,
      patientOrGuardianName: req.body.patient_or_guardian_name,
      signatureMethod: req.body.signature_method || 'digital',
      witnessName: req.body.witness_name,
      actorId: req.user.id,
      req,
    });
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function listIncidents(req, res, next) {
  try {
    const data = await opsService.listIncidents({
      status: req.query.status || null,
      patientId: req.query.patient_id || null,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function reportIncident(req, res, next) {
  try {
    const data = await opsService.reportIncident({
      patientId: req.body.patient_id ? Number(req.body.patient_id) : null,
      visitId: req.body.visit_id ? Number(req.body.visit_id) : null,
      departmentId: req.body.department_id ? Number(req.body.department_id) : null,
      incidentType: req.body.incident_type,
      severity: req.body.severity || 'moderate',
      description: req.body.description,
      immediateAction: req.body.immediate_action,
      actorId: req.user.id,
      req,
    });
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function investigateIncident(req, res, next) {
  try {
    const data = await opsService.investigateIncident({
      incidentId: Number(req.params.id),
      investigationStatus: req.body.investigation_status || 'under_investigation',
      investigationFindings: req.body.investigation_findings,
      correctiveAction: req.body.corrective_action,
      actorId: req.user.id,
      req,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function listCertificates(req, res, next) {
  try {
    const data = await opsService.listCertificates({
      patientId: req.query.patient_id || null,
      visitId: req.query.visit_id || null,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function issueCertificate(req, res, next) {
  try {
    const data = await opsService.issueCertificate({
      patientId: Number(req.body.patient_id),
      visitId: req.body.visit_id ? Number(req.body.visit_id) : null,
      certType: req.body.cert_type,
      prefixNote: req.body.prefix_note,
      content: req.body.content,
      actorId: req.user.id,
      req,
    });
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function getOperationalReports(req, res, next) {
  try {
    const data = await opsService.getOperationalReportsSummary();
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getWardsAndBeds,
  listAdmissions,
  getAdmission,
  createAdmission,
  transferBed,
  addAdmissionNote,
  dischargeAdmission,
  listMar,
  recordMar,
  listNursingAssessments,
  recordNursingAssessment,
  listReferrals,
  createReferral,
  updateReferralStatus,
  listConsents,
  recordConsent,
  listIncidents,
  reportIncident,
  investigateIncident,
  listCertificates,
  issueCertificate,
  getOperationalReports,
};
