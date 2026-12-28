const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const { resolveReportFacilityScope } = require('./reportScope.service');

const FACILITY_TYPES = ['hospital', 'clinic', 'health_center', 'hq'];
const OPERATING_STATUSES = ['open', 'restricted', 'emergency_only', 'closed'];
const ROOM_TYPES = ['general', 'private', 'semi_private', 'icu', 'isolation', 'maternity', 'pediatric', 'emergency'];
const ROOM_STATUSES = ['active', 'maintenance', 'closed'];
const EQUIPMENT_STATUSES = ['available', 'in_use', 'maintenance', 'unavailable', 'retired'];
const MAINTENANCE_TYPES = ['preventive', 'corrective', 'calibration', 'inspection'];
const MAINTENANCE_OUTCOMES = ['passed', 'needs_repair', 'out_of_service'];
const ABSENCE_TYPES = ['leave', 'sick', 'training', 'off_duty', 'other'];
const ABSENCE_STATUSES = ['approved', 'pending', 'cancelled'];

function resolveConfigFacilityScope(user, requestedFacilityId = null) {
  return resolveReportFacilityScope(user, [], requestedFacilityId);
}

function assertFacilityAuthorized(scope, facilityId) {
  if (!scope || scope.allowedFacilityIds === null) return;
  if (!facilityId || !scope.allowedFacilityIds.includes(Number(facilityId))) {
    throw new AppError(403, 'Access to the requested facility is denied.', 'FORBIDDEN_FACILITY');
  }
}

async function listFacilities({ scope = null } = {}) {
  let where = '';
  const params = [];
  if (scope && Array.isArray(scope.effectiveFacilityIds) && scope.effectiveFacilityIds.length > 0) {
    const ph = scope.effectiveFacilityIds.map(() => '?').join(',');
    where = `WHERE id IN (${ph})`;
    params.push(...scope.effectiveFacilityIds);
  }
  const [rows] = await pool.execute(
    `SELECT f.*, pf.name AS parent_facility_name
     FROM facilities f
     LEFT JOIN facilities pf ON pf.id = f.parent_facility_id
     ${where}
     ORDER BY f.id ASC`,
    params
  );
  return rows;
}

