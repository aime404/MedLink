const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const accountingService = require('./accounting.service');
const p8 = require('./facilityReadinessP8.service');

const STORE_TYPES = ['main', 'clinical', 'pharmacy', 'lab_reagent'];

const FACILITY_TYPES = ['hospital', 'clinic', 'health_center', 'hq'];
const OPERATING_STATUSES = ['open', 'restricted', 'emergency_only', 'closed'];
const LOCATION_TYPES = ['consultation_room', 'lab_section', 'imaging_room', 'pharmacy_location', 'operating_room', 'procedure_room', 'triage_station', 'other'];
const LOCATION_STATUSES = ['active', 'maintenance', 'closed'];
const BED_TYPES = ['standard', 'icu', 'pediatric', 'maternity', 'isolation', 'emergency'];
const BED_STATUSES = ['available', 'occupied', 'maintenance', 'reserved', 'cleaning'];

async function getFacilityProfile({ facilityId = null, scope = null } = {}) {
  const targetId = facilityId || scope?.effectiveFacilityId || null;
  if (targetId) {
    p8.assertFacilityAuthorized(scope, targetId);
    const [rows] = await pool.execute(`SELECT * FROM facilities WHERE id = ? LIMIT 1`, [Number(targetId)]);
    return { configured: rows.length > 0, facility: rows[0] || null };
  }
  const [rows] = await pool.execute(`SELECT * FROM facilities ORDER BY id ASC LIMIT 1`);
  return {
    configured: rows.length > 0,
    facility: rows[0] || null,
  };
}

