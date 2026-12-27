const crypto = require('node:crypto');
const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const { PROVIDER_ADAPTERS } = require('./rpmProviders.service');
const rpmAlertsSvc = require('./rpmAlerts.service');

const RPM_GUIDANCE_DISCLAIMER =
  'Remote monitoring supports clinical care but does not replace direct clinical assessment or emergency services. Seek urgent medical help for serious symptoms even when no device alert is generated.';

const PARAMETER_SPECS = {
  heart_rate: { units: ['bpm'], min: 20, max: 300 },
  blood_pressure: { units: ['mmHg'], min: 40, max: 300, secondaryMin: 20, secondaryMax: 200, requireSecondary: true },
  spo2: { units: ['%'], min: 40, max: 100 },
  temperature: { units: ['C', 'F'], minByUnit: { C: 25, F: 77 }, maxByUnit: { C: 45, F: 113 } },
  blood_glucose: { units: ['mg/dL', 'mmol/L'], minByUnit: { 'mg/dL': 15, 'mmol/L': 0.8 }, maxByUnit: { 'mg/dL': 1200, 'mmol/L': 66.6 } },
  respiratory_rate: { units: ['breaths/min'], min: 4, max: 80 },
  physical_activity: { units: ['steps', 'minutes'], min: 0, max: 200000 },
  sleep: { units: ['hours', 'minutes'], minByUnit: { hours: 0, minutes: 0 }, maxByUnit: { hours: 24, minutes: 1440 } },
  fall_inactivity: { units: ['event'], min: 0, max: 1 },
  stress_estimate: { units: ['score'], min: 0, max: 100, estimateOnly: true },
  gps_location: { units: ['coords'], requiresEmergencyGpsConsent: true },
};

const THRESHOLD_PARAM_UNITS = {
  heart_rate: ['bpm'],
  blood_pressure_systolic: ['mmHg'],
  blood_pressure_diastolic: ['mmHg'],
  spo2: ['%'],
  temperature: ['C', 'F'],
  blood_glucose: ['mg/dL', 'mmol/L'],
  respiratory_rate: ['breaths/min'],
  physical_activity: ['steps', 'minutes'],
  sleep_duration: ['hours', 'minutes'],
  fall_inactivity: ['event'],
  stress_estimate: ['score'],
};