async function createFacility(payload, actorId) {
  const {
    code,
    name,
    facility_type: facilityType = 'hospital',
    registration_no: registrationNo = null,
    phone = null,
    email = null,
    address = null,
    province = null,
    district = null,
    default_tariff_level: defaultTariffLevel = 1,
    operating_status: operatingStatus = 'open',
    operating_hours: operatingHours = null,
    parent_facility_id: parentFacilityId = null,
    admission_deposit_days: admissionDepositDays = null,
    admission_deposit_service_id: admissionDepositServiceId = null,
    bed_transfer_service_id: bedTransferServiceId = null,
  } = payload || {};

  if (!code || !name || !FACILITY_TYPES.includes(facilityType)) {
    throw new AppError(400, 'code, name, and valid facility_type are required.', 'VALIDATION_ERROR');
  }
  const lvl = Number(defaultTariffLevel);
  if (![1, 2, 3].includes(lvl)) {
    throw new AppError(400, 'default_tariff_level must be 1 (Primary), 2 (Secondary), or 3 (Tertiary).', 'VALIDATION_ERROR');
  }
  if (!OPERATING_STATUSES.includes(operatingStatus)) {
    throw new AppError(400, `operating_status must be one of: ${OPERATING_STATUSES.join(', ')}`, 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const [dup] = await conn.execute(`SELECT id FROM facilities WHERE UPPER(code) = UPPER(?) LIMIT 1`, [String(code).trim()]);
    if (dup.length > 0) {
      throw new AppError(409, 'Facility code already exists.', 'DUPLICATE_FACILITY_CODE');
    }
    if (parentFacilityId) {
      const [pRows] = await conn.execute(`SELECT id FROM facilities WHERE id = ? LIMIT 1`, [Number(parentFacilityId)]);
      if (pRows.length === 0) throw new AppError(400, 'Parent facility not found.', 'VALIDATION_ERROR');
    }
    const [ins] = await conn.execute(
      `INSERT INTO facilities
       (code, name, facility_type, registration_no, phone, email, address, province, district,
        default_tariff_level, operating_status, operating_hours, parent_facility_id,
        admission_deposit_days, admission_deposit_service_id, bed_transfer_service_id, is_active, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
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
        parentFacilityId ? Number(parentFacilityId) : null,
        admissionDepositDays !== null && admissionDepositDays !== undefined && admissionDepositDays !== '' ? Number(admissionDepositDays) : null,
        admissionDepositServiceId ? Number(admissionDepositServiceId) : null,
        bedTransferServiceId ? Number(bedTransferServiceId) : null,
        actorId,
      ]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'facilities',
        recordId: ins.insertId,
        newValue: { code: String(code).trim().toUpperCase(), name: String(name).trim(), default_tariff_level: lvl },
        reason: 'Facility profile created',
      },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM facilities WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function updateFacility(id, payload, actorId, scope = null) {
  assertFacilityAuthorized(scope, id);
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM facilities WHERE id = ? FOR UPDATE`, [id]);
    if (rows.length === 0) throw new AppError(404, 'Facility not found.', 'FACILITY_NOT_FOUND');
    const cur = rows[0];

    const nextCode = payload.code ? String(payload.code).trim().toUpperCase() : cur.code;
    const nextName = payload.name ? String(payload.name).trim() : cur.name;
    const nextType = payload.facility_type || cur.facility_type;
    if (!FACILITY_TYPES.includes(nextType)) {
      throw new AppError(400, 'Invalid facility_type.', 'VALIDATION_ERROR');
    }
    const nextLvl = payload.default_tariff_level !== undefined ? Number(payload.default_tariff_level) : cur.default_tariff_level;
    if (![1, 2, 3].includes(nextLvl)) {
      throw new AppError(400, 'default_tariff_level must be 1, 2, or 3.', 'VALIDATION_ERROR');
    }
    const nextStatus = payload.operating_status || cur.operating_status;
    if (!OPERATING_STATUSES.includes(nextStatus)) {
      throw new AppError(400, 'Invalid operating_status.', 'VALIDATION_ERROR');
    }
    if (nextCode !== cur.code) {
      const [dup] = await conn.execute(`SELECT id FROM facilities WHERE UPPER(code) = UPPER(?) AND id <> ? LIMIT 1`, [nextCode, id]);
      if (dup.length > 0) throw new AppError(409, 'Facility code already exists.', 'DUPLICATE_FACILITY_CODE');
    }

    await conn.execute(
      `UPDATE facilities
       SET code = ?, name = ?, facility_type = ?, registration_no = ?, phone = ?, email = ?,
           address = ?, province = ?, district = ?, default_tariff_level = ?, operating_status = ?, operating_hours = ?,
           admission_deposit_days = ?, admission_deposit_service_id = ?, bed_transfer_service_id = ?, is_active = ?, updated_by = ?
       WHERE id = ?`,
      [
        nextCode,
        nextName,
        nextType,
        payload.registration_no !== undefined ? payload.registration_no : cur.registration_no,
        payload.phone !== undefined ? payload.phone : cur.phone,
        payload.email !== undefined ? payload.email : cur.email,
        payload.address !== undefined ? payload.address : cur.address,
        payload.province !== undefined ? payload.province : cur.province,
        payload.district !== undefined ? payload.district : cur.district,
        nextLvl,
        nextStatus,
        payload.operating_hours !== undefined ? payload.operating_hours : cur.operating_hours,
        payload.admission_deposit_days !== undefined ? (payload.admission_deposit_days === null || payload.admission_deposit_days === '' ? null : Number(payload.admission_deposit_days)) : cur.admission_deposit_days,
        payload.admission_deposit_service_id !== undefined ? (payload.admission_deposit_service_id ? Number(payload.admission_deposit_service_id) : null) : cur.admission_deposit_service_id,
        payload.bed_transfer_service_id !== undefined ? (payload.bed_transfer_service_id ? Number(payload.bed_transfer_service_id) : null) : cur.bed_transfer_service_id,
        payload.is_active !== undefined ? (payload.is_active ? 1 : 0) : cur.is_active,
        actorId,
        id,
      ]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'facilities',
        recordId: id,
        oldValue: { name: cur.name, default_tariff_level: cur.default_tariff_level, operating_status: cur.operating_status },
        newValue: { name: nextName, default_tariff_level: nextLvl, operating_status: nextStatus },
        reason: 'Facility profile updated',
      },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM facilities WHERE id = ?`, [id]);
    return updated[0];
  });
}

// ==================== WARD ROOMS ====================

async function listRooms({ wardId = null, facilityId = null, scope = null } = {}) {
  const clauses = [];
  const params = [];
  if (wardId) {
    clauses.push('wr.ward_id = ?');
    params.push(Number(wardId));
  }
  if (facilityId) {
    assertFacilityAuthorized(scope, facilityId);
    clauses.push('wr.facility_id = ?');
    params.push(Number(facilityId));
  } else if (scope && Array.isArray(scope.effectiveFacilityIds) && scope.effectiveFacilityIds.length > 0) {
    clauses.push(`wr.facility_id IN (${scope.effectiveFacilityIds.map(() => '?').join(',')})`);
    params.push(...scope.effectiveFacilityIds);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const [rows] = await pool.execute(
    `SELECT wr.*, w.ward_name,
            (SELECT COUNT(*) FROM beds b WHERE b.room_id = wr.id) AS assigned_beds
     FROM ward_rooms wr
     JOIN wards w ON w.id = wr.ward_id
     ${where}
     ORDER BY w.ward_name ASC, wr.room_number ASC`,
    params
  );
  return rows;
}

async function createRoom(payload, actorId, scope = null) {
  const {
    ward_id: wardId,
    room_number: roomNumber,
    room_name: roomName = null,
    room_type: roomType = 'general',
    bed_capacity: bedCapacity = 1,
    operational_status: operationalStatus = 'active',
    notes = null,
  } = payload || {};

  if (!wardId || !roomNumber || !String(roomNumber).trim()) {
    throw new AppError(400, 'ward_id and room_number are required.', 'VALIDATION_ERROR');
  }
  if (!ROOM_TYPES.includes(roomType)) {
    throw new AppError(400, `room_type must be one of: ${ROOM_TYPES.join(', ')}`, 'VALIDATION_ERROR');
  }
  if (!ROOM_STATUSES.includes(operationalStatus)) {
    throw new AppError(400, `operational_status must be one of: ${ROOM_STATUSES.join(', ')}`, 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const [wRows] = await conn.execute(`SELECT id, facility_id, is_active FROM wards WHERE id = ?`, [Number(wardId)]);
    if (wRows.length === 0) throw new AppError(404, 'Ward not found.', 'WARD_NOT_FOUND');
    const facId = wRows[0].facility_id ? Number(wRows[0].facility_id) : null;
    if (facId) assertFacilityAuthorized(scope, facId);

    const cleanNum = String(roomNumber).trim().toUpperCase();
    const [dup] = await conn.execute(`SELECT id FROM ward_rooms WHERE ward_id = ? AND room_number = ? LIMIT 1`, [Number(wardId), cleanNum]);
    if (dup.length > 0) throw new AppError(409, 'Room number already exists in this ward.', 'DUPLICATE_ROOM_NUMBER');

    const [ins] = await conn.execute(
      `INSERT INTO ward_rooms (facility_id, ward_id, room_number, room_name, room_type, bed_capacity, operational_status, notes, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [facId, Number(wardId), cleanNum, roomName || null, roomType, Math.max(1, Number(bedCapacity || 1)), operationalStatus, notes || null, actorId]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'ward_rooms',
        recordId: ins.insertId,
        newValue: { ward_id: Number(wardId), room_number: cleanNum, bed_capacity: Math.max(1, Number(bedCapacity || 1)) },
        reason: 'Ward room created',
      },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM ward_rooms WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function updateRoom(id, payload, actorId, scope = null) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM ward_rooms WHERE id = ? FOR UPDATE`, [id]);
    if (rows.length === 0) throw new AppError(404, 'Room not found.', 'ROOM_NOT_FOUND');
    const cur = rows[0];
    if (cur.facility_id) assertFacilityAuthorized(scope, cur.facility_id);

    const nextCap = payload.bed_capacity !== undefined ? Math.max(1, Number(payload.bed_capacity)) : cur.bed_capacity;
    const [[bedCnt]] = await conn.execute(`SELECT COUNT(*) AS cnt FROM beds WHERE room_id = ?`, [id]);
    if (Number(bedCnt.cnt || 0) > nextCap) {
      throw new AppError(409, `Room already has ${bedCnt.cnt} bed(s); capacity cannot be reduced below ${bedCnt.cnt}.`, 'ROOM_CAPACITY_EXCEEDED');
    }
    const nextType = payload.room_type || cur.room_type;
    if (!ROOM_TYPES.includes(nextType)) throw new AppError(400, 'Invalid room_type.', 'VALIDATION_ERROR');
    const nextStatus = payload.operational_status || cur.operational_status;
    if (!ROOM_STATUSES.includes(nextStatus)) throw new AppError(400, 'Invalid operational_status.', 'VALIDATION_ERROR');

    await conn.execute(
      `UPDATE ward_rooms SET room_name = ?, room_type = ?, bed_capacity = ?, operational_status = ?, notes = ?, updated_by = ? WHERE id = ?`,
      [
        payload.room_name !== undefined ? payload.room_name : cur.room_name,
        nextType,
        nextCap,
        nextStatus,
        payload.notes !== undefined ? payload.notes : cur.notes,
        actorId,
        id,
      ]
    );
    const [updated] = await conn.execute(`SELECT * FROM ward_rooms WHERE id = ?`, [id]);
    return updated[0];
  });
}

// ==================== EQUIPMENT & MAINTENANCE ====================

async function listEquipment({ facilityId = null, departmentId = null, locationId = null, operationalStatus = null, scope = null } = {}) {
  const clauses = [];
  const params = [];
  if (facilityId) {
    assertFacilityAuthorized(scope, facilityId);
    clauses.push('fe.facility_id = ?');
    params.push(Number(facilityId));
  } else if (scope && Array.isArray(scope.effectiveFacilityIds) && scope.effectiveFacilityIds.length > 0) {
    clauses.push(`fe.facility_id IN (${scope.effectiveFacilityIds.map(() => '?').join(',')})`);
    params.push(...scope.effectiveFacilityIds);
  }
  if (departmentId) {
    clauses.push('fe.department_id = ?');
    params.push(Number(departmentId));
  }
  if (locationId) {
    clauses.push('fe.location_id = ?');
    params.push(Number(locationId));
  }
  if (operationalStatus) {
    clauses.push('fe.operational_status = ?');
    params.push(operationalStatus);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const [rows] = await pool.execute(
    `SELECT fe.*, d.name AS department_name, fl.name AS location_name, f.name AS facility_name
     FROM facility_equipment fe
     JOIN facilities f ON f.id = fe.facility_id
     LEFT JOIN departments d ON d.id = fe.department_id
     LEFT JOIN facility_locations fl ON fl.id = fe.location_id
     ${where}
     ORDER BY fe.name ASC`,
    params
  );
  return rows;
}

async function createEquipment(payload, actorId, scope = null) {
  const {
    facility_id: facilityId,
    department_id: departmentId = null,
    location_id: locationId = null,
    equipment_code: equipmentCode,
    name,
    equipment_type: equipmentType = 'clinical',
    serial_number: serialNumber = null,
    manufacturer = null,
    model = null,
    operational_status: operationalStatus = 'available',
    next_maintenance_due_at: nextMaintenanceDueAt = null,
    notes = null,
  } = payload || {};

  const targetFac = facilityId ? Number(facilityId) : (scope?.effectiveFacilityId || null);
  if (!targetFac || !equipmentCode || !name) {
    throw new AppError(400, 'facility_id, equipment_code, and name are required.', 'VALIDATION_ERROR');
  }
  assertFacilityAuthorized(scope, targetFac);
  if (!EQUIPMENT_STATUSES.includes(operationalStatus)) {
    throw new AppError(400, `operational_status must be one of: ${EQUIPMENT_STATUSES.join(', ')}`, 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const cleanCode = String(equipmentCode).trim().toUpperCase();
    const [dup] = await conn.execute(`SELECT id FROM facility_equipment WHERE facility_id = ? AND equipment_code = ? LIMIT 1`, [targetFac, cleanCode]);
    if (dup.length > 0) throw new AppError(409, 'Equipment code already exists in this facility.', 'DUPLICATE_EQUIPMENT_CODE');

    if (departmentId) {
      const [dRows] = await conn.execute(`SELECT id, facility_id FROM departments WHERE id = ?`, [Number(departmentId)]);
      if (dRows.length === 0) throw new AppError(404, 'Department not found.', 'DEPARTMENT_NOT_FOUND');
      if (dRows[0].facility_id && Number(dRows[0].facility_id) !== targetFac) {
        throw new AppError(409, 'Department belongs to a different facility.', 'CROSS_FACILITY_ASSIGNMENT');
      }
    }
    if (locationId) {
      const [lRows] = await conn.execute(`SELECT id, facility_id FROM facility_locations WHERE id = ?`, [Number(locationId)]);
      if (lRows.length === 0) throw new AppError(404, 'Location not found.', 'LOCATION_NOT_FOUND');
      if (lRows[0].facility_id && Number(lRows[0].facility_id) !== targetFac) {
        throw new AppError(409, 'Location belongs to a different facility.', 'CROSS_FACILITY_ASSIGNMENT');
      }
    }

    const [ins] = await conn.execute(
      `INSERT INTO facility_equipment
       (facility_id, department_id, location_id, equipment_code, name, equipment_type, serial_number, manufacturer, model, operational_status, next_maintenance_due_at, notes, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [targetFac, departmentId ? Number(departmentId) : null, locationId ? Number(locationId) : null, cleanCode, String(name).trim(), equipmentType, serialNumber || null, manufacturer || null, model || null, operationalStatus, nextMaintenanceDueAt || null, notes || null, actorId]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'facility_equipment',
        recordId: ins.insertId,
        newValue: { facility_id: targetFac, equipment_code: cleanCode, name, operational_status: operationalStatus },
        reason: 'Equipment registered',
      },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM facility_equipment WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function updateEquipment(id, payload, actorId, scope = null) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM facility_equipment WHERE id = ? FOR UPDATE`, [id]);
    if (rows.length === 0) throw new AppError(404, 'Equipment not found.', 'EQUIPMENT_NOT_FOUND');
    const cur = rows[0];
    assertFacilityAuthorized(scope, cur.facility_id);

    const nextStatus = payload.operational_status || cur.operational_status;
    if (!EQUIPMENT_STATUSES.includes(nextStatus)) {
      throw new AppError(400, `operational_status must be one of: ${EQUIPMENT_STATUSES.join(', ')}`, 'VALIDATION_ERROR');
    }

    await conn.execute(
      `UPDATE facility_equipment
       SET department_id = ?, location_id = ?, name = ?, equipment_type = ?, serial_number = ?,
           manufacturer = ?, model = ?, operational_status = ?, next_maintenance_due_at = ?, notes = ?, updated_by = ?
       WHERE id = ?`,
      [
        payload.department_id !== undefined ? (payload.department_id ? Number(payload.department_id) : null) : cur.department_id,
        payload.location_id !== undefined ? (payload.location_id ? Number(payload.location_id) : null) : cur.location_id,
        payload.name ? String(payload.name).trim() : cur.name,
        payload.equipment_type || cur.equipment_type,
        payload.serial_number !== undefined ? payload.serial_number : cur.serial_number,
        payload.manufacturer !== undefined ? payload.manufacturer : cur.manufacturer,
        payload.model !== undefined ? payload.model : cur.model,
        nextStatus,
        payload.next_maintenance_due_at !== undefined ? payload.next_maintenance_due_at : cur.next_maintenance_due_at,
        payload.notes !== undefined ? payload.notes : cur.notes,
        actorId,
        id,
      ]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'facility_equipment',
        recordId: id,
        oldValue: { operational_status: cur.operational_status },
        newValue: { operational_status: nextStatus },
        reason: 'Equipment updated',
      },
      conn
    );
    const [updated] = await conn.execute(`SELECT * FROM facility_equipment WHERE id = ?`, [id]);
    return updated[0];
  });
}

async function listEquipmentMaintenance(equipmentId, scope = null) {
  const [eqRows] = await pool.execute(`SELECT id, facility_id FROM facility_equipment WHERE id = ?`, [equipmentId]);
  if (eqRows.length === 0) throw new AppError(404, 'Equipment not found.', 'EQUIPMENT_NOT_FOUND');
  assertFacilityAuthorized(scope, eqRows[0].facility_id);
  const [rows] = await pool.execute(
    `SELECT * FROM equipment_maintenance_logs WHERE equipment_id = ? ORDER BY performed_at DESC, id DESC`,
    [equipmentId]
  );
  return rows;
}

async function recordEquipmentMaintenance(equipmentId, payload, actorId, scope = null) {
  const {
    maintenance_type: maintenanceType = 'inspection',
    description,
    performed_by: performedBy = null,
    performed_at: performedAt = null,
    next_due_at: nextDueAt = null,
    outcome_status: outcomeStatus = 'passed',
    notes = null,
  } = payload || {};

  if (!description || !String(description).trim()) {
    throw new AppError(400, 'Maintenance description is required.', 'VALIDATION_ERROR');
  }
  if (!MAINTENANCE_TYPES.includes(maintenanceType)) {
    throw new AppError(400, 'Invalid maintenance_type.', 'VALIDATION_ERROR');
  }
  if (!MAINTENANCE_OUTCOMES.includes(outcomeStatus)) {
    throw new AppError(400, 'Invalid outcome_status.', 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const [eqRows] = await conn.execute(`SELECT * FROM facility_equipment WHERE id = ? FOR UPDATE`, [equipmentId]);
    if (eqRows.length === 0) throw new AppError(404, 'Equipment not found.', 'EQUIPMENT_NOT_FOUND');
    const eq = eqRows[0];
    assertFacilityAuthorized(scope, eq.facility_id);

    const perfDate = performedAt ? new Date(performedAt) : new Date();
    const [ins] = await conn.execute(
      `INSERT INTO equipment_maintenance_logs
       (equipment_id, facility_id, maintenance_type, description, performed_by, performed_at, next_due_at, outcome_status, notes, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [equipmentId, eq.facility_id, maintenanceType, String(description).trim(), performedBy || null, perfDate, nextDueAt || null, outcomeStatus, notes || null, actorId]
    );

    const nextEqStatus = outcomeStatus === 'out_of_service'
      ? 'unavailable'
      : outcomeStatus === 'needs_repair'
        ? 'maintenance'
        : 'available';

    await conn.execute(
      `UPDATE facility_equipment SET last_maintenance_at = ?, next_maintenance_due_at = COALESCE(?, next_maintenance_due_at), operational_status = ?, updated_by = ? WHERE id = ?`,
      [perfDate, nextDueAt || null, nextEqStatus, actorId, equipmentId]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'equipment_maintenance_logs',
        recordId: ins.insertId,
        newValue: { equipment_id: equipmentId, outcome_status: outcomeStatus, next_equipment_status: nextEqStatus },
        reason: 'Equipment maintenance logged',
      },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM equipment_maintenance_logs WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

// ==================== STAFF ABSENCES ====================

async function listStaffAbsences({ facilityId = null, userId = null, scope = null } = {}) {
  const clauses = [];
  const params = [];
  if (facilityId) {
    assertFacilityAuthorized(scope, facilityId);
    clauses.push('sa.facility_id = ?');
    params.push(Number(facilityId));
  } else if (scope && Array.isArray(scope.effectiveFacilityIds) && scope.effectiveFacilityIds.length > 0) {
    clauses.push(`sa.facility_id IN (${scope.effectiveFacilityIds.map(() => '?').join(',')})`);
    params.push(...scope.effectiveFacilityIds);
  }
  if (userId) {
    clauses.push('sa.user_id = ?');
    params.push(Number(userId));
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const [rows] = await pool.execute(
    `SELECT sa.*, u.full_name AS user_name, d.name AS department_name
     FROM staff_absences sa
     JOIN users u ON u.id = sa.user_id
     LEFT JOIN departments d ON d.id = sa.department_id
     ${where}
     ORDER BY sa.start_date DESC, sa.id DESC`,
    params
  );
  return rows;
}

async function createStaffAbsence(payload, actorId, scope = null) {
  const {
    facility_id: facilityId,
    user_id: userId,
    department_id: departmentId = null,
    absence_type: absenceType = 'leave',
    start_date: startDate,
    end_date: endDate,
    status = 'approved',
    reason = null,
  } = payload || {};

  const targetFac = facilityId ? Number(facilityId) : (scope?.effectiveFacilityId || null);
  if (!targetFac || !userId || !startDate || !endDate) {
    throw new AppError(400, 'facility_id, user_id, start_date, and end_date are required.', 'VALIDATION_ERROR');
  }
  assertFacilityAuthorized(scope, targetFac);
  if (!ABSENCE_TYPES.includes(absenceType)) throw new AppError(400, 'Invalid absence_type.', 'VALIDATION_ERROR');
  if (!ABSENCE_STATUSES.includes(status)) throw new AppError(400, 'Invalid absence status.', 'VALIDATION_ERROR');
  if (String(startDate) > String(endDate)) {
    throw new AppError(400, 'start_date cannot be after end_date.', 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const [uRows] = await conn.execute(`SELECT id, primary_facility_id FROM users WHERE id = ?`, [Number(userId)]);
    if (uRows.length === 0) throw new AppError(404, 'Staff user not found.', 'USER_NOT_FOUND');

    const [ins] = await conn.execute(
      `INSERT INTO staff_absences (facility_id, user_id, department_id, absence_type, start_date, end_date, status, reason, approved_by, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [targetFac, Number(userId), departmentId ? Number(departmentId) : null, absenceType, startDate, endDate, status, reason || null, status === 'approved' ? actorId : null, actorId]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'staff_absences',
        recordId: ins.insertId,
        newValue: { facility_id: targetFac, user_id: Number(userId), absence_type: absenceType, start_date: startDate, end_date: endDate },
        reason: 'Staff absence recorded',
      },
      conn
    );
    const [rows] = await conn.execute(`SELECT * FROM staff_absences WHERE id = ?`, [ins.insertId]);
    return rows[0];
  });
}

async function updateStaffAbsence(id, payload, actorId, scope = null) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(`SELECT * FROM staff_absences WHERE id = ? FOR UPDATE`, [id]);
    if (rows.length === 0) throw new AppError(404, 'Staff absence record not found.', 'ABSENCE_NOT_FOUND');
    const cur = rows[0];
    assertFacilityAuthorized(scope, cur.facility_id);
    const nextStatus = payload.status || cur.status;
    if (!ABSENCE_STATUSES.includes(nextStatus)) throw new AppError(400, 'Invalid absence status.', 'VALIDATION_ERROR');
    await conn.execute(
      `UPDATE staff_absences SET status = ?, reason = ?, approved_by = COALESCE(approved_by, ?) WHERE id = ?`,
      [nextStatus, payload.reason !== undefined ? payload.reason : cur.reason, nextStatus === 'approved' ? actorId : null, id]
    );
    const [updated] = await conn.execute(`SELECT * FROM staff_absences WHERE id = ?`, [id]);
    return updated[0];
  });
}

// ==================== CONFIGURATION VALIDATION ENGINE ====================

async function getValidationIssues({ facilityId = null } = {}) {
  const facParams = facilityId ? [Number(facilityId)] : [];
  const [facRows] = await pool.execute(
    facilityId
      ? `SELECT * FROM facilities WHERE id = ?`
      : `SELECT * FROM facilities WHERE is_active = 1 ORDER BY id ASC LIMIT 1`,
    facParams
  );
  const fac = facRows[0] || null;
  const facId = fac ? Number(fac.id) : (facilityId ? Number(facilityId) : null);

  const missingFacilityConfig = [];
  if (!fac) {
    missingFacilityConfig.push('No active facility profile configured');
  } else {
    if (!fac.phone && !fac.email) missingFacilityConfig.push('Facility contact phone/email is missing');
    if (![1, 2, 3].includes(Number(fac.default_tariff_level))) missingFacilityConfig.push('Facility tariff level (1/2/3) is not configured');
    if (!fac.operating_hours) missingFacilityConfig.push('Facility operating hours are not set');
  }

  const deptWhere = facId ? `d.facility_id = ? AND d.is_active = 1` : `d.is_active = 1`;
  const deptParams = facId ? [facId] : [];
  const [deptsWithoutServices] = await pool.execute(
    `SELECT d.id, d.name, d.type
     FROM departments d
     WHERE ${deptWhere}
       AND NOT EXISTS (SELECT 1 FROM department_services ds WHERE ds.department_id = d.id AND ds.is_active = 1)
     ORDER BY d.name ASC`,
    deptParams
  );

  const tariffLevel = fac ? Number(fac.default_tariff_level || 1) : 1;
  const priceCol = tariffLevel === 3 ? 'sp.price_level3' : tariffLevel === 2 ? 'sp.price_level2' : 'sp.price_level1';
  const [servicesWithoutValidTariffs] = await pool.execute(
    `SELECT s.id, s.rhic_code AS code, s.name, s.service_type
     FROM services s
     WHERE s.is_active = 1
       AND NOT EXISTS (
         SELECT 1 FROM service_prices sp
         WHERE sp.service_id = s.id AND sp.is_active = 1 AND ${priceCol} > 0
       )
     ORDER BY s.name ASC
     LIMIT 50`
  );

  const wardWhere = facId ? `w.facility_id = ? AND w.is_active = 1` : `w.is_active = 1`;
  const [wardsWithoutUsableBeds] = await pool.execute(
    `SELECT w.id, w.ward_name, w.ward_type,
            (SELECT COUNT(*) FROM beds b WHERE b.ward_id = w.id) AS total_beds,
            (SELECT COUNT(*) FROM beds b WHERE b.ward_id = w.id AND b.status = 'available') AS available_beds
     FROM wards w
     WHERE ${wardWhere}
       AND NOT EXISTS (SELECT 1 FROM beds b WHERE b.ward_id = w.id AND b.status = 'available')
     ORDER BY w.ward_name ASC`,
    deptParams
  );

  const staffWhere = facId
    ? `u.is_active = 1 AND (u.account_status = 'active' OR u.account_status IS NULL) AND u.primary_facility_id = ?`
    : `u.is_active = 1 AND (u.account_status = 'active' OR u.account_status IS NULL)`;
  const [unassignedStaff] = await pool.execute(
    `SELECT u.id, u.full_name, u.email
     FROM users u
     WHERE ${staffWhere}
       AND EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = u.id AND ur.is_active = 1)
       AND NOT EXISTS (SELECT 1 FROM staff_assignments sa WHERE sa.user_id = u.id AND sa.is_active = 1)
     ORDER BY u.full_name ASC
     LIMIT 50`,
    deptParams
  );

  const [missingSchedules] = await pool.execute(
    `SELECT DISTINCT u.id, u.full_name, d.name AS department_name
     FROM staff_assignments sa
     JOIN users u ON u.id = sa.user_id AND u.is_active = 1
     JOIN departments d ON d.id = sa.department_id
     WHERE sa.is_active = 1 ${facId ? 'AND d.facility_id = ?' : ''}
       AND NOT EXISTS (SELECT 1 FROM staff_schedules ss WHERE ss.user_id = u.id AND ss.is_active = 1)
     ORDER BY u.full_name ASC
     LIMIT 50`,
    deptParams
  );

  const [conflictingSchedules] = await pool.execute(
    `SELECT s1.id AS schedule_a_id, s2.id AS schedule_b_id, u.full_name, s1.day_of_week,
            s1.start_time AS a_start, s1.end_time AS a_end, s2.start_time AS b_start, s2.end_time AS b_end
     FROM staff_schedules s1
     JOIN staff_schedules s2 ON s1.user_id = s2.user_id AND s1.day_of_week = s2.day_of_week AND s1.id < s2.id
     JOIN users u ON u.id = s1.user_id
     JOIN departments d ON d.id = s1.department_id
     WHERE s1.is_active = 1 AND s2.is_active = 1
       AND s1.start_time < s2.end_time AND s1.end_time > s2.start_time
       ${facId ? 'AND d.facility_id = ?' : ''}`,
    deptParams
  );

  const [unavailableEquipment] = await pool.execute(
    `SELECT fe.id, fe.equipment_code, fe.name, fe.equipment_type, fe.operational_status,
            d.name AS department_name, fl.name AS location_name
     FROM facility_equipment fe
     LEFT JOIN departments d ON d.id = fe.department_id
     LEFT JOIN facility_locations fl ON fl.id = fe.location_id
     WHERE fe.operational_status IN ('unavailable', 'maintenance')
       ${facId ? 'AND fe.facility_id = ?' : ''}
     ORDER BY fe.name ASC`,
    deptParams
  );

  const blockingErrors = [];
  if (missingFacilityConfig.length > 0) {
    blockingErrors.push({ key: 'missing_facility_configuration', label: 'Facility Profile Incomplete', count: missingFacilityConfig.length, tab: 'profile', detail: missingFacilityConfig.join('; ') });
  }
  if (deptsWithoutServices.length > 0) {
    blockingErrors.push({ key: 'departments_without_services', label: 'Departments Without Service Mappings', count: deptsWithoutServices.length, tab: 'services', detail: deptsWithoutServices.map((d) => d.name).slice(0, 5).join(', ') });
  }
  if (servicesWithoutValidTariffs.length > 0) {
    blockingErrors.push({ key: 'services_without_valid_tariffs', label: `Services Missing Tariff Level ${tariffLevel} Price`, count: servicesWithoutValidTariffs.length, tab: 'tariffs', detail: servicesWithoutValidTariffs.map((s) => s.name).slice(0, 5).join(', ') });
  }
  if (wardsWithoutUsableBeds.length > 0) {
    blockingErrors.push({ key: 'wards_without_usable_beds', label: 'Wards Without Usable (Available) Beds', count: wardsWithoutUsableBeds.length, tab: 'wards', detail: wardsWithoutUsableBeds.map((w) => w.ward_name).slice(0, 5).join(', ') });
  }
  if (unassignedStaff.length > 0) {
    blockingErrors.push({ key: 'unassigned_staff', label: 'Active Staff Without Department Assignment', count: unassignedStaff.length, tab: 'staff', detail: unassignedStaff.map((u) => u.full_name).slice(0, 5).join(', ') });
  }
  if (missingSchedules.length > 0 || conflictingSchedules.length > 0) {
    blockingErrors.push({ key: 'schedule_issues', label: 'Missing or Conflicting Staff Schedules', count: missingSchedules.length + conflictingSchedules.length, tab: 'staff', detail: `${missingSchedules.length} unscheduled, ${conflictingSchedules.length} conflicting` });
  }
  if (unavailableEquipment.length > 0) {
    blockingErrors.push({ key: 'unavailable_equipment', label: 'Equipment Marked Unavailable / Maintenance', count: unavailableEquipment.length, tab: 'locations', detail: unavailableEquipment.map((e) => `${e.name} (${e.operational_status})`).slice(0, 5).join(', ') });
  }

  return {
    facility_id: facId,
    tariff_level: tariffLevel,
    missing_facility_configuration: missingFacilityConfig,
    departments_without_services: deptsWithoutServices,
    services_without_valid_tariffs: servicesWithoutValidTariffs,
    wards_without_usable_beds: wardsWithoutUsableBeds,
    unassigned_staff: unassignedStaff,
    missing_schedules: missingSchedules,
    conflicting_schedules: conflictingSchedules,
    unavailable_equipment: unavailableEquipment,
    blocking_errors: blockingErrors,
  };
}

module.exports = {
  FACILITY_TYPES,
  OPERATING_STATUSES,
  ROOM_TYPES,
  ROOM_STATUSES,
  EQUIPMENT_STATUSES,
  MAINTENANCE_TYPES,
  MAINTENANCE_OUTCOMES,
  ABSENCE_TYPES,
  ABSENCE_STATUSES,
  resolveConfigFacilityScope,
  assertFacilityAuthorized,
  listFacilities,
  createFacility,
  updateFacility,
  listRooms,
  createRoom,
  updateRoom,
  listEquipment,
  createEquipment,
  updateEquipment,
  listEquipmentMaintenance,
  recordEquipmentMaintenance,
  listStaffAbsences,
  createStaffAbsence,
  updateStaffAbsence,
  getValidationIssues,
};