async function upsertFacilityProfile({
  code,
  name,
  facilityType = 'hospital',
  registrationNo = null,
  phone = null,
  email = null,
  address = null,
  province = null,
  district = null,
  defaultTariffLevel = 1,
  operatingStatus = 'open',
  operatingHours = null,
  admissionDepositDays = undefined,
  admissionDepositServiceId = undefined,
  bedTransferServiceId = undefined,
  isActive = undefined,
  actorId,
}) {
  if (!code || !name || !FACILITY_TYPES.includes(facilityType)) {
    throw new AppError(400, 'code, name, and valid facility_type are required.', 'VALIDATION_ERROR');
  }
  const lvl = Number(defaultTariffLevel || 1);
  if (![1, 2, 3].includes(lvl)) {
    throw new AppError(400, 'default_tariff_level must be 1 (Primary), 2 (Secondary), or 3 (Tertiary).', 'VALIDATION_ERROR');
  }
  if (!OPERATING_STATUSES.includes(operatingStatus)) {
    throw new AppError(400, `operating_status must be one of: ${OPERATING_STATUSES.join(', ')}`, 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const [existing] = await conn.execute(`SELECT * FROM facilities ORDER BY id ASC LIMIT 1 FOR UPDATE`);
    const [dupCode] = await conn.execute(
      `SELECT id FROM facilities WHERE UPPER(code) = UPPER(?) ${existing.length > 0 ? 'AND id <> ?' : ''} LIMIT 1`,
      existing.length > 0 ? [String(code).trim(), existing[0].id] : [String(code).trim()]
    );
    if (dupCode.length > 0) {
      throw new AppError(409, 'Facility code already exists.', 'DUPLICATE_FACILITY_CODE');
    }
    let facId;
    if (existing.length === 0) {
      const [ins] = await conn.execute(
        `INSERT INTO facilities
         (code, name, facility_type, registration_no, phone, email, address, province, district, default_tariff_level, operating_status, operating_hours,
          admission_deposit_days, admission_deposit_service_id, bed_transfer_service_id, is_active, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        [
          String(code).trim().toUpperCase(),
          String(name).trim(),
          facilityType,
          registrationNo || null,
          phone || null,
          email || null,
          address || null,
          province || null,
          district || null,
          lvl,
          operatingStatus,
          operatingHours || null,
          admissionDepositDays !== undefined && admissionDepositDays !== null ? Number(admissionDepositDays) : null,
          admissionDepositServiceId !== undefined && admissionDepositServiceId !== null ? Number(admissionDepositServiceId) : null,
          bedTransferServiceId !== undefined && bedTransferServiceId !== null ? Number(bedTransferServiceId) : null,
          actorId,
        ]
      );
      facId = ins.insertId;
    } else {
      facId = existing[0].id;
      const nextDepDays = admissionDepositDays !== undefined
        ? (admissionDepositDays === null ? null : Number(admissionDepositDays))
        : existing[0].admission_deposit_days;
      const nextDepSvc = admissionDepositServiceId !== undefined
        ? (admissionDepositServiceId === null ? null : Number(admissionDepositServiceId))
        : existing[0].admission_deposit_service_id;
      const nextTrfSvc = bedTransferServiceId !== undefined
        ? (bedTransferServiceId === null ? null : Number(bedTransferServiceId))
        : existing[0].bed_transfer_service_id;
      const nextIsActive = isActive !== undefined ? (isActive ? 1 : 0) : existing[0].is_active;
      if (existing[0].is_active === 1 && nextIsActive === 0) {
        const [[actAdm]] = await conn.execute(`SELECT COUNT(*) AS cnt FROM admissions WHERE facility_id = ? AND status = 'admitted'`, [facId]);
        if (Number(actAdm.cnt || 0) > 0) {
          throw new AppError(409, 'Cannot deactivate facility while active inpatient admissions exist.', 'FACILITY_HAS_ACTIVE_ADMISSIONS');
        }
      }
      await conn.execute(
        `UPDATE facilities
         SET code = ?, name = ?, facility_type = ?, registration_no = ?, phone = ?, email = ?,
             address = ?, province = ?, district = ?, default_tariff_level = ?, operating_status = ?, operating_hours = ?,
             admission_deposit_days = ?, admission_deposit_service_id = ?, bed_transfer_service_id = ?, is_active = ?, updated_by = ?
         WHERE id = ?`,
        [
          String(code).trim().toUpperCase(),
          String(name).trim(),
          facilityType,
          registrationNo || null,
          phone || null,
          email || null,
          address || null,
          province || null,
          district || null,
          lvl,
          operatingStatus,
          operatingHours || null,
          nextDepDays,
          nextDepSvc,
          nextTrfSvc,
          nextIsActive,
          actorId,
          facId,
        ]
      );
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: existing.length === 0 ? 'create' : 'update',
        tableName: 'facilities',
        recordId: facId,
        oldValue: existing[0] || null,
        newValue: { code, name, facility_type: facilityType, default_tariff_level: lvl, operating_status: operatingStatus },
        reason: 'Facility configuration updated',
      },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM facilities WHERE id = ?`, [facId]);
    return { configured: true, facility: updated[0] };
  });
}

async function listLocations({ locationType = null, facilityId = null, scope = null } = {}) {
  const clauses = [];
  const params = [];
  if (locationType) {
    clauses.push('fl.location_type = ?');
    params.push(locationType);
  }
  if (facilityId) {
    p8.assertFacilityAuthorized(scope, facilityId);
    clauses.push('fl.facility_id = ?');
    params.push(Number(facilityId));
  } else if (scope && Array.isArray(scope.effectiveFacilityIds) && scope.effectiveFacilityIds.length > 0) {
    clauses.push(`fl.facility_id IN (${scope.effectiveFacilityIds.map(() => '?').join(',')})`);
    params.push(...scope.effectiveFacilityIds);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const [rows] = await pool.execute(
    `SELECT fl.*, d.name AS department_name
     FROM facility_locations fl
     LEFT JOIN departments d ON d.id = fl.department_id
     ${where}
     ORDER BY fl.location_type ASC, fl.name ASC`,
    params
  );
  return rows;
}

async function createLocation({
  locationCode,
  name,
  locationType,
  facilityId = null,
  departmentId = null,
  roomNumber = null,
  operationalStatus = 'active',
  capacity = 1,
  notes = null,
  equipmentRef = null,
  equipmentVerified = false,
  scope = null,
  actorId,
}) {
  if (!locationCode || !name || !LOCATION_TYPES.includes(locationType)) {
    throw new AppError(400, 'location_code, name, and valid location_type are required.', 'VALIDATION_ERROR');
  }
  if (!LOCATION_STATUSES.includes(operationalStatus)) {
    throw new AppError(400, `operational_status must be one of: ${LOCATION_STATUSES.join(', ')}`, 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [dup] = await conn.execute(`SELECT id FROM facility_locations WHERE location_code = ?`, [String(locationCode).trim().toUpperCase()]);
    if (dup.length > 0) {
      throw new AppError(409, 'A location with this code already exists.', 'DUPLICATE_LOCATION_CODE');
    }
    let resolvedFacId = facilityId ? Number(facilityId) : (scope?.effectiveFacilityId || null);
    if (departmentId && !resolvedFacId) {
      const [dRows] = await conn.execute(`SELECT facility_id FROM departments WHERE id = ?`, [Number(departmentId)]);
      if (dRows.length > 0 && dRows[0].facility_id) resolvedFacId = Number(dRows[0].facility_id);
    }
    if (resolvedFacId) p8.assertFacilityAuthorized(scope, resolvedFacId);
    const [ins] = await conn.execute(
      `INSERT INTO facility_locations
       (facility_id, location_code, name, location_type, department_id, room_number, operational_status, capacity, notes, equipment_ref, equipment_verified)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        resolvedFacId,
        String(locationCode).trim().toUpperCase(),
        String(name).trim(),
        locationType,
        departmentId || null,
        roomNumber || null,
        operationalStatus,
        Math.max(1, Number(capacity || 1)),
        notes || null,
        equipmentRef || null,
        equipmentVerified ? 1 : 0,
      ]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'facility_locations',
        recordId: ins.insertId,
        newValue: { location_code: locationCode, name, location_type: locationType },
        reason: 'Facility location created',
      },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM facility_locations WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function updateLocation(id, payload, actorId) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM facility_locations WHERE id = ? FOR UPDATE`, [id]);
    if (rows.length === 0) throw new AppError(404, 'Location not found.', 'LOCATION_NOT_FOUND');
    const cur = rows[0];
    const nextStatus = payload.operational_status || cur.operational_status;
    if (!LOCATION_STATUSES.includes(nextStatus)) {
      throw new AppError(400, `operational_status must be one of: ${LOCATION_STATUSES.join(', ')}`, 'VALIDATION_ERROR');
    }
    await conn.execute(
      `UPDATE facility_locations
       SET name = ?, department_id = ?, room_number = ?, operational_status = ?, capacity = ?, notes = ?, equipment_ref = ?, equipment_verified = ?
       WHERE id = ?`,
      [
        payload.name ? String(payload.name).trim() : cur.name,
        payload.department_id !== undefined ? payload.department_id : cur.department_id,
        payload.room_number !== undefined ? payload.room_number : cur.room_number,
        nextStatus,
        payload.capacity !== undefined ? Math.max(1, Number(payload.capacity)) : cur.capacity,
        payload.notes !== undefined ? payload.notes : cur.notes,
        payload.equipment_ref !== undefined ? payload.equipment_ref : cur.equipment_ref,
        payload.equipment_verified !== undefined ? (payload.equipment_verified ? 1 : 0) : cur.equipment_verified,
        id,
      ]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'facility_locations',
        recordId: id,
        oldValue: { operational_status: cur.operational_status, name: cur.name },
        newValue: { operational_status: nextStatus, name: payload.name || cur.name },
        reason: 'Facility location updated',
      },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM facility_locations WHERE id = ?`, [id]);
    return updated[0];
  });
}

async function listWards({ facilityId = null, scope = null } = {}) {
  const clauses = [];
  const params = [];
  if (facilityId) {
    p8.assertFacilityAuthorized(scope, facilityId);
    clauses.push('w.facility_id = ?');
    params.push(Number(facilityId));
  } else if (scope && Array.isArray(scope.effectiveFacilityIds) && scope.effectiveFacilityIds.length > 0) {
    clauses.push(`w.facility_id IN (${scope.effectiveFacilityIds.map(() => '?').join(',')})`);
    params.push(...scope.effectiveFacilityIds);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const [rows] = await pool.execute(
    `SELECT w.*, d.name AS department_name,
            (SELECT COUNT(*) FROM beds b WHERE b.ward_id = w.id) AS total_beds,
            (SELECT COUNT(*) FROM beds b WHERE b.ward_id = w.id AND b.status = 'available') AS available_beds,
            (SELECT COUNT(*) FROM beds b WHERE b.ward_id = w.id AND b.status = 'occupied') AS occupied_beds,
            (SELECT COUNT(*) FROM ward_rooms wr WHERE wr.ward_id = w.id) AS total_rooms
     FROM wards w
     LEFT JOIN departments d ON d.id = w.department_id
     ${where}
     ORDER BY w.ward_name ASC`,
    params
  );
  return rows;
}

async function createWard({ wardName, wardType = 'General', facilityId = null, departmentId = null, isActive = true, scope = null, actorId }) {
  if (!wardName || !String(wardName).trim()) {
    throw new AppError(400, 'ward_name is required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    let resolvedFacId = facilityId ? Number(facilityId) : (scope?.effectiveFacilityId || null);
    if (departmentId && !resolvedFacId) {
      const [dRows] = await conn.execute(`SELECT facility_id FROM departments WHERE id = ?`, [Number(departmentId)]);
      if (dRows.length > 0 && dRows[0].facility_id) resolvedFacId = Number(dRows[0].facility_id);
    }
    if (resolvedFacId) p8.assertFacilityAuthorized(scope, resolvedFacId);
    const [ins] = await conn.execute(
      `INSERT INTO wards (facility_id, ward_name, ward_type, department_id, is_active) VALUES (?, ?, ?, ?, ?)`,
      [resolvedFacId, String(wardName).trim(), wardType || 'General', departmentId || null, isActive ? 1 : 0]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'wards',
        recordId: ins.insertId,
        newValue: { ward_name: wardName, ward_type: wardType, department_id: departmentId },
        reason: 'Ward created',
      },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM wards WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function updateWard(id, payload, actorId) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM wards WHERE id = ? FOR UPDATE`, [id]);
    if (rows.length === 0) throw new AppError(404, 'Ward not found.', 'WARD_NOT_FOUND');
    const cur = rows[0];
    const nextActive = payload.is_active !== undefined ? (payload.is_active ? 1 : 0) : cur.is_active;
    if (cur.is_active === 1 && nextActive === 0) {
      const [[activeAdm]] = await conn.execute(
        `SELECT COUNT(*) AS cnt FROM admissions a JOIN beds b ON b.id = a.bed_id WHERE b.ward_id = ? AND a.status = 'admitted'`,
        [id]
      );
      if (Number(activeAdm.cnt || 0) > 0) {
        throw new AppError(409, 'Cannot deactivate a ward with active inpatient admissions.', 'WARD_HAS_ACTIVE_ADMISSIONS');
      }
    }
    await conn.execute(
      `UPDATE wards SET ward_name = ?, ward_type = ?, department_id = ?, is_active = ? WHERE id = ?`,
      [
        payload.ward_name ? String(payload.ward_name).trim() : cur.ward_name,
        payload.ward_type !== undefined ? payload.ward_type : cur.ward_type,
        payload.department_id !== undefined ? payload.department_id : cur.department_id,
        nextActive,
        id,
      ]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'wards',
        recordId: id,
        oldValue: { ward_name: cur.ward_name, is_active: cur.is_active },
        newValue: { ward_name: payload.ward_name || cur.ward_name },
        reason: 'Ward updated',
      },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM wards WHERE id = ?`, [id]);
    return updated[0];
  });
}

async function listBeds({ wardId = null, facilityId = null, scope = null } = {}) {
  const clauses = [];
  const params = [];
  if (wardId) {
    clauses.push('b.ward_id = ?');
    params.push(Number(wardId));
  }
  if (facilityId) {
    p8.assertFacilityAuthorized(scope, facilityId);
    clauses.push('COALESCE(b.facility_id, w.facility_id) = ?');
    params.push(Number(facilityId));
  } else if (scope && Array.isArray(scope.effectiveFacilityIds) && scope.effectiveFacilityIds.length > 0) {
    clauses.push(`COALESCE(b.facility_id, w.facility_id) IN (${scope.effectiveFacilityIds.map(() => '?').join(',')})`);
    params.push(...scope.effectiveFacilityIds);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const [rows] = await pool.execute(
    `SELECT b.*, w.ward_name, w.ward_type, wr.room_number, wr.room_name,
            a.id AS active_admission_id, p.full_name AS patient_name, p.patient_no
     FROM beds b
     JOIN wards w ON w.id = b.ward_id
     LEFT JOIN ward_rooms wr ON wr.id = b.room_id
     LEFT JOIN admissions a ON a.bed_id = b.id AND a.status = 'admitted'
     LEFT JOIN patients p ON p.id = a.patient_id
     ${where}
     ORDER BY w.ward_name ASC, b.bed_number ASC`,
    params
  );
  return rows;
}

async function createBed({ wardId, roomId = null, bedNumber, bedType = 'standard', status = 'available', dailyRate = 0, notes = null, scope = null, actorId }) {
  if (!wardId || !bedNumber || !String(bedNumber).trim()) {
    throw new AppError(400, 'ward_id and bed_number are required.', 'VALIDATION_ERROR');
  }
  if (!BED_TYPES.includes(bedType)) {
    throw new AppError(400, `bed_type must be one of: ${BED_TYPES.join(', ')}`, 'VALIDATION_ERROR');
  }
  if (!['available', 'maintenance', 'reserved', 'cleaning'].includes(status)) {
    throw new AppError(400, 'Initial bed status cannot be occupied; use available, maintenance, reserved, or cleaning.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [wRows] = await conn.execute(`SELECT id, facility_id FROM wards WHERE id = ?`, [wardId]);
    if (wRows.length === 0) throw new AppError(404, 'Ward not found.', 'WARD_NOT_FOUND');
    const facId = wRows[0].facility_id ? Number(wRows[0].facility_id) : null;
    if (facId) p8.assertFacilityAuthorized(scope, facId);

    if (roomId) {
      const [rRows] = await conn.execute(`SELECT id, ward_id, bed_capacity, operational_status FROM ward_rooms WHERE id = ? FOR UPDATE`, [Number(roomId)]);
      if (rRows.length === 0) throw new AppError(404, 'Ward room not found.', 'ROOM_NOT_FOUND');
      if (Number(rRows[0].ward_id) !== Number(wardId)) {
        throw new AppError(409, 'Room does not belong to the selected ward.', 'WARD_ROOM_MISMATCH');
      }
      if (rRows[0].operational_status !== 'active') {
        throw new AppError(409, 'Cannot add bed to an inactive or closed room.', 'ROOM_NOT_ACTIVE');
      }
      const [[cntRow]] = await conn.execute(`SELECT COUNT(*) AS cnt FROM beds WHERE room_id = ?`, [Number(roomId)]);
      if (Number(cntRow.cnt || 0) >= Number(rRows[0].bed_capacity)) {
        throw new AppError(409, `Room capacity (${rRows[0].bed_capacity}) reached.`, 'ROOM_CAPACITY_EXCEEDED');
      }
    }

    const [dup] = await conn.execute(`SELECT id FROM beds WHERE ward_id = ? AND bed_number = ?`, [wardId, String(bedNumber).trim()]);
    if (dup.length > 0) throw new AppError(409, 'Bed number already exists in this ward.', 'DUPLICATE_BED_NUMBER');
    const [ins] = await conn.execute(
      `INSERT INTO beds (facility_id, ward_id, room_id, bed_number, bed_type, status, daily_rate, notes)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [facId, wardId, roomId ? Number(roomId) : null, String(bedNumber).trim(), bedType, status, Number(dailyRate || 0), notes || null]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'beds',
        recordId: ins.insertId,
        newValue: { ward_id: wardId, bed_number: bedNumber, bed_type: bedType, status, daily_rate: dailyRate },
        reason: 'Bed created',
      },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM beds WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function updateBed(id, payload, actorId) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM beds WHERE id = ? FOR UPDATE`, [id]);
    if (rows.length === 0) throw new AppError(404, 'Bed not found.', 'BED_NOT_FOUND');
    const cur = rows[0];
    const nextStatus = payload.status || cur.status;
    if (!BED_STATUSES.includes(nextStatus)) {
      throw new AppError(400, `status must be one of: ${BED_STATUSES.join(', ')}`, 'VALIDATION_ERROR');
    }
    const [activeAdm] = await conn.execute(`SELECT id FROM admissions WHERE bed_id = ? AND status = 'admitted' LIMIT 1`, [id]);
    if (activeAdm.length > 0 && nextStatus !== 'occupied') {
      throw new AppError(409, 'Cannot change status of a bed with an active inpatient admission.', 'BED_OCCUPIED');
    }
    const nextType = payload.bed_type || cur.bed_type;
    if (!BED_TYPES.includes(nextType)) {
      throw new AppError(400, `bed_type must be one of: ${BED_TYPES.join(', ')}`, 'VALIDATION_ERROR');
    }
    await conn.execute(
      `UPDATE beds SET ward_id = ?, bed_number = ?, bed_type = ?, status = ?, daily_rate = ?, notes = ? WHERE id = ?`,
      [
        payload.ward_id !== undefined ? Number(payload.ward_id) : cur.ward_id,
        payload.bed_number ? String(payload.bed_number).trim() : cur.bed_number,
        nextType,
        nextStatus,
        payload.daily_rate !== undefined ? Number(payload.daily_rate) : cur.daily_rate,
        payload.notes !== undefined ? payload.notes : cur.notes,
        id,
      ]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'beds',
        recordId: id,
        oldValue: { status: cur.status, bed_type: cur.bed_type, daily_rate: cur.daily_rate },
        newValue: { status: nextStatus, bed_type: nextType },
        reason: 'Bed configuration updated',
      },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM beds WHERE id = ?`, [id]);
    return updated[0];
  });
}

