const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { escapeLikePattern } = require('../utils/validation');
const { logAuditEvent } = require('./audit.service');

const DEPARTMENT_TYPES = ['clinical', 'lab', 'imaging', 'pharmacy', 'admin'];

async function listDepartments({ search = null, type = null, isActive = null, facilityId = null, includeStats = false } = {}) {
  const conditions = [];
  const params = [];

  if (search) {
    conditions.push("d.name LIKE ? ESCAPE '\\\\'");
    params.push(`%${escapeLikePattern(search)}%`);
  }
  if (type) {
    conditions.push('d.type = ?');
    params.push(type);
  }
  if (isActive !== null) {
    conditions.push('d.is_active = ?');
    params.push(isActive ? 1 : 0);
  }
  if (facilityId !== null) {
    conditions.push('d.facility_id = ?');
    params.push(Number(facilityId));
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  if (!includeStats) {
    const [rows] = await pool.execute(
      `SELECT d.id, d.name, d.type, d.is_active, d.facility_id
       FROM departments d
       ${whereClause}
       ORDER BY d.name ASC`,
      params
    );

    return rows.map((row) => ({
      id: row.id,
      facility_id: row.facility_id ? Number(row.facility_id) : null,
      name: row.name,
      type: row.type,
      is_active: Boolean(row.is_active),
    }));
  }

  const [rows] = await pool.execute(
    `SELECT
       d.id,
       d.code,
       d.name,
       d.type,
       d.parent_department_id,
       pd.name AS parent_department_name,
       d.is_active,
       d.facility_id,
       COALESCE(u_stats.staff_count, 0) AS staff_count,
       COALESCE(u_stats.active_staff_count, 0) AS active_staff_count,
       COALESCE(w_stats.ward_count, 0) AS ward_count,
       COALESCE(a_stats.appointment_count, 0) AS appointment_count
     FROM departments d
     LEFT JOIN departments pd ON pd.id = d.parent_department_id
     LEFT JOIN (
       SELECT
         department_id,
         COUNT(*) AS staff_count,
         SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) AS active_staff_count
       FROM users
       WHERE department_id IS NOT NULL
       GROUP BY department_id
     ) u_stats ON u_stats.department_id = d.id
     LEFT JOIN (
       SELECT department_id, COUNT(*) AS ward_count
       FROM wards
       WHERE department_id IS NOT NULL AND is_active = 1
       GROUP BY department_id
     ) w_stats ON w_stats.department_id = d.id
     LEFT JOIN (
       SELECT department_id, COUNT(*) AS appointment_count
       FROM appointments
       WHERE department_id IS NOT NULL
       GROUP BY department_id
     ) a_stats ON a_stats.department_id = d.id
     ${whereClause}
     ORDER BY d.name ASC`,
    params
  );

  return rows.map((row) => ({
    id: row.id,
    facility_id: row.facility_id ? Number(row.facility_id) : null,
    code: row.code || null,
    name: row.name,
    type: row.type,
    parent_department_id: row.parent_department_id ? Number(row.parent_department_id) : null,
    parent_department_name: row.parent_department_name || null,
    is_active: Boolean(row.is_active),
    stats: {
      staff_count: Number(row.staff_count),
      active_staff_count: Number(row.active_staff_count),
      ward_count: Number(row.ward_count),
      appointment_count: Number(row.appointment_count),
    },
  }));
}

async function getDepartmentById(departmentId) {
  const [deptRows] = await pool.execute(
    `SELECT d.id, d.name, d.type, d.is_active
     FROM departments d
     WHERE d.id = ?
     LIMIT 1`,
    [departmentId]
  );

  if (deptRows.length === 0) {
    throw new AppError(404, 'Department not found.', 'DEPARTMENT_NOT_FOUND');
  }

  const dept = deptRows[0];

  // Never select or return password_hash
  const [staffRows] = await pool.execute(
    `SELECT
       u.id,
       u.full_name,
       u.email,
       u.license_no,
       u.is_active,
       u.created_at,
       GROUP_CONCAT(r.name ORDER BY r.id ASC SEPARATOR ',') AS role_names
     FROM users u
     LEFT JOIN user_roles ur ON ur.user_id = u.id
     LEFT JOIN roles r ON r.id = ur.role_id
     WHERE u.department_id = ?
     GROUP BY u.id, u.full_name, u.email, u.license_no, u.is_active, u.created_at
     ORDER BY u.full_name ASC`,
    [departmentId]
  );

  const [[wardStats]] = await pool.execute(
    `SELECT COUNT(*) AS ward_count
     FROM wards
     WHERE department_id = ? AND is_active = 1`,
    [departmentId]
  );

  const [[apptStats]] = await pool.execute(
    `SELECT COUNT(*) AS appointment_count
     FROM appointments
     WHERE department_id = ?`,
    [departmentId]
  );

  const staff = staffRows.map((s) => ({
    id: s.id,
    full_name: s.full_name,
    email: s.email,
    license_no: s.license_no || null,
    is_active: Boolean(s.is_active),
    created_at: s.created_at,
    roles: s.role_names ? s.role_names.split(',') : [],
  }));

  return {
    id: dept.id,
    name: dept.name,
    type: dept.type,
    is_active: Boolean(dept.is_active),
    stats: {
      staff_count: staff.length,
      active_staff_count: staff.filter((s) => s.is_active).length,
      ward_count: Number(wardStats.ward_count),
      appointment_count: Number(apptStats.appointment_count),
    },
    staff,
  };
}

async function createDepartment({ name, type, facilityId = null, code = null, parentDepartmentId = null, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    if (facilityId !== null && facilityId !== undefined) {
      const [fac] = await conn.execute(`SELECT id FROM facilities WHERE id = ? LIMIT 1`, [facilityId]);
      if (fac.length === 0) throw new AppError(400, 'Selected facility does not exist.', 'VALIDATION_ERROR');
    }
    if (parentDepartmentId !== null && parentDepartmentId !== undefined) {
      const [pRows] = await conn.execute(`SELECT id, facility_id FROM departments WHERE id = ? LIMIT 1`, [parentDepartmentId]);
      if (pRows.length === 0) throw new AppError(400, 'Parent department does not exist.', 'VALIDATION_ERROR');
      if (facilityId && pRows[0].facility_id && Number(pRows[0].facility_id) !== Number(facilityId)) {
        throw new AppError(409, 'Parent department must belong to the same facility.', 'CROSS_FACILITY_ASSIGNMENT');
      }
    }
    const [existing] = await conn.execute(
      `SELECT id FROM departments WHERE LOWER(name) = LOWER(?) LIMIT 1`,
      [name]
    );
    if (existing.length > 0) {
      throw new AppError(409, 'A department with this name already exists.', 'DUPLICATE_ENTRY');
    }

    const cleanCode = code ? String(code).trim().toUpperCase() : null;
    const [result] = (cleanCode !== null || (parentDepartmentId !== null && parentDepartmentId !== undefined))
      ? await conn.execute(
          `INSERT INTO departments (facility_id, code, name, type, parent_department_id, is_active) VALUES (?, ?, ?, ?, ?, 1)`,
          [facilityId ?? null, cleanCode, name, type, parentDepartmentId ?? null]
        )
      : facilityId !== null && facilityId !== undefined
        ? await conn.execute(
            `INSERT INTO departments (facility_id, name, type, is_active) VALUES (?, ?, ?, 1)`,
            [facilityId, name, type]
          )
        : await conn.execute(
            `INSERT INTO departments (name, type, is_active) VALUES (?, ?, 1)`,
            [name, type]
          );

    const createdId = result.insertId;

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'departments',
        recordId: createdId,
        newValue: {
          id: createdId,
          facility_id: facilityId || null,
          code: cleanCode,
          name,
          type,
          parent_department_id: parentDepartmentId || null,
          is_active: true,
          ...requestMeta,
        },
        reason: 'Department created',
      },
      conn
    );

    return {
      id: createdId,
      facility_id: facilityId ? Number(facilityId) : null,
      code: cleanCode,
      name,
      type,
      parent_department_id: parentDepartmentId ? Number(parentDepartmentId) : null,
      is_active: true,
    };
  });
}

