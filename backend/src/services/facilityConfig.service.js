const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');

const FACILITY_TYPES = ['hospital', 'clinic', 'health_center', 'hq'];
const OPERATING_STATUSES = ['open', 'restricted', 'emergency_only', 'closed'];
const LOCATION_TYPES = ['consultation_room', 'lab_section', 'imaging_room', 'pharmacy_location', 'operating_room', 'procedure_room', 'triage_station', 'other'];
const LOCATION_STATUSES = ['active', 'maintenance', 'closed'];
const BED_TYPES = ['standard', 'icu', 'pediatric', 'maternity', 'isolation', 'emergency'];
const BED_STATUSES = ['available', 'occupied', 'maintenance', 'reserved', 'cleaning'];

async function getFacilityProfile() {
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
    let facId;
    if (existing.length === 0) {
      const [ins] = await conn.execute(
        `INSERT INTO facilities
         (code, name, facility_type, registration_no, phone, email, address, province, district, default_tariff_level, operating_status, operating_hours, is_active, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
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
          actorId,
        ]
      );
      facId = ins.insertId;
    } else {
      facId = existing[0].id;
      await conn.execute(
        `UPDATE facilities
         SET code = ?, name = ?, facility_type = ?, registration_no = ?, phone = ?, email = ?,
             address = ?, province = ?, district = ?, default_tariff_level = ?, operating_status = ?, operating_hours = ?, updated_by = ?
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

async function listLocations({ locationType = null } = {}) {
  const where = locationType ? 'WHERE fl.location_type = ?' : '';
  const params = locationType ? [locationType] : [];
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
  departmentId = null,
  roomNumber = null,
  operationalStatus = 'active',
  capacity = 1,
  notes = null,
  equipmentRef = null,
  equipmentVerified = false,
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
    const [ins] = await conn.execute(
      `INSERT INTO facility_locations
       (location_code, name, location_type, department_id, room_number, operational_status, capacity, notes, equipment_ref, equipment_verified)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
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

async function listWards() {
  const [rows] = await pool.execute(
    `SELECT w.*, d.name AS department_name,
            (SELECT COUNT(*) FROM beds b WHERE b.ward_id = w.id) AS total_beds,
            (SELECT COUNT(*) FROM beds b WHERE b.ward_id = w.id AND b.status = 'available') AS available_beds,
            (SELECT COUNT(*) FROM beds b WHERE b.ward_id = w.id AND b.status = 'occupied') AS occupied_beds
     FROM wards w
     LEFT JOIN departments d ON d.id = w.department_id
     ORDER BY w.ward_name ASC`
  );
  return rows;
}

async function createWard({ wardName, wardType = 'General', departmentId = null, isActive = true, actorId }) {
  if (!wardName || !String(wardName).trim()) {
    throw new AppError(400, 'ward_name is required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [ins] = await conn.execute(
      `INSERT INTO wards (ward_name, ward_type, department_id, is_active) VALUES (?, ?, ?, ?)`,
      [String(wardName).trim(), wardType || 'General', departmentId || null, isActive ? 1 : 0]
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
    await conn.execute(
      `UPDATE wards SET ward_name = ?, ward_type = ?, department_id = ?, is_active = ? WHERE id = ?`,
      [
        payload.ward_name ? String(payload.ward_name).trim() : cur.ward_name,
        payload.ward_type !== undefined ? payload.ward_type : cur.ward_type,
        payload.department_id !== undefined ? payload.department_id : cur.department_id,
        payload.is_active !== undefined ? (payload.is_active ? 1 : 0) : cur.is_active,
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

async function listBeds({ wardId = null } = {}) {
  const where = wardId ? 'WHERE b.ward_id = ?' : '';
  const params = wardId ? [Number(wardId)] : [];
  const [rows] = await pool.execute(
    `SELECT b.*, w.ward_name, w.ward_type,
            a.id AS active_admission_id, p.full_name AS patient_name, p.patient_no
     FROM beds b
     JOIN wards w ON w.id = b.ward_id
     LEFT JOIN admissions a ON a.bed_id = b.id AND a.status = 'admitted'
     LEFT JOIN patients p ON p.id = a.patient_id
     ${where}
     ORDER BY w.ward_name ASC, b.bed_number ASC`,
    params
  );
  return rows;
}

async function createBed({ wardId, bedNumber, bedType = 'standard', status = 'available', dailyRate = 0, notes = null, actorId }) {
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
    const [wRows] = await conn.execute(`SELECT id FROM wards WHERE id = ?`, [wardId]);
    if (wRows.length === 0) throw new AppError(404, 'Ward not found.', 'WARD_NOT_FOUND');
    const [dup] = await conn.execute(`SELECT id FROM beds WHERE ward_id = ? AND bed_number = ?`, [wardId, String(bedNumber).trim()]);
    if (dup.length > 0) throw new AppError(409, 'Bed number already exists in this ward.', 'DUPLICATE_BED_NUMBER');
    const [ins] = await conn.execute(
      `INSERT INTO beds (ward_id, bed_number, bed_type, status, daily_rate, notes)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [wardId, String(bedNumber).trim(), bedType, status, Number(dailyRate || 0), notes || null]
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
  return withTransaction(async (conn) => {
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
    const list = await listStaffAssignments({ userId });
    return list.find((x) => Number(x.id) === Number(ins.insertId));
  });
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

async function getOperationalReadiness() {
  const [[fac]] = await pool.execute(`SELECT COUNT(*) AS cnt FROM facilities WHERE is_active = 1`);
  const [[depts]] = await pool.execute(`SELECT COUNT(*) AS cnt FROM departments WHERE is_active = 1`);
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
            SUM(CASE WHEN equipment_verified = 1 THEN 1 ELSE 0 END) AS verified_diag
     FROM facility_locations
     WHERE location_type IN ('lab_section','imaging_room') AND operational_status = 'active'`
  );
  const [[staffAssign]] = await pool.execute(`SELECT COUNT(*) AS cnt FROM staff_assignments WHERE is_active = 1`);
  const [[staffSched]] = await pool.execute(`SELECT COUNT(*) AS cnt FROM staff_schedules WHERE is_active = 1`);
  const [[deptSrvs]] = await pool.execute(`SELECT COUNT(*) AS cnt FROM department_services WHERE is_active = 1`);
  const [[srvs]] = await pool.execute(`SELECT COUNT(*) AS services_cnt, (SELECT COUNT(*) FROM service_prices WHERE is_active = 1) AS prices_cnt FROM services WHERE is_active = 1`);
  const [[drugs]] = await pool.execute(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN stock_qty <= COALESCE(reorder_level, 10) THEN 1 ELSE 0 END) AS low_stock
     FROM drugs WHERE COALESCE(is_active, 1) = 1`
  );
  const [[pmc]] = await pool.execute(
    `SELECT COUNT(*) AS active_methods, SUM(CASE WHEN location_id IS NOT NULL THEN 1 ELSE 0 END) AS linked_methods
     FROM payment_method_configs WHERE is_active = 1`
  );
  const [[ins]] = await pool.execute(
    `SELECT COUNT(*) AS cnt, SUM(CASE WHEN contract_ref IS NOT NULL OR authoritative_source IS NOT NULL THEN 1 ELSE 0 END) AS verified_cnt
     FROM insurers WHERE is_active = 1`
  );
  const [[staff]] = await pool.execute(`SELECT COUNT(*) AS cnt FROM users WHERE is_active = 1 AND account_status = 'active'`);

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
    drugs_active: Number(drugs.total || 0),
    drugs_low_stock: Number(drugs.low_stock || 0),
    insurers_active: Number(ins.cnt || 0),
    staff_active: Number(staff.cnt || 0),
    domains,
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
  listDepartmentServices,
  upsertDepartmentService,
  listPaymentMethodConfigs,
  updatePaymentMethodConfig,
  getOperationalReadiness,
};