async function listStaffAssignments({ userId = null, departmentId = null } = {}) {
  const clauses = [];
  const params = [];
  if (userId) {
    clauses.push('sa.user_id = ?');
    params.push(Number(userId));
  }
  if (departmentId) {
    clauses.push('sa.department_id = ?');
    params.push(Number(departmentId));
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const [rows] = await pool.execute(
    `SELECT sa.*, u.full_name AS user_name, u.email, d.name AS department_name, fl.name AS location_name
     FROM staff_assignments sa
     JOIN users u ON u.id = sa.user_id
     JOIN departments d ON d.id = sa.department_id
     LEFT JOIN facility_locations fl ON fl.id = sa.location_id
     ${where}
     ORDER BY sa.id DESC`,
    params
  );
  return rows;
}

async function createStaffAssignment({ userId, departmentId, locationId = null, assignmentRole = null, isPrimary = false, actorId }) {
  if (!userId || !departmentId) {
    throw new AppError(400, 'user_id and department_id are required.', 'VALIDATION_ERROR');
  }
  const insertId = await withTransaction(async (conn) => {
    const [uRows] = await conn.execute(`SELECT id, is_active, account_status FROM users WHERE id = ?`, [userId]);
    if (uRows.length === 0 || !uRows[0].is_active || uRows[0].account_status !== 'active') {
      throw new AppError(409, 'Target staff user is inactive or not found.', 'USER_INACTIVE');
    }
    const [roleRows] = await conn.execute(`SELECT id FROM user_roles WHERE user_id = ? AND is_active = 1 LIMIT 1`, [userId]);
    if (roleRows.length === 0) {
      throw new AppError(409, 'Staff user must have at least one active role before department assignment.', 'ROLE_REQUIRED');
    }
    const [dup] = await conn.execute(
      `SELECT id FROM staff_assignments WHERE user_id = ? AND department_id = ? AND COALESCE(location_id, 0) = COALESCE(?, 0) AND is_active = 1 LIMIT 1`,
      [userId, departmentId, locationId || null]
    );
    if (dup.length > 0) {
      throw new AppError(409, 'Active assignment already exists for this staff member, department, and location.', 'DUPLICATE_ASSIGNMENT');
    }
    const [ins] = await conn.execute(
      `INSERT INTO staff_assignments (user_id, department_id, location_id, assignment_role, is_primary, is_active, assigned_by)
       VALUES (?, ?, ?, ?, ?, 1, ?)`,
      [userId, departmentId, locationId || null, assignmentRole || null, isPrimary ? 1 : 0, actorId]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'staff_assignments',
        recordId: ins.insertId,
        newValue: { user_id: userId, department_id: departmentId, location_id: locationId, is_primary: Boolean(isPrimary) },
        reason: 'Staff department assignment created',
      },
      conn
    );
    return ins.insertId;
  });
  const list = await listStaffAssignments({ userId });
  return list.find((x) => Number(x.id) === Number(insertId));
}

async function updateStaffAssignment(id, payload, actorId) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM staff_assignments WHERE id = ? FOR UPDATE`, [id]);
    if (rows.length === 0) throw new AppError(404, 'Staff assignment not found.', 'ASSIGNMENT_NOT_FOUND');
    const cur = rows[0];
    await conn.execute(
      `UPDATE staff_assignments SET location_id = ?, assignment_role = ?, is_primary = ?, is_active = ? WHERE id = ?`,
      [
        payload.location_id !== undefined ? payload.location_id : cur.location_id,
        payload.assignment_role !== undefined ? payload.assignment_role : cur.assignment_role,
        payload.is_primary !== undefined ? (payload.is_primary ? 1 : 0) : cur.is_primary,
        payload.is_active !== undefined ? (payload.is_active ? 1 : 0) : cur.is_active,
        id,
      ]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'staff_assignments',
        recordId: id,
        oldValue: { is_active: cur.is_active, location_id: cur.location_id },
        newValue: { is_active: payload.is_active ?? cur.is_active, location_id: payload.location_id ?? cur.location_id },
        reason: 'Staff department assignment updated',
      },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM staff_assignments WHERE id = ?`, [id]);
    return updated[0];
  });
}

const VALID_DAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];