function makeCode(prefix) {
  return `${prefix}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
}

function hashToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

async function getLatestConsentTx(conn, enrollmentId) {
  const [[row]] = await conn.execute(
    `SELECT * FROM rpm_consents WHERE enrollment_id = ? ORDER BY id DESC LIMIT 1`,
    [Number(enrollmentId)]
  );
  return row || null;
}

async function assertStaffEnrollmentAccessTx(
  conn,
  { enrollmentId, actorId, actorRoles = [], facilityIds = null, requireClinicianManage = false }
) {
  const [[enr]] = await conn.execute(
    `SELECT e.*, p.full_name AS patient_name, p.patient_no, u.full_name AS clinician_name
     FROM rpm_enrollments e
     JOIN patients p ON p.id = e.patient_id
     JOIN users u ON u.id = e.clinician_user_id
     WHERE e.id = ? LIMIT 1`,
    [Number(enrollmentId)]
  );
  if (!enr) throw new AppError(404, 'RPM enrollment not found.', 'RPM_ENROLLMENT_NOT_FOUND');

  if (Array.isArray(facilityIds) && facilityIds.length > 0 && !facilityIds.includes(Number(enr.facility_id))) {
    throw new AppError(403, 'Access denied to RPM enrollment outside your authorized facility.', 'FORBIDDEN');
  }

  const roles = actorRoles.map((r) => String(r).toLowerCase());
  const isClinicalDirector = roles.includes('clinical_director');
  const isAssignedClinician = Number(enr.clinician_user_id) === Number(actorId);

  if (requireClinicianManage) {
    if (!isClinicalDirector && !isAssignedClinician) {
      throw new AppError(403, 'Only the assigned clinician or Clinical Director may modify this RPM plan or thresholds.', 'FORBIDDEN');
    }
    return enr;
  }

  if (isClinicalDirector || isAssignedClinician) return enr;

  const [[assigned]] = await conn.execute(
    `SELECT id FROM rpm_staff_assignments WHERE enrollment_id = ? AND user_id = ? AND is_active = 1 LIMIT 1`,
    [enr.id, Number(actorId)]
  );
  if (!assigned) {
    throw new AppError(403, 'Access denied: you are not assigned to this patient RPM care team.', 'FORBIDDEN');
  }
  return enr;
}

async function getAuthorizedPortalPatientIds(conn, actorId) {
  const [selfRows] = await conn.execute(
    `SELECT patient_id FROM patient_portal_accounts WHERE user_id = ? AND is_active = 1`,
    [Number(actorId)]
  );
  const [guardRows] = await conn.execute(
    `SELECT patient_id, scope_mask FROM patient_guardians
     WHERE guardian_user_id = ? AND consent_status = 'active' AND (expires_at IS NULL OR expires_at >= NOW())`,
    [Number(actorId)]
  );
  const allowed = new Set(selfRows.map((r) => Number(r.patient_id)));
  const guardianAllowed = new Set();
  for (const g of guardRows) {
    let mask = {};
    try { mask = g.scope_mask ? JSON.parse(g.scope_mask) : {}; } catch { mask = {}; }
    if (mask.rpm === true || mask.clinical === true || mask.appointments === true || mask.consent === true) {
      allowed.add(Number(g.patient_id));
      guardianAllowed.add(Number(g.patient_id));
    }
  }
  return { allowedIds: Array.from(allowed), guardianIds: Array.from(guardianAllowed) };
}

async function createEnrollment({
  patientId,
  facilityId,
  departmentId = null,
  clinicianUserId,
  conditionName,
  conditionCode = null,
  actorId,
  facilityIds = null,
  ipAddress = null,
}) {
  if (!patientId || !conditionName || !String(conditionName).trim()) {
    throw new AppError(400, 'patient_id and condition_name are required.', 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const [[patient]] = await conn.execute(
      `SELECT id, registered_facility_id FROM patients WHERE id = ? LIMIT 1`,
      [Number(patientId)]
    );
    if (!patient) throw new AppError(404, 'Patient not found.', 'PATIENT_NOT_FOUND');

    const targetFacilityId = Number(facilityId || patient.registered_facility_id);
    if (Array.isArray(facilityIds) && facilityIds.length > 0 && !facilityIds.includes(targetFacilityId)) {
      throw new AppError(403, 'Access denied: cannot enroll patient in an unauthorized facility.', 'FORBIDDEN');
    }

    const effectiveClinicianId = Number(clinicianUserId || actorId);
    const [[clinician]] = await conn.execute(
      `SELECT id, is_active, account_status FROM users WHERE id = ? LIMIT 1`,
      [effectiveClinicianId]
    );
    if (!clinician || Number(clinician.is_active) !== 1 || (clinician.account_status && clinician.account_status !== 'active')) {
      throw new AppError(400, 'Assigned clinician must be an active user.', 'INVALID_CLINICIAN');
    }

    const enrollmentNo = makeCode('RPM');
    const [ins] = await conn.execute(
      `INSERT INTO rpm_enrollments
         (enrollment_no, patient_id, facility_id, department_id, clinician_user_id, condition_name, condition_code, status, enrolled_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?)`,
      [
        enrollmentNo,
        Number(patientId),
        targetFacilityId,
        departmentId ? Number(departmentId) : null,
        effectiveClinicianId,
        String(conditionName).trim().slice(0, 180),
        conditionCode ? String(conditionCode).trim().slice(0, 40) : null,
        actorId,
      ]
    );

    await conn.execute(
      `INSERT IGNORE INTO rpm_staff_assignments (enrollment_id, user_id, facility_id, assignment_role, is_active, assigned_by)
       VALUES (?, ?, ?, 'clinician', 1, ?)`,
      [ins.insertId, effectiveClinicianId, targetFacilityId, actorId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'rpm_enrollments',
        recordId: ins.insertId,
        newValue: { enrollment_no: enrollmentNo, patient_id: Number(patientId), facility_id: targetFacilityId, clinician_user_id: effectiveClinicianId },
        reason: 'RPM patient enrollment created',
      },
      conn
    );

    const [[created]] = await conn.execute(`SELECT * FROM rpm_enrollments WHERE id = ?`, [ins.insertId]);
    return created;
  });
}

async function assignCareTeamMember({ enrollmentId, userId, assignmentRole = 'nurse', actorId, actorRoles = [], facilityIds = null }) {
  if (!['clinician', 'nurse', 'monitoring_officer'].includes(assignmentRole)) {
    throw new AppError(400, 'Invalid assignment_role.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const enr = await assertStaffEnrollmentAccessTx(conn, {
      enrollmentId,
      actorId,
      actorRoles,
      facilityIds,
      requireClinicianManage: true,
    });
    const [[user]] = await conn.execute(`SELECT id, is_active FROM users WHERE id = ? LIMIT 1`, [Number(userId)]);
    if (!user || Number(user.is_active) !== 1) throw new AppError(400, 'Target staff user is not active.', 'INVALID_USER');

    await conn.execute(
      `INSERT INTO rpm_staff_assignments (enrollment_id, user_id, facility_id, assignment_role, is_active, assigned_by, revoked_at)
       VALUES (?, ?, ?, ?, 1, ?, NULL)
       ON DUPLICATE KEY UPDATE assignment_role = VALUES(assignment_role), is_active = 1, assigned_by = VALUES(assigned_by), revoked_at = NULL`,
      [enr.id, Number(userId), enr.facility_id, assignmentRole, actorId]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'rpm_staff_assignments',
        recordId: enr.id,
        newValue: { assigned_user_id: Number(userId), assignment_role: assignmentRole },
        reason: 'Assigned staff to RPM care team',
      },
      conn
    );
    return { enrollment_id: enr.id, user_id: Number(userId), assignment_role: assignmentRole, is_active: true };
  });
}

async function createOrUpdateMonitoringPlan({
  enrollmentId,
  planName,
  measurementFrequency = 'daily',
  durationDays = 30,
  expectedIntervalMinutes = 1440,
  monitoredParameters = [],
  clinicalNotes = null,
  thresholds = [],
  actorId,
  actorRoles = [],
  facilityIds = null,
}) {
  if (!planName || !String(planName).trim()) {
    throw new AppError(400, 'plan_name is required.', 'VALIDATION_ERROR');
  }
  if (!Array.isArray(monitoredParameters) || monitoredParameters.length === 0) {
    throw new AppError(400, 'At least one monitored parameter is required.', 'VALIDATION_ERROR');
  }
  for (const p of monitoredParameters) {
    if (!PARAMETER_SPECS[p]) throw new AppError(400, `Unsupported monitoring parameter '${p}'.`, 'INVALID_PARAMETER');
  }
  if (!['continuous', 'hourly', 'twice_daily', 'daily', 'weekly', 'custom'].includes(measurementFrequency)) {
    throw new AppError(400, 'Invalid measurement_frequency.', 'VALIDATION_ERROR');
  }
  const dur = Number(durationDays);
  const interval = Number(expectedIntervalMinutes);
  if (!Number.isFinite(dur) || dur < 1 || dur > 3650 || !Number.isFinite(interval) || interval < 1 || interval > 43200) {
    throw new AppError(400, 'Invalid duration_days or expected_interval_minutes.', 'VALIDATION_ERROR');
  }

  for (const th of thresholds || []) {
    const allowedUnits = THRESHOLD_PARAM_UNITS[th.parameter_type];
    if (!allowedUnits) throw new AppError(400, `Invalid threshold parameter_type '${th.parameter_type}'.`, 'INVALID_THRESHOLD');
    if (!th.unit || !allowedUnits.includes(th.unit)) {
      throw new AppError(400, `Invalid unit '${th.unit}' for threshold '${th.parameter_type}'.`, 'INVALID_UNIT');
    }
    const lc = th.low_critical != null ? Number(th.low_critical) : null;
    const lw = th.low_warning != null ? Number(th.low_warning) : null;
    const hw = th.high_warning != null ? Number(th.high_warning) : null;
    const hc = th.high_critical != null ? Number(th.high_critical) : null;
    if (lc != null && lw != null && lc > lw) throw new AppError(400, 'low_critical must be <= low_warning.', 'INVALID_THRESHOLD');
    if (lw != null && hw != null && lw >= hw) throw new AppError(400, 'low_warning must be < high_warning.', 'INVALID_THRESHOLD');
    if (hw != null && hc != null && hw > hc) throw new AppError(400, 'high_warning must be <= high_critical.', 'INVALID_THRESHOLD');
  }

  return withTransaction(async (conn) => {
    const enr = await assertStaffEnrollmentAccessTx(conn, {
      enrollmentId,
      actorId,
      actorRoles,
      facilityIds,
      requireClinicianManage: true,
    });

    const [[verRow]] = await conn.execute(
      `SELECT COALESCE(MAX(version), 0) AS max_ver FROM rpm_monitoring_plans WHERE enrollment_id = ?`,
      [enr.id]
    );
    const nextVersion = Number(verRow?.max_ver || 0) + 1;

    await conn.execute(`UPDATE rpm_monitoring_plans SET is_active = 0 WHERE enrollment_id = ? AND is_active = 1`, [enr.id]);

    const [pIns] = await conn.execute(
      `INSERT INTO rpm_monitoring_plans
         (enrollment_id, facility_id, plan_name, measurement_frequency, duration_days, expected_interval_minutes, monitored_parameters_json, clinical_notes, is_active, version, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [
        enr.id,
        enr.facility_id,
        String(planName).trim().slice(0, 180),
        measurementFrequency,
        dur,
        interval,
        JSON.stringify(monitoredParameters),
        clinicalNotes ? String(clinicalNotes).trim().slice(0, 2000) : null,
        nextVersion,
        actorId,
      ]
    );
    const planId = pIns.insertId;

    for (const th of thresholds || []) {
      await conn.execute(
        `INSERT INTO rpm_thresholds
           (plan_id, enrollment_id, facility_id, parameter_type, unit, low_warning, low_critical, high_warning, high_critical, is_active, effective_from, effective_to, severity, min_persistence_readings, min_persistence_minutes, configured_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          planId,
          enr.id,
          enr.facility_id,
          th.parameter_type,
          th.unit,
          th.low_warning ?? null,
          th.low_critical ?? null,
          th.high_warning ?? null,
          th.high_critical ?? null,
          th.is_active === false ? 0 : 1,
          th.effective_from ? new Date(th.effective_from) : null,
          th.effective_to ? new Date(th.effective_to) : null,
          th.severity || 'high',
          Number(th.min_persistence_readings || 1),
          Number(th.min_persistence_minutes || 0),
          actorId,
        ]
      );
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'rpm_monitoring_plans',
        recordId: planId,
        newValue: { enrollment_id: enr.id, version: nextVersion, monitored_parameters: monitoredParameters, threshold_count: (thresholds || []).length },
        reason: 'Configured RPM monitoring plan and thresholds',
      },
      conn
    );

    const [[plan]] = await conn.execute(`SELECT * FROM rpm_monitoring_plans WHERE id = ?`, [planId]);
    const [thRows] = await conn.execute(`SELECT * FROM rpm_thresholds WHERE plan_id = ?`, [planId]);
    return { ...plan, thresholds: thRows };
  });
}

async function updateEnrollmentStatus({ enrollmentId, status, reason = null, actorId, actorRoles = [], facilityIds = null }) {
  if (!['active', 'suspended', 'completed', 'withdrawn'].includes(status)) {
    throw new AppError(400, 'Invalid enrollment status transition.', 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const enr = await assertStaffEnrollmentAccessTx(conn, {
      enrollmentId,
      actorId,
      actorRoles,
      facilityIds,
      requireClinicianManage: true,
    });

    if (status === 'active') {
      const consent = await getLatestConsentTx(conn, enr.id);
      if (!consent || consent.consent_status !== 'consented') {
        throw new AppError(403, 'Active patient RPM consent is required before activating enrollment.', 'CONSENT_REQUIRED');
      }
      const [[plan]] = await conn.execute(
        `SELECT id FROM rpm_monitoring_plans WHERE enrollment_id = ? AND is_active = 1 LIMIT 1`,
        [enr.id]
      );
      if (!plan) {
        throw new AppError(409, 'A monitoring plan must be configured before activating RPM enrollment.', 'PLAN_REQUIRED');
      }
    }

    const tsCol = status === 'active' ? 'activated_at' : status === 'suspended' ? 'suspended_at' : status === 'completed' ? 'completed_at' : 'withdrawn_at';
    await conn.execute(
      `UPDATE rpm_enrollments SET status = ?, ${tsCol} = NOW(), status_reason = ? WHERE id = ?`,
      [status, reason ? String(reason).slice(0, 500) : null, enr.id]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'rpm_enrollments',
        recordId: enr.id,
        oldValue: { status: enr.status },
        newValue: { status, reason },
        reason: `RPM enrollment transitioned to ${status}`,
      },
      conn
    );

    const [[updated]] = await conn.execute(`SELECT * FROM rpm_enrollments WHERE id = ?`, [enr.id]);
    return updated;
  });
}

async function recordConsent({
  enrollmentId,
  consentStatus = 'consented',
  consentVersion = 'v1.0',
  gpsEmergencyConsented = false,
  gpsEmergencyPurpose = null,
  relationship = 'self',
  explanationSummary = null,
  withdrawalReason = null,
  actorId,
  isPortalUser = false,
  authorizedPatientIds = [],
  actorRoles = [],
  facilityIds = null,
}) {
  if (!['consented', 'refused', 'withdrawn'].includes(consentStatus)) {
    throw new AppError(400, 'Invalid consent_status.', 'VALIDATION_ERROR');
  }
  if (gpsEmergencyConsented && (!gpsEmergencyPurpose || !String(gpsEmergencyPurpose).trim())) {
    throw new AppError(400, 'gps_emergency_purpose is required when enabling emergency GPS consent.', 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    let enr;
    if (isPortalUser) {
      const [[row]] = await conn.execute(`SELECT * FROM rpm_enrollments WHERE id = ? LIMIT 1`, [Number(enrollmentId)]);
      if (!row) throw new AppError(404, 'RPM enrollment not found.', 'RPM_ENROLLMENT_NOT_FOUND');
      if (!authorizedPatientIds.includes(Number(row.patient_id))) {
        throw new AppError(403, 'Access denied to RPM consent outside your authorized patient scope.', 'CROSS_PATIENT_FORBIDDEN');
      }
      enr = row;
    } else {
      enr = await assertStaffEnrollmentAccessTx(conn, {
        enrollmentId,
        actorId,
        actorRoles,
        facilityIds,
        requireClinicianManage: false,
      });
    }

    const effGps = consentStatus === 'consented' && Boolean(gpsEmergencyConsented) ? 1 : 0;
    const [ins] = await conn.execute(
      `INSERT INTO rpm_consents
         (enrollment_id, patient_id, facility_id, consent_version, consent_status, gps_emergency_consented, gps_emergency_purpose, consented_by_user_id, relationship, explanation_summary, withdrawal_reason, consented_at, withdrawn_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        enr.id,
        enr.patient_id,
        enr.facility_id,
        String(consentVersion).slice(0, 32),
        consentStatus,
        effGps,
        effGps ? String(gpsEmergencyPurpose).trim().slice(0, 255) : null,
        actorId,
        relationship,
        explanationSummary ? String(explanationSummary).slice(0, 1000) : null,
        consentStatus === 'withdrawn' ? String(withdrawalReason || 'Withdrawn by patient/guardian').slice(0, 500) : null,
        consentStatus === 'consented' ? new Date() : null,
        consentStatus === 'withdrawn' ? new Date() : null,
      ]
    );

    if (consentStatus === 'withdrawn' && ['active', 'draft', 'suspended'].includes(enr.status)) {
      await conn.execute(
        `UPDATE rpm_enrollments SET status = 'withdrawn', withdrawn_at = NOW(), status_reason = ? WHERE id = ?`,
        [String(withdrawalReason || 'Consent withdrawn').slice(0, 500), enr.id]
      );
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'rpm_consents',
        recordId: ins.insertId,
        newValue: { enrollment_id: enr.id, consent_status: consentStatus, gps_emergency_consented: Boolean(effGps) },
        reason: `RPM consent ${consentStatus}`,
      },
      conn
    );

    const [[created]] = await conn.execute(`SELECT * FROM rpm_consents WHERE id = ?`, [ins.insertId]);
    return created;
  });
}