async function updateDepartment({ departmentId, name, type, facilityId, code, parentDepartmentId, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const hasHierarchyOrCode = code !== undefined || parentDepartmentId !== undefined;
    const [rows] = (facilityId !== undefined || hasHierarchyOrCode)
      ? await conn.execute(
          `SELECT id, code, name, type, parent_department_id, is_active, facility_id
           FROM departments
           WHERE id = ?
           FOR UPDATE`,
          [departmentId]
        )
      : await conn.execute(
          `SELECT id, name, type, is_active
           FROM departments
           WHERE id = ?
           FOR UPDATE`,
          [departmentId]
        );

    if (rows.length === 0) {
      throw new AppError(404, 'Department not found.', 'DEPARTMENT_NOT_FOUND');
    }

    const current = rows[0];
    const nextName = name !== undefined ? name : current.name;
    const nextType = type !== undefined ? type : current.type;
    const nextCode = code !== undefined ? (code ? String(code).trim().toUpperCase() : null) : current.code;
    const nextFacilityId = facilityId !== undefined ? (facilityId ? Number(facilityId) : null) : (current.facility_id ?? null);
    const nextParentId = parentDepartmentId !== undefined
      ? (parentDepartmentId ? Number(parentDepartmentId) : null)
      : (current.parent_department_id ?? null);

    if (nextFacilityId !== null && nextFacilityId !== undefined) {
      const [fac] = await conn.execute(`SELECT id FROM facilities WHERE id = ? LIMIT 1`, [nextFacilityId]);
      if (fac.length === 0) throw new AppError(400, 'Selected facility does not exist.', 'VALIDATION_ERROR');
    }
    if (nextParentId !== null) {
      if (Number(nextParentId) === Number(departmentId)) {
        throw new AppError(400, 'A department cannot be its own parent.', 'VALIDATION_ERROR');
      }
      const [pRows] = await conn.execute(`SELECT id, facility_id, parent_department_id FROM departments WHERE id = ? LIMIT 1`, [nextParentId]);
      if (pRows.length === 0) throw new AppError(400, 'Parent department does not exist.', 'VALIDATION_ERROR');
      if (nextFacilityId && pRows[0].facility_id && Number(pRows[0].facility_id) !== Number(nextFacilityId)) {
        throw new AppError(409, 'Parent department must belong to the same facility.', 'CROSS_FACILITY_ASSIGNMENT');
      }
      if (pRows[0].parent_department_id && Number(pRows[0].parent_department_id) === Number(departmentId)) {
        throw new AppError(409, 'Circular department hierarchy is not allowed.', 'VALIDATION_ERROR');
      }
    }

    if (nextName.toLowerCase() !== current.name.toLowerCase()) {
      const [dup] = await conn.execute(
        `SELECT id FROM departments WHERE LOWER(name) = LOWER(?) AND id <> ? LIMIT 1`,
        [nextName, departmentId]
      );
      if (dup.length > 0) {
        throw new AppError(409, 'A department with this name already exists.', 'DUPLICATE_ENTRY');
      }
    }

    await (hasHierarchyOrCode
      ? conn.execute(
          `UPDATE departments SET facility_id = ?, code = ?, name = ?, type = ?, parent_department_id = ? WHERE id = ?`,
          [nextFacilityId, nextCode, nextName, nextType, nextParentId, departmentId]
        )
      : facilityId !== undefined
        ? conn.execute(
            `UPDATE departments SET facility_id = ?, name = ?, type = ? WHERE id = ?`,
            [nextFacilityId, nextName, nextType, departmentId]
          )
        : conn.execute(
            `UPDATE departments SET name = ?, type = ? WHERE id = ?`,
            [nextName, nextType, departmentId]
          ));

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'departments',
        recordId: departmentId,
        oldValue: {
          facility_id: current.facility_id,
          name: current.name,
          type: current.type,
        },
        newValue: {
          facility_id: nextFacilityId,
          name: nextName,
          type: nextType,
          ...requestMeta,
        },
        reason: 'Department updated',
      },
      conn
    );

    return {
      id: current.id,
      facility_id: nextFacilityId,
      name: nextName,
      type: nextType,
      is_active: Boolean(current.is_active),
    };
  });
}