async function listStaffSchedules({ userId = null, departmentId = null } = {}) {
  const clauses = [];
  const params = [];
  if (userId) {
    clauses.push('ss.user_id = ?');
    params.push(Number(userId));
  }
  if (departmentId) {
    clauses.push('ss.department_id = ?');
    params.push(Number(departmentId));
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const [rows] = await pool.execute(
    `SELECT ss.*, u.full_name AS user_name, d.name AS department_name, fl.name AS location_name
     FROM staff_schedules ss
     JOIN users u ON u.id = ss.user_id
     JOIN departments d ON d.id = ss.department_id
     LEFT JOIN facility_locations fl ON fl.id = ss.location_id
     ${where}
     ORDER BY FIELD(ss.day_of_week,'MON','TUE','WED','THU','FRI','SAT','SUN'), ss.start_time ASC`,
    params
  );
  return rows;
}

async function createStaffSchedule({
  userId,
  departmentId,
  locationId = null,
  dayOfWeek,
  shiftName = 'Day Shift',
  startTime,
  endTime,
  breakStart = null,
  breakEnd = null,
  actorId,
}) {
  if (!userId || !departmentId || !VALID_DAYS.includes(dayOfWeek) || !startTime || !endTime) {
    throw new AppError(400, 'user_id, department_id, valid day_of_week, start_time, and end_time are required.', 'VALIDATION_ERROR');
  }
  if (String(startTime) >= String(endTime)) {
    throw new AppError(400, 'start_time must be earlier than end_time.', 'INVALID_SCHEDULE_RANGE');
  }
  if (breakStart && breakEnd && (String(breakStart) >= String(breakEnd) || String(breakStart) < String(startTime) || String(breakEnd) > String(endTime))) {
    throw new AppError(400, 'Break window must fall strictly inside shift start/end times.', 'INVALID_BREAK_WINDOW');
  }
  return withTransaction(async (conn) => {
    const [uRows] = await conn.execute(`SELECT id, is_active, account_status, access_expires_at FROM users WHERE id = ?`, [userId]);
    if (uRows.length === 0) throw new AppError(404, 'Staff user not found.', 'USER_NOT_FOUND');
    const u = uRows[0];
    if (!u.is_active || (u.account_status && u.account_status !== 'active')) {
      throw new AppError(409, 'Inactive or suspended staff accounts cannot be scheduled.', 'USER_INACTIVE');
    }
    if (u.access_expires_at && new Date(u.access_expires_at) <= new Date()) {
      throw new AppError(409, 'Expired staff accounts cannot be scheduled.', 'USER_EXPIRED');
    }
    const [roleRows] = await conn.execute(`SELECT id FROM user_roles WHERE user_id = ? AND is_active = 1 LIMIT 1`, [userId]);
    if (roleRows.length === 0) {
      throw new AppError(409, 'Staff user must have an active role before scheduling.', 'ROLE_REQUIRED');
    }
    const [dRows] = await conn.execute(`SELECT id, facility_id, is_active FROM departments WHERE id = ?`, [departmentId]);
    if (dRows.length === 0) throw new AppError(404, 'Department not found.', 'DEPARTMENT_NOT_FOUND');
    if (!dRows[0].is_active) throw new AppError(409, 'Inactive departments cannot receive staff schedules.', 'DEPARTMENT_INACTIVE');

    if (dRows[0].facility_id) {
      const [otherFac] = await conn.execute(
        `SELECT sa.id FROM staff_assignments sa
         JOIN departments d ON d.id = sa.department_id
         WHERE sa.user_id = ? AND sa.is_active = 1 AND d.facility_id IS NOT NULL AND d.facility_id <> ? LIMIT 1`,
        [userId, dRows[0].facility_id]
      );
      if (otherFac.length > 0) {
        throw new AppError(403, 'Staff member is assigned to another facility.', 'CROSS_FACILITY_ASSIGNMENT');
      }
    }

    const [conflicts] = await conn.execute(
      `SELECT id FROM staff_schedules
       WHERE user_id = ? AND day_of_week = ? AND is_active = 1
         AND start_time < ? AND end_time > ?
       LIMIT 1 FOR UPDATE`,
      [userId, dayOfWeek, endTime, startTime]
    );
    if (conflicts.length > 0) {
      throw new AppError(409, `Conflicting active schedule exists for this staff member on ${dayOfWeek}.`, 'SCHEDULE_CONFLICT');
    }
    const [ins] = await conn.execute(
      `INSERT INTO staff_schedules (user_id, department_id, location_id, day_of_week, shift_name, start_time, end_time, break_start, break_end, is_active, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      [userId, departmentId, locationId || null, dayOfWeek, shiftName || 'Day Shift', startTime, endTime, breakStart || null, breakEnd || null, actorId]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'staff_schedules',
        recordId: ins.insertId,
        newValue: { user_id: userId, department_id: departmentId, day_of_week: dayOfWeek, start_time: startTime, end_time: endTime },
        reason: 'Staff schedule configured',
      },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM staff_schedules WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function updateStaffSchedule(id, payload, actorId) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM staff_schedules WHERE id = ? FOR UPDATE`, [id]);
    if (rows.length === 0) throw new AppError(404, 'Staff schedule not found.', 'SCHEDULE_NOT_FOUND');
    const cur = rows[0];

    const nextDay = payload.day_of_week !== undefined ? payload.day_of_week : cur.day_of_week;
    const nextStart = payload.start_time !== undefined ? payload.start_time : cur.start_time;
    const nextEnd = payload.end_time !== undefined ? payload.end_time : cur.end_time;
    const nextBreakStart = payload.break_start !== undefined ? (payload.break_start || null) : cur.break_start;
    const nextBreakEnd = payload.break_end !== undefined ? (payload.break_end || null) : cur.break_end;
    const nextActive = payload.is_active !== undefined ? (payload.is_active ? 1 : 0) : cur.is_active;

    if (!VALID_DAYS.includes(nextDay)) {
      throw new AppError(400, 'Invalid day_of_week.', 'VALIDATION_ERROR');
    }
    if (String(nextStart) >= String(nextEnd)) {
      throw new AppError(400, 'start_time must be earlier than end_time.', 'INVALID_SCHEDULE_RANGE');
    }
    if (nextBreakStart && nextBreakEnd && (String(nextBreakStart) >= String(nextBreakEnd) || String(nextBreakStart) < String(nextStart) || String(nextBreakEnd) > String(nextEnd))) {
      throw new AppError(400, 'Break window must fall strictly inside shift start/end times.', 'INVALID_BREAK_WINDOW');
    }

    if (nextActive === 1) {
      const [uRows] = await conn.execute(`SELECT id, is_active, account_status, access_expires_at FROM users WHERE id = ?`, [cur.user_id]);
      if (uRows.length === 0 || !uRows[0].is_active || (uRows[0].account_status && uRows[0].account_status !== 'active')) {
        throw new AppError(409, 'Inactive or suspended staff accounts cannot be scheduled.', 'USER_INACTIVE');
      }
      if (uRows[0].access_expires_at && new Date(uRows[0].access_expires_at) <= new Date()) {
        throw new AppError(409, 'Expired staff accounts cannot be scheduled.', 'USER_EXPIRED');
      }
      const nextDeptId = payload.department_id !== undefined ? Number(payload.department_id) : cur.department_id;
      const [dRows] = await conn.execute(`SELECT id, facility_id, is_active FROM departments WHERE id = ?`, [nextDeptId]);
      if (dRows.length === 0 || !dRows[0].is_active) {
        throw new AppError(409, 'Target department is inactive or not found.', 'DEPARTMENT_INACTIVE');
      }
      if (dRows[0].facility_id) {
        const [otherFac] = await conn.execute(
          `SELECT sa.id FROM staff_assignments sa
           JOIN departments d ON d.id = sa.department_id
           WHERE sa.user_id = ? AND sa.is_active = 1 AND d.facility_id IS NOT NULL AND d.facility_id <> ? LIMIT 1`,
          [cur.user_id, dRows[0].facility_id]
        );
        if (otherFac.length > 0) {
          throw new AppError(403, 'Staff member is assigned to another facility.', 'CROSS_FACILITY_ASSIGNMENT');
        }
      }
      const [conflicts] = await conn.execute(
        `SELECT id FROM staff_schedules
         WHERE user_id = ? AND day_of_week = ? AND is_active = 1 AND id <> ?
           AND start_time < ? AND end_time > ?
         LIMIT 1 FOR UPDATE`,
        [cur.user_id, nextDay, id, nextEnd, nextStart]
      );
      if (conflicts.length > 0) {
        throw new AppError(409, `Conflicting active schedule exists for this staff member on ${nextDay}.`, 'SCHEDULE_CONFLICT');
      }
    }

    await conn.execute(
      `UPDATE staff_schedules
       SET department_id = ?, location_id = ?, day_of_week = ?, shift_name = ?, start_time = ?, end_time = ?, break_start = ?, break_end = ?, is_active = ?
       WHERE id = ?`,
      [
        payload.department_id !== undefined ? Number(payload.department_id) : cur.department_id,
        payload.location_id !== undefined ? (payload.location_id ? Number(payload.location_id) : null) : cur.location_id,
        nextDay,
        payload.shift_name !== undefined ? String(payload.shift_name || 'Day Shift').trim() : cur.shift_name,
        nextStart,
        nextEnd,
        nextBreakStart,
        nextBreakEnd,
        nextActive,
        id,
      ]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'staff_schedules', recordId: id, oldValue: cur, newValue: payload, reason: 'Staff schedule updated' },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM staff_schedules WHERE id = ?`, [id]);
    return updated[0];
  });
}

async function listDepartmentServices({ departmentId = null } = {}) {
  const where = departmentId ? 'WHERE ds.department_id = ?' : '';
  const params = departmentId ? [Number(departmentId)] : [];
  const [rows] = await pool.execute(
    `SELECT ds.*, d.name AS department_name, s.rhic_code, s.name AS service_name, s.service_type, fl.name AS location_name
     FROM department_services ds
     JOIN departments d ON d.id = ds.department_id
     JOIN services s ON s.id = ds.service_id
     LEFT JOIN facility_locations fl ON fl.id = ds.location_id
     ${where}
     ORDER BY d.name ASC, s.name ASC
     LIMIT 200`,
    params
  );
  return rows;
}

async function upsertDepartmentService({ departmentId, serviceId, locationId = null, isActive = true, actorId }) {
  if (!departmentId || !serviceId) {
    throw new AppError(400, 'department_id and service_id are required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    await conn.execute(
      `INSERT INTO department_services (department_id, service_id, location_id, is_active, configured_by)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE location_id = VALUES(location_id), is_active = VALUES(is_active), configured_by = VALUES(configured_by)`,
      [departmentId, serviceId, locationId || null, isActive ? 1 : 0, actorId]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'department_services',
        recordId: serviceId,
        newValue: { department_id: departmentId, service_id: serviceId, location_id: locationId, is_active: Boolean(isActive) },
        reason: 'Department service availability configured',
      },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM department_services WHERE department_id = ? AND service_id = ?`, [departmentId, serviceId]);
    return rows[0];
  });
}

