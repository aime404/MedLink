const crypto = require('node:crypto');
const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');

function genCode(prefix) {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function checkFacilityAccess(facilityIds, targetFacilityId) {
  if (Array.isArray(facilityIds) && facilityIds.length > 0 && !facilityIds.includes(Number(targetFacilityId))) {
    throw new AppError(403, 'Access denied for target facility.', 'FORBIDDEN');
  }
}

// A. Clinical Protocols (Fail-Closed Configuration)
async function listProtocols({ facilityIds = null } = {}) {
  const params = [];
  let where = '1=1';
  if (Array.isArray(facilityIds) && facilityIds.length > 0) {
    where += ` AND p.facility_id IN (${facilityIds.map(() => '?').join(',')})`;
    params.push(...facilityIds);
  }
  const [rows] = await pool.execute(
    `SELECT p.*, u.full_name AS created_by_name, a.full_name AS approved_by_name
     FROM blood_bank_protocols p
     LEFT JOIN users u ON u.id = p.created_by
     LEFT JOIN users a ON a.id = p.approved_by
     WHERE ${where} ORDER BY p.id DESC`,
    params
  );
  return rows.map((r) => ({
    ...r,
    required_screening_tests: r.required_screening_tests_json ? JSON.parse(r.required_screening_tests_json) : [],
    component_rules: r.component_rules_json ? JSON.parse(r.component_rules_json) : null,
  }));
}

async function createProtocol({ facilityId, protocolName, requiredScreeningTests = [], componentRules = null, allowEmergencyRelease = false, emergencyPolicyNotes = null, actorId, requestMeta = {} }) {
  if (!facilityId || !protocolName || !Array.isArray(requiredScreeningTests) || requiredScreeningTests.length === 0) {
    throw new AppError(400, 'facility_id, protocol_name, and non-empty required_screening_tests are required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [ins] = await conn.execute(
      `INSERT INTO blood_bank_protocols
         (facility_id, protocol_name, required_screening_tests_json, component_rules_json, allow_emergency_release, emergency_policy_notes, is_approved, created_by)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
      [
        Number(facilityId),
        String(protocolName).trim().slice(0, 150),
        JSON.stringify(requiredScreeningTests.map((t) => String(t).trim()).filter(Boolean)),
        componentRules ? JSON.stringify(componentRules) : null,
        allowEmergencyRelease ? 1 : 0,
        emergencyPolicyNotes || null,
        actorId,
      ]
    );
    await logAuditEvent({ userId: actorId, action: 'create', tableName: 'blood_bank_protocols', recordId: ins.insertId, newValue: { protocol_name: protocolName }, ...requestMeta }, conn);
    const [[row]] = await conn.execute(`SELECT * FROM blood_bank_protocols WHERE id = ?`, [ins.insertId]);
    return row;
  });
}

async function approveProtocol({ protocolId, actorId, facilityIds = null, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [[prot]] = await conn.execute(`SELECT * FROM blood_bank_protocols WHERE id = ? FOR UPDATE`, [Number(protocolId)]);
    if (!prot) throw new AppError(404, 'Blood bank protocol not found.', 'NOT_FOUND');
    checkFacilityAccess(facilityIds, prot.facility_id);
    if (Number(prot.created_by) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: protocol creator cannot approve own clinical protocol.', 'SELF_APPROVAL_BLOCKED');
    }
    await conn.execute(`UPDATE blood_bank_protocols SET is_approved = 1, approved_by = ?, approved_at = NOW() WHERE id = ?`, [actorId, prot.id]);
    await logAuditEvent({ userId: actorId, action: 'update', tableName: 'blood_bank_protocols', recordId: prot.id, newValue: { is_approved: 1 }, ...requestMeta }, conn);
    const [[updated]] = await conn.execute(`SELECT * FROM blood_bank_protocols WHERE id = ?`, [prot.id]);
    return updated;
  });
}

// B. Donors & Screening
async function listDonors({ facilityIds = null, search = null } = {}) {
  const params = [];
  let where = '1=1';
  if (Array.isArray(facilityIds) && facilityIds.length > 0) {
    where += ` AND d.facility_id IN (${facilityIds.map(() => '?').join(',')})`;
    params.push(...facilityIds);
  }
  if (search) {
    where += ` AND (d.donor_no LIKE ? OR d.full_name LIKE ? OR d.phone LIKE ?)`;
    const q = `%${String(search).trim()}%`;
    params.push(q, q, q);
  }
  const [rows] = await pool.execute(
    `SELECT d.*, DATE_FORMAT(d.date_of_birth, '%Y-%m-%d') AS dob_str,
            (SELECT COUNT(*) FROM blood_units bu WHERE bu.donor_id = d.id) AS total_donations
     FROM blood_donors d WHERE ${where} ORDER BY d.created_at DESC, d.id DESC LIMIT 200`,
    params
  );
  return rows;
}

async function registerDonor({ facilityId, fullName, dateOfBirth, sex, phone, email = null, nationalIdRef = null, bloodGroup = 'unknown', rhFactor = 'unknown', consentSigned = false, actorId, requestMeta = {} }) {
  if (!facilityId || !fullName || !dateOfBirth || !sex || !phone) {
    throw new AppError(400, 'facility_id, full_name, date_of_birth, sex, and phone are required.', 'VALIDATION_ERROR');
  }
  if (!consentSigned) {
    throw new AppError(400, 'Donor consent must be signed before registration.', 'CONSENT_REQUIRED');
  }
  return withTransaction(async (conn) => {
    const [[dup]] = await conn.execute(
      `SELECT id FROM blood_donors WHERE facility_id = ? AND phone = ? LIMIT 1`,
      [Number(facilityId), String(phone).trim()]
    );
    if (dup) throw new AppError(409, 'A donor with this phone number is already registered in this facility.', 'DUPLICATE_DONOR');

    const donorNo = genCode('DNR');
    const [ins] = await conn.execute(
      `INSERT INTO blood_donors
         (facility_id, donor_no, full_name, date_of_birth, sex, phone, email, national_id_ref, blood_group, rh_factor, consent_signed, consent_signed_at, eligibility_status, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NOW(), 'eligible', ?)`,
      [
        Number(facilityId),
        donorNo,
        String(fullName).trim().slice(0, 150),
        String(dateOfBirth).slice(0, 10),
        sex,
        String(phone).trim().slice(0, 40),
        email || null,
        nationalIdRef || null,
        bloodGroup,
        rhFactor,
        actorId,
      ]
    );
    await logAuditEvent({ userId: actorId, action: 'create', tableName: 'blood_donors', recordId: ins.insertId, newValue: { donor_no: donorNo }, ...requestMeta }, conn);
    const [[created]] = await conn.execute(`SELECT * FROM blood_donors WHERE id = ?`, [ins.insertId]);
    return created;
  });
}

async function recordDonorScreening({ donorId, hemoglobinGDl = null, weightKg = null, bpSystolic = null, bpDiastolic = null, pulseBpm = null, temperatureC = null, outcome, deferralReason = null, deferralUntil = null, permanentDeferral = false, actorId, facilityIds = null, requestMeta = {} }) {
  if (!['eligible', 'deferred'].includes(outcome)) {
    throw new AppError(400, 'outcome must be eligible or deferred.', 'VALIDATION_ERROR');
  }
  if (outcome === 'deferred' && (!deferralReason || !String(deferralReason).trim())) {
    throw new AppError(400, 'deferral_reason is required when deferring a donor.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [[donor]] = await conn.execute(`SELECT * FROM blood_donors WHERE id = ? FOR UPDATE`, [Number(donorId)]);
    if (!donor) throw new AppError(404, 'Donor not found.', 'NOT_FOUND');
    checkFacilityAccess(facilityIds, donor.facility_id);

    const [ins] = await conn.execute(
      `INSERT INTO blood_donor_screenings
         (donor_id, facility_id, hemoglobin_g_dl, weight_kg, bp_systolic, bp_diastolic, pulse_bpm, temperature_c, outcome, deferral_reason, screened_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [donor.id, donor.facility_id, hemoglobinGDl, weightKg, bpSystolic, bpDiastolic, pulseBpm, temperatureC, outcome, deferralReason || null, actorId]
    );

    const nextElig = outcome === 'eligible' ? 'eligible' : permanentDeferral ? 'permanently_deferred' : 'temporarily_deferred';
    await conn.execute(
      `UPDATE blood_donors SET eligibility_status = ?, deferral_reason = ?, deferral_until = ? WHERE id = ?`,
      [nextElig, outcome === 'deferred' ? deferralReason : null, outcome === 'deferred' && !permanentDeferral ? (deferralUntil || null) : null, donor.id]
    );
    await logAuditEvent({ userId: actorId, action: 'create', tableName: 'blood_donor_screenings', recordId: ins.insertId, newValue: { donor_id: donor.id, outcome, eligibility_status: nextElig }, ...requestMeta }, conn);
    const [[updated]] = await conn.execute(`SELECT * FROM blood_donors WHERE id = ?`, [donor.id]);
    return updated;
  });
}

async function reviewDonorDeferral({ donorId, eligibilityStatus, reason, actorId, facilityIds = null, requestMeta = {} }) {
  if (!['eligible', 'temporarily_deferred', 'permanently_deferred'].includes(eligibilityStatus)) {
    throw new AppError(400, 'Invalid eligibility_status.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [[donor]] = await conn.execute(`SELECT * FROM blood_donors WHERE id = ? FOR UPDATE`, [Number(donorId)]);
    if (!donor) throw new AppError(404, 'Donor not found.', 'NOT_FOUND');
    checkFacilityAccess(facilityIds, donor.facility_id);
    if (Number(donor.created_by) === Number(actorId) && eligibilityStatus === 'eligible' && donor.eligibility_status !== 'eligible') {
      throw new AppError(403, 'Segregation of duties: original registrar cannot self-clear donor deferral.', 'SELF_APPROVAL_BLOCKED');
    }
    await conn.execute(
      `UPDATE blood_donors SET eligibility_status = ?, deferral_reason = ?, reviewed_by = ?, reviewed_at = NOW() WHERE id = ?`,
      [eligibilityStatus, reason || null, actorId, donor.id]
    );
    await logAuditEvent({ userId: actorId, action: 'update', tableName: 'blood_donors', recordId: donor.id, newValue: { eligibility_status: eligibilityStatus, reason }, ...requestMeta }, conn);
    const [[updated]] = await conn.execute(`SELECT * FROM blood_donors WHERE id = ?`, [donor.id]);
    return updated;
  });
}

// C. Storage & Temperature Monitoring
async function listStorageUnits({ facilityIds = null } = {}) {
  const params = [];
  let where = '1=1';
  if (Array.isArray(facilityIds) && facilityIds.length > 0) {
    where += ` AND facility_id IN (${facilityIds.map(() => '?').join(',')})`;
    params.push(...facilityIds);
  }
  const [rows] = await pool.execute(`SELECT * FROM blood_storage_units WHERE ${where} ORDER BY id ASC`, params);
  return rows;
}

async function createStorageUnit({ facilityId, unitCode, name, storageType = 'refrigerator', minTempC, maxTempC, iotSensorId = null, actorId, requestMeta = {} }) {
  if (!facilityId || !unitCode || !name || minTempC === undefined || maxTempC === undefined) {
    throw new AppError(400, 'facility_id, unit_code, name, min_temp_c, and max_temp_c are required.', 'VALIDATION_ERROR');
  }
  if (Number(minTempC) >= Number(maxTempC)) {
    throw new AppError(400, 'min_temp_c must be less than max_temp_c.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [ins] = await conn.execute(
      `INSERT INTO blood_storage_units (facility_id, unit_code, name, storage_type, min_temp_c, max_temp_c, iot_sensor_id, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [Number(facilityId), String(unitCode).trim(), String(name).trim(), storageType, Number(minTempC), Number(maxTempC), iotSensorId || null, actorId]
    );
    await logAuditEvent({ userId: actorId, action: 'create', tableName: 'blood_storage_units', recordId: ins.insertId, newValue: { unit_code: unitCode, min_temp_c: minTempC, max_temp_c: maxTempC }, ...requestMeta }, conn);
    const [[row]] = await conn.execute(`SELECT * FROM blood_storage_units WHERE id = ?`, [ins.insertId]);
    return row;
  });
}

async function recordStorageTemperature({ storageUnitId, temperatureC, source = 'manual', notes = null, actorId, facilityIds = null, requestMeta = {} }) {
  if (temperatureC === undefined || temperatureC === null || Number.isNaN(Number(temperatureC))) {
    throw new AppError(400, 'Valid temperature_c is required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [[unit]] = await conn.execute(`SELECT * FROM blood_storage_units WHERE id = ? FOR UPDATE`, [Number(storageUnitId)]);
    if (!unit) throw new AppError(404, 'Storage unit not found.', 'NOT_FOUND');
    checkFacilityAccess(facilityIds, unit.facility_id);

    const temp = Number(temperatureC);
    const outOfRange = temp < Number(unit.min_temp_c) || temp > Number(unit.max_temp_c) ? 1 : 0;

    const [ins] = await conn.execute(
      `INSERT INTO blood_storage_temp_logs (storage_unit_id, facility_id, temperature_c, source, is_out_of_range, notes, recorded_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [unit.id, unit.facility_id, temp, source, outOfRange, notes || null, actorId]
    );
    await conn.execute(`UPDATE blood_storage_units SET current_temp_c = ?, last_reading_at = NOW() WHERE id = ?`, [temp, unit.id]);

    if (outOfRange) {
      await conn.execute(
        `INSERT INTO operational_alerts
           (facility_id, alert_type, severity, source_table, source_id, source_key, status, title, description, assigned_role)
         VALUES (?, 'blood_storage_excursion', 'critical', 'blood_storage_units', ?, ?, 'open', ?, ?, 'blood_bank_staff')`,
        [
          unit.facility_id,
          unit.id,
          `bb_temp:${unit.id}:${ins.insertId}`,
          `Blood Storage Excursion: ${unit.name}`,
          `Temperature ${temp}°C outside configured range (${unit.min_temp_c}°C to ${unit.max_temp_c}°C).`,
        ]
      );
    }

    await logAuditEvent({ userId: actorId, action: 'create', tableName: 'blood_storage_temp_logs', recordId: ins.insertId, newValue: { temperature_c: temp, out_of_range: Boolean(outOfRange) }, ...requestMeta }, conn);
    const [[logRow]] = await conn.execute(`SELECT * FROM blood_storage_temp_logs WHERE id = ?`, [ins.insertId]);
    return { ...logRow, alert_triggered: Boolean(outOfRange) };
  });
}

// D. Collection, Testing & Release
async function listBloodUnits({ facilityIds = null, status = null, componentType = null, aboGroup = null } = {}) {
  const params = [];
  let where = '1=1';
  if (Array.isArray(facilityIds) && facilityIds.length > 0) {
    where += ` AND bu.facility_id IN (${facilityIds.map(() => '?').join(',')})`;
    params.push(...facilityIds);
  }
  if (status) {
    where += ' AND bu.status = ?';
    params.push(String(status));
  }
  if (componentType) {
    where += ' AND bu.component_type = ?';
    params.push(String(componentType));
  }
  if (aboGroup) {
    where += ' AND bu.abo_group = ?';
    params.push(String(aboGroup));
  }
  const [rows] = await pool.execute(
    `SELECT bu.*, DATE_FORMAT(bu.collection_date, '%Y-%m-%d') AS collection_date_str,
            DATE_FORMAT(bu.expiry_date, '%Y-%m-%d') AS expiry_date_str,
            d.donor_no, d.full_name AS donor_name, s.name AS storage_name
     FROM blood_units bu
     JOIN blood_donors d ON d.id = bu.donor_id
     LEFT JOIN blood_storage_units s ON s.id = bu.storage_unit_id
     WHERE ${where}
     ORDER BY bu.expiry_date ASC, bu.id DESC`,
    params
  );
  return rows;
}

async function collectBloodUnit({ donorId, facilityId, collectionDate = null, collectionSite = null, donationType = 'whole_blood', componentType = 'whole_blood', volumeMl = 450, storageUnitId = null, expiryDate, actorId, facilityIds = null, requestMeta = {} }) {
  if (!donorId || !expiryDate) {
    throw new AppError(400, 'donor_id and expiry_date are required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [[donor]] = await conn.execute(`SELECT * FROM blood_donors WHERE id = ? FOR UPDATE`, [Number(donorId)]);
    if (!donor) throw new AppError(404, 'Donor not found.', 'NOT_FOUND');
    const effFac = Number(facilityId || donor.facility_id);
    checkFacilityAccess(facilityIds, effFac);
    if (Number(donor.facility_id) !== effFac) {
      throw new AppError(403, 'Donor belongs to a different facility.', 'FORBIDDEN');
    }
    if (Number(donor.consent_signed) !== 1) {
      throw new AppError(409, 'Donor consent is not signed.', 'CONSENT_REQUIRED');
    }
    if (donor.eligibility_status !== 'eligible') {
      throw new AppError(409, `Donor is ${donor.eligibility_status} and cannot donate.`, 'DONOR_INELIGIBLE');
    }

    const unitNo = genCode('BBU');
    const qrToken = crypto.createHash('sha256').update(`${unitNo}|${donor.id}|${effFac}`).digest('hex').slice(0, 32);
    const [ins] = await conn.execute(
      `INSERT INTO blood_units
         (facility_id, unit_no, qr_token, donor_id, collection_date, collection_site, donation_type, component_type,
          volume_ml, abo_group, rh_factor, storage_unit_id, expiry_date, status, collected_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'collected_quarantine', ?)`,
      [
        effFac,
        unitNo,
        qrToken,
        donor.id,
        collectionDate ? String(collectionDate).slice(0, 10) : todayIso(),
        collectionSite || null,
        donationType,
        componentType,
        Math.max(50, Number(volumeMl) || 450),
        donor.blood_group || 'unknown',
        donor.rh_factor || 'unknown',
        storageUnitId ? Number(storageUnitId) : null,
        String(expiryDate).slice(0, 10),
        actorId,
      ]
    );
    await logAuditEvent({ userId: actorId, action: 'create', tableName: 'blood_units', recordId: ins.insertId, newValue: { unit_no: unitNo, donor_id: donor.id }, ...requestMeta }, conn);
    const [[created]] = await conn.execute(`SELECT * FROM blood_units WHERE id = ?`, [ins.insertId]);
    return created;
  });
}

async function recordUnitTest({ bloodUnitId, testCategory, testName, result, aboResult = null, rhResult = null, notes = null, actorId, facilityIds = null, requestMeta = {} }) {
  if (!['abo_rh_grouping', 'infectious_screening', 'confirmatory'].includes(testCategory)) {
    throw new AppError(400, 'Invalid test_category.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [[unit]] = await conn.execute(`SELECT * FROM blood_units WHERE id = ? FOR UPDATE`, [Number(bloodUnitId)]);
    if (!unit) throw new AppError(404, 'Blood unit not found.', 'NOT_FOUND');
    checkFacilityAccess(facilityIds, unit.facility_id);

    const [ins] = await conn.execute(
      `INSERT INTO blood_unit_tests
         (blood_unit_id, facility_id, test_category, test_name, result, abo_result, rh_result, notes, performed_by, verified_by, verified_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
      [unit.id, unit.facility_id, testCategory, String(testName).trim(), result, aboResult, rhResult, notes || null, actorId, actorId]
    );

    if (testCategory === 'abo_rh_grouping' && aboResult && rhResult) {
      await conn.execute(`UPDATE blood_units SET abo_group = ?, rh_factor = ? WHERE id = ?`, [aboResult, rhResult, unit.id]);
    }

    if (['reactive', 'positive', 'inconclusive'].includes(result)) {
      await conn.execute(
        `UPDATE blood_units SET status = 'collected_quarantine', quarantine_reason = ? WHERE id = ?`,
        [`${testName}: ${result}`, unit.id]
      );
    } else if (unit.status === 'collected_quarantine') {
      await conn.execute(`UPDATE blood_units SET status = 'under_testing' WHERE id = ?`, [unit.id]);
    }

    await logAuditEvent({ userId: actorId, action: 'create', tableName: 'blood_unit_tests', recordId: ins.insertId, newValue: { blood_unit_id: unit.id, test_name: testName, result }, ...requestMeta }, conn);
    const [[row]] = await conn.execute(`SELECT * FROM blood_unit_tests WHERE id = ?`, [ins.insertId]);
    return row;
  });
}

async function validateAndReleaseUnit({ bloodUnitId, actorId, facilityIds = null, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [[unit]] = await conn.execute(`SELECT * FROM blood_units WHERE id = ? FOR UPDATE`, [Number(bloodUnitId)]);
    if (!unit) throw new AppError(404, 'Blood unit not found.', 'NOT_FOUND');
    checkFacilityAccess(facilityIds, unit.facility_id);

    if (Number(unit.collected_by) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: collector cannot validate and release own blood unit.', 'SELF_APPROVAL_BLOCKED');
    }

    // Fail-closed protocol check
    const [[protocol]] = await conn.execute(
      `SELECT * FROM blood_bank_protocols WHERE facility_id = ? AND is_approved = 1 ORDER BY id DESC LIMIT 1`,
      [unit.facility_id]
    );
    if (!protocol) {
      throw new AppError(409, 'No approved blood bank clinical protocol is configured for this facility.', 'PROTOCOL_NOT_CONFIGURED');
    }

    const expStr = unit.expiry_date instanceof Date ? unit.expiry_date.toISOString().slice(0, 10) : String(unit.expiry_date).slice(0, 10);
    if (expStr < todayIso()) {
      await conn.execute(`UPDATE blood_units SET status = 'expired' WHERE id = ?`, [unit.id]);
      throw new AppError(409, 'Cannot release an expired blood unit.', 'UNIT_EXPIRED');
    }

    if (unit.abo_group === 'unknown' || unit.rh_factor === 'unknown') {
      throw new AppError(409, 'ABO/Rh grouping must be confirmed before release.', 'MISSING_GROUPING');
    }

    const [tests] = await conn.execute(`SELECT * FROM blood_unit_tests WHERE blood_unit_id = ?`, [unit.id]);
    const badTest = tests.find((t) => ['reactive', 'positive', 'inconclusive', 'pending'].includes(t.result));
    if (badTest) {
      throw new AppError(409, `Unit blocked by test "${badTest.test_name}" (${badTest.result}).`, 'SCREENING_FAILED');
    }

    const requiredTests = JSON.parse(protocol.required_screening_tests_json || '[]');
    for (const reqName of requiredTests) {
      const passed = tests.some(
        (t) => t.test_name.toLowerCase() === String(reqName).toLowerCase() && ['negative', 'non_reactive', 'confirmed'].includes(t.result)
      );
      if (!passed) {
        throw new AppError(409, `Mandatory screening test "${reqName}" is missing or unverified.`, 'MISSING_MANDATORY_SCREENING');
      }
    }

    await conn.execute(
      `UPDATE blood_units SET status = 'available', validated_by = ?, validated_at = NOW(), quarantine_reason = NULL WHERE id = ?`,
      [actorId, unit.id]
    );
    await logAuditEvent({ userId: actorId, action: 'update', tableName: 'blood_units', recordId: unit.id, newValue: { status: 'available' }, ...requestMeta }, conn);
    const [[updated]] = await conn.execute(`SELECT * FROM blood_units WHERE id = ?`, [unit.id]);
    return updated;
  });
}

// E. Blood Requests, Crossmatch & Reservation
async function listBloodRequests({ facilityIds = null, status = null } = {}) {
  const params = [];
  let where = '1=1';
  if (Array.isArray(facilityIds) && facilityIds.length > 0) {
    where += ` AND r.facility_id IN (${facilityIds.map(() => '?').join(',')})`;
    params.push(...facilityIds);
  }
  if (status) {
    where += ' AND r.status = ?';
    params.push(String(status));
  }
  const [rows] = await pool.execute(
    `SELECT r.*, p.patient_no, p.full_name AS patient_name, p.blood_group AS patient_blood_group,
            u.full_name AS requested_by_name
     FROM blood_requests r
     JOIN patients p ON p.id = r.patient_id
     LEFT JOIN users u ON u.id = r.requested_by
     WHERE ${where}
     ORDER BY FIELD(r.priority, 'emergency', 'urgent', 'routine'), r.created_at DESC`,
    params
  );
  return rows;
}

async function createBloodRequest({ facilityId, patientId, visitId, admissionId = null, departmentId = null, clinicalIndication, requestedComponent, requestedAbo = 'any', requestedRh = 'any', quantityUnits = 1, priority = 'routine', emergencyOverrideReason = null, actorId, facilityIds = null, requestMeta = {} }) {
  if (!patientId || !visitId || !clinicalIndication || !requestedComponent) {
    throw new AppError(400, 'patient_id, visit_id, clinical_indication, and requested_component are required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [[visit]] = await conn.execute(`SELECT id, patient_id, facility_id FROM visits WHERE id = ?`, [Number(visitId)]);
    if (!visit || Number(visit.patient_id) !== Number(patientId)) {
      throw new AppError(404, 'Patient visit not found.', 'NOT_FOUND');
    }
    const effFac = Number(facilityId || visit.facility_id);
    checkFacilityAccess(facilityIds, effFac);
    if (Number(visit.facility_id) !== effFac) {
      throw new AppError(403, 'Visit belongs to a different facility.', 'FORBIDDEN');
    }

    const requestNo = genCode('BREQ');
    const [ins] = await conn.execute(
      `INSERT INTO blood_requests
         (request_no, facility_id, patient_id, visit_id, admission_id, department_id, clinical_indication,
          requested_component, requested_abo, requested_rh, quantity_units, priority, emergency_override_reason, status, requested_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'submitted', ?)`,
      [
        requestNo,
        effFac,
        Number(patientId),
        Number(visitId),
        admissionId ? Number(admissionId) : null,
        departmentId ? Number(departmentId) : null,
        String(clinicalIndication).trim(),
        requestedComponent,
        requestedAbo,
        requestedRh,
        Math.max(1, Number(quantityUnits) || 1),
        priority,
        emergencyOverrideReason || null,
        actorId,
      ]
    );
    await logAuditEvent({ userId: actorId, action: 'create', tableName: 'blood_requests', recordId: ins.insertId, newValue: { request_no: requestNo, priority }, ...requestMeta }, conn);
    const [[created]] = await conn.execute(`SELECT * FROM blood_requests WHERE id = ?`, [ins.insertId]);
    return created;
  });
}

async function recordCrossmatchAndReserve({ requestId, bloodUnitId, patientSampleRef, method = 'serologic_crossmatch', compatibilityResult, reserve = true, notes = null, actorId, facilityIds = null, requestMeta = {} }) {
  if (!['compatible', 'incompatible'].includes(compatibilityResult)) {
    throw new AppError(400, 'compatibility_result must be compatible or incompatible.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [[reqRow]] = await conn.execute(`SELECT * FROM blood_requests WHERE id = ? FOR UPDATE`, [Number(requestId)]);
    if (!reqRow) throw new AppError(404, 'Blood request not found.', 'NOT_FOUND');
    checkFacilityAccess(facilityIds, reqRow.facility_id);

    const [[unit]] = await conn.execute(`SELECT * FROM blood_units WHERE id = ? FOR UPDATE`, [Number(bloodUnitId)]);
    if (!unit) throw new AppError(404, 'Blood unit not found.', 'NOT_FOUND');
    if (Number(unit.facility_id) !== Number(reqRow.facility_id)) {
      throw new AppError(403, 'Cross-facility blood unit allocation is prohibited.', 'FORBIDDEN');
    }

    const expStr = unit.expiry_date instanceof Date ? unit.expiry_date.toISOString().slice(0, 10) : String(unit.expiry_date).slice(0, 10);
    if (expStr < todayIso()) throw new AppError(409, 'Blood unit is expired.', 'UNIT_EXPIRED');
    if (unit.status !== 'available') {
      throw new AppError(409, `Blood unit status is "${unit.status}" and is not available for crossmatch/reservation.`, 'UNIT_NOT_AVAILABLE');
    }

    const [existingRes] = await conn.execute(`SELECT id FROM blood_crossmatches WHERE blood_unit_id = ? AND is_reserved = 1`, [unit.id]);
    if (existingRes.length > 0) {
      throw new AppError(409, 'Blood unit is already reserved for another request.', 'UNIT_ALREADY_RESERVED');
    }

    const shouldReserve = compatibilityResult === 'compatible' && Boolean(reserve);
    const [ins] = await conn.execute(
      `INSERT INTO blood_crossmatches
         (request_id, blood_unit_id, facility_id, patient_id, patient_sample_ref, method, compatibility_result,
          is_reserved, reserved_at, tested_by, verified_by, verified_at, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)`,
      [
        reqRow.id,
        unit.id,
        reqRow.facility_id,
        reqRow.patient_id,
        String(patientSampleRef).trim(),
        method,
        compatibilityResult,
        shouldReserve ? 1 : 0,
        shouldReserve ? new Date() : null,
        actorId,
        actorId,
        notes || null,
      ]
    );

    if (shouldReserve) {
      await conn.execute(`UPDATE blood_units SET status = 'reserved' WHERE id = ?`, [unit.id]);
      await conn.execute(`UPDATE blood_requests SET status = 'reserved' WHERE id = ? AND status IN ('submitted','pending_approval','under_testing')`, [reqRow.id]);
    } else if (compatibilityResult === 'incompatible') {
      await conn.execute(`UPDATE blood_requests SET status = 'under_testing' WHERE id = ? AND status = 'submitted'`, [reqRow.id]);
    }

    await logAuditEvent({ userId: actorId, action: 'create', tableName: 'blood_crossmatches', recordId: ins.insertId, newValue: { request_id: reqRow.id, blood_unit_id: unit.id, compatibility_result: compatibilityResult, reserved: shouldReserve }, ...requestMeta }, conn);
    const [[row]] = await conn.execute(`SELECT * FROM blood_crossmatches WHERE id = ?`, [ins.insertId]);
    return row;
  });
}

// F. Issue, Handover, Return, Transfusion, Recall & Disposal
async function issueBloodUnit({ requestId, bloodUnitId, transportCondition = 'Validated cold box (2-6°C)', emergencyRelease = false, emergencyReason = null, actorId, facilityIds = null, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [[reqRow]] = await conn.execute(`SELECT * FROM blood_requests WHERE id = ? FOR UPDATE`, [Number(requestId)]);
    if (!reqRow) throw new AppError(404, 'Blood request not found.', 'NOT_FOUND');
    checkFacilityAccess(facilityIds, reqRow.facility_id);

    const [[unit]] = await conn.execute(`SELECT * FROM blood_units WHERE id = ? FOR UPDATE`, [Number(bloodUnitId)]);
    if (!unit) throw new AppError(404, 'Blood unit not found.', 'NOT_FOUND');
    if (Number(unit.facility_id) !== Number(reqRow.facility_id)) {
      throw new AppError(403, 'Cross-facility unit issue is prohibited.', 'FORBIDDEN');
    }

    const expStr = unit.expiry_date instanceof Date ? unit.expiry_date.toISOString().slice(0, 10) : String(unit.expiry_date).slice(0, 10);
    if (expStr < todayIso()) throw new AppError(409, 'Cannot issue expired blood unit.', 'UNIT_EXPIRED');
    if (['collected_quarantine', 'under_testing', 'issued', 'transfused', 'returned_quarantine', 'expired', 'recalled', 'discarded'].includes(unit.status)) {
      throw new AppError(409, `Blood unit cannot be issued from status "${unit.status}".`, 'UNIT_NOT_ISSUABLE');
    }

    let crossmatchId = null;
    if (emergencyRelease) {
      const [[protocol]] = await conn.execute(`SELECT * FROM blood_bank_protocols WHERE facility_id = ? AND is_approved = 1 ORDER BY id DESC LIMIT 1`, [reqRow.facility_id]);
      if (!protocol || Number(protocol.allow_emergency_release) !== 1) {
        throw new AppError(409, 'Emergency uncrossmatched release is not enabled by an approved facility protocol.', 'EMERGENCY_POLICY_BLOCKED');
      }
      if (!emergencyReason || !String(emergencyReason).trim()) {
        throw new AppError(400, 'emergency_reason is required for emergency blood release.', 'VALIDATION_ERROR');
      }
    } else {
      const [[cm]] = await conn.execute(
        `SELECT * FROM blood_crossmatches WHERE request_id = ? AND blood_unit_id = ? AND compatibility_result = 'compatible' LIMIT 1`,
        [reqRow.id, unit.id]
      );
      if (!cm) {
        throw new AppError(409, 'Compatible crossmatch is required before routine blood issue.', 'CROSSMATCH_REQUIRED');
      }
      crossmatchId = cm.id;
    }

    const issueNo = genCode('BISS');
    let ins;
    try {
      [ins] = await conn.execute(
        `INSERT INTO blood_issues
           (issue_no, request_id, blood_unit_id, crossmatch_id, facility_id, patient_id, issued_by, transport_condition,
            is_emergency_release, emergency_clinician_id, emergency_reason, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'issued')`,
        [
          issueNo,
          reqRow.id,
          unit.id,
          crossmatchId,
          reqRow.facility_id,
          reqRow.patient_id,
          actorId,
          transportCondition,
          emergencyRelease ? 1 : 0,
          emergencyRelease ? actorId : null,
          emergencyRelease ? String(emergencyReason).trim() : null,
        ]
      );
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY') {
        throw new AppError(409, 'This blood unit has already been issued.', 'DUPLICATE_ISSUE');
      }
      throw err;
    }

    await conn.execute(`UPDATE blood_units SET status = 'issued' WHERE id = ?`, [unit.id]);
    const nextFulfilled = Number(reqRow.fulfilled_units || 0) + 1;
    const nextReqStatus = nextFulfilled >= Number(reqRow.quantity_units) ? 'fulfilled' : 'partially_fulfilled';
    await conn.execute(`UPDATE blood_requests SET fulfilled_units = ?, status = ? WHERE id = ?`, [nextFulfilled, nextReqStatus, reqRow.id]);

    await logAuditEvent({ userId: actorId, action: 'create', tableName: 'blood_issues', recordId: ins.insertId, newValue: { issue_no: issueNo, blood_unit_id: unit.id, emergency_release: Boolean(emergencyRelease) }, ...requestMeta }, conn);
    const [[created]] = await conn.execute(`SELECT * FROM blood_issues WHERE id = ?`, [ins.insertId]);
    return created;
  });
}

async function returnUnusedUnit({ issueId, reason, actorId, facilityIds = null, requestMeta = {} }) {
  if (!reason || !String(reason).trim()) throw new AppError(400, 'reason is required.', 'VALIDATION_ERROR');
  return withTransaction(async (conn) => {
    const [[iss]] = await conn.execute(`SELECT * FROM blood_issues WHERE id = ? FOR UPDATE`, [Number(issueId)]);
    if (!iss) throw new AppError(404, 'Blood issue not found.', 'NOT_FOUND');
    checkFacilityAccess(facilityIds, iss.facility_id);
    if (iss.status !== 'issued') throw new AppError(409, `Cannot return unit from issue status "${iss.status}".`, 'INVALID_STATUS_TRANSITION');

    await conn.execute(`UPDATE blood_issues SET status = 'returned_unused' WHERE id = ?`, [iss.id]);
    await conn.execute(`UPDATE blood_units SET status = 'returned_quarantine', quarantine_reason = ? WHERE id = ?`, [String(reason).trim(), iss.blood_unit_id]);
    await logAuditEvent({ userId: actorId, action: 'update', tableName: 'blood_units', recordId: iss.blood_unit_id, newValue: { status: 'returned_quarantine', reason }, ...requestMeta }, conn);
    const [[unit]] = await conn.execute(`SELECT * FROM blood_units WHERE id = ?`, [iss.blood_unit_id]);
    return unit;
  });
}

async function recordTransfusion({ issueId, outcome = 'completed', preVitals = null, postVitals = null, adverseReaction = false, reactionSeverity = 'none', reactionNotes = null, interventionNotes = null, actorId, facilityIds = null, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [[iss]] = await conn.execute(`SELECT * FROM blood_issues WHERE id = ? FOR UPDATE`, [Number(issueId)]);
    if (!iss) throw new AppError(404, 'Blood issue not found.', 'NOT_FOUND');
    checkFacilityAccess(facilityIds, iss.facility_id);
    const [[reqRow]] = await conn.execute(`SELECT visit_id FROM blood_requests WHERE id = ?`, [iss.request_id]);

    const [ins] = await conn.execute(
      `INSERT INTO blood_transfusions
         (issue_id, blood_unit_id, patient_id, visit_id, facility_id, started_at, ended_at, outcome,
          pre_vitals_json, post_vitals_json, adverse_reaction, reaction_severity, reaction_notes, intervention_notes, administered_by)
       VALUES (?, ?, ?, ?, ?, NOW(), NOW(), ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        iss.id,
        iss.blood_unit_id,
        iss.patient_id,
        reqRow.visit_id,
        iss.facility_id,
        outcome,
        preVitals ? JSON.stringify(preVitals) : null,
        postVitals ? JSON.stringify(postVitals) : null,
        adverseReaction ? 1 : 0,
        adverseReaction ? reactionSeverity : 'none',
        reactionNotes || null,
        interventionNotes || null,
        actorId,
      ]
    );

    await conn.execute(`UPDATE blood_issues SET status = 'transfused', received_by = COALESCE(received_by, ?), received_at = COALESCE(received_at, NOW()) WHERE id = ?`, [actorId, iss.id]);
    await conn.execute(`UPDATE blood_units SET status = 'transfused' WHERE id = ?`, [iss.blood_unit_id]);

    if (adverseReaction) {
      await conn.execute(
        `INSERT INTO operational_alerts
           (facility_id, alert_type, severity, source_table, source_id, source_key, status, title, description, assigned_role)
         VALUES (?, 'transfusion_reaction', 'critical', 'blood_transfusions', ?, ?, 'open', ?, ?, 'clinical_director')`,
        [
          iss.facility_id,
          ins.insertId,
          `bb_rxn:${ins.insertId}`,
          `Adverse Transfusion Reaction (${reactionSeverity})`,
          reactionNotes || 'Suspected transfusion reaction recorded.',
        ]
      );
    }

    await logAuditEvent({ userId: actorId, action: 'create', tableName: 'blood_transfusions', recordId: ins.insertId, newValue: { blood_unit_id: iss.blood_unit_id, outcome, adverse_reaction: Boolean(adverseReaction) }, ...requestMeta }, conn);
    const [[row]] = await conn.execute(`SELECT * FROM blood_transfusions WHERE id = ?`, [ins.insertId]);
    return row;
  });
}

async function initiateRecall({ bloodUnitId, recallReason, severity = 'high', actorId, facilityIds = null, requestMeta = {} }) {
  if (!recallReason || !String(recallReason).trim()) throw new AppError(400, 'recall_reason is required.', 'VALIDATION_ERROR');
  return withTransaction(async (conn) => {
    const [[unit]] = await conn.execute(`SELECT * FROM blood_units WHERE id = ? FOR UPDATE`, [Number(bloodUnitId)]);
    if (!unit) throw new AppError(404, 'Blood unit not found.', 'NOT_FOUND');
    checkFacilityAccess(facilityIds, unit.facility_id);

    const recallNo = genCode('BREC');
    const [ins] = await conn.execute(
      `INSERT INTO blood_recalls (recall_no, facility_id, blood_unit_id, recall_reason, severity, status, initiated_by)
       VALUES (?, ?, ?, ?, ?, 'open', ?)`,
      [recallNo, unit.facility_id, unit.id, String(recallReason).trim(), severity, actorId]
    );
    await conn.execute(`UPDATE blood_units SET status = 'recalled', quarantine_reason = ? WHERE id = ?`, [String(recallReason).trim(), unit.id]);
    await logAuditEvent({ userId: actorId, action: 'create', tableName: 'blood_recalls', recordId: ins.insertId, newValue: { recall_no: recallNo, blood_unit_id: unit.id }, ...requestMeta }, conn);
    const [[created]] = await conn.execute(`SELECT * FROM blood_recalls WHERE id = ?`, [ins.insertId]);
    return created;
  });
}

async function disposeBloodUnit({ bloodUnitId, disposalReason, actorId, facilityIds = null, requestMeta = {} }) {
  if (!disposalReason || !String(disposalReason).trim()) throw new AppError(400, 'disposal_reason is required.', 'VALIDATION_ERROR');
  return withTransaction(async (conn) => {
    const [[unit]] = await conn.execute(`SELECT * FROM blood_units WHERE id = ? FOR UPDATE`, [Number(bloodUnitId)]);
    if (!unit) throw new AppError(404, 'Blood unit not found.', 'NOT_FOUND');
    checkFacilityAccess(facilityIds, unit.facility_id);
    if (Number(unit.collected_by) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: collector cannot authorize disposal of own blood unit.', 'SELF_APPROVAL_BLOCKED');
    }
    if (['issued', 'transfused', 'discarded'].includes(unit.status)) {
      throw new AppError(409, `Cannot dispose unit in status "${unit.status}".`, 'INVALID_STATUS_TRANSITION');
    }
    await conn.execute(
      `UPDATE blood_units SET status = 'discarded', disposal_reason = ?, disposed_by = ?, disposed_at = NOW() WHERE id = ?`,
      [String(disposalReason).trim(), actorId, unit.id]
    );
    await logAuditEvent({ userId: actorId, action: 'update', tableName: 'blood_units', recordId: unit.id, newValue: { status: 'discarded', disposal_reason: disposalReason }, ...requestMeta }, conn);
    const [[updated]] = await conn.execute(`SELECT * FROM blood_units WHERE id = ?`, [unit.id]);
    return updated;
  });
}

async function getUnitTraceability({ bloodUnitId, facilityIds = null }) {
  const [[unit]] = await pool.execute(
    `SELECT bu.*, d.donor_no, d.full_name AS donor_name, d.phone AS donor_phone
     FROM blood_units bu JOIN blood_donors d ON d.id = bu.donor_id WHERE bu.id = ?`,
    [Number(bloodUnitId)]
  );
  if (!unit) throw new AppError(404, 'Blood unit not found.', 'NOT_FOUND');
  checkFacilityAccess(facilityIds, unit.facility_id);
  const [tests] = await pool.execute(`SELECT * FROM blood_unit_tests WHERE blood_unit_id = ? ORDER BY id ASC`, [unit.id]);
  const [crossmatches] = await pool.execute(`SELECT * FROM blood_crossmatches WHERE blood_unit_id = ? ORDER BY id ASC`, [unit.id]);
  const [issues] = await pool.execute(`SELECT bi.*, p.patient_no, p.full_name AS patient_name FROM blood_issues bi JOIN patients p ON p.id = bi.patient_id WHERE bi.blood_unit_id = ?`, [unit.id]);
  const [transfusions] = await pool.execute(`SELECT * FROM blood_transfusions WHERE blood_unit_id = ?`, [unit.id]);
  const [recalls] = await pool.execute(`SELECT * FROM blood_recalls WHERE blood_unit_id = ?`, [unit.id]);
  return { unit, tests, crossmatches, issues, transfusions, recalls };
}

async function getBloodBankDashboard({ facilityIds = null } = {}) {
  const params = [];
  let where = '1=1';
  if (Array.isArray(facilityIds) && facilityIds.length > 0) {
    where += ` AND facility_id IN (${facilityIds.map(() => '?').join(',')})`;
    params.push(...facilityIds);
  }
  const [[unitsSummary]] = await pool.execute(
    `SELECT COUNT(*) AS total_units,
            SUM(CASE WHEN status = 'available' THEN 1 ELSE 0 END) AS available_units,
            SUM(CASE WHEN status IN ('collected_quarantine','under_testing','returned_quarantine') THEN 1 ELSE 0 END) AS quarantine_testing_units,
            SUM(CASE WHEN status = 'reserved' THEN 1 ELSE 0 END) AS reserved_units,
            SUM(CASE WHEN status = 'issued' THEN 1 ELSE 0 END) AS issued_units,
            SUM(CASE WHEN status = 'transfused' THEN 1 ELSE 0 END) AS transfused_units,
            SUM(CASE WHEN status = 'recalled' THEN 1 ELSE 0 END) AS recalled_units,
            SUM(CASE WHEN status = 'discarded' THEN 1 ELSE 0 END) AS discarded_units
     FROM blood_units WHERE ${where}`,
    params
  );
  const [byGroup] = await pool.execute(
    `SELECT abo_group, rh_factor, component_type, COUNT(*) AS available_count
     FROM blood_units WHERE ${where} AND status = 'available'
     GROUP BY abo_group, rh_factor, component_type`,
    params
  );
  const [[reqSummary]] = await pool.execute(
    `SELECT COUNT(*) AS total_requests,
            SUM(CASE WHEN status IN ('submitted','pending_approval','under_testing') THEN 1 ELSE 0 END) AS pending_requests,
            SUM(CASE WHEN priority = 'emergency' AND status NOT IN ('fulfilled','cancelled','rejected') THEN 1 ELSE 0 END) AS urgent_open_requests
     FROM blood_requests WHERE ${where}`,
    params
  );
  const [[rxnSummary]] = await pool.execute(
    `SELECT COUNT(*) AS total_transfusions,
            SUM(CASE WHEN adverse_reaction = 1 THEN 1 ELSE 0 END) AS adverse_reactions
     FROM blood_transfusions WHERE ${where}`,
    params
  );
  return { units: unitsSummary, available_by_group: byGroup, requests: reqSummary, transfusions: rxnSummary };
}

module.exports = {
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
  listBloodUnits,
  collectBloodUnit,
  recordUnitTest,
  validateAndReleaseUnit,
  listBloodRequests,
  createBloodRequest,
  recordCrossmatchAndReserve,
  issueBloodUnit,
  returnUnusedUnit,
  recordTransfusion,
  initiateRecall,
  disposeBloodUnit,
  getUnitTraceability,
  getBloodBankDashboard,
};
