const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const { generateCode } = require('../utils/money');

function formatDateOnlyLocal(val) {
  if (!val) return null;
  if (val instanceof Date) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(val).slice(0, 10);
}

function resolveEffFacIds(facilityId = null, facilityIds = null) {
  if (Array.isArray(facilityIds)) {
    return facilityIds.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  }
  if (facilityId) {
    const n = Number(facilityId);
    return Number.isInteger(n) && n > 0 ? [n] : [];
  }
  return null;
}

function facInSql(col, effFacIds, params) {
  if (!Array.isArray(effFacIds)) return '';
  if (effFacIds.length === 0) return ' AND 1=0';
  params.push(...effFacIds);
  return ` AND ${col} IN (${effFacIds.map(() => '?').join(',')})`;
}

// ============================================================================
// MODULE A — SHIFT TEMPLATES & SCHEDULING
// ============================================================================

async function listShiftTemplates({ facilityId = null, facilityIds = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const params = [];
  const where = 'WHERE 1=1' + facInSql('t.facility_id', effFacIds, params);
  const [rows] = await pool.execute(
    `SELECT t.*, f.name AS facility_name, d.name AS department_name
     FROM hr_shift_templates t
     JOIN facilities f ON f.id = t.facility_id
     LEFT JOIN departments d ON d.id = t.department_id
     ${where}
     ORDER BY t.id DESC`,
    params
  );
  return rows;
}

async function createShiftTemplate({
  facilityId,
  departmentId = null,
  templateCode,
  name,
  shiftType,
  startTime,
  endTime,
  durationMinutes,
  minRestHours = 0,
  actorId,
  requestMeta = {},
}) {
  if (!facilityId || !name || !['morning', 'afternoon', 'night', 'custom'].includes(shiftType) || !startTime || !endTime) {
    throw new AppError(400, 'facility_id, name, shift_type, start_time, and end_time are required.', 'VALIDATION_ERROR');
  }
  const dur = Number(durationMinutes);
  if (!Number.isFinite(dur) || dur <= 0 || dur > 1440) {
    throw new AppError(400, 'duration_minutes must be between 1 and 1440.', 'INVALID_SHIFT_DURATION');
  }
  const code = (templateCode && String(templateCode).trim()) || generateCode('SFT');
  return withTransaction(async (conn) => {
    try {
      const [ins] = await conn.execute(
        `INSERT INTO hr_shift_templates
           (facility_id, department_id, template_code, name, shift_type, start_time, end_time, duration_minutes, min_rest_hours, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [Number(facilityId), departmentId ? Number(departmentId) : null, code.slice(0, 40), String(name).trim().slice(0, 120), shiftType, startTime, endTime, dur, Math.max(0, Number(minRestHours || 0)), actorId]
      );
      await logAuditEvent({ userId: actorId, action: 'create', tableName: 'hr_shift_templates', recordId: ins.insertId, newValue: { code, shiftType, dur }, ...requestMeta }, conn);
      const [rows] = await conn.execute(`SELECT * FROM hr_shift_templates WHERE id = ?`, [ins.insertId]);
      return rows[0];
    } catch (err) {
      if (err && err.code === 'ER_DUP_ENTRY') {
        throw new AppError(409, 'Shift template code already exists for this facility.', 'DUPLICATE_TEMPLATE');
      }
      throw err;
    }
  });
}

async function listShiftAssignments({ facilityId = null, facilityIds = null, departmentId = null, employeeId = null, from = null, to = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const params = [];
  let where = 'WHERE 1=1' + facInSql('a.facility_id', effFacIds, params);
  if (departmentId) {
    where += ' AND a.department_id = ?';
    params.push(Number(departmentId));
  }
  if (employeeId) {
    where += ' AND a.employee_id = ?';
    params.push(Number(employeeId));
  }
  if (from) {
    where += ' AND a.shift_date >= ?';
    params.push(formatDateOnlyLocal(from));
  }
  if (to) {
    where += ' AND a.shift_date <= ?';
    params.push(formatDateOnlyLocal(to));
  }
  const [rows] = await pool.execute(
    `SELECT a.*, e.employee_no, e.full_name, e.job_title, t.name AS template_name, t.shift_type,
            d.name AS department_name, f.name AS facility_name
     FROM hr_shift_assignments a
     JOIN hr_employees e ON e.id = a.employee_id
     JOIN hr_shift_templates t ON t.id = a.template_id
     JOIN departments d ON d.id = a.department_id
     JOIN facilities f ON f.id = a.facility_id
     ${where}
     ORDER BY a.shift_date ASC, a.start_datetime ASC`,
    params
  );
  return rows;
}

function computeShiftWindow(shiftDateStr, startTime, durationMinutes) {
  const startDt = new Date(`${shiftDateStr}T${String(startTime).slice(0, 8)}Z`);
  if (Number.isNaN(startDt.getTime())) {
    throw new AppError(400, 'Invalid shift_date or template start_time.', 'VALIDATION_ERROR');
  }
  const endDt = new Date(startDt.getTime() + Number(durationMinutes) * 60000);
  const fmt = (d) => d.toISOString().slice(0, 19).replace('T', ' ');
  return { startStr: fmt(startDt), endStr: fmt(endDt) };
}

async function validateEmployeeShiftEligibilityTx(conn, { emp, facilityId, departmentId, shiftDate, startStr, endStr, minRestHours }) {
  if (emp.status !== 'active') {
    throw new AppError(409, `Cannot assign shift to employee with status '${emp.status}'.`, 'EMPLOYEE_INACTIVE');
  }
  if (Number(emp.facility_id) !== Number(facilityId)) {
    throw new AppError(403, 'Employee is not authorized for the target facility.', 'FACILITY_MISMATCH');
  }
  if (departmentId && emp.department_id && Number(emp.department_id) !== Number(departmentId)) {
    // Allow only if explicitly intended? Policy requires authorized department assignment:
    // Here if employee has a home department different from target department, block unless temporary reassignment
    throw new AppError(403, 'Employee is assigned to a different department.', 'DEPARTMENT_MISMATCH');
  }

  // Configurable hospital credential policy check
  const [policies] = await conn.execute(
    `SELECT * FROM hr_facility_credential_policies WHERE facility_id = ? AND requires_verified_licence = 1`,
    [facilityId]
  );
  for (const pol of policies) {
    const pat = String(pol.job_title_pattern || '').toLowerCase();
    if (pat && String(emp.job_title || '').toLowerCase().includes(pat)) {
      const [validLic] = await conn.execute(
        `SELECT id FROM hr_staff_credentials
         WHERE employee_id = ? AND credential_type = 'licence' AND verification_status = 'verified'
           AND (expiry_date IS NULL OR expiry_date >= ?)
         LIMIT 1`,
        [emp.id, shiftDate]
      );
      if (validLic.length === 0) {
        throw new AppError(409, `Verified non-expired professional licence required for job title '${emp.job_title}'.`, 'CREDENTIAL_REQUIRED');
      }
    }
  }

  // Leave conflict check
  const [leaveConflicts] = await conn.execute(
    `SELECT id FROM hr_leave_requests
     WHERE employee_id = ? AND status = 'approved' AND ? BETWEEN start_date AND end_date
     LIMIT 1`,
    [emp.id, shiftDate]
  );
  if (leaveConflicts.length > 0) {
    throw new AppError(409, `Employee has approved leave on ${shiftDate}.`, 'LEAVE_CONFLICT');
  }

  // Overlapping shift check
  const [overlaps] = await conn.execute(
    `SELECT id, shift_date FROM hr_shift_assignments
     WHERE employee_id = ? AND status NOT IN ('cancelled', 'swapped')
       AND start_datetime < ? AND end_datetime > ?
     LIMIT 1 FOR UPDATE`,
    [emp.id, endStr, startStr]
  );
  if (overlaps.length > 0) {
    throw new AppError(409, `Employee already has an overlapping shift around ${shiftDate}.`, 'SHIFT_OVERLAP');
  }

  // Configurable rest-period check
  if (Number(minRestHours) > 0) {
    const [restViolations] = await conn.execute(
      `SELECT id FROM hr_shift_assignments
       WHERE employee_id = ? AND status NOT IN ('cancelled', 'swapped')
         AND (
           (end_datetime <= ? AND TIMESTAMPDIFF(MINUTE, end_datetime, ?) < ?)
           OR
           (start_datetime >= ? AND TIMESTAMPDIFF(MINUTE, ?, start_datetime) < ?)
         )
       LIMIT 1`,
      [emp.id, startStr, startStr, Number(minRestHours) * 60, endStr, endStr, Number(minRestHours) * 60]
    );
    if (restViolations.length > 0) {
      throw new AppError(409, `Minimum rest period of ${minRestHours} hour(s) violated.`, 'REST_PERIOD_VIOLATION');
    }
  }
}

async function assignShift({
  facilityId,
  departmentId,
  employeeId,
  templateId,
  shiftDate,
  repeatDays = 1,
  notes = null,
  actorId,
  requestMeta = {},
}) {
  const sDate = formatDateOnlyLocal(shiftDate);
  const count = Math.min(31, Math.max(1, Number(repeatDays) || 1));
  if (!facilityId || !departmentId || !employeeId || !templateId || !sDate) {
    throw new AppError(400, 'facility_id, department_id, employee_id, template_id, and shift_date are required.', 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const [[emp]] = await conn.execute(`SELECT * FROM hr_employees WHERE id = ? FOR UPDATE`, [employeeId]);
    if (!emp) throw new AppError(404, 'Employee not found.', 'EMPLOYEE_NOT_FOUND');

    const [[tpl]] = await conn.execute(`SELECT * FROM hr_shift_templates WHERE id = ? AND is_active = 1`, [templateId]);
    if (!tpl || Number(tpl.facility_id) !== Number(facilityId)) {
      throw new AppError(404, 'Active shift template not found for this facility.', 'TEMPLATE_NOT_FOUND');
    }

    const recurringGroup = count > 1 ? generateCode('REC') : null;
    const created = [];
    const base = new Date(`${sDate}T00:00:00Z`);

    for (let i = 0; i < count; i += 1) {
      const d = new Date(base);
      d.setUTCDate(d.getUTCDate() + i);
      const dStr = d.toISOString().slice(0, 10);
      const { startStr, endStr } = computeShiftWindow(dStr, tpl.start_time, tpl.duration_minutes);

      await validateEmployeeShiftEligibilityTx(conn, {
        emp,
        facilityId,
        departmentId,
        shiftDate: dStr,
        startStr,
        endStr,
        minRestHours: tpl.min_rest_hours,
      });

      const [ins] = await conn.execute(
        `INSERT INTO hr_shift_assignments
           (facility_id, department_id, employee_id, template_id, shift_date, start_datetime, end_datetime, status, recurring_group_code, notes, assigned_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'assigned', ?, ?, ?)`,
        [Number(facilityId), Number(departmentId), Number(employeeId), Number(templateId), dStr, startStr, endStr, recurringGroup, notes || null, actorId]
      );
      await conn.execute(
        `INSERT INTO hr_shift_audit_events (assignment_id, action, previous_status, new_status, reason, actor_id)
         VALUES (?, 'assign', NULL, 'assigned', ?, ?)`,
        [ins.insertId, notes || 'Shift assigned', actorId]
      );
      await logAuditEvent({ userId: actorId, action: 'create', tableName: 'hr_shift_assignments', recordId: ins.insertId, newValue: { employee_id: employeeId, shift_date: dStr }, ...requestMeta }, conn);
      const [[row]] = await conn.execute(`SELECT * FROM hr_shift_assignments WHERE id = ?`, [ins.insertId]);
      created.push(row);
    }

    return count === 1 ? created[0] : { recurring_group_code: recurringGroup, assignments: created };
  });
}

async function updateShiftStatus({ assignmentId, status, reason, actorId, requestMeta = {} }) {
  if (!['confirmed', 'completed', 'missed', 'cancelled'].includes(status)) {
    throw new AppError(400, 'status must be confirmed, completed, missed, or cancelled.', 'VALIDATION_ERROR');
  }
  if (!reason || String(reason).trim().length < 3) {
    throw new AppError(400, 'A reason is required when modifying shift status.', 'REASON_REQUIRED');
  }
  return withTransaction(async (conn) => {
    const [[asgn]] = await conn.execute(`SELECT * FROM hr_shift_assignments WHERE id = ? FOR UPDATE`, [assignmentId]);
    if (!asgn) throw new AppError(404, 'Shift assignment not found.', 'SHIFT_NOT_FOUND');
    await conn.execute(
      `UPDATE hr_shift_assignments SET status = ?, change_reason = ? WHERE id = ?`,
      [status, String(reason).trim().slice(0, 255), assignmentId]
    );
    await conn.execute(
      `INSERT INTO hr_shift_audit_events (assignment_id, action, previous_status, new_status, reason, actor_id)
       VALUES (?, 'status_change', ?, ?, ?, ?)`,
      [assignmentId, asgn.status, status, String(reason).trim().slice(0, 255), actorId]
    );
    await logAuditEvent({ userId: actorId, action: 'update', tableName: 'hr_shift_assignments', recordId: assignmentId, newValue: { status, reason }, ...requestMeta }, conn);
    const [[updated]] = await conn.execute(`SELECT * FROM hr_shift_assignments WHERE id = ?`, [assignmentId]);
    return updated;
  });
}

async function swapShifts({ assignmentAId, assignmentBId, reason, actorId, requestMeta = {} }) {
  if (!assignmentAId || !assignmentBId || Number(assignmentAId) === Number(assignmentBId)) {
    throw new AppError(400, 'Two distinct shift assignments are required for a swap.', 'VALIDATION_ERROR');
  }
  if (!reason || String(reason).trim().length < 3) {
    throw new AppError(400, 'Swap reason is required.', 'REASON_REQUIRED');
  }
  return withTransaction(async (conn) => {
    const [ids] = [[Math.min(Number(assignmentAId), Number(assignmentBId)), Math.max(Number(assignmentAId), Number(assignmentBId))]];
    const [rows] = await conn.execute(`SELECT * FROM hr_shift_assignments WHERE id IN (?, ?) ORDER BY id ASC FOR UPDATE`, ids);
    if (rows.length !== 2) throw new AppError(404, 'One or both shift assignments not found.', 'SHIFT_NOT_FOUND');
    const a = rows.find((r) => r.id === Number(assignmentAId));
    const b = rows.find((r) => r.id === Number(assignmentBId));
    if (['cancelled', 'completed', 'swapped'].includes(a.status) || ['cancelled', 'completed', 'swapped'].includes(b.status)) {
      throw new AppError(409, 'Only active upcoming shifts can be swapped.', 'INVALID_STATUS');
    }
    if (Number(a.facility_id) !== Number(b.facility_id)) {
      throw new AppError(403, 'Cannot swap shifts across different facilities.', 'FACILITY_MISMATCH');
    }

    await conn.execute(`UPDATE hr_shift_assignments SET employee_id = ?, change_reason = ?, swapped_with_assignment_id = ? WHERE id = ?`, [b.employee_id, reason, b.id, a.id]);
    await conn.execute(`UPDATE hr_shift_assignments SET employee_id = ?, change_reason = ?, swapped_with_assignment_id = ? WHERE id = ?`, [a.employee_id, reason, a.id, b.id]);
    await conn.execute(`INSERT INTO hr_shift_audit_events (assignment_id, action, previous_status, new_status, reason, actor_id) VALUES (?, 'swap', ?, ?, ?, ?)`, [a.id, a.status, a.status, `Swapped with #${b.id}: ${reason}`, actorId]);
    await conn.execute(`INSERT INTO hr_shift_audit_events (assignment_id, action, previous_status, new_status, reason, actor_id) VALUES (?, 'swap', ?, ?, ?, ?)`, [b.id, b.status, b.status, `Swapped with #${a.id}: ${reason}`, actorId]);
    await logAuditEvent({ userId: actorId, action: 'update', tableName: 'hr_shift_assignments', recordId: a.id, newValue: { swapped_with: b.id, reason }, ...requestMeta }, conn);
    return { assignment_a_id: a.id, assignment_b_id: b.id, swapped: true };
  });
}

// ============================================================================
// MODULE B — DEPARTMENT STAFFING TARGETS & COVERAGE
// ============================================================================

async function listStaffingTargets({ facilityId = null, facilityIds = null, departmentId = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const params = [];
  let where = 'WHERE t.is_active = 1' + facInSql('t.facility_id', effFacIds, params);
  if (departmentId) {
    where += ' AND t.department_id = ?';
    params.push(Number(departmentId));
  }
  const [rows] = await pool.execute(
    `SELECT t.*, f.name AS facility_name, d.name AS department_name
     FROM hr_staffing_targets t
     JOIN facilities f ON f.id = t.facility_id
     JOIN departments d ON d.id = t.department_id
     ${where}
     ORDER BY d.name ASC, t.shift_type ASC`,
    params
  );
  return rows;
}

async function upsertStaffingTarget({ facilityId, departmentId, shiftType, requiredRole, requiredCount, effectiveFrom, effectiveTo = null, actorId, requestMeta = {} }) {
  if (!facilityId || !departmentId || !['morning', 'afternoon', 'night', 'custom'].includes(shiftType) || !requiredRole || Number(requiredCount) < 1) {
    throw new AppError(400, 'facility_id, department_id, shift_type, required_role, and required_count >= 1 are required.', 'VALIDATION_ERROR');
  }
  const effFrom = formatDateOnlyLocal(effectiveFrom) || new Date().toISOString().slice(0, 10);
  return withTransaction(async (conn) => {
    const [ins] = await conn.execute(
      `INSERT INTO hr_staffing_targets (facility_id, department_id, shift_type, required_role, required_count, effective_from, effective_to, configured_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [Number(facilityId), Number(departmentId), shiftType, String(requiredRole).trim().slice(0, 80), Number(requiredCount), effFrom, formatDateOnlyLocal(effectiveTo), actorId]
    );
    await logAuditEvent({ userId: actorId, action: 'create', tableName: 'hr_staffing_targets', recordId: ins.insertId, newValue: { department_id: departmentId, shift_type: shiftType, required_count: requiredCount }, ...requestMeta }, conn);
    const [[row]] = await conn.execute(`SELECT * FROM hr_staffing_targets WHERE id = ?`, [ins.insertId]);
    return row;
  });
}

async function getCoverageReport({ facilityId = null, facilityIds = null, departmentId = null, targetDate = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const dStr = formatDateOnlyLocal(targetDate) || new Date().toISOString().slice(0, 10);
  const params = [dStr, dStr, dStr];
  let where = 'WHERE t.is_active = 1 AND t.effective_from <= ? AND (t.effective_to IS NULL OR t.effective_to >= ?)' + facInSql('t.facility_id', effFacIds, params);
  if (departmentId) {
    where += ' AND t.department_id = ?';
    params.push(Number(departmentId));
  }
  const [rows] = await pool.execute(
    `SELECT t.id AS target_id, t.facility_id, f.name AS facility_name, t.department_id, d.name AS department_name,
            t.shift_type, t.required_role, t.required_count,
            (
              SELECT COUNT(*)
              FROM hr_shift_assignments a
              JOIN hr_shift_templates tpl ON tpl.id = a.template_id
              WHERE a.facility_id = t.facility_id
                AND a.department_id = t.department_id
                AND tpl.shift_type = t.shift_type
                AND a.shift_date = ?
                AND a.status IN ('assigned', 'confirmed', 'completed')
            ) AS assigned_count
     FROM hr_staffing_targets t
     JOIN facilities f ON f.id = t.facility_id
     JOIN departments d ON d.id = t.department_id
     ${where}
     ORDER BY d.name ASC, t.shift_type ASC`,
    params
  );
  return {
    date: dStr,
    items: rows.map((r) => {
      const reqCnt = Number(r.required_count);
      const asgCnt = Number(r.assigned_count);
      const gap = Math.max(0, reqCnt - asgCnt);
      return { ...r, required_count: reqCnt, assigned_count: asgCnt, gap, is_understaffed: gap > 0 };
    }),
  };
}

// ============================================================================
// MODULE C — OVERTIME REQUESTS & APPROVALS
// ============================================================================

async function listOvertimeRequests({ facilityId = null, facilityIds = null, status = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const params = [];
  let where = 'WHERE 1=1' + facInSql('o.facility_id', effFacIds, params);
  if (status) {
    where += ' AND o.status = ?';
    params.push(String(status));
  }
  const [rows] = await pool.execute(
    `SELECT o.*, e.employee_no, e.full_name, d.name AS department_name, f.name AS facility_name
     FROM hr_overtime_requests o
     JOIN hr_employees e ON e.id = o.employee_id
     JOIN facilities f ON f.id = o.facility_id
     LEFT JOIN departments d ON d.id = o.department_id
     ${where}
     ORDER BY o.id DESC`,
    params
  );
  return rows;
}

async function requestOvertime({ employeeId, shiftAssignmentId = null, workDate, startTime, endTime, requestedHours, reason, actorId, requestMeta = {} }) {
  const hrs = Number(requestedHours);
  const wDate = formatDateOnlyLocal(workDate);
  if (!employeeId || !wDate || !startTime || !endTime || !Number.isFinite(hrs) || hrs <= 0 || !reason) {
    throw new AppError(400, 'employee_id, work_date, start_time, end_time, requested_hours (> 0), and reason are required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [[emp]] = await conn.execute(`SELECT * FROM hr_employees WHERE id = ?`, [employeeId]);
    if (!emp || emp.status !== 'active') throw new AppError(404, 'Active employee not found.', 'EMPLOYEE_NOT_FOUND');
    const [ins] = await conn.execute(
      `INSERT INTO hr_overtime_requests
         (facility_id, department_id, employee_id, shift_assignment_id, work_date, start_time, end_time, requested_hours, reason, status, requested_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      [emp.facility_id, emp.department_id || null, emp.id, shiftAssignmentId ? Number(shiftAssignmentId) : null, wDate, startTime, endTime, hrs, String(reason).trim().slice(0, 255), actorId]
    );
    await logAuditEvent({ userId: actorId, action: 'create', tableName: 'hr_overtime_requests', recordId: ins.insertId, newValue: { employee_id: emp.id, requested_hours: hrs }, ...requestMeta }, conn);
    const [[row]] = await conn.execute(`SELECT * FROM hr_overtime_requests WHERE id = ?`, [ins.insertId]);
    return row;
  });
}

async function reviewOvertime({ overtimeId, decision, approvedHours = null, decisionReason = null, actorId, requestMeta = {} }) {
  if (!['approved', 'rejected'].includes(decision)) {
    throw new AppError(400, 'decision must be approved or rejected.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [[ot]] = await conn.execute(`SELECT * FROM hr_overtime_requests WHERE id = ? FOR UPDATE`, [overtimeId]);
    if (!ot) throw new AppError(404, 'Overtime request not found.', 'OVERTIME_NOT_FOUND');
    if (ot.status !== 'pending') throw new AppError(409, `Overtime request is already '${ot.status}'.`, 'INVALID_STATUS');
    if (Number(ot.requested_by) === Number(actorId)) {
      throw new AppError(403, 'Segregation of duties: requester cannot approve their own overtime request.', 'SELF_APPROVAL_BLOCKED');
    }
    const finalHours = decision === 'approved' ? Number(approvedHours !== null && approvedHours !== undefined ? approvedHours : ot.requested_hours) : 0;
    if (decision === 'approved' && (!Number.isFinite(finalHours) || finalHours <= 0)) {
      throw new AppError(400, 'approved_hours must be > 0.', 'VALIDATION_ERROR');
    }
    await conn.execute(
      `UPDATE hr_overtime_requests
       SET status = ?, approved_hours = ?, reviewed_by = ?, reviewed_at = NOW(), decision_reason = ?
       WHERE id = ?`,
      [decision, finalHours, actorId, decisionReason || null, overtimeId]
    );
    await logAuditEvent({ userId: actorId, action: 'update', tableName: 'hr_overtime_requests', recordId: overtimeId, newValue: { status: decision, approved_hours: finalHours }, ...requestMeta }, conn);
    const [[updated]] = await conn.execute(`SELECT * FROM hr_overtime_requests WHERE id = ?`, [overtimeId]);
    return updated;
  });
}

// ============================================================================
// MODULE D — STAFF QUALIFICATIONS & LICENCES
// ============================================================================

async function upsertCredentialPolicy({ facilityId, jobTitlePattern, requiresVerifiedLicence = true, actorId, requestMeta = {} }) {
  if (!facilityId || !jobTitlePattern) {
    throw new AppError(400, 'facility_id and job_title_pattern are required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    await conn.execute(
      `INSERT INTO hr_facility_credential_policies (facility_id, job_title_pattern, requires_verified_licence, configured_by)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE requires_verified_licence = VALUES(requires_verified_licence), configured_by = VALUES(configured_by)`,
      [Number(facilityId), String(jobTitlePattern).trim().slice(0, 120), requiresVerifiedLicence ? 1 : 0, actorId]
    );
    await logAuditEvent({ userId: actorId, action: 'update', tableName: 'hr_facility_credential_policies', recordId: Number(facilityId), newValue: { job_title_pattern: jobTitlePattern, requires_verified_licence: Boolean(requiresVerifiedLicence) }, ...requestMeta }, conn);
    const [rows] = await conn.execute(`SELECT * FROM hr_facility_credential_policies WHERE facility_id = ?`, [facilityId]);
    return rows;
  });
}

async function listCredentials({ facilityId = null, facilityIds = null, employeeId = null, isSelfOnlyUserId = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const params = [];
  let where = 'WHERE 1=1' + facInSql('c.facility_id', effFacIds, params);
  if (employeeId) {
    where += ' AND c.employee_id = ?';
    params.push(Number(employeeId));
  }
  if (isSelfOnlyUserId) {
    where += ' AND e.user_id = ?';
    params.push(Number(isSelfOnlyUserId));
  }
  const [rows] = await pool.execute(
    `SELECT c.*, e.employee_no, e.full_name, e.job_title
     FROM hr_staff_credentials c
     JOIN hr_employees e ON e.id = c.employee_id
     ${where}
     ORDER BY c.id DESC`,
    params
  );
  return rows;
}

async function createCredential({ employeeId, credentialType, institution, awardName, licenceNumber = null, issueDate, expiryDate = null, documentRef = null, actorId, requestMeta = {} }) {
  if (!employeeId || !['licence', 'degree', 'diploma', 'certificate', 'other'].includes(credentialType) || !institution || !awardName || !issueDate) {
    throw new AppError(400, 'employee_id, credential_type, institution, award_name, and issue_date are required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [[emp]] = await conn.execute(`SELECT * FROM hr_employees WHERE id = ?`, [employeeId]);
    if (!emp) throw new AppError(404, 'Employee not found.', 'EMPLOYEE_NOT_FOUND');
    const [ins] = await conn.execute(
      `INSERT INTO hr_staff_credentials
         (employee_id, facility_id, credential_type, institution, award_name, licence_number, issue_date, expiry_date, document_ref, verification_status, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      [emp.id, emp.facility_id, credentialType, String(institution).trim().slice(0, 150), String(awardName).trim().slice(0, 150), licenceNumber || null, formatDateOnlyLocal(issueDate), formatDateOnlyLocal(expiryDate), documentRef || null, actorId]
    );
    await logAuditEvent({ userId: actorId, action: 'create', tableName: 'hr_staff_credentials', recordId: ins.insertId, newValue: { employee_id: emp.id, credential_type: credentialType }, ...requestMeta }, conn);
    const [[row]] = await conn.execute(`SELECT * FROM hr_staff_credentials WHERE id = ?`, [ins.insertId]);
    return row;
  });
}

async function verifyCredential({ credentialId, decision, verificationNotes = null, actorId, requestMeta = {} }) {
  if (!['verified', 'rejected'].includes(decision)) {
    throw new AppError(400, 'decision must be verified or rejected.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [[cred]] = await conn.execute(`SELECT * FROM hr_staff_credentials WHERE id = ? FOR UPDATE`, [credentialId]);
    if (!cred) throw new AppError(404, 'Credential not found.', 'CREDENTIAL_NOT_FOUND');
    await conn.execute(
      `UPDATE hr_staff_credentials
       SET verification_status = ?, verified_by = ?, verified_at = NOW(), verification_notes = ?
       WHERE id = ?`,
      [decision, actorId, verificationNotes || null, credentialId]
    );
    await logAuditEvent({ userId: actorId, action: 'update', tableName: 'hr_staff_credentials', recordId: credentialId, newValue: { verification_status: decision }, ...requestMeta }, conn);
    const [[updated]] = await conn.execute(`SELECT * FROM hr_staff_credentials WHERE id = ?`, [credentialId]);
    return updated;
  });
}

// ============================================================================
// MODULE E — TRAINING & COMPETENCY
// ============================================================================

async function listTrainingProgrammes({ facilityId = null, facilityIds = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const params = [];
  const where = 'WHERE 1=1' + facInSql('p.facility_id', effFacIds, params);
  const [rows] = await pool.execute(`SELECT p.* FROM hr_training_programmes p ${where} ORDER BY p.id DESC`, params);
  return rows;
}

async function createTrainingProgramme({ facilityId, code, title, requiredJobTitle = null, refresherMonths = null, actorId, requestMeta = {} }) {
  if (!facilityId || !title) throw new AppError(400, 'facility_id and title are required.', 'VALIDATION_ERROR');
  const pCode = (code && String(code).trim()) || generateCode('TRN');
  return withTransaction(async (conn) => {
    const [ins] = await conn.execute(
      `INSERT INTO hr_training_programmes (facility_id, code, title, required_job_title, refresher_months, created_by)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [Number(facilityId), pCode.slice(0, 40), String(title).trim().slice(0, 150), requiredJobTitle || null, refresherMonths ? Number(refresherMonths) : null, actorId]
    );
    await logAuditEvent({ userId: actorId, action: 'create', tableName: 'hr_training_programmes', recordId: ins.insertId, newValue: { code: pCode, title }, ...requestMeta }, conn);
    const [[row]] = await conn.execute(`SELECT * FROM hr_training_programmes WHERE id = ?`, [ins.insertId]);
    return row;
  });
}

async function createTrainingSession({ programmeId, sessionDate, trainerName, location = null, actorId, requestMeta = {} }) {
  const sDate = formatDateOnlyLocal(sessionDate);
  if (!programmeId || !sDate || !trainerName) throw new AppError(400, 'programme_id, session_date, and trainer_name are required.', 'VALIDATION_ERROR');
  return withTransaction(async (conn) => {
    const [[prog]] = await conn.execute(`SELECT * FROM hr_training_programmes WHERE id = ?`, [programmeId]);
    if (!prog) throw new AppError(404, 'Training programme not found.', 'PROGRAMME_NOT_FOUND');
    const [ins] = await conn.execute(
      `INSERT INTO hr_training_sessions (programme_id, facility_id, session_date, trainer_name, location, created_by)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [prog.id, prog.facility_id, sDate, String(trainerName).trim().slice(0, 120), location || null, actorId]
    );
    await logAuditEvent({ userId: actorId, action: 'create', tableName: 'hr_training_sessions', recordId: ins.insertId, newValue: { programme_id: prog.id, session_date: sDate }, ...requestMeta }, conn);
    const [[row]] = await conn.execute(`SELECT * FROM hr_training_sessions WHERE id = ?`, [ins.insertId]);
    return row;
  });
}

async function enrolAndUpdateTraining({ sessionId, employeeId, attendanceStatus = 'enrolled', completionStatus = 'in_progress', certificateRef = null, actorId, requestMeta = {} }) {
  if (!sessionId || !employeeId) throw new AppError(400, 'session_id and employee_id are required.', 'VALIDATION_ERROR');
  return withTransaction(async (conn) => {
    await conn.execute(
      `INSERT INTO hr_training_enrolments (session_id, employee_id, attendance_status, completion_status, certificate_ref, completed_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         attendance_status = VALUES(attendance_status),
         completion_status = VALUES(completion_status),
         certificate_ref = VALUES(certificate_ref),
         completed_at = VALUES(completed_at)`,
      [Number(sessionId), Number(employeeId), attendanceStatus, completionStatus, certificateRef || null, completionStatus === 'completed' ? new Date() : null]
    );
    await logAuditEvent({ userId: actorId, action: 'update', tableName: 'hr_training_enrolments', recordId: Number(sessionId), newValue: { employee_id: employeeId, attendanceStatus, completionStatus }, ...requestMeta }, conn);
    const [[row]] = await conn.execute(`SELECT * FROM hr_training_enrolments WHERE session_id = ? AND employee_id = ?`, [sessionId, employeeId]);
    return row;
  });
}

async function recordCompetencyAssessment({ programmeId, employeeId, assessmentDate, result, notes = null, nextReviewDate = null, actorId, requestMeta = {} }) {
  if (!programmeId || !employeeId || !['competent', 'needs_improvement', 'not_competent'].includes(result)) {
    throw new AppError(400, 'programme_id, employee_id, and valid result are required.', 'VALIDATION_ERROR');
  }
  const aDate = formatDateOnlyLocal(assessmentDate) || new Date().toISOString().slice(0, 10);
  return withTransaction(async (conn) => {
    const [ins] = await conn.execute(
      `INSERT INTO hr_competency_assessments (programme_id, employee_id, assessed_by, assessment_date, result, notes, next_review_date)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [Number(programmeId), Number(employeeId), actorId, aDate, result, notes || null, formatDateOnlyLocal(nextReviewDate)]
    );
    await logAuditEvent({ userId: actorId, action: 'create', tableName: 'hr_competency_assessments', recordId: ins.insertId, newValue: { employee_id: employeeId, result }, ...requestMeta }, conn);
    const [[row]] = await conn.execute(`SELECT * FROM hr_competency_assessments WHERE id = ?`, [ins.insertId]);
    return row;
  });
}

// ============================================================================
// MODULE F — PERFORMANCE MANAGEMENT
// ============================================================================

async function listPerformanceReviews({ facilityId = null, facilityIds = null, isSelfOnlyUserId = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const params = [];
  let where = 'WHERE 1=1' + facInSql('r.facility_id', effFacIds, params);
  if (isSelfOnlyUserId) {
    where += ' AND e.user_id = ?';
    params.push(Number(isSelfOnlyUserId));
  }
  const [rows] = await pool.execute(
    `SELECT r.*, e.employee_no, e.full_name, e.job_title, u.full_name AS reviewer_name
     FROM hr_performance_reviews r
     JOIN hr_employees e ON e.id = r.employee_id
     JOIN users u ON u.id = r.reviewer_id
     ${where}
     ORDER BY r.id DESC`,
    params
  );
  return rows;
}

async function createPerformanceReview({ employeeId, reviewPeriodLabel, reviewDate, objectives = [], rating = null, feedback = null, improvementPlan = null, status = 'submitted', actorId, requestMeta = {} }) {
  if (!employeeId || !reviewPeriodLabel || !reviewDate) {
    throw new AppError(400, 'employee_id, review_period_label, and review_date are required.', 'VALIDATION_ERROR');
  }
  if (!['draft', 'submitted'].includes(status)) {
    throw new AppError(400, 'status must be draft or submitted.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [[emp]] = await conn.execute(`SELECT * FROM hr_employees WHERE id = ?`, [employeeId]);
    if (!emp) throw new AppError(404, 'Employee not found.', 'EMPLOYEE_NOT_FOUND');
    const [ins] = await conn.execute(
      `INSERT INTO hr_performance_reviews
         (facility_id, department_id, employee_id, reviewer_id, review_period_label, review_date, objectives_json, rating, feedback, improvement_plan, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [emp.facility_id, emp.department_id || null, emp.id, actorId, String(reviewPeriodLabel).trim().slice(0, 80), formatDateOnlyLocal(reviewDate), JSON.stringify(objectives || []), rating !== null ? Number(rating) : null, feedback || null, improvementPlan || null, status]
    );
    await logAuditEvent({ userId: actorId, action: 'create', tableName: 'hr_performance_reviews', recordId: ins.insertId, newValue: { employee_id: emp.id, status }, ...requestMeta }, conn);
    const [[row]] = await conn.execute(`SELECT * FROM hr_performance_reviews WHERE id = ?`, [ins.insertId]);
    return row;
  });
}

async function acknowledgePerformanceReview({ reviewId, employeeComments = null, actorId, requestMeta = {} }) {
  return withTransaction(async (conn) => {
    const [[rev]] = await conn.execute(
      `SELECT r.*, e.user_id AS employee_user_id
       FROM hr_performance_reviews r
       JOIN hr_employees e ON e.id = r.employee_id
       WHERE r.id = ? FOR UPDATE`,
      [reviewId]
    );
    if (!rev) throw new AppError(404, 'Performance review not found.', 'REVIEW_NOT_FOUND');
    if (Number(rev.employee_user_id) !== Number(actorId)) {
      throw new AppError(403, 'Only the reviewed employee may acknowledge their performance review.', 'FORBIDDEN');
    }
    if (rev.status !== 'submitted') {
      throw new AppError(409, `Review in status '${rev.status}' cannot be acknowledged.`, 'INVALID_STATUS');
    }
    await conn.execute(
      `UPDATE hr_performance_reviews SET status = 'acknowledged', acknowledged_at = NOW(), employee_comments = ? WHERE id = ?`,
      [employeeComments || null, reviewId]
    );
    await logAuditEvent({ userId: actorId, action: 'update', tableName: 'hr_performance_reviews', recordId: reviewId, newValue: { status: 'acknowledged' }, ...requestMeta }, conn);
    const [[updated]] = await conn.execute(`SELECT * FROM hr_performance_reviews WHERE id = ?`, [reviewId]);
    return updated;
  });
}

// ============================================================================
// MODULE G — HR ALERTS & WORKFORCE REPORTING
// ============================================================================

async function getWorkforceAlerts({ facilityId = null, facilityIds = null, departmentId = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const fParams = [];
  const fSql = facInSql('facility_id', effFacIds, fParams);
  const deptSql = departmentId ? ' AND department_id = ?' : '';
  const dParams = departmentId ? [...fParams, Number(departmentId)] : [...fParams];

  const [expiringContracts] = await pool.execute(
    `SELECT c.id, c.contract_no, c.end_date, e.id AS employee_id, e.full_name
     FROM hr_contracts c JOIN hr_employees e ON e.id = c.employee_id
     WHERE c.status = 'active' AND c.end_date IS NOT NULL AND c.end_date BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 45 DAY)${facInSql('e.facility_id', effFacIds, [])}${departmentId ? ' AND e.department_id = ?' : ''}`,
    dParams
  );

  const [expiringOrExpiredCredentials] = await pool.execute(
    `SELECT c.id, c.credential_type, c.award_name, c.licence_number, c.expiry_date, c.verification_status,
            e.id AS employee_id, e.full_name
     FROM hr_staff_credentials c JOIN hr_employees e ON e.id = c.employee_id
     WHERE 1=1${facInSql('c.facility_id', effFacIds, [])}${departmentId ? ' AND e.department_id = ?' : ''}
       AND (c.verification_status = 'expired' OR (c.expiry_date IS NOT NULL AND c.expiry_date <= DATE_ADD(CURDATE(), INTERVAL 45 DAY)))`,
    dParams
  );

  const [unapprovedOvertime] = await pool.execute(
    `SELECT o.id, o.work_date, o.requested_hours, o.reason, e.full_name
     FROM hr_overtime_requests o JOIN hr_employees e ON e.id = o.employee_id
     WHERE o.status = 'pending'${facInSql('o.facility_id', effFacIds, [])}${departmentId ? ' AND o.department_id = ?' : ''}`,
    dParams
  );

  const [incompleteReviews] = await pool.execute(
    `SELECT r.id, r.review_period_label, r.status, e.full_name
     FROM hr_performance_reviews r JOIN hr_employees e ON e.id = r.employee_id
     WHERE r.status IN ('draft', 'submitted')${facInSql('r.facility_id', effFacIds, [])}${departmentId ? ' AND r.department_id = ?' : ''}`,
    dParams
  );

  const coverage = await getCoverageReport({ facilityId, facilityIds: effFacIds, departmentId });
  const coverageGaps = coverage.items.filter((i) => i.is_understaffed);

  return {
    generated_at: new Date().toISOString(),
    expiring_contracts: expiringContracts,
    credential_alerts: expiringOrExpiredCredentials,
    unapproved_overtime: unapprovedOvertime,
    incomplete_performance_reviews: incompleteReviews,
    coverage_gaps: coverageGaps,
  };
}

module.exports = {
  listShiftTemplates,
  createShiftTemplate,
  listShiftAssignments,
  assignShift,
  updateShiftStatus,
  swapShifts,
  listStaffingTargets,
  upsertStaffingTarget,
  getCoverageReport,
  listOvertimeRequests,
  requestOvertime,
  reviewOvertime,
  upsertCredentialPolicy,
  listCredentials,
  createCredential,
  verifyCredential,
  listTrainingProgrammes,
  createTrainingProgramme,
  createTrainingSession,
  enrolAndUpdateTraining,
  recordCompetencyAssessment,
  listPerformanceReviews,
  createPerformanceReview,
  acknowledgePerformanceReview,
  getWorkforceAlerts,
};