async function updateDepartmentService(id, payload, actorId) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM department_services WHERE id = ? FOR UPDATE`, [id]);
    if (rows.length === 0) throw new AppError(404, 'Department service mapping not found.', 'MAPPING_NOT_FOUND');
    const cur = rows[0];
    const nextActive = payload.is_active !== undefined ? (payload.is_active ? 1 : 0) : cur.is_active;

    if (cur.is_active === 1 && nextActive === 0) {
      const [[pend]] = await conn.execute(
        `SELECT COUNT(*) AS cnt FROM service_orders so
         JOIN visit_queues vq ON vq.visit_id = so.visit_id
         WHERE so.service_id = ? AND vq.department_id = ? AND so.status IN ('ordered','paid') AND so.workflow_stage NOT IN ('released','cancelled','not_performed')`,
        [cur.service_id, cur.department_id]
      );
      if (Number(pend.cnt || 0) > 0) {
        throw new AppError(409, 'Cannot deactivate service mapping while pending service orders exist in this department.', 'SERVICE_HAS_PENDING_ORDERS');
      }
    }

    await conn.execute(
      `UPDATE department_services SET location_id = ?, is_active = ?, configured_by = ? WHERE id = ?`,
      [
        payload.location_id !== undefined ? (payload.location_id ? Number(payload.location_id) : null) : cur.location_id,
        nextActive,
        actorId,
        id,
      ]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'department_services', recordId: id, oldValue: cur, newValue: payload, reason: 'Department service mapping updated' },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM department_services WHERE id = ?`, [id]);
    return updated[0];
  });
}

async function listPaymentMethodConfigs() {
  const [rows] = await pool.execute(
    `SELECT pmc.*, fl.name AS location_name
     FROM payment_method_configs pmc
     LEFT JOIN facility_locations fl ON fl.id = pmc.location_id
     ORDER BY pmc.id ASC`
  );
  return rows;
}

async function updatePaymentMethodConfig(id, payload, actorId) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM payment_method_configs WHERE id = ? FOR UPDATE`, [id]);
    if (rows.length === 0) throw new AppError(404, 'Payment method configuration not found.', 'NOT_FOUND');
    const cur = rows[0];
    await conn.execute(
      `UPDATE payment_method_configs SET location_id = ?, is_active = ?, requires_reference = ?, updated_by = ? WHERE id = ?`,
      [
        payload.location_id !== undefined ? payload.location_id : cur.location_id,
        payload.is_active !== undefined ? (payload.is_active ? 1 : 0) : cur.is_active,
        payload.requires_reference !== undefined ? (payload.requires_reference ? 1 : 0) : cur.requires_reference,
        actorId,
        id,
      ]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'payment_method_configs',
        recordId: id,
        oldValue: { is_active: cur.is_active, location_id: cur.location_id },
        newValue: { is_active: payload.is_active ?? cur.is_active, location_id: payload.location_id ?? cur.location_id },
        reason: 'Payment method configuration updated',
      },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM payment_method_configs WHERE id = ?`, [id]);
    return updated[0];
  });
}

async function listStores() {
  const [rows] = await pool.execute(
    `SELECT s.*, d.name AS department_name, f.name AS facility_name
     FROM stores s
     LEFT JOIN departments d ON d.id = s.department_id
     LEFT JOIN facilities f ON f.id = s.facility_id
     ORDER BY s.store_type ASC, s.name ASC`
  );
  return rows;
}

async function createStore({ code, name, storeType = 'pharmacy', facilityId = null, departmentId = null, isActive = true, actorId }) {
  const cleanCode = String(code || '').trim().toUpperCase();
  const cleanName = String(name || '').trim();
  if (!cleanCode || !cleanName) {
    throw new AppError(400, 'Store code and name are required.', 'VALIDATION_ERROR');
  }
  if (!STORE_TYPES.includes(storeType)) {
    throw new AppError(400, `store_type must be one of ${STORE_TYPES.join(', ')}.`, 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    let resolvedFacilityId = facilityId || null;
    if (!resolvedFacilityId) {
      const [facRows] = await conn.execute(`SELECT id FROM facilities WHERE is_active = 1 ORDER BY id ASC LIMIT 1`);
      if (facRows.length === 0) {
        throw new AppError(400, 'Configure an active facility profile before creating stores.', 'FACILITY_REQUIRED');
      }
      resolvedFacilityId = facRows[0].id;
    }
    const [dup] = await conn.execute(`SELECT id FROM stores WHERE code = ? LIMIT 1`, [cleanCode]);
    if (dup.length > 0) throw new AppError(409, 'Store code already exists.', 'DUPLICATE_STORE_CODE');

    const [ins] = await conn.execute(
      `INSERT INTO stores (facility_id, department_id, code, name, store_type, is_active) VALUES (?, ?, ?, ?, ?, ?)`,
      [resolvedFacilityId, departmentId || null, cleanCode, cleanName, storeType, isActive ? 1 : 0]
    );
    await logAuditEvent(
      { userId: actorId, action: 'create', tableName: 'stores', recordId: ins.insertId, newValue: { code: cleanCode, name: cleanName, store_type: storeType }, reason: 'Store created' },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM stores WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function updateStore(id, payload, actorId) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM stores WHERE id = ? FOR UPDATE`, [id]);
    if (rows.length === 0) throw new AppError(404, 'Store not found.', 'STORE_NOT_FOUND');
    const cur = rows[0];
    const nextActive = payload.is_active !== undefined ? (payload.is_active ? 1 : 0) : cur.is_active;
    if (cur.is_active === 1 && nextActive === 0) {
      const [[actRx]] = await conn.execute(
        `SELECT COUNT(*) AS cnt FROM prescriptions WHERE pharmacy_store_id = ? AND status IN ('prescribed','paid','partially_dispensed')`,
        [id]
      );
      if (Number(actRx.cnt || 0) > 0) {
        throw new AppError(409, 'Cannot deactivate store while active prescriptions reference it.', 'STORE_HAS_ACTIVE_PRESCRIPTIONS');
      }
    }
    const nextType = payload.store_type || cur.store_type;
    if (!STORE_TYPES.includes(nextType)) {
      throw new AppError(400, `store_type must be one of ${STORE_TYPES.join(', ')}.`, 'VALIDATION_ERROR');
    }
    await conn.execute(
      `UPDATE stores SET name = ?, store_type = ?, department_id = ?, facility_id = ?, is_active = ? WHERE id = ?`,
      [
        payload.name ? String(payload.name).trim() : cur.name,
        nextType,
        payload.department_id !== undefined ? payload.department_id : cur.department_id,
        payload.facility_id !== undefined ? payload.facility_id : cur.facility_id,
        nextActive,
        id,
      ]
    );
    await logAuditEvent(
      { userId: actorId, action: 'update', tableName: 'stores', recordId: id, oldValue: cur, newValue: payload, reason: 'Store updated' },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM stores WHERE id = ?`, [id]);
    return updated[0];
  });
}

