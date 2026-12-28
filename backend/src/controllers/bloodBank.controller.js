const svc = require('../services/bloodBank.service');
const { resolveReportFacilityScope } = require('../services/reportScope.service');
const { AppError } = require('../middleware/error.middleware');

function reqMeta(req) {
  return { ipAddress: req.ip || null, userAgent: req.get('user-agent') || null };
}

function getScope(req, requestedFacilityId = null) {
  const scope = resolveReportFacilityScope(
    req.user,
    ['bloodbank.view', 'bloodbank.manage', 'bloodbank.approve', 'bloodbank.request', 'bloodbank.transfuse'],
    requestedFacilityId
  );
  const effId = scope.requestedFacilityId || scope.effectiveFacilityId || (scope.allowedFacilityIds?.[0] ?? null);
  return { facilityId: effId, facilityIds: scope.allowedFacilityIds };
}

async function getDashboard(req, res, next) {
  try {
    const { facilityIds } = getScope(req, req.query.facility_id);
    const data = await svc.getBloodBankDashboard({ facilityIds });
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

async function listProtocols(req, res, next) {
  try {
    const { facilityIds } = getScope(req, req.query.facility_id);
    const data = await svc.listProtocols({ facilityIds });
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

async function createProtocol(req, res, next) {
  try {
    const { facilityId } = getScope(req, req.body?.facility_id);
    if (!facilityId) throw new AppError(400, 'facility_id is required.', 'VALIDATION_ERROR');
    const data = await svc.createProtocol({
      facilityId,
      protocolName: req.body?.protocol_name,
      requiredScreeningTests: req.body?.required_screening_tests,
      componentRules: req.body?.component_rules || null,
      allowEmergencyRelease: Boolean(req.body?.allow_emergency_release),
      emergencyPolicyNotes: req.body?.emergency_policy_notes || null,
      actorId: req.user.id,
      requestMeta: reqMeta(req),
    });
    res.status(201).json({ success: true, message: 'Protocol created.', data });
  } catch (err) { next(err); }
}

async function approveProtocol(req, res, next) {
  try {
    const { facilityIds } = getScope(req);
    const data = await svc.approveProtocol({ protocolId: req.params.id, actorId: req.user.id, facilityIds, requestMeta: reqMeta(req) });
    res.json({ success: true, message: 'Protocol approved.', data });
  } catch (err) { next(err); }
}

async function listDonors(req, res, next) {
  try {
    const { facilityIds } = getScope(req, req.query.facility_id);
    const data = await svc.listDonors({ facilityIds, search: req.query.search || null });
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

async function registerDonor(req, res, next) {
  try {
    const { facilityId } = getScope(req, req.body?.facility_id);
    const data = await svc.registerDonor({
      facilityId,
      fullName: req.body?.full_name,
      dateOfBirth: req.body?.date_of_birth,
      sex: req.body?.sex,
      phone: req.body?.phone,
      email: req.body?.email || null,
      nationalIdRef: req.body?.national_id_ref || null,
      bloodGroup: req.body?.blood_group || 'unknown',
      rhFactor: req.body?.rh_factor || 'unknown',
      consentSigned: Boolean(req.body?.consent_signed),
      actorId: req.user.id,
      requestMeta: reqMeta(req),
    });
    res.status(201).json({ success: true, message: 'Donor registered.', data });
  } catch (err) { next(err); }
}

async function recordDonorScreening(req, res, next) {
  try {
    const { facilityIds } = getScope(req);
    const data = await svc.recordDonorScreening({
      donorId: req.params.id,
      hemoglobinGDl: req.body?.hemoglobin_g_dl ?? null,
      weightKg: req.body?.weight_kg ?? null,
      bpSystolic: req.body?.bp_systolic ?? null,
      bpDiastolic: req.body?.bp_diastolic ?? null,
      pulseBpm: req.body?.pulse_bpm ?? null,
      temperatureC: req.body?.temperature_c ?? null,
      outcome: req.body?.outcome,
      deferralReason: req.body?.deferral_reason || null,
      deferralUntil: req.body?.deferral_until || null,
      permanentDeferral: Boolean(req.body?.permanent_deferral),
      actorId: req.user.id,
      facilityIds,
      requestMeta: reqMeta(req),
    });
    res.status(201).json({ success: true, message: 'Donor screening recorded.', data });
  } catch (err) { next(err); }
}

async function reviewDonorDeferral(req, res, next) {
  try {
    const { facilityIds } = getScope(req);
    const data = await svc.reviewDonorDeferral({
      donorId: req.params.id,
      eligibilityStatus: req.body?.eligibility_status,
      reason: req.body?.reason || null,
      actorId: req.user.id,
      facilityIds,
      requestMeta: reqMeta(req),
    });
    res.json({ success: true, message: 'Donor deferral reviewed.', data });
  } catch (err) { next(err); }
}

async function listStorageUnits(req, res, next) {
  try {
    const { facilityIds } = getScope(req, req.query.facility_id);
    const data = await svc.listStorageUnits({ facilityIds });
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

async function createStorageUnit(req, res, next) {
  try {
    const { facilityId } = getScope(req, req.body?.facility_id);
    const data = await svc.createStorageUnit({
      facilityId,
      unitCode: req.body?.unit_code,
      name: req.body?.name,
      storageType: req.body?.storage_type || 'refrigerator',
      minTempC: req.body?.min_temp_c,
      maxTempC: req.body?.max_temp_c,
      iotSensorId: req.body?.iot_sensor_id || null,
      actorId: req.user.id,
      requestMeta: reqMeta(req),
    });
    res.status(201).json({ success: true, message: 'Storage unit created.', data });
  } catch (err) { next(err); }
}

async function recordStorageTemperature(req, res, next) {
  try {
    const { facilityIds } = getScope(req);
    const data = await svc.recordStorageTemperature({
      storageUnitId: req.params.id,
      temperatureC: req.body?.temperature_c,
      source: req.body?.source || 'manual',
      notes: req.body?.notes || null,
      actorId: req.user.id,
      facilityIds,
      requestMeta: reqMeta(req),
    });
    res.status(201).json({ success: true, message: 'Temperature reading logged.', data });
  } catch (err) { next(err); }
}

async function listUnits(req, res, next) {
  try {
    const { facilityIds } = getScope(req, req.query.facility_id);
    const data = await svc.listBloodUnits({
      facilityIds,
      status: req.query.status || null,
      componentType: req.query.component_type || null,
      aboGroup: req.query.abo_group || null,
    });
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

async function collectUnit(req, res, next) {
  try {
    const { facilityId, facilityIds } = getScope(req, req.body?.facility_id);
    const data = await svc.collectBloodUnit({
      donorId: req.body?.donor_id,
      facilityId,
      collectionDate: req.body?.collection_date || null,
      collectionSite: req.body?.collection_site || null,
      donationType: req.body?.donation_type || 'whole_blood',
      componentType: req.body?.component_type || 'whole_blood',
      volumeMl: req.body?.volume_ml || 450,
      storageUnitId: req.body?.storage_unit_id || null,
      expiryDate: req.body?.expiry_date,
      actorId: req.user.id,
      facilityIds,
      requestMeta: reqMeta(req),
    });
    res.status(201).json({ success: true, message: 'Blood unit collected into quarantine.', data });
  } catch (err) { next(err); }
}

async function recordUnitTest(req, res, next) {
  try {
    const { facilityIds } = getScope(req);
    const data = await svc.recordUnitTest({
      bloodUnitId: req.params.id,
      testCategory: req.body?.test_category,
      testName: req.body?.test_name,
      result: req.body?.result,
      aboResult: req.body?.abo_result || null,
      rhResult: req.body?.rh_result || null,
      notes: req.body?.notes || null,
      actorId: req.user.id,
      facilityIds,
      requestMeta: reqMeta(req),
    });
    res.status(201).json({ success: true, message: 'Blood unit test recorded.', data });
  } catch (err) { next(err); }
}

async function releaseUnit(req, res, next) {
  try {
    const { facilityIds } = getScope(req);
    const data = await svc.validateAndReleaseUnit({ bloodUnitId: req.params.id, actorId: req.user.id, facilityIds, requestMeta: reqMeta(req) });
    res.json({ success: true, message: 'Blood unit validated and released to available stock.', data });
  } catch (err) { next(err); }
}

async function listRequests(req, res, next) {
  try {
    const { facilityIds } = getScope(req, req.query.facility_id);
    const data = await svc.listBloodRequests({ facilityIds, status: req.query.status || null });
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

async function createRequest(req, res, next) {
  try {
    const { facilityId, facilityIds } = getScope(req, req.body?.facility_id);
    const data = await svc.createBloodRequest({
      facilityId,
      patientId: req.body?.patient_id,
      visitId: req.body?.visit_id,
      admissionId: req.body?.admission_id || null,
      departmentId: req.body?.department_id || null,
      clinicalIndication: req.body?.clinical_indication,
      requestedComponent: req.body?.requested_component,
      requestedAbo: req.body?.requested_abo || 'any',
      requestedRh: req.body?.requested_rh || 'any',
      quantityUnits: req.body?.quantity_units || 1,
      priority: req.body?.priority || 'routine',
      emergencyOverrideReason: req.body?.emergency_override_reason || null,
      actorId: req.user.id,
      facilityIds,
      requestMeta: reqMeta(req),
    });
    res.status(201).json({ success: true, message: 'Blood request submitted.', data });
  } catch (err) { next(err); }
}

async function recordCrossmatch(req, res, next) {
  try {
    const { facilityIds } = getScope(req);
    const data = await svc.recordCrossmatchAndReserve({
      requestId: req.params.id,
      bloodUnitId: req.body?.blood_unit_id,
      patientSampleRef: req.body?.patient_sample_ref,
      method: req.body?.method || 'serologic_crossmatch',
      compatibilityResult: req.body?.compatibility_result,
      reserve: req.body?.reserve !== false,
      notes: req.body?.notes || null,
      actorId: req.user.id,
      facilityIds,
      requestMeta: reqMeta(req),
    });
    res.status(201).json({ success: true, message: 'Crossmatch recorded.', data });
  } catch (err) { next(err); }
}

async function issueUnit(req, res, next) {
  try {
    const { facilityIds } = getScope(req);
    const data = await svc.issueBloodUnit({
      requestId: req.params.id,
      bloodUnitId: req.body?.blood_unit_id,
      transportCondition: req.body?.transport_condition || 'Validated cold box (2-6°C)',
      emergencyRelease: Boolean(req.body?.emergency_release),
      emergencyReason: req.body?.emergency_reason || null,
      actorId: req.user.id,
      facilityIds,
      requestMeta: reqMeta(req),
    });
    res.status(201).json({ success: true, message: 'Blood unit issued.', data });
  } catch (err) { next(err); }
}

async function returnUnit(req, res, next) {
  try {
    const { facilityIds } = getScope(req);
    const data = await svc.returnUnusedUnit({ issueId: req.params.issueId, reason: req.body?.reason, actorId: req.user.id, facilityIds, requestMeta: reqMeta(req) });
    res.json({ success: true, message: 'Unused unit returned to quarantine.', data });
  } catch (err) { next(err); }
}

async function recordTransfusion(req, res, next) {
  try {
    const { facilityIds } = getScope(req);
    const data = await svc.recordTransfusion({
      issueId: req.params.issueId,
      outcome: req.body?.outcome || 'completed',
      preVitals: req.body?.pre_vitals || null,
      postVitals: req.body?.post_vitals || null,
      adverseReaction: Boolean(req.body?.adverse_reaction),
      reactionSeverity: req.body?.reaction_severity || 'none',
      reactionNotes: req.body?.reaction_notes || null,
      interventionNotes: req.body?.intervention_notes || null,
      actorId: req.user.id,
      facilityIds,
      requestMeta: reqMeta(req),
    });
    res.status(201).json({ success: true, message: 'Transfusion record saved.', data });
  } catch (err) { next(err); }
}

async function recallUnit(req, res, next) {
  try {
    const { facilityIds } = getScope(req);
    const data = await svc.initiateRecall({
      bloodUnitId: req.params.id,
      recallReason: req.body?.recall_reason,
      severity: req.body?.severity || 'high',
      actorId: req.user.id,
      facilityIds,
      requestMeta: reqMeta(req),
    });
    res.status(201).json({ success: true, message: 'Blood unit recalled.', data });
  } catch (err) { next(err); }
}

async function disposeUnit(req, res, next) {
  try {
    const { facilityIds } = getScope(req);
    const data = await svc.disposeBloodUnit({
      bloodUnitId: req.params.id,
      disposalReason: req.body?.disposal_reason,
      actorId: req.user.id,
      facilityIds,
      requestMeta: reqMeta(req),
    });
    res.json({ success: true, message: 'Blood unit disposed.', data });
  } catch (err) { next(err); }
}

async function getTraceability(req, res, next) {
  try {
    const { facilityIds } = getScope(req);
    const data = await svc.getUnitTraceability({ bloodUnitId: req.params.id, facilityIds });
    res.json({ success: true, data });
  } catch (err) { next(err); }
}

module.exports = {
  getDashboard,
  listProtocols,
  createProtocol,
  approveProtocol,
  listDonors,
  registerDonor,
  recordDonorScreening,
  reviewDonorDeferral,
  listStorageUnits,
  createStorageUnit,
  recordStorageTemperature,
  listUnits,
  collectUnit,
  recordUnitTest,
  releaseUnit,
  listRequests,
  createRequest,
  recordCrossmatch,
  issueUnit,
  returnUnit,
  recordTransfusion,
  recallUnit,
  disposeUnit,
  getTraceability,
};
