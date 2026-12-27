const { withTransaction } = require('../config/db');
const rpmSvc = require('../services/rpm.service');
const rpmProvidersSvc = require('../services/rpmProviders.service');
const rpmAlertsSvc = require('../services/rpmAlerts.service');
const rpmReportsSvc = require('../services/rpmReports.service');
const stage5fSvc = require('../services/stage5fNotifications.service');
const { resolveAppointmentScope, getUserRoleNames } = require('../services/reportScope.service');

function getStaffContext(req, permissions = ['rpm.enrollments.view', 'rpm.enrollments.manage', 'rpm.readings.view', 'rpm.readings.record'], explicitFacilityId = null) {
  const scope = resolveAppointmentScope(
    req.user,
    permissions,
    explicitFacilityId ?? req.body?.facility_id ?? req.query?.facility_id ?? null,
    req.body?.department_id ?? req.query?.department_id ?? null
  );
  return {
    actorId: req.user.id,
    actorRoles: getUserRoleNames(req.user),
    facilityIds: scope.effectiveFacilityIds,
  };
}

async function listEnrollments(req, res, next) {
  try {
    const data = await rpmSvc.listStaffEnrollments(getStaffContext(req));
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createEnrollment(req, res, next) {
  try {
    const ctx = getStaffContext(req);
    const data = await rpmSvc.createEnrollment({
      patientId: req.body.patient_id,
      facilityId: req.body.facility_id,
      departmentId: req.body.department_id,
      clinicianUserId: req.body.clinician_user_id,
      conditionName: req.body.condition_name,
      conditionCode: req.body.condition_code,
      actorId: ctx.actorId,
      facilityIds: ctx.facilityIds,
      ipAddress: req.ip,
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getEnrollmentDetails(req, res, next) {
  try {
    const ctx = getStaffContext(req);
    const data = await rpmSvc.getEnrollmentDetails({
      enrollmentId: req.params.id,
      ...ctx,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function assignStaff(req, res, next) {
  try {
    const ctx = getStaffContext(req);
    const data = await rpmSvc.assignCareTeamMember({
      enrollmentId: req.params.id,
      userId: req.body.user_id,
      assignmentRole: req.body.assignment_role || 'nurse',
      ...ctx,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function configurePlan(req, res, next) {
  try {
    const ctx = getStaffContext(req);
    const data = await rpmSvc.createOrUpdateMonitoringPlan({
      enrollmentId: req.params.id,
      planName: req.body.plan_name,
      measurementFrequency: req.body.measurement_frequency || 'daily',
      durationDays: req.body.duration_days ?? 30,
      expectedIntervalMinutes: req.body.expected_interval_minutes ?? 1440,
      monitoredParameters: req.body.monitored_parameters || [],
      clinicalNotes: req.body.clinical_notes || null,
      thresholds: req.body.thresholds || [],
      ...ctx,
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function updateStatus(req, res, next) {
  try {
    const ctx = getStaffContext(req);
    const data = await rpmSvc.updateEnrollmentStatus({
      enrollmentId: req.params.id,
      status: req.body.status,
      reason: req.body.reason || null,
      ...ctx,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function recordStaffConsent(req, res, next) {
  try {
    const ctx = getStaffContext(req);
    const data = await rpmSvc.recordConsent({
      enrollmentId: req.params.id,
      consentStatus: req.body.consent_status || 'consented',
      consentVersion: req.body.consent_version || 'v1.0',
      gpsEmergencyConsented: Boolean(req.body.gps_emergency_consented),
      gpsEmergencyPurpose: req.body.gps_emergency_purpose || null,
      relationship: req.body.relationship || 'clinician_witnessed',
      explanationSummary: req.body.explanation_summary || null,
      withdrawalReason: req.body.withdrawal_reason || null,
      ...ctx,
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function linkDeviceStaff(req, res, next) {
  try {
    const ctx = getStaffContext(req);
    const data = await rpmSvc.registerAndLinkDevice({
      enrollmentId: req.params.id,
      deviceName: req.body.device_name,
      deviceCategory: req.body.device_category,
      providerCode: req.body.provider_code || 'manual',
      manufacturer: req.body.manufacturer || null,
      model: req.body.model || null,
      serialNumber: req.body.serial_number || null,
      clinicallyValidated: Boolean(req.body.clinically_validated),
      supportsGps: Boolean(req.body.supports_gps),
      ...ctx,
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function recordManualReadingStaff(req, res, next) {
  try {
    const ctx = getStaffContext(req);
    const data = await rpmSvc.recordManualReading({
      enrollmentId: req.params.id,
      parameterType: req.body.parameter_type,
      numericValue: req.body.numeric_value,
      secondaryValue: req.body.secondary_value ?? null,
      structuredData: req.body.structured_data ?? null,
      unit: req.body.unit,
      measuredAt: req.body.measured_at,
      idempotencyKey: req.body.idempotency_key,
      emergencyContext: Boolean(req.body.emergency_context),
      ...ctx,
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

// Portal endpoints
async function listPortalEnrollments(req, res, next) {
  try {
    const data = await rpmSvc.listPortalEnrollments({
      actorId: req.user.id,
      patientId: req.query.patient_id || null,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getPortalEnrollmentDetails(req, res, next) {
  try {
    const { allowedIds } = await withTransaction((conn) => rpmSvc.getAuthorizedPortalPatientIds(conn, req.user.id));
    const data = await rpmSvc.getEnrollmentDetails({
      enrollmentId: req.params.id,
      actorId: req.user.id,
      isPortalUser: true,
      authorizedPatientIds: allowedIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function recordPortalConsent(req, res, next) {
  try {
    const { allowedIds, guardianIds } = await withTransaction((conn) => rpmSvc.getAuthorizedPortalPatientIds(conn, req.user.id));
    const data = await rpmSvc.recordConsent({
      enrollmentId: req.params.id,
      consentStatus: req.body.consent_status || 'consented',
      consentVersion: req.body.consent_version || 'v1.0',
      gpsEmergencyConsented: Boolean(req.body.gps_emergency_consented),
      gpsEmergencyPurpose: req.body.gps_emergency_purpose || null,
      relationship: guardianIds.length ? 'guardian' : 'self',
      explanationSummary: req.body.explanation_summary || null,
      withdrawalReason: req.body.withdrawal_reason || null,
      actorId: req.user.id,
      isPortalUser: true,
      authorizedPatientIds: allowedIds,
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function linkDevicePortal(req, res, next) {
  try {
    const { allowedIds } = await withTransaction((conn) => rpmSvc.getAuthorizedPortalPatientIds(conn, req.user.id));
    const data = await rpmSvc.registerAndLinkDevice({
      enrollmentId: req.params.id,
      deviceName: req.body.device_name,
      deviceCategory: req.body.device_category,
      providerCode: req.body.provider_code || 'manual',
      manufacturer: req.body.manufacturer || null,
      model: req.body.model || null,
      serialNumber: req.body.serial_number || null,
      clinicallyValidated: false,
      supportsGps: Boolean(req.body.supports_gps),
      actorId: req.user.id,
      isPortalUser: true,
      authorizedPatientIds: allowedIds,
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function recordManualReadingPortal(req, res, next) {
  try {
    const { allowedIds } = await withTransaction((conn) => rpmSvc.getAuthorizedPortalPatientIds(conn, req.user.id));
    const data = await rpmSvc.recordManualReading({
      enrollmentId: req.params.id,
      parameterType: req.body.parameter_type,
      numericValue: req.body.numeric_value,
      secondaryValue: req.body.secondary_value ?? null,
      structuredData: req.body.structured_data ?? null,
      unit: req.body.unit,
      measuredAt: req.body.measured_at,
      idempotencyKey: req.body.idempotency_key,
      emergencyContext: Boolean(req.body.emergency_context),
      actorId: req.user.id,
      isPortalUser: true,
      authorizedPatientIds: allowedIds,
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

// Device ingestion endpoint
async function ingestDeviceReading(req, res, next) {
  try {
    const deviceToken = req.headers['x-rpm-device-token'] || null;
    const data = await rpmSvc.ingestDeviceReading({
      deviceToken,
      enrollmentId: req.params.id,
      parameterType: req.body.parameter_type,
      numericValue: req.body.numeric_value,
      secondaryValue: req.body.secondary_value ?? null,
      structuredData: req.body.structured_data ?? null,
      unit: req.body.unit,
      measuredAt: req.body.measured_at,
      idempotencyKey: req.body.idempotency_key,
      deviceMetadata: req.body.device_metadata ?? null,
      emergencyContext: Boolean(req.body.emergency_context),
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

// Admin / technical integration endpoints
async function listProviders(req, res, next) {
  try {
    const scope = resolveAppointmentScope(req.user, ['rpm.integrations.manage', 'rpm.enrollments.view', 'rpm.self.view', 'portal.self.view'], null, null);
    const data = await rpmProvidersSvc.listProviderStatuses({ facilityIds: scope.effectiveFacilityIds });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function updateProvider(req, res, next) {
  try {
    const scope = resolveAppointmentScope(req.user, ['rpm.integrations.manage'], req.body?.facility_id ?? null, null);
    const data = await rpmProvidersSvc.updateProviderConfig({
      providerCode: req.params.providerCode,
      facilityId: req.body.facility_id || null,
      isEnabled: Boolean(req.body.is_enabled),
      configMetadata: req.body.config_metadata || null,
      actorId: req.user.id,
      facilityIds: scope.effectiveFacilityIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function syncProvider(req, res, next) {
  try {
    const data = await rpmProvidersSvc.syncProviderReadings({
      providerCode: req.params.providerCode,
      enrollmentId: req.body?.enrollment_id || null,
      sharedSecret: req.headers['x-rpm-provider-secret'] || req.body?.shared_secret || null,
      readings: req.body?.readings || [],
      actorId: req.user.id,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

// Module 7D: Dashboards, Trends, Reports & Exports
async function getClinicianDashboard(req, res, next) {
  try {
    const ctx = getStaffContext(req);
    const data = await rpmReportsSvc.getClinicianDashboard({
      ...ctx,
      departmentId: req.query?.department_id || null,
      clinicianId: req.query?.clinician_id || null,
      nurseId: req.query?.nurse_id || null,
      parameterType: req.query?.parameter_type || null,
      severity: req.query?.severity || null,
      status: req.query?.status || null,
      from: req.query?.from || null,
      to: req.query?.to || null,
      page: req.query?.page || 1,
      limit: req.query?.limit || 20,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getPatientTrends(req, res, next) {
  try {
    const ctx = getStaffContext(req);
    const data = await rpmReportsSvc.getPatientTrends({
      enrollmentId: req.params.id,
      parameterType: req.query?.parameter_type || 'heart_rate',
      granularity: req.query?.granularity || 'raw',
      from: req.query?.from || null,
      to: req.query?.to || null,
      targetUnit: req.query?.target_unit || null,
      ...ctx,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getPatientReport(req, res, next) {
  try {
    const ctx = getStaffContext(req);
    const data = await rpmReportsSvc.getPatientMonitoringReport({
      enrollmentId: req.params.id,
      from: req.query?.from || null,
      to: req.query?.to || null,
      ...ctx,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function exportPatientReport(req, res, next) {
  try {
    const ctx = getStaffContext(req);
    const file = await rpmReportsSvc.exportPatientMonitoringReport({
      enrollmentId: req.params.id,
      from: req.query?.from || null,
      to: req.query?.to || null,
      format: req.query?.format || 'csv',
      ...ctx,
    });
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    return res.status(200).send(file.body);
  } catch (err) {
    return next(err);
  }
}

async function getManagementReport(req, res, next) {
  try {
    const scope = resolveAppointmentScope(req.user, ['rpm.reports.view'], req.query?.facility_id ?? null, req.query?.department_id ?? null);
    const data = await rpmReportsSvc.getManagementReport({
      facilityIds: scope.effectiveFacilityIds,
      departmentId: req.query?.department_id || null,
      parameterType: req.query?.parameter_type || null,
      from: req.query?.from || null,
      to: req.query?.to || null,
      actorId: req.user.id,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function exportManagementReport(req, res, next) {
  try {
    const scope = resolveAppointmentScope(req.user, ['rpm.reports.view'], req.query?.facility_id ?? null, req.query?.department_id ?? null);
    const file = await rpmReportsSvc.exportManagementReport({
      facilityIds: scope.effectiveFacilityIds,
      departmentId: req.query?.department_id || null,
      parameterType: req.query?.parameter_type || null,
      from: req.query?.from || null,
      to: req.query?.to || null,
      format: req.query?.format || 'csv',
      actorId: req.user.id,
    });
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    return res.status(200).send(file.body);
  } catch (err) {
    return next(err);
  }
}

async function getPortalTrends(req, res, next) {
  try {
    const { allowedIds } = await withTransaction((conn) => rpmSvc.getAuthorizedPortalPatientIds(conn, req.user.id));
    const data = await rpmReportsSvc.getPatientTrends({
      enrollmentId: req.params.id,
      parameterType: req.query?.parameter_type || 'heart_rate',
      granularity: req.query?.granularity || 'raw',
      from: req.query?.from || null,
      to: req.query?.to || null,
      targetUnit: req.query?.target_unit || null,
      actorId: req.user.id,
      isPortalUser: true,
      authorizedPatientIds: allowedIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getPortalReport(req, res, next) {
  try {
    const { allowedIds } = await withTransaction((conn) => rpmSvc.getAuthorizedPortalPatientIds(conn, req.user.id));
    const data = await rpmReportsSvc.getPatientMonitoringReport({
      enrollmentId: req.params.id,
      from: req.query?.from || null,
      to: req.query?.to || null,
      actorId: req.user.id,
      isPortalUser: true,
      authorizedPatientIds: allowedIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function exportPortalReport(req, res, next) {
  try {
    const { allowedIds } = await withTransaction((conn) => rpmSvc.getAuthorizedPortalPatientIds(conn, req.user.id));
    const file = await rpmReportsSvc.exportPatientMonitoringReport({
      enrollmentId: req.params.id,
      from: req.query?.from || null,
      to: req.query?.to || null,
      format: req.query?.format || 'csv',
      actorId: req.user.id,
      isPortalUser: true,
      authorizedPatientIds: allowedIds,
    });
    res.setHeader('Content-Type', file.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
    return res.status(200).send(file.body);
  } catch (err) {
    return next(err);
  }
}

// Module 7C: Alerts, Interventions, Reminders & Missing-Readings Job
async function listAlerts(req, res, next) {
  try {
    const ctx = getStaffContext(req);
    const data = await rpmAlertsSvc.listStaffAlerts({
      ...ctx,
      status: req.query?.status || null,
      enrollmentId: req.query?.enrollment_id || null,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function getAlertDetails(req, res, next) {
  try {
    const ctx = getStaffContext(req);
    const data = await rpmAlertsSvc.getAlertDetails({ alertId: req.params.alertId, ...ctx });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function transitionAlert(req, res, next) {
  try {
    const ctx = getStaffContext(req);
    const data = await rpmAlertsSvc.transitionAlertStatus({
      alertId: req.params.alertId,
      action: req.body.action,
      reason: req.body.reason || null,
      escalateToUserId: req.body.escalate_to_user_id || null,
      ...ctx,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function recordIntervention(req, res, next) {
  try {
    const ctx = getStaffContext(req);
    const data = await rpmAlertsSvc.recordIntervention({
      alertId: req.params.alertId,
      interventionType: req.body.intervention_type,
      contactOutcome: req.body.contact_outcome || null,
      clinicalAssessment: req.body.clinical_assessment,
      actionTaken: req.body.action_taken || null,
      followUpAppointmentId: req.body.follow_up_appointment_id || null,
      prescriptionId: req.body.prescription_id || null,
      referralId: req.body.referral_id || null,
      escalateToUserId: req.body.escalate_to_user_id || null,
      ...ctx,
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function createReminder(req, res, next) {
  try {
    const ctx = getStaffContext(req);
    const data = await rpmAlertsSvc.createReminder({
      enrollmentId: req.params.id,
      reminderType: req.body.reminder_type,
      prescriptionId: req.body.prescription_id || null,
      appointmentId: req.body.appointment_id || null,
      title: req.body.title,
      instructions: req.body.instructions || null,
      scheduledFor: req.body.scheduled_for,
      ...ctx,
    });
    return res.status(201).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function listEnrollmentReminders(req, res, next) {
  try {
    const ctx = getStaffContext(req);
    await rpmSvc.getEnrollmentDetails({ enrollmentId: req.params.id, ...ctx });
    const data = await rpmAlertsSvc.listEnrollmentReminders({ enrollmentId: req.params.id });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function runMissingReadingsJob(req, res, next) {
  try {
    const data = await stage5fSvc.runJobWithLock('rpm_missing_readings_check', { actorId: req.user.id });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function listPortalAlerts(req, res, next) {
  try {
    const { allowedIds } = await withTransaction((conn) => rpmSvc.getAuthorizedPortalPatientIds(conn, req.user.id));
    const data = await rpmAlertsSvc.listPortalAlerts({ authorizedPatientIds: allowedIds });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function listPortalReminders(req, res, next) {
  try {
    const { allowedIds } = await withTransaction((conn) => rpmSvc.getAuthorizedPortalPatientIds(conn, req.user.id));
    const data = await rpmAlertsSvc.listPortalReminders({ authorizedPatientIds: allowedIds });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

async function acknowledgePortalReminder(req, res, next) {
  try {
    const { allowedIds } = await withTransaction((conn) => rpmSvc.getAuthorizedPortalPatientIds(conn, req.user.id));
    const data = await rpmAlertsSvc.acknowledgePortalReminder({
      reminderId: req.params.reminderId,
      action: req.body.action || 'acknowledged',
      note: req.body.note || null,
      actorId: req.user.id,
      authorizedPatientIds: allowedIds,
    });
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  listEnrollments,
  createEnrollment,
  getEnrollmentDetails,
  assignStaff,
  configurePlan,
  updateStatus,
  recordStaffConsent,
  linkDeviceStaff,
  recordManualReadingStaff,
  listPortalEnrollments,
  getPortalEnrollmentDetails,
  recordPortalConsent,
  linkDevicePortal,
  recordManualReadingPortal,
  ingestDeviceReading,
  listProviders,
  updateProvider,
  syncProvider,
  listAlerts,
  getAlertDetails,
  transitionAlert,
  recordIntervention,
  createReminder,
  listEnrollmentReminders,
  runMissingReadingsJob,
  listPortalAlerts,
  listPortalReminders,
  acknowledgePortalReminder,
  getClinicianDashboard,
  getPatientTrends,
  getPatientReport,
  exportPatientReport,
  getManagementReport,
  exportManagementReport,
  getPortalTrends,
  getPortalReport,
  exportPortalReport,
};