async function listServicesCatalog({
  search = null,
  serviceType = null,
  missingPricesOnly = false,
  tariffGroupId = 1,
  page = 1,
  limit = 25,
} = {}) {
  const safePage = Math.max(1, Number(page) || 1);
  const safeLimit = Math.min(Math.max(1, Number(limit) || 25), 100);
  const offset = (safePage - 1) * safeLimit;
  const tgId = Math.max(1, Number(tariffGroupId) || 1);

  const clauses = ['s.is_active = 1'];
  const params = [];
  if (search && String(search).trim() !== '') {
    const q = `%${String(search).trim()}%`;
    clauses.push('(s.name LIKE ? OR s.rhic_code LIKE ?)');
    params.push(q, q);
  }
  if (serviceType && String(serviceType).trim() !== '') {
    clauses.push('s.service_type = ?');
    params.push(String(serviceType).trim());
  }
  if (missingPricesOnly) {
    clauses.push('sp.service_id IS NULL');
  }
  const whereSql = clauses.join(' AND ');

  const [[cntRow]] = await pool.execute(
    `SELECT COUNT(*) AS total
     FROM services s
     LEFT JOIN service_prices sp ON sp.service_id = s.id AND sp.tariff_group_id = ? AND sp.is_active = 1
     WHERE ${whereSql}`,
    [tgId, ...params]
  );

  const [rows] = await pool.execute(
    `SELECT
       s.id, s.rhic_code, s.name, s.service_type, s.department_id, s.is_active,
       sp.tariff_group_id,
       sp.price_level1 AS primary_price,
       sp.price_level2 AS secondary_price,
       sp.price_level3 AS tertiary_price,
       (sp.service_id IS NULL) AS missing_price
     FROM services s
     LEFT JOIN service_prices sp ON sp.service_id = s.id AND sp.tariff_group_id = ? AND sp.is_active = 1
     WHERE ${whereSql}
     ORDER BY s.name ASC
     LIMIT ? OFFSET ?`,
    [tgId, ...params, safeLimit, offset]
  );

  const total = Number(cntRow.total || 0);
  const [tariffGroups] = await pool.execute(`SELECT id, code, name FROM tariff_groups ORDER BY id ASC`);
  return {
    tariff_groups: tariffGroups,
    items: rows.map((r) => ({
      id: Number(r.id),
      rhic_code: r.rhic_code,
      name: r.name,
      service_type: r.service_type,
      department_id: r.department_id ? Number(r.department_id) : null,
      tariff_group_id: tgId,
      primary_price: r.primary_price !== null ? Number(r.primary_price) : null,
      secondary_price: r.secondary_price !== null ? Number(r.secondary_price) : null,
      tertiary_price: r.tertiary_price !== null ? Number(r.tertiary_price) : null,
      missing_price: Boolean(r.missing_price),
    })),
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      total_pages: Math.max(1, Math.ceil(total / safeLimit)),
    },
  };
}

async function listUnpricedActiveServices({ limit = 50 } = {}) {
  const safeLimit = Math.min(Math.max(1, Number(limit) || 50), 200);
  const [[cnt]] = await pool.execute(
    `SELECT COUNT(*) AS total_unpriced
     FROM services s
     WHERE s.is_active = 1 AND NOT EXISTS (SELECT 1 FROM service_prices sp WHERE sp.service_id = s.id AND sp.is_active = 1)`
  );
  const [rows] = await pool.execute(
    `SELECT s.id, s.rhic_code, s.name, s.service_type, s.billing_trigger, s.department_id
     FROM services s
     WHERE s.is_active = 1 AND NOT EXISTS (SELECT 1 FROM service_prices sp WHERE sp.service_id = s.id AND sp.is_active = 1)
     ORDER BY s.id ASC
     LIMIT ?`,
    [safeLimit]
  );
  return {
    total_unpriced: Number(cnt.total_unpriced || 0),
    services: rows,
  };
}