async function registerAndLinkDevice({
  enrollmentId,
  deviceName,
  deviceCategory,
  providerCode = 'manual',
  manufacturer = null,
  model = null,
  serialNumber = null,
  clinicallyValidated = false,
  supportsGps = false,
  actorId,
  actorRoles = [],
  facilityIds = null,
  isPortalUser = false,
  authorizedPatientIds = [],
}) {
  if (!deviceName || !deviceCategory) {
    throw new AppError(400, 'device_name and device_category are required.', 'VALIDATION_ERROR');
  }
  if (!PROVIDER_ADAPTERS[providerCode]) {
    throw new AppError(400, `Unsupported provider_code '${providerCode}'.`, 'INVALID_PROVIDER');
  }

  return withTransaction(async (conn) => {
    let enr;
    if (isPortalUser) {
      const [[row]] = await conn.execute(`SELECT * FROM rpm_enrollments WHERE id = ? LIMIT 1`, [Number(enrollmentId)]);
      if (!row) throw new AppError(404, 'RPM enrollment not found.', 'RPM_ENROLLMENT_NOT_FOUND');
      if (!authorizedPatientIds.includes(Number(row.patient_id))) {
        throw new AppError(403, 'Access denied to device linking outside your authorized patient scope.', 'CROSS_PATIENT_FORBIDDEN');
      }
      enr = row;
    } else {
      enr = await assertStaffEnrollmentAccessTx(conn, {
        enrollmentId,
        actorId,
        actorRoles,
        facilityIds,
        requireClinicianManage: false,
      });
    }

    // Smartwatch blood pressure is NOT clinically validated by default
    const effectiveValidated = deviceCategory === 'smartwatch' ? (clinicallyValidated === true ? 1 : 0) : (clinicallyValidated ? 1 : 0);
    const rawDeviceToken = `rpmdev_${crypto.randomBytes(24).toString('hex')}`;
    const tokenHash = hashToken(rawDeviceToken);
    const deviceCode = makeCode('DEV');

    const [ins] = await conn.execute(
      `INSERT INTO rpm_devices
         (facility_id, patient_id, enrollment_id, device_code, device_name, device_category, provider_code, manufacturer, model, serial_number, clinically_validated, supports_gps, connection_status, device_token_hash, linked_by, linked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'connected', ?, ?, NOW())`,
      [
        enr.facility_id,
        enr.patient_id,
        enr.id,
        deviceCode,
        String(deviceName).trim().slice(0, 150),
        deviceCategory,
        providerCode,
        manufacturer ? String(manufacturer).slice(0, 120) : null,
        model ? String(model).slice(0, 120) : null,
        serialNumber ? String(serialNumber).slice(0, 120) : null,
        effectiveValidated,
        supportsGps ? 1 : 0,
        tokenHash,
        actorId,
      ]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'rpm_devices',
        recordId: ins.insertId,
        newValue: { enrollment_id: enr.id, device_code: deviceCode, device_category: deviceCategory, provider_code: providerCode, clinically_validated: Boolean(effectiveValidated) },
        reason: 'Linked RPM device to patient enrollment',
      },
      conn
    );

    const [[device]] = await conn.execute(
      `SELECT id, facility_id, patient_id, enrollment_id, device_code, device_name, device_category, provider_code, manufacturer, model, serial_number, clinically_validated, supports_gps, connection_status, linked_at
       FROM rpm_devices WHERE id = ?`,
      [ins.insertId]
    );
    return { ...device, device_token: rawDeviceToken };
  });
}