async function updateDepartmentStatus({ departmentId, isActive, reason = null, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [rows] = await conn.execute(
      `SELECT id, name, type, is_active
       FROM departments
       WHERE id = ?
       FOR UPDATE`,
      [departmentId]
    );

    if (rows.length === 0) {
      throw new AppError(404, 'Department not found.', 'DEPARTMENT_NOT_FOUND');
    }

    const current = rows[0];
    const nextFlag = isActive ? 1 : 0;

    await conn.execute(
      `UPDATE departments SET is_active = ? WHERE id = ?`,
      [nextFlag, departmentId]
    );

    const auditReason =
      reason || (isActive ? 'Department activated' : 'Department deactivated');

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'departments',
        recordId: departmentId,
        oldValue: {
          name: current.name,
          is_active: Boolean(current.is_active),
        },
        newValue: {
          name: current.name,
          is_active: Boolean(nextFlag),
          ...requestMeta,
        },
        reason: auditReason,
      },
      conn
    );

    return {
      id: current.id,
      name: current.name,
      type: current.type,
      is_active: Boolean(nextFlag),
    };
  });
}

module.exports = {
  DEPARTMENT_TYPES,
  listDepartments,
  getDepartmentById,
  createDepartment,
  updateDepartment,
  updateDepartmentStatus,
};