async function getOperationalReadiness({ facilityId = null, scope = null } = {}) {
  const targetFac = facilityId ? Number(facilityId) : (scope?.effectiveFacilityId || null);
  if (targetFac) p8.assertFacilityAuthorized(scope, targetFac);
  const validationIssues = await p8.getValidationIssues({ facilityId: targetFac });
  const [[fac]] = await pool.execute(`SELECT COUNT(*) AS cnt, MAX(default_tariff_level) AS tariff_lvl, MAX(admission_deposit_service_id) AS adm_dep_svc, MAX(bed_transfer_service_id) AS bed_tr_svc FROM facilities WHERE is_active = 1`);
  const [[depts]] = await pool.execute(
    `SELECT COUNT(*) AS cnt,
            SUM(CASE WHEN EXISTS (SELECT 1 FROM facilities f WHERE f.id = d.facility_id AND f.is_active = 1) THEN 1 ELSE 0 END) AS linked_cnt,
            SUM(CASE WHEN NOT EXISTS (SELECT 1 FROM facilities f WHERE f.id = d.facility_id AND f.is_active = 1) THEN 1 ELSE 0 END) AS unlinked_cnt
     FROM departments d WHERE d.is_active = 1`
  );
  const [[wards]] = await pool.execute(`SELECT COUNT(*) AS cnt FROM wards WHERE is_active = 1`);
  const [[beds]] = await pool.execute(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN status = 'available' THEN 1 ELSE 0 END) AS available,
            SUM(CASE WHEN status = 'occupied' THEN 1 ELSE 0 END) AS occupied,
            SUM(CASE WHEN status = 'maintenance' THEN 1 ELSE 0 END) AS maintenance,
            SUM(CASE WHEN status = 'cleaning' THEN 1 ELSE 0 END) AS cleaning,
            SUM(CASE WHEN status = 'reserved' THEN 1 ELSE 0 END) AS reserved
     FROM beds`
  );
  const [[locs]] = await pool.execute(`SELECT COUNT(*) AS cnt FROM facility_locations WHERE operational_status = 'active'`);
  const [[diagLocs]] = await pool.execute(
    `SELECT COUNT(*) AS total_diag,
            SUM(CASE WHEN equipment_verified = 1 THEN 1 ELSE 0 END) AS verified_diag,
            SUM(CASE WHEN location_type = 'lab_section' THEN 1 ELSE 0 END) AS lab_total,
            SUM(CASE WHEN location_type = 'lab_section' AND equipment_verified = 1 THEN 1 ELSE 0 END) AS lab_verified,
            SUM(CASE WHEN location_type = 'imaging_room' THEN 1 ELSE 0 END) AS img_total,
            SUM(CASE WHEN location_type = 'imaging_room' AND equipment_verified = 1 THEN 1 ELSE 0 END) AS img_verified
     FROM facility_locations
     WHERE location_type IN ('lab_section','imaging_room') AND operational_status = 'active'`
  );
  const [[staffAssign]] = await pool.execute(`SELECT COUNT(*) AS cnt FROM staff_assignments WHERE is_active = 1`);
  const [[staffSched]] = await pool.execute(`SELECT COUNT(*) AS cnt FROM staff_schedules WHERE is_active = 1`);
  const [[deptSrvs]] = await pool.execute(`SELECT COUNT(*) AS cnt FROM department_services WHERE is_active = 1`);
  const [[srvs]] = await pool.execute(`SELECT COUNT(*) AS services_cnt, (SELECT COUNT(*) FROM service_prices WHERE is_active = 1) AS prices_cnt FROM services WHERE is_active = 1`);
  const [[unpriced]] = await pool.execute(`SELECT COUNT(*) AS cnt FROM services s WHERE s.is_active = 1 AND NOT EXISTS (SELECT 1 FROM service_prices sp WHERE sp.service_id = s.id AND sp.is_active = 1)`);
  const [[storesRow]] = await pool.execute(`SELECT COUNT(*) AS total, SUM(CASE WHEN store_type = 'pharmacy' THEN 1 ELSE 0 END) AS pharm_cnt FROM stores WHERE is_active = 1`);
  const [[drugs]] = await pool.execute(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN stock_qty <= COALESCE(reorder_level, 10) THEN 1 ELSE 0 END) AS low_stock,
            SUM(CASE WHEN expiry_date IS NOT NULL THEN 1 ELSE 0 END) AS has_expiry
     FROM drugs WHERE COALESCE(is_active, 1) = 1`
  );
  const [[pmc]] = await pool.execute(
    `SELECT COUNT(*) AS active_methods, SUM(CASE WHEN location_id IS NOT NULL THEN 1 ELSE 0 END) AS linked_methods
     FROM payment_method_configs WHERE is_active = 1`
  );
  const [[ins]] = await pool.execute(
    `SELECT COUNT(*) AS cnt,
            SUM(CASE WHEN contract_ref IS NOT NULL OR authoritative_source IS NOT NULL THEN 1 ELSE 0 END) AS verified_cnt,
            (SELECT COUNT(*) FROM insurance_plans) AS plans_cnt,
            (SELECT COUNT(*) FROM insurance_coverage_rules) AS rules_cnt
     FROM insurers WHERE is_active = 1`
  );
  const [[staff]] = await pool.execute(`SELECT COUNT(*) AS cnt FROM users WHERE is_active = 1 AND (account_status = 'active' OR account_status IS NULL)`);
  const [[fdirMfa]] = await pool.execute(
    `SELECT COUNT(DISTINCT u.id) AS total_fdir,
            SUM(CASE WHEN u.is_active = 1 AND u.mfa_enabled = 1 THEN 1 ELSE 0 END) AS active_mfa_fdir
     FROM users u
     JOIN user_roles ur ON ur.user_id = u.id AND ur.is_active = 1
     JOIN roles r ON r.id = ur.role_id AND r.name = 'director_of_finance'`
  );
  const glRecon = await accountingService.getGlOperationalReconciliation({});

  // Legacy Stage 5 9-domain list (preserved for backwards compatibility)
  const domains = [
    { key: 'facility_identity', label: 'Facility Identity & Settings', status: Number(fac.cnt) > 0 ? 'configured' : 'incomplete', tab: 'profile', detail: `${fac.cnt} active facility profile` },
    { key: 'departments_locations', label: 'Departments & Service Rooms', status: Number(depts.cnt) > 0 && Number(locs.cnt) > 0 ? 'configured' : 'incomplete', tab: 'locations', detail: `${depts.cnt} depts, ${locs.cnt} active rooms` },
    { key: 'wards_beds', label: 'Wards & Inpatient Beds', status: Number(wards.cnt) > 0 && Number(beds.total) > 0 ? 'configured' : 'incomplete', tab: 'wards', detail: `${wards.cnt} wards, ${beds.total || 0} beds (${beds.available || 0} avail)` },
    { key: 'staff_assignments_schedules', label: 'Staff Assignments & Schedules', status: Number(staffAssign.cnt) > 0 && Number(staffSched.cnt) > 0 ? 'configured' : 'incomplete', tab: 'staff', detail: `${staffAssign.cnt} assignments, ${staffSched.cnt} shifts` },
    { key: 'service_availability', label: 'Department Service Availability', status: Number(deptSrvs.cnt) > 0 && Number(srvs.prices_cnt) > 0 ? 'configured' : 'incomplete', tab: 'services', detail: `${deptSrvs.cnt} mapped services, ${srvs.prices_cnt} tariff prices` },
    { key: 'lab_radiology_readiness', label: 'Lab & Radiology Equipment Verification', status: Number(diagLocs.verified_diag) > 0 ? 'configured' : (Number(diagLocs.total_diag) > 0 ? 'needs_verification' : 'incomplete'), tab: 'locations', detail: `${diagLocs.verified_diag || 0}/${diagLocs.total_diag || 0} diagnostic locations verified` },
    { key: 'pharmacy_readiness', label: 'Pharmacy Inventory & Opening Balances', status: Number(drugs.total) > 0 ? 'configured' : 'incomplete', tab: 'pharmacy', detail: `${drugs.total || 0} drugs (${drugs.low_stock || 0} low stock)` },
    { key: 'cashier_payment_methods', label: 'Cashier & Payment Methods', status: Number(pmc.linked_methods) > 0 ? 'configured' : (Number(pmc.active_methods) > 0 ? 'needs_verification' : 'incomplete'), tab: 'payments', detail: `${pmc.active_methods || 0} active methods (${pmc.linked_methods || 0} linked to desk)` },
    { key: 'insurance_configuration', label: 'Insurance Contracts & Verification', status: Number(ins.verified_cnt) > 0 ? 'configured' : (Number(ins.cnt) > 0 ? 'needs_verification' : 'incomplete'), tab: 'payments', detail: `${ins.verified_cnt || 0}/${ins.cnt || 0} insurers with verified contract/source` },
  ];

  // Stage 12B 15-Domain Central Facility Readiness Engine
  const centralReadiness = [
    {
      key: 'facility_identity',
      label: 'Facility Identity & Profile',
      status: Number(fac.cnt) > 0 ? 'ready' : 'blocked',
      reason: Number(fac.cnt) > 0 ? 'Active facility profile configured.' : 'No active facility profile exists.',
      missing_configuration: Number(fac.cnt) > 0 ? [] : ['Official hospital name, facility code, level, and deposit rules'],
      required_action: Number(fac.cnt) > 0 ? 'None' : 'Enter confirmed hospital identity in Facility Profile.',
      responsible_role: 'admin',
      operational_impact: 'Blocks facility-level tariff selection and inpatient admission deposit rules.',
      tab: 'profile',
    },
    {
      key: 'departments',
      label: 'Departments',
      status: Number(depts.cnt) === 0
        ? 'blocked'
        : Number(fac.cnt) === 0
          ? 'incomplete'
          : Number(depts.linked_cnt) === 0
            ? 'incomplete'
            : Number(depts.unlinked_cnt) > 0
              ? 'needs_verification'
              : 'ready',
      reason: Number(depts.cnt) === 0
        ? 'No active departments configured.'
        : Number(fac.cnt) === 0
          ? `${depts.cnt} active department(s), but no active facility exists to link them.`
          : `${depts.linked_cnt || 0} active department(s) linked to active facility (${depts.unlinked_cnt || 0} unlinked).`,
      missing_configuration: Number(depts.cnt) === 0
        ? ['Active clinical/diagnostic departments']
        : Number(fac.cnt) === 0 || Number(depts.linked_cnt) === 0
          ? ['Departments linked to active facility']
          : Number(depts.unlinked_cnt) > 0
            ? [`${depts.unlinked_cnt} unlinked active department(s)`]
            : [],
      required_action: Number(depts.cnt) === 0
        ? 'Create active departments.'
        : Number(fac.cnt) === 0
          ? 'Configure active facility profile first, then link departments.'
          : Number(depts.linked_cnt) === 0
            ? 'Link departments to the active facility.'
            : Number(depts.unlinked_cnt) > 0
              ? 'Link or deactivate remaining unlinked departments.'
              : 'None',
      responsible_role: 'admin',
      operational_impact: 'Queues, triage routing, and consultations require facility-linked active departments.',
      tab: 'departments',
    },
    {
      key: 'department_services',
      label: 'Department-Service Mappings',
      status: Number(deptSrvs.cnt) > 0 ? 'ready' : 'incomplete',
      reason: Number(deptSrvs.cnt) > 0 ? `${deptSrvs.cnt} active department-service mapping(s).` : 'Services are not yet mapped to departments.',
      missing_configuration: Number(deptSrvs.cnt) > 0 ? [] : ['Department-to-service availability mappings'],
      required_action: Number(deptSrvs.cnt) > 0 ? 'None' : 'Map active clinical, lab, imaging, and procedure services to departments.',
      responsible_role: 'admin',
      operational_impact: 'Department availability checks cannot verify where services are offered.',
      tab: 'services',
    },
    {
      key: 'wards_beds',
      label: 'Wards & Inpatient Beds',
      status: Number(wards.cnt) > 0 && Number(beds.total) > 0 ? 'ready' : 'blocked',
      reason: `${wards.cnt || 0} active ward(s) and ${beds.total || 0} bed(s).`,
      missing_configuration: Number(wards.cnt) > 0 && Number(beds.total) > 0 ? [] : ['Active inpatient wards and beds with daily rates'],
      required_action: Number(wards.cnt) > 0 && Number(beds.total) > 0 ? 'None' : 'Create wards and beds before admitting inpatients.',
      responsible_role: 'admissions / admin',
      operational_impact: 'Inpatient admission, bed transfer, and discharge cannot operate.',
      tab: 'wards',
    },
    {
      key: 'locations_rooms',
      label: 'Rooms & Facility Locations',
      status: Number(locs.cnt) > 0 ? 'ready' : 'incomplete',
      reason: `${locs.cnt || 0} active room/location(s) configured.`,
      missing_configuration: Number(locs.cnt) > 0 ? [] : ['Consultation, triage, lab, imaging, pharmacy, and cashier locations'],
      required_action: Number(locs.cnt) > 0 ? 'None' : 'Add active facility rooms and desks.',
      responsible_role: 'admin',
      operational_impact: 'Staff, diagnostic equipment, and cashier desks cannot bind to physical rooms.',
      tab: 'locations',
    },
    {
      key: 'staff_assignments',
      label: 'Staff & Department Assignments',
      status: Number(staffAssign.cnt) > 0 ? 'ready' : 'incomplete',
      reason: `${staffAssign.cnt || 0} active staff assignment(s).`,
      missing_configuration: Number(staffAssign.cnt) > 0 ? [] : ['Staff-to-department and department-head assignments'],
      required_action: Number(staffAssign.cnt) > 0 ? 'None' : 'Assign provisioned staff to departments.',
      responsible_role: 'hr_manager / admin',
      operational_impact: 'Department-head scoping and clinical team routing lack assignments.',
      tab: 'staff',
    },
    {
      key: 'staff_schedules',
      label: 'Staff Shift Schedules',
      status: Number(staffSched.cnt) > 0 ? 'ready' : 'incomplete',
      reason: `${staffSched.cnt || 0} active weekly shift slot(s).`,
      missing_configuration: Number(staffSched.cnt) > 0 ? [] : ['Weekly shift coverage templates'],
      required_action: Number(staffSched.cnt) > 0 ? 'None' : 'Define weekly shift templates for clinical departments.',
      responsible_role: 'hr_manager',
      operational_impact: 'Shift capacity reporting shows zero scheduled coverage.',
      tab: 'staff',
    },
    {
      key: 'pharmacy_stores_stock',
      label: 'Pharmacy Stores & Stock Readiness',
      status: Number(storesRow.pharm_cnt) > 0 && Number(drugs.has_expiry) > 0 ? 'ready' : (Number(drugs.total) > 0 ? 'needs_verification' : 'blocked'),
      reason: `${storesRow.pharm_cnt || 0} pharmacy store(s), ${drugs.total || 0} drug(s), ${drugs.has_expiry || 0} with expiry date.`,
      missing_configuration: [
        ...(Number(storesRow.pharm_cnt) === 0 ? ['Active pharmacy store'] : []),
        ...(Number(drugs.has_expiry) === 0 ? ['Real batch expiry dates on active drugs'] : []),
      ],
      required_action: 'Configure pharmacy store and enter verified stock batches with expiry dates.',
      responsible_role: 'pharmacist / inventory_manager',
      operational_impact: 'Dispensing cannot validate store inventory or batch expiry accurately.',
      tab: 'pharmacy',
    },
    {
      key: 'laboratory_config',
      label: 'Laboratory Configuration & Equipment',
      status: Number(diagLocs.lab_verified) > 0 ? 'ready' : (Number(diagLocs.lab_total) > 0 ? 'needs_verification' : 'incomplete'),
      reason: `${diagLocs.lab_verified || 0}/${diagLocs.lab_total || 0} lab sections equipment-verified.`,
      missing_configuration: Number(diagLocs.lab_verified) > 0 ? [] : ['Active lab_section location with verified equipment'],
      required_action: 'Configure lab section room and verify diagnostic equipment.',
      responsible_role: 'lab / admin',
      operational_impact: 'Lab readiness cannot confirm equipment verification.',
      tab: 'locations',
    },
    {
      key: 'imaging_config',
      label: 'Imaging Configuration & Equipment',
      status: Number(diagLocs.img_verified) > 0 ? 'ready' : (Number(diagLocs.img_total) > 0 ? 'needs_verification' : 'incomplete'),
      reason: `${diagLocs.img_verified || 0}/${diagLocs.img_total || 0} imaging rooms equipment-verified.`,
      missing_configuration: Number(diagLocs.img_verified) > 0 ? [] : ['Active imaging_room location with verified equipment'],
      required_action: 'Configure imaging room and verify radiology equipment.',
      responsible_role: 'imaging / admin',
      operational_impact: 'Imaging readiness cannot confirm equipment verification.',
      tab: 'locations',
    },
    {
      key: 'tariff_configuration',
      label: 'Tariff Configuration & Price Completeness',
      status: Number(fac.cnt) === 0 || Number(srvs.prices_cnt) === 0 ? 'blocked' : (Number(unpriced.cnt) > 0 ? 'needs_verification' : 'ready'),
      reason: `${srvs.prices_cnt || 0} active tariff prices; ${unpriced.cnt || 0} active unpriced service(s); facility tariff level=${fac.tariff_lvl ?? 'unset'}.`,
      missing_configuration: [
        ...(Number(fac.cnt) === 0 ? ['Facility default_tariff_level (1/2/3)'] : []),
        ...(Number(unpriced.cnt) > 0 ? [`${unpriced.cnt} active service(s) without tariff rows`] : []),
      ],
      required_action: Number(unpriced.cnt) > 0 ? 'Review unpriced services (e.g., deactivate placeholder demo services).' : 'Confirm facility tariff level.',
      responsible_role: 'director_of_finance / admin',
      operational_impact: 'Unpriced services cannot pass payment-gate price resolution.',
      tab: 'tariffs',
    },
    {
      key: 'insurance_configuration',
      label: 'Insurance Plans & Coverage Rules',
      status: Number(ins.cnt) === 0 ? 'blocked' : (Number(ins.plans_cnt) > 0 && Number(ins.rules_cnt) > 0 ? 'ready' : 'needs_verification'),
      reason: `${ins.cnt || 0} active insurer(s), ${ins.plans_cnt || 0} plan(s), ${ins.rules_cnt || 0} coverage rule(s).`,
      missing_configuration: [
        ...(Number(ins.plans_cnt) === 0 ? ['Insurance plans'] : []),
        ...(Number(ins.rules_cnt) === 0 ? ['Insurance coverage rules'] : []),
      ],
      required_action: 'Configure approved insurance plans and coverage rules.',
      responsible_role: 'finance_manager / insurance',
      operational_impact: 'Insured visits fall back to insurer base copay without plan-level exclusions.',
      tab: 'payments',
    },
    {
      key: 'cashier_configuration',
      label: 'Cashier Desks & Payment Methods',
      status: Number(pmc.linked_methods) > 0 ? 'ready' : (Number(pmc.active_methods) > 0 ? 'needs_verification' : 'blocked'),
      reason: `${pmc.active_methods || 0} active payment method(s), ${pmc.linked_methods || 0} linked to physical location.`,
      missing_configuration: Number(pmc.linked_methods) > 0 ? [] : ['Link payment methods to cashier desk facility_locations'],
      required_action: 'Link active payment methods to cashier desk locations.',
      responsible_role: 'finance_manager / cashier',
      operational_impact: 'Cashier shifts and payment methods are not tied to physical desks.',
      tab: 'payments',
    },
    {
      key: 'security_mfa',
      label: 'Staff Accounts & Director MFA Readiness',
      status: Number(staff.cnt) > 1 && Number(fdirMfa.active_mfa_fdir) > 0 ? 'ready' : 'needs_verification',
      reason: `${staff.cnt || 0} active user(s); ${fdirMfa.active_mfa_fdir || 0}/${fdirMfa.total_fdir || 0} active Director(s) of Finance with TOTP MFA.`,
      missing_configuration: [
        ...(Number(staff.cnt) <= 1 ? ['Active operational staff accounts beyond admin'] : []),
        ...(Number(fdirMfa.active_mfa_fdir) === 0 ? ['Active Director of Finance with TOTP MFA enrolled'] : []),
      ],
      required_action: 'Provision authorized hospital staff and enroll Director of Finance TOTP MFA.',
      responsible_role: 'admin / director_of_finance',
      operational_impact: 'Refund approvals require an active MFA-enrolled Director of Finance.',
      tab: 'staff',
    },
    {
      key: 'financial_accounting',
      label: 'General Ledger & Accounting Reconciliation',
      status: glRecon.all_reconciled && glRecon.trial_balance_balanced ? 'ready' : 'blocked',
      reason: glRecon.all_reconciled ? 'Trial balance and operational GL reconciliation balanced.' : 'GL reconciliation mismatch detected.',
      missing_configuration: glRecon.all_reconciled ? [] : ['Resolve GL reconciliation variance'],
      required_action: glRecon.all_reconciled ? 'None' : 'Inspect GL Reconciliation in Finance Accounting.',
      responsible_role: 'director_of_finance / accountant',
      operational_impact: 'Financial reporting integrity depends on balanced GL.',
      tab: 'payments',
    },
  ];

  const summaryCounts = centralReadiness.reduce(
    (acc, d) => {
      acc[d.status] = (acc[d.status] || 0) + 1;
      return acc;
    },
    { ready: 0, incomplete: 0, needs_verification: 0, blocked: 0 }
  );
  const overallStatus = summaryCounts.blocked > 0
    ? 'blocked'
    : summaryCounts.incomplete > 0
      ? 'incomplete'
      : summaryCounts.needs_verification > 0
        ? 'needs_verification'
        : 'ready';

  return {
    facility_configured: Number(fac.cnt) > 0,
    departments_active: Number(depts.cnt || 0),
    wards_active: Number(wards.cnt || 0),
    beds: {
      total: Number(beds.total || 0),
      available: Number(beds.available || 0),
      occupied: Number(beds.occupied || 0),
      maintenance: Number(beds.maintenance || 0),
      cleaning: Number(beds.cleaning || 0),
      reserved: Number(beds.reserved || 0),
    },
    locations_active: Number(locs.cnt || 0),
    services_active: Number(srvs.services_cnt || 0),
    tariff_prices_active: Number(srvs.prices_cnt || 0),
    unpriced_active_services: Number(unpriced.cnt || 0),
    drugs_active: Number(drugs.total || 0),
    drugs_low_stock: Number(drugs.low_stock || 0),
    insurers_active: Number(ins.cnt || 0),
    staff_active: Number(staff.cnt || 0),
    overall_status: overallStatus,
    summary_counts: summaryCounts,
    domains,
    central_readiness: centralReadiness,
    validation_issues: validationIssues,
  };
}

module.exports = {
  getFacilityProfile,
  upsertFacilityProfile,
  listLocations,
  createLocation,
  updateLocation,
  listWards,
  createWard,
  updateWard,
  listBeds,
  createBed,
  updateBed,
  listStaffAssignments,
  createStaffAssignment,
  updateStaffAssignment,
  listStaffSchedules,
  createStaffSchedule,
  updateStaffSchedule,
  listDepartmentServices,
  upsertDepartmentService,
  updateDepartmentService,
  listPaymentMethodConfigs,
  updatePaymentMethodConfig,
  listStores,
  createStore,
  updateStore,
  listServicesCatalog,
  listUnpricedActiveServices,
  getOperationalReadiness,
};