function validateAndNormalizeReading({ parameterType, numericValue, secondaryValue, structuredData, unit, measuredAt, device, consent, emergencyContext }) {
  const spec = PARAMETER_SPECS[parameterType];
  if (!spec) throw new AppError(400, `Unsupported RPM parameter '${parameterType}'.`, 'INVALID_PARAMETER');

  if (!unit || !spec.units.includes(unit)) {
    throw new AppError(400, `Invalid unit '${unit}' for '${parameterType}'. Allowed: ${spec.units.join(', ')}.`, 'INVALID_UNIT');
  }

  const mDate = new Date(measuredAt);
  if (Number.isNaN(mDate.getTime())) {
    throw new AppError(400, 'Valid ISO measured_at timestamp is required.', 'INVALID_TIMESTAMP');
  }
  const now = new Date();
  if (mDate.getTime() - now.getTime() > 5 * 60 * 1000) {
    throw new AppError(400, 'measured_at cannot be in the future.', 'INVALID_TIMESTAMP');
  }

  if (parameterType === 'gps_location') {
    if (!consent || Number(consent.gps_emergency_consented) !== 1) {
      throw new AppError(403, 'Explicit GPS emergency consent is required before storing GPS location.', 'GPS_CONSENT_REQUIRED');
    }
    if (!device || Number(device.supports_gps) !== 1) {
      throw new AppError(400, 'Linked device does not support GPS location.', 'GPS_NOT_SUPPORTED');
    }
    if (!emergencyContext) {
      throw new AppError(403, 'GPS location may only be recorded during a defined emergency context.', 'GPS_EMERGENCY_ONLY');
    }
    const lat = Number(structuredData?.latitude);
    const lng = Number(structuredData?.longitude);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
      throw new AppError(400, 'Valid GPS latitude and longitude are required.', 'INVALID_GPS_COORDS');
    }
    return { mDate, now, qualityStatus: 'valid', qualityReason: null, clinicallyValidated: 1, numVal: null, secVal: null };
  }

  const numVal = numericValue !== undefined && numericValue !== null ? Number(numericValue) : null;
  if (numVal === null || !Number.isFinite(numVal)) {
    throw new AppError(400, `numeric_value is required for '${parameterType}'.`, 'VALIDATION_ERROR');
  }

  const min = spec.minByUnit ? spec.minByUnit[unit] : spec.min;
  const max = spec.maxByUnit ? spec.maxByUnit[unit] : spec.max;

  let qualityStatus = 'valid';
  let qualityReason = null;

  if (numVal < min || numVal > max) {
    qualityStatus = 'quarantined';
    qualityReason = `Value ${numVal} ${unit} outside physiological bounds [${min}, ${max}].`;
  }

  let secVal = null;
  if (spec.requireSecondary) {
    secVal = secondaryValue !== undefined && secondaryValue !== null ? Number(secondaryValue) : null;
    if (secVal === null || !Number.isFinite(secVal)) {
      throw new AppError(400, 'secondary_value (diastolic) is required for blood_pressure.', 'VALIDATION_ERROR');
    }
    if (secVal < spec.secondaryMin || secVal > spec.secondaryMax || numVal <= secVal) {
      qualityStatus = 'quarantined';
      qualityReason = `Implausible blood pressure ${numVal}/${secVal} mmHg.`;
    }
  }

  let clinicallyValidated = 1;
  if (parameterType === 'blood_pressure' && device && device.device_category === 'smartwatch' && Number(device.clinically_validated) !== 1) {
    clinicallyValidated = 0;
    if (qualityStatus === 'valid') {
      qualityStatus = 'unreliable';
      qualityReason = 'Smartwatch blood pressure measurements are not clinically validated by default.';
    }
  }

  if (qualityStatus === 'quarantined') {
    throw new AppError(422, qualityReason, 'IMPLAUSIBLE_READING');
  }

  return { mDate, now, qualityStatus, qualityReason, clinicallyValidated, numVal, secVal };
}

