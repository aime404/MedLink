const opsService = require('../services/hospitalOps.service');
const inpatientBillingService = require('../services/inpatientBilling.service');
const { AppError } = require('../middleware/error.middleware');
const { resolveReportFacilityScope } = require('../services/reportScope.service');

function resolveInpatientScope(user, perms, requestedFacilityId = null) {
  const scope = resolveReportFacilityScope(user, perms, requestedFacilityId);
  if (!scope.consolidated && requestedFacilityId && (!Array.isArray(scope.allowedFacilityIds) || !scope.allowedFacilityIds.includes(Number(requestedFacilityId)))) {
    throw new AppError(403, 'Access denied to requested facility.', 'FORBIDDEN');
  }
  return scope;
}

async function getWardsAndBeds(req, res, next) {
  try {
    const scope = resolveInpatientScope(req.user, ['admissions.view', 'admissions.manage'], req.query?.facility_id);
    const data = await opsService.listWardsAndBeds({
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function listAdmissions(req, res, next) {
  try {
    const scope = resolveInpatientScope(req.user, ['admissions.view', 'admissions.manage'], req.query?.facility_id);
    const data = await opsService.listAdmissions({
      status: req.query.status || null,
      visitId: req.query.visit_id || null,
      patientId: req.query.patient_id || null,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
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
    const scope = resolveInpatientScope(req.user, ['admissions.view', 'admissions.manage']);
    const data = await opsService.getAdmissionDetail(id, { facilityIds: scope.effectiveFacilityIds });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function listAdmissionRequests(req, res, next) {
  try {
    const scope = resolveInpatientScope(req.user, ['admissions.view', 'admissions.create', 'admissions.manage', 'consultations.create'], req.query?.facility_id);
    const data = await opsService.listAdmissionRequests({
      status: req.query.status || null,
      visitId: req.query.visit_id || null,
      patientId: req.query.patient_id || null,
      facilityId: scope.effectiveFacilityId,
      facilityIds: scope.effectiveFacilityIds,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function createAdmissionRequest(req, res, next) {
  try {
    const scope = resolveInpatientScope(req.user, ['consultations.create', 'consultations.update', 'admissions.create']);
    const data = await opsService.createAdmissionRequest({
      visitId: Number(req.body.visit_id),
      consultationId: req.body.consultation_id ? Number(req.body.consultation_id) : null,
      preferredWardId: req.body.preferred_ward_id ? Number(req.body.preferred_ward_id) : null,
      urgency: req.body.urgency || 'routine',
      admissionReason: req.body.admission_reason,
      provisionalDiagnosis: req.body.provisional_diagnosis || null,
      clinicalNotes: req.body.clinical_notes || null,
      facilityIds: scope.effectiveFacilityIds,
      actorId: req.user.id,
    });
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function reviewAdmissionRequest(req, res, next) {
  try {
    const requestId = Number(req.params.id);
    if (!Number.isInteger(requestId) || requestId <= 0) {
      throw new AppError(400, 'Invalid admission request id.', 'VALIDATION_ERROR');
    }
    const scope = resolveInpatientScope(req.user, ['admissions.create', 'admissions.manage']);
    const data = await opsService.reviewAdmissionRequest({
      requestId,
      decision: req.body.decision,
      bedId: req.body.bed_id ? Number(req.body.bed_id) : null,
      dailyBedRate: req.body.daily_bed_rate || 0,
      reviewNotes: req.body.review_notes || null,
      facilityIds: scope.effectiveFacilityIds,
      actorId: req.user.id,
      req,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function requestDischarge(req, res, next) {
  try {
    const admissionId = Number(req.params.id);
    if (!Number.isInteger(admissionId) || admissionId <= 0) {
      throw new AppError(400, 'Invalid admission id.', 'VALIDATION_ERROR');
    }
    const scope = resolveInpatientScope(req.user, ['admissions.create', 'admissions.manage', 'admissions.update', 'consultations.create', 'consultations.update']);
    const data = await opsService.requestInpatientDischarge({
      admissionId,
      notes: req.body?.notes || null,
      facilityIds: scope.effectiveFacilityIds,
      actorId: req.user.id,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function createAdmission(req, res, next) {
  try {
    const scope = resolveInpatientScope(req.user, ['admissions.create', 'admissions.manage']);
    const data = await opsService.createInpatientAdmission({
      visitId: Number(req.body.visit_id),
      bedId: Number(req.body.bed_id),
      dailyBedRate: req.body.daily_bed_rate,
      admissionReason: req.body.admission_reason,
      admissionDiagnosis: req.body.admission_diagnosis,
      admissionNotes: req.body.admission_notes,
      facilityIds: scope.effectiveFacilityIds,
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
    const scope = resolveInpatientScope(req.user, ['admissions.update', 'admissions.manage']);
    const data = await opsService.transferInpatientBed({
      admissionId,
      toBedId: Number(req.body.to_bed_id),
      transferReason: req.body.transfer_reason,
      zeroChargeReason: req.body.zero_charge_reason || null,
      facilityIds: scope.effectiveFacilityIds,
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
    const scope = resolveInpatientScope(req.user, ['admissions.update', 'admissions.manage', 'consultations.create', 'clinical.mar.record']);
    const data = await opsService.addAdmissionNote({
      admissionId,
      noteType: req.body.note_type || 'daily_round',
      clinicalNote: req.body.clinical_note,
      vitalsSnapshot: req.body.vitals_snapshot || null,
      facilityIds: scope.effectiveFacilityIds,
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
    const scope = resolveInpatientScope(req.user, ['admissions.create', 'admissions.manage', 'consultations.update']);
    const perms = req.user.permissions || [];
    const canApproveException =
      perms.includes('billing.clearance.approve') || perms.includes('finance.payments.approve');
    const data = await opsService.dischargeInpatient({
      admissionId,
      dischargeDiagnosis: req.body.discharge_diagnosis,
      dischargeSummary: req.body.discharge_summary,
      dischargeInstructions: req.body.discharge_instructions,
      exceptionReason: req.body?.exception_reason ? String(req.body.exception_reason).trim().slice(0, 255) : null,
      canApproveException,
      facilityIds: scope.effectiveFacilityIds,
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
      expectedPatientId: req.body.patient_id ? Number(req.body.patient_id) : null,
      admissionId: req.body.admission_id ? Number(req.body.admission_id) : null,
      prescriptionId: req.body.prescription_id ? Number(req.body.prescription_id) : null,
      drugId: Number(req.body.drug_id),
      doseGiven: req.body.dose_given,
      route: req.body.route || 'oral',
      administrationStatus: req.body.administration_status || 'administered',
      notes: req.body.notes,
      clientRequestId: req.body.client_request_id || null,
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
      carePlan: req.body.care_plan || null,
      escalationRequired: Boolean(req.body.escalation_required),
      escalatedToDoctorId: req.body.escalated_to_doctor_id ? Number(req.body.escalated_to_doctor_id) : null,
      handoverToUserId: req.body.handover_to_user_id ? Number(req.body.handover_to_user_id) : null,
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
      followupNotes: req.body.followup_notes || null,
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
    const perms = new Set(req.user?.permissions || []);
    const canViewInvestigation = perms.has('incidents.investigate');
    const data = await opsService.listIncidents({
      status: req.query.status || null,
      patientId: req.query.patient_id || null,
      canViewInvestigation,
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

async function listConsumables(req, res, next) {
  try {
    const data = await inpatientBillingService.listConsumableItems({
      search: req.query.search || null,
      activeOnly: req.query.active_only !== 'false',
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function listAdmissionConsumables(req, res, next) {
  try {
    const data = await inpatientBillingService.listConsumableOrdersForAdmission(Number(req.params.id));
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function requestAdmissionConsumable(req, res, next) {
  try {
    const data = await inpatientBillingService.requestInpatientConsumable({
      admissionId: Number(req.params.id),
      consumableItemId: Number(req.body.consumable_item_id),
      quantity: req.body.quantity ?? 1,
      notes: req.body.notes || null,
      clientRequestId: req.body.client_request_id || null,
      actorId: req.user.id,
      requestMeta: { ip: req.ip },
    });
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function issueConsumableOrder(req, res, next) {
  try {
    const data = await inpatientBillingService.issueInpatientConsumable({
      orderId: Number(req.params.orderId),
      quantityToIssue: req.body?.quantity_to_issue !== undefined ? Number(req.body.quantity_to_issue) : null,
      notes: req.body?.notes || null,
      actorId: req.user.id,
      requestMeta: { ip: req.ip },
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function cancelConsumableOrder(req, res, next) {
  try {
    const data = await inpatientBillingService.cancelInpatientConsumableOrder({
      orderId: Number(req.params.orderId),
      reason: req.body?.reason || 'Cancelled by clinician',
      actorId: req.user.id,
      requestMeta: { ip: req.ip },
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function getAdmissionFinancialSummary(req, res, next) {
  try {
    const scope = resolveInpatientScope(req.user, ['admissions.view', 'finance.invoices.view', 'billing.manage']);
    await opsService.getAdmissionDetail(Number(req.params.id), { facilityIds: scope.effectiveFacilityIds });
    const data = await inpatientBillingService.getAdmissionFinancialSummary(Number(req.params.id));
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function accrueBedCharges(req, res, next) {
  try {
    const data = await inpatientBillingService.accrueOverdueBedChargesBatch({
      asOfDate: req.body?.as_of_date || null,
      actorId: req.user.id,
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getWardsAndBeds,
  listAdmissions,
  getAdmission,
  listAdmissionRequests,
  createAdmissionRequest,
  reviewAdmissionRequest,
  createAdmission,
  transferBed,
  addAdmissionNote,
  requestDischarge,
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
  listConsumables,
  listAdmissionConsumables,
  requestAdmissionConsumable,
  issueConsumableOrder,
  cancelConsumableOrder,
  getAdmissionFinancialSummary,
  accrueBedCharges,
};