async function recordReadingInternalTx(
  conn,
  {
    enrollment,
    device = null,
    sourceType,
    parameterType,
    numericValue,
    secondaryValue = null,
    structuredData = null,
    unit,
    measuredAt,
    idempotencyKey,
    deviceMetadata = null,
    emergencyContext = false,
    submittedByUserId = null,
  }
) {
  if (!idempotencyKey || !String(idempotencyKey).trim()) {
    throw new AppError(400, 'idempotency_key is required to prevent duplicate or replayed readings.', 'IDEMPOTENCY_KEY_REQUIRED');
  }
  if (enrollment.status !== 'active') {
    throw new AppError(409, `Cannot accept readings for enrollment in status '${enrollment.status}'.`, 'ENROLLMENT_NOT_ACTIVE');
  }

  const consent = await getLatestConsentTx(conn, enrollment.id);
  if (!consent || consent.consent_status !== 'consented') {
    throw new AppError(403, 'Active patient RPM consent is required before accepting readings.', 'CONSENT_REQUIRED');
  }

  const { mDate, now, qualityStatus, qualityReason, clinicallyValidated, numVal, secVal } = validateAndNormalizeReading({
    parameterType,
    numericValue,
    secondaryValue,
    structuredData,
    unit,
    measuredAt,
    device,
    consent,
    emergencyContext,
  });

  const [[latestRow]] = await conn.execute(
    `SELECT MAX(measured_at) AS max_measured FROM rpm_readings WHERE enrollment_id = ? AND parameter_type = ?`,
    [enrollment.id, parameterType]
  );
  const isDelayed = now.getTime() - mDate.getTime() > 6 * 3600 * 1000 ? 1 : 0;
  const isOutOfOrder = latestRow?.max_measured && mDate.getTime() < new Date(latestRow.max_measured).getTime() ? 1 : 0;

  try {
    const [ins] = await conn.execute(
      `INSERT INTO rpm_readings
         (enrollment_id, patient_id, facility_id, device_id, source_type, parameter_type, numeric_value, secondary_value, structured_json, unit, measured_at, received_at, is_delayed, is_out_of_order, quality_status, quality_reason, clinically_validated, is_diagnostic, device_metadata_json, idempotency_key, submitted_by_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      [
        enrollment.id,
        enrollment.patient_id,
        enrollment.facility_id,
        device ? device.id : null,
        sourceType,
        parameterType,
        numVal,
        secVal,
        structuredData ? JSON.stringify(structuredData) : null,
        unit,
        mDate,
        now,
        isDelayed,
        isOutOfOrder,
        qualityStatus,
        qualityReason,
        clinicallyValidated,
        deviceMetadata ? JSON.stringify(deviceMetadata) : null,
        String(idempotencyKey).trim().slice(0, 128),
        submittedByUserId,
      ]
    );

    if (device) {
      await conn.execute(`UPDATE rpm_devices SET last_sync_at = NOW() WHERE id = ?`, [device.id]);
    }

    await logAuditEvent(
      {
        userId: submittedByUserId || enrollment.clinician_user_id,
        action: 'create',
        tableName: 'rpm_readings',
        recordId: ins.insertId,
        newValue: {
          enrollment_id: enrollment.id,
          source_type: sourceType,
          parameter_type: parameterType,
          quality_status: qualityStatus,
          is_delayed: Boolean(isDelayed),
          is_out_of_order: Boolean(isOutOfOrder),
        },
        reason: `Ingested ${sourceType} RPM reading`,
      },
      conn
    );

    const [[created]] = await conn.execute(`SELECT * FROM rpm_readings WHERE id = ?`, [ins.insertId]);
    const triggeredAlert = await rpmAlertsSvc.evaluateReadingThresholdsTx(conn, { enrollment, reading: created, device });
    return {
      ...created,
      triggered_alert: triggeredAlert,
      disclaimer: parameterType === 'stress_estimate' ? 'Stress indicator is an estimate only and not a medical diagnosis.' : RPM_GUIDANCE_DISCLAIMER,
    };
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      throw new AppError(409, 'Duplicate or replayed RPM reading rejected.', 'DUPLICATE_READING');
    }
    throw err;
  }
}

async function ingestDeviceReading({
  deviceToken,
  enrollmentId,
  parameterType,
  numericValue,
  secondaryValue = null,
  structuredData = null,
  unit,
  measuredAt,
  idempotencyKey,
  deviceMetadata = null,
  emergencyContext = false,
}) {
  if (!deviceToken) {
    throw new AppError(401, 'Device authentication token is required.', 'DEVICE_AUTH_REQUIRED');
  }
  const tokenHash = hashToken(deviceToken);

  return withTransaction(async (conn) => {
    const [[device]] = await conn.execute(
      `SELECT * FROM rpm_devices WHERE device_token_hash = ? LIMIT 1`,
      [tokenHash]
    );
    if (!device || device.connection_status !== 'connected') {
      throw new AppError(403, 'Device is unregistered, disconnected, or revoked.', 'UNAUTHORIZED_DEVICE');
    }
    if (Number(device.enrollment_id) !== Number(enrollmentId)) {
      throw new AppError(403, 'Device is not linked to the specified RPM enrollment.', 'DEVICE_ENROLLMENT_MISMATCH');
    }

    const [[enrollment]] = await conn.execute(`SELECT * FROM rpm_enrollments WHERE id = ? LIMIT 1`, [Number(enrollmentId)]);
    if (!enrollment || Number(enrollment.patient_id) !== Number(device.patient_id) || Number(enrollment.facility_id) !== Number(device.facility_id)) {
      throw new AppError(403, 'Device enrollment ownership mismatch.', 'FORBIDDEN');
    }

    return recordReadingInternalTx(conn, {
      enrollment,
      device,
      sourceType: 'device',
      parameterType,
      numericValue,
      secondaryValue,
      structuredData,
      unit,
      measuredAt,
      idempotencyKey,
      deviceMetadata,
      emergencyContext,
      submittedByUserId: null,
    });
  });
}

async function recordManualReading({
  enrollmentId,
  parameterType,
  numericValue,
  secondaryValue = null,
  structuredData = null,
  unit,
  measuredAt,
  idempotencyKey,
  emergencyContext = false,
  actorId,
  actorRoles = [],
  facilityIds = null,
  isPortalUser = false,
  authorizedPatientIds = [],
}) {
  return withTransaction(async (conn) => {
    let enrollment;
    if (isPortalUser) {
      const [[row]] = await conn.execute(`SELECT * FROM rpm_enrollments WHERE id = ? LIMIT 1`, [Number(enrollmentId)]);
      if (!row) throw new AppError(404, 'RPM enrollment not found.', 'RPM_ENROLLMENT_NOT_FOUND');
      if (!authorizedPatientIds.includes(Number(row.patient_id))) {
        throw new AppError(403, 'Access denied to RPM enrollment outside your authorized patient scope.', 'CROSS_PATIENT_FORBIDDEN');
      }
      enrollment = row;
    } else {
      enrollment = await assertStaffEnrollmentAccessTx(conn, {
        enrollmentId,
        actorId,
        actorRoles,
        facilityIds,
        requireClinicianManage: false,
      });
    }

    return recordReadingInternalTx(conn, {
      enrollment,
      device: null,
      sourceType: 'manual',
      parameterType,
      numericValue,
      secondaryValue,
      structuredData,
      unit,
      measuredAt,
      idempotencyKey,
      deviceMetadata: { entry_mode: 'manual', recorded_by_portal: Boolean(isPortalUser) },
      emergencyContext,
      submittedByUserId: actorId,
    });
  });
}

async function listStaffEnrollments({ actorId, actorRoles = [], facilityIds = null }) {
  const roles = actorRoles.map((r) => String(r).toLowerCase());
  const isClinicalDirector = roles.includes('clinical_director');
  const params = [];
  const where = ['1=1'];

  if (Array.isArray(facilityIds) && facilityIds.length > 0) {
    where.push(`e.facility_id IN (${facilityIds.map(() => '?').join(',')})`);
    params.push(...facilityIds);
  }
  if (!isClinicalDirector) {
    where.push(`(e.clinician_user_id = ? OR EXISTS (SELECT 1 FROM rpm_staff_assignments rsa WHERE rsa.enrollment_id = e.id AND rsa.user_id = ? AND rsa.is_active = 1))`);
    params.push(Number(actorId), Number(actorId));
  }

  const [rows] = await pool.execute(
    `SELECT e.*, p.full_name AS patient_name, p.patient_no, u.full_name AS clinician_name,
            (SELECT rc.consent_status FROM rpm_consents rc WHERE rc.enrollment_id = e.id ORDER BY rc.id DESC LIMIT 1) AS consent_status,
            (SELECT rc.gps_emergency_consented FROM rpm_consents rc WHERE rc.enrollment_id = e.id ORDER BY rc.id DESC LIMIT 1) AS gps_emergency_consented,
            (SELECT mp.plan_name FROM rpm_monitoring_plans mp WHERE mp.enrollment_id = e.id AND mp.is_active = 1 LIMIT 1) AS active_plan_name
     FROM rpm_enrollments e
     JOIN patients p ON p.id = e.patient_id
     JOIN users u ON u.id = e.clinician_user_id
     WHERE ${where.join(' AND ')}
     ORDER BY e.id DESC`,
    params
  );
  return rows;
}

async function getEnrollmentDetails({ enrollmentId, actorId, actorRoles = [], facilityIds = null, isPortalUser = false, authorizedPatientIds = [] }) {
  return withTransaction(async (conn) => {
    let enr;
    if (isPortalUser) {
      const [[row]] = await conn.execute(
        `SELECT e.*, p.full_name AS patient_name, p.patient_no, u.full_name AS clinician_name
         FROM rpm_enrollments e
         JOIN patients p ON p.id = e.patient_id
         JOIN users u ON u.id = e.clinician_user_id
         WHERE e.id = ? LIMIT 1`,
        [Number(enrollmentId)]
      );
      if (!row) throw new AppError(404, 'RPM enrollment not found.', 'RPM_ENROLLMENT_NOT_FOUND');
      if (!authorizedPatientIds.includes(Number(row.patient_id))) {
        throw new AppError(403, 'Access denied to RPM enrollment outside your authorized patient scope.', 'CROSS_PATIENT_FORBIDDEN');
      }
      enr = row;
    } else {
      enr = await assertStaffEnrollmentAccessTx(conn, { enrollmentId, actorId, actorRoles, facilityIds });
    }

    const [[plan]] = await conn.execute(
      `SELECT * FROM rpm_monitoring_plans WHERE enrollment_id = ? AND is_active = 1 LIMIT 1`,
      [enr.id]
    );
    const [thresholds] = plan
      ? await conn.execute(`SELECT * FROM rpm_thresholds WHERE plan_id = ? ORDER BY id`, [plan.id])
      : [[]];
    const [devices] = await conn.execute(
      `SELECT id, facility_id, patient_id, enrollment_id, device_code, device_name, device_category, provider_code, manufacturer, model, serial_number, clinically_validated, supports_gps, connection_status, last_sync_at, linked_at
       FROM rpm_devices WHERE enrollment_id = ? ORDER BY id DESC`,
      [enr.id]
    );
    const [consents] = await conn.execute(
      `SELECT * FROM rpm_consents WHERE enrollment_id = ? ORDER BY id DESC`,
      [enr.id]
    );
    const [readings] = await conn.execute(
      `SELECT r.*, d.device_name, d.device_category
       FROM rpm_readings r
       LEFT JOIN rpm_devices d ON d.id = r.device_id
       WHERE r.enrollment_id = ?
       ORDER BY r.measured_at DESC, r.id DESC
       LIMIT 100`,
      [enr.id]
    );

    return {
      enrollment: enr,
      active_plan: plan ? { ...plan, thresholds } : null,
      devices,
      latest_consent: consents[0] || null,
      consent_history: consents,
      readings,
      guidance_disclaimer: RPM_GUIDANCE_DISCLAIMER,
    };
  });
}

async function listPortalEnrollments({ actorId, patientId = null }) {
  return withTransaction(async (conn) => {
    const { allowedIds } = await getAuthorizedPortalPatientIds(conn, actorId);
    if (allowedIds.length === 0) return [];
    const targetIds = patientId ? allowedIds.filter((id) => id === Number(patientId)) : allowedIds;
    if (patientId && targetIds.length === 0) {
      throw new AppError(403, 'Access denied to RPM records outside your authorized patient scope.', 'CROSS_PATIENT_FORBIDDEN');
    }

    const [rows] = await conn.execute(
      `SELECT e.*, p.full_name AS patient_name, p.patient_no, u.full_name AS clinician_name,
              (SELECT rc.consent_status FROM rpm_consents rc WHERE rc.enrollment_id = e.id ORDER BY rc.id DESC LIMIT 1) AS consent_status,
              (SELECT rc.gps_emergency_consented FROM rpm_consents rc WHERE rc.enrollment_id = e.id ORDER BY rc.id DESC LIMIT 1) AS gps_emergency_consented,
              (SELECT mp.plan_name FROM rpm_monitoring_plans mp WHERE mp.enrollment_id = e.id AND mp.is_active = 1 LIMIT 1) AS active_plan_name
       FROM rpm_enrollments e
       JOIN patients p ON p.id = e.patient_id
       JOIN users u ON u.id = e.clinician_user_id
       WHERE e.patient_id IN (${targetIds.map(() => '?').join(',')})
       ORDER BY e.id DESC`,
      targetIds
    );
    return rows;
  });
}

module.exports = {
  RPM_GUIDANCE_DISCLAIMER,
  PARAMETER_SPECS,
  getAuthorizedPortalPatientIds,
  createEnrollment,
  assignCareTeamMember,
  createOrUpdateMonitoringPlan,
  updateEnrollmentStatus,
  recordConsent,
  registerAndLinkDevice,
  ingestDeviceReading,
  recordManualReading,
  recordReadingInternalTx,
  listStaffEnrollments,
  getEnrollmentDetails,
  listPortalEnrollments,
};
