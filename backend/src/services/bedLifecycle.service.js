const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');

function resolveEffFacIds(facilityId = null, facilityIds = null) {
  if (Array.isArray(facilityIds)) {
    return facilityIds.map(Number).filter((n) => Number.isInteger(n) && n > 0);
  }
  if (facilityId) {
    const n = Number(facilityId);
    return Number.isInteger(n) && n > 0 ? [n] : [];
  }
  return [];
}

function assertFacilityMatch(effFacIds, targetFacilityId, label = 'bed') {
  if (!effFacIds || effFacIds.length === 0) return;
  const fid = Number(targetFacilityId);
  if (!Number.isInteger(fid) || fid <= 0 || !effFacIds.includes(fid)) {
    throw new AppError(403, `Access denied: ${label} belongs to an unauthorized facility.`, 'FORBIDDEN');
  }
}

async function resolveBedContextTx(conn, bedId, { lock = true } = {}) {
  const lockSql = lock ? ' FOR UPDATE' : '';
  const [[bed]] = await conn.execute(
    `SELECT b.id, b.ward_id, b.bed_number, b.bed_type, b.status,
            COALESCE(b.facility_id, w.facility_id, d.facility_id) AS effective_facility_id,
            w.ward_name, w.is_active AS ward_active
     FROM beds b
     JOIN wards w ON w.id = b.ward_id
     LEFT JOIN departments d ON d.id = w.department_id
     WHERE b.id = ?${lockSql}`,
    [Number(bedId)]
  );
  if (!bed) throw new AppError(404, 'Bed not found.', 'BED_NOT_FOUND');
  return bed;
}

async function recordBedStatusHistoryTx(conn, {
  bedId,
  facilityId,
  fromStatus,
  toStatus,
  reason = null,
  referenceTable = null,
  referenceId = null,
  changedBy = null,
}) {
  await conn.execute(
    `INSERT INTO bed_status_history
       (bed_id, facility_id, from_status, to_status, reason, reference_table, reference_id, changed_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      Number(bedId),
      Number(facilityId),
      fromStatus || null,
      toStatus,
      reason ? String(reason).slice(0, 500) : null,
      referenceTable,
      referenceId ? Number(referenceId) : null,
      changedBy ? Number(changedBy) : null,
    ]
  );
}

async function releaseExpiredReservationsTx(conn, { bedId = null, facilityIds = null } = {}) {
  const where = [`status = 'active'`, `expires_at IS NOT NULL`, `expires_at <= NOW()`];
  const params = [];
  if (bedId) {
    where.push('bed_id = ?');
    params.push(Number(bedId));
  }
  const effFacIds = resolveEffFacIds(null, facilityIds);
  if (effFacIds.length > 0) {
    where.push(`facility_id IN (${effFacIds.map(() => '?').join(',')})`);
    params.push(...effFacIds);
  }
  const [expired] = await conn.execute(
    `SELECT id, bed_id, facility_id FROM bed_reservations WHERE ${where.join(' AND ')} FOR UPDATE`,
    params
  );
  for (const r of expired) {
    await conn.execute(
      `UPDATE bed_reservations SET status = 'expired', released_at = NOW(), release_reason = 'Reservation expired' WHERE id = ?`,
      [r.id]
    );
    const [[bed]] = await conn.execute(`SELECT id, status FROM beds WHERE id = ? FOR UPDATE`, [r.bed_id]);
    if (bed && bed.status === 'reserved') {
      const [[activeAdm]] = await conn.execute(
        `SELECT id FROM admissions WHERE bed_id = ? AND status = 'admitted' LIMIT 1`,
        [r.bed_id]
      );
      if (!activeAdm) {
        await conn.execute(`UPDATE beds SET status = 'available' WHERE id = ?`, [r.bed_id]);
        await recordBedStatusHistoryTx(conn, {
          bedId: r.bed_id,
          facilityId: r.facility_id,
          fromStatus: 'reserved',
          toStatus: 'available',
          reason: 'Reservation expired automatically',
          referenceTable: 'bed_reservations',
          referenceId: r.id,
          changedBy: null,
        });
      }
    }
  }
  return expired.length;
}

async function releaseBedToCleaningTx(conn, {
  bedId,
  admissionId = null,
  facilityId = null,
  triggerSource = 'discharge',
  reason = 'Post-discharge/transfer bed sanitization required',
  actorId = null,
}) {
  const bed = await resolveBedContextTx(conn, bedId, { lock: true });
  const prevStatus = bed.status;
  let effFacId = bed.effective_facility_id || facilityId || null;
  if (!effFacId && admissionId) {
    const [[admFac]] = await conn.execute(
      `SELECT COALESCE(a.facility_id, v.facility_id) AS fid FROM admissions a LEFT JOIN visits v ON v.id = a.visit_id WHERE a.id = ? LIMIT 1`,
      [admissionId]
    );
    effFacId = admFac?.fid || null;
  }
  if (!effFacId) {
    const [[firstFac]] = await conn.execute(`SELECT id FROM facilities ORDER BY id ASC LIMIT 1`);
    effFacId = firstFac?.id || 1;
  }

  await conn.execute(`UPDATE beds SET status = 'cleaning' WHERE id = ?`, [bed.id]);
  const [taskIns] = await conn.execute(
    `INSERT INTO bed_cleaning_tasks
       (bed_id, ward_id, facility_id, admission_id, trigger_source, status, requested_by, notes)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
    [bed.id, bed.ward_id, effFacId, admissionId, triggerSource, actorId, reason]
  );
  await recordBedStatusHistoryTx(conn, {
    bedId: bed.id,
    facilityId: effFacId,
    fromStatus: prevStatus,
    toStatus: 'cleaning',
    reason,
    referenceTable: 'bed_cleaning_tasks',
    referenceId: taskIns.insertId,
    changedBy: actorId,
  });
  return taskIns.insertId;
}

async function createCleaningTask({ bedId, assignedTo = null, notes = null, facilityIds = null, actorId }) {
  const effFacIds = resolveEffFacIds(null, facilityIds);
  return withTransaction(async (conn) => {
    const bed = await resolveBedContextTx(conn, bedId, { lock: true });
    assertFacilityMatch(effFacIds, bed.effective_facility_id, 'bed');
    if (bed.status === 'occupied') {
      throw new AppError(409, 'Occupied bed cannot be placed into cleaning.', 'BED_OCCUPIED');
    }
    if (bed.status === 'maintenance' || bed.status === 'reserved') {
      throw new AppError(409, `Cannot start cleaning while bed is ${bed.status}.`, 'INVALID_BED_TRANSITION');
    }

    const [[openTask]] = await conn.execute(
      `SELECT id FROM bed_cleaning_tasks WHERE bed_id = ? AND status IN ('pending', 'in_progress', 'completed') LIMIT 1 FOR UPDATE`,
      [bed.id]
    );
    if (openTask) {
      throw new AppError(409, 'An active cleaning task already exists for this bed.', 'DUPLICATE_CLEANING_TASK');
    }

    const [ins] = await conn.execute(
      `INSERT INTO bed_cleaning_tasks
         (bed_id, ward_id, facility_id, trigger_source, status, assigned_to, requested_by, notes)
       VALUES (?, ?, ?, 'manual', 'pending', ?, ?, ?)`,
      [bed.id, bed.ward_id, bed.effective_facility_id, assignedTo || null, actorId, notes || 'Manual cleaning requested']
    );

    if (bed.status !== 'cleaning') {
      await conn.execute(`UPDATE beds SET status = 'cleaning' WHERE id = ?`, [bed.id]);
      await recordBedStatusHistoryTx(conn, {
        bedId: bed.id,
        facilityId: bed.effective_facility_id,
        fromStatus: bed.status,
        toStatus: 'cleaning',
        reason: notes || 'Manual cleaning requested',
        referenceTable: 'bed_cleaning_tasks',
        referenceId: ins.insertId,
        changedBy: actorId,
      });
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'bed_cleaning_tasks',
        recordId: ins.insertId,
        newValue: { bed_id: bed.id, assigned_to: assignedTo || null, status: 'pending' },
        reason: 'Created bed cleaning task',
      },
      conn
    );

    const [[created]] = await conn.execute(`SELECT * FROM bed_cleaning_tasks WHERE id = ?`, [ins.insertId]);
    return created;
  });
}

async function startCleaningTask({ taskId, facilityIds = null, actorId }) {
  const effFacIds = resolveEffFacIds(null, facilityIds);
  return withTransaction(async (conn) => {
    const [[task]] = await conn.execute(`SELECT * FROM bed_cleaning_tasks WHERE id = ? FOR UPDATE`, [Number(taskId)]);
    if (!task) throw new AppError(404, 'Cleaning task not found.', 'NOT_FOUND');
    assertFacilityMatch(effFacIds, task.facility_id, 'cleaning task');
    if (task.status !== 'pending') {
      throw new AppError(409, `Cleaning task cannot be started from status "${task.status}".`, 'INVALID_STATUS');
    }
    await conn.execute(
      `UPDATE bed_cleaning_tasks
       SET status = 'in_progress', started_by = ?, started_at = NOW(), assigned_to = COALESCE(assigned_to, ?)
       WHERE id = ?`,
      [actorId, actorId, task.id]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'bed_cleaning_tasks',
        recordId: task.id,
        oldValue: { status: 'pending' },
        newValue: { status: 'in_progress' },
        reason: 'Started bed cleaning task',
      },
      conn
    );
    const [[updated]] = await conn.execute(`SELECT * FROM bed_cleaning_tasks WHERE id = ?`, [task.id]);
    return updated;
  });
}

async function completeCleaningTask({ taskId, notes = null, facilityIds = null, actorId }) {
  const effFacIds = resolveEffFacIds(null, facilityIds);
  return withTransaction(async (conn) => {
    const [[task]] = await conn.execute(`SELECT * FROM bed_cleaning_tasks WHERE id = ? FOR UPDATE`, [Number(taskId)]);
    if (!task) throw new AppError(404, 'Cleaning task not found.', 'NOT_FOUND');
    assertFacilityMatch(effFacIds, task.facility_id, 'cleaning task');
    if (!['pending', 'in_progress'].includes(task.status)) {
      throw new AppError(409, `Cleaning task cannot be completed from status "${task.status}".`, 'INVALID_STATUS');
    }
    await conn.execute(
      `UPDATE bed_cleaning_tasks
       SET status = 'completed',
           started_by = COALESCE(started_by, ?),
           started_at = COALESCE(started_at, NOW()),
           completed_by = ?,
           completed_at = NOW(),
           notes = COALESCE(?, notes)
       WHERE id = ?`,
      [actorId, actorId, notes ? String(notes).slice(0, 500) : null, task.id]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'bed_cleaning_tasks',
        recordId: task.id,
        oldValue: { status: task.status },
        newValue: { status: 'completed' },
        reason: 'Completed bed cleaning task (awaiting verification)',
      },
      conn
    );
    const [[updated]] = await conn.execute(`SELECT * FROM bed_cleaning_tasks WHERE id = ?`, [task.id]);
    return updated;
  });
}

async function verifyCleaningTask({ taskId, verificationNotes = null, facilityIds = null, actorId }) {
  const effFacIds = resolveEffFacIds(null, facilityIds);
  return withTransaction(async (conn) => {
    const [[task]] = await conn.execute(`SELECT * FROM bed_cleaning_tasks WHERE id = ? FOR UPDATE`, [Number(taskId)]);
    if (!task) throw new AppError(404, 'Cleaning task not found.', 'NOT_FOUND');
    assertFacilityMatch(effFacIds, task.facility_id, 'cleaning task');
    if (task.status !== 'completed') {
      throw new AppError(409, `Cleaning task must be completed before verification (current: "${task.status}").`, 'INVALID_STATUS');
    }

    const bed = await resolveBedContextTx(conn, task.bed_id, { lock: true });
    if (bed.status === 'occupied') {
      throw new AppError(409, 'Occupied bed cannot be verified to available.', 'BED_OCCUPIED');
    }

    await conn.execute(
      `UPDATE bed_cleaning_tasks
       SET status = 'verified', verified_by = ?, verified_at = NOW(), verification_notes = ?
       WHERE id = ?`,
      [actorId, verificationNotes ? String(verificationNotes).slice(0, 500) : null, task.id]
    );

    const [[openMaint]] = await conn.execute(
      `SELECT id FROM bed_maintenance_tickets WHERE bed_id = ? AND status IN ('pending', 'in_progress') LIMIT 1`,
      [bed.id]
    );
    const nextBedStatus = openMaint ? 'maintenance' : 'available';
    await conn.execute(`UPDATE beds SET status = ? WHERE id = ?`, [nextBedStatus, bed.id]);
    await recordBedStatusHistoryTx(conn, {
      bedId: bed.id,
      facilityId: task.facility_id,
      fromStatus: bed.status,
      toStatus: nextBedStatus,
      reason: verificationNotes || 'Cleaning verified; bed returned to availability',
      referenceTable: 'bed_cleaning_tasks',
      referenceId: task.id,
      changedBy: actorId,
    });

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'bed_cleaning_tasks',
        recordId: task.id,
        oldValue: { status: 'completed', bed_status: bed.status },
        newValue: { status: 'verified', bed_status: nextBedStatus },
        reason: 'Verified bed cleaning completion',
      },
      conn
    );

    const [[updated]] = await conn.execute(`SELECT * FROM bed_cleaning_tasks WHERE id = ?`, [task.id]);
    return { task: updated, bed_status: nextBedStatus };
  });
}

async function reportMaintenance({ bedId, priority = 'medium', issueDescription, assignedTo = null, facilityIds = null, actorId }) {
  const cleanIssue = typeof issueDescription === 'string' ? issueDescription.trim() : '';
  if (!cleanIssue) throw new AppError(400, 'issue_description is required.', 'VALIDATION_ERROR');
  const effPriority = ['low', 'medium', 'high', 'critical'].includes(priority) ? priority : 'medium';
  const effFacIds = resolveEffFacIds(null, facilityIds);

  return withTransaction(async (conn) => {
    const bed = await resolveBedContextTx(conn, bedId, { lock: true });
    assertFacilityMatch(effFacIds, bed.effective_facility_id, 'bed');
    if (bed.status === 'occupied') {
      throw new AppError(409, 'Occupied bed cannot be placed under maintenance.', 'BED_OCCUPIED');
    }

    const [ins] = await conn.execute(
      `INSERT INTO bed_maintenance_tickets
         (bed_id, ward_id, facility_id, priority, issue_description, status, reported_by, assigned_to)
       VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
      [bed.id, bed.ward_id, bed.effective_facility_id, effPriority, cleanIssue.slice(0, 500), actorId, assignedTo || null]
    );

    if (bed.status !== 'maintenance') {
      await conn.execute(`UPDATE beds SET status = 'maintenance' WHERE id = ?`, [bed.id]);
      await recordBedStatusHistoryTx(conn, {
        bedId: bed.id,
        facilityId: bed.effective_facility_id,
        fromStatus: bed.status,
        toStatus: 'maintenance',
        reason: cleanIssue,
        referenceTable: 'bed_maintenance_tickets',
        referenceId: ins.insertId,
        changedBy: actorId,
      });
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'bed_maintenance_tickets',
        recordId: ins.insertId,
        newValue: { bed_id: bed.id, priority: effPriority, issue_description: cleanIssue },
        reason: 'Reported bed maintenance issue',
      },
      conn
    );

    const [[ticket]] = await conn.execute(`SELECT * FROM bed_maintenance_tickets WHERE id = ?`, [ins.insertId]);
    return ticket;
  });
}

async function startMaintenance({ ticketId, assignedTo = null, facilityIds = null, actorId }) {
  const effFacIds = resolveEffFacIds(null, facilityIds);
  return withTransaction(async (conn) => {
    const [[ticket]] = await conn.execute(`SELECT * FROM bed_maintenance_tickets WHERE id = ? FOR UPDATE`, [Number(ticketId)]);
    if (!ticket) throw new AppError(404, 'Maintenance ticket not found.', 'NOT_FOUND');
    assertFacilityMatch(effFacIds, ticket.facility_id, 'maintenance ticket');
    if (ticket.status !== 'pending') {
      throw new AppError(409, `Maintenance ticket cannot be started from status "${ticket.status}".`, 'INVALID_STATUS');
    }
    await conn.execute(
      `UPDATE bed_maintenance_tickets SET status = 'in_progress', started_at = NOW(), assigned_to = COALESCE(?, assigned_to, ?) WHERE id = ?`,
      [assignedTo || null, actorId, ticket.id]
    );
    const [[updated]] = await conn.execute(`SELECT * FROM bed_maintenance_tickets WHERE id = ?`, [ticket.id]);
    return updated;
  });
}

async function completeMaintenance({ ticketId, resolutionNotes, facilityIds = null, actorId }) {
  const cleanNotes = typeof resolutionNotes === 'string' ? resolutionNotes.trim() : '';
  if (!cleanNotes) throw new AppError(400, 'resolution_notes is required to complete maintenance.', 'VALIDATION_ERROR');
  const effFacIds = resolveEffFacIds(null, facilityIds);

  return withTransaction(async (conn) => {
    const [[ticket]] = await conn.execute(`SELECT * FROM bed_maintenance_tickets WHERE id = ? FOR UPDATE`, [Number(ticketId)]);
    if (!ticket) throw new AppError(404, 'Maintenance ticket not found.', 'NOT_FOUND');
    assertFacilityMatch(effFacIds, ticket.facility_id, 'maintenance ticket');
    if (!['pending', 'in_progress'].includes(ticket.status)) {
      throw new AppError(409, `Maintenance ticket cannot be completed from status "${ticket.status}".`, 'INVALID_STATUS');
    }

    const bed = await resolveBedContextTx(conn, ticket.bed_id, { lock: true });
    if (bed.status === 'occupied') {
      throw new AppError(409, 'Occupied bed cannot be transitioned via maintenance completion.', 'BED_OCCUPIED');
    }

    await conn.execute(
      `UPDATE bed_maintenance_tickets
       SET status = 'completed', started_at = COALESCE(started_at, NOW()), completed_by = ?, completed_at = NOW(), resolution_notes = ?
       WHERE id = ?`,
      [actorId, cleanNotes.slice(0, 500), ticket.id]
    );

    const [[otherOpen]] = await conn.execute(
      `SELECT id FROM bed_maintenance_tickets WHERE bed_id = ? AND id <> ? AND status IN ('pending', 'in_progress') LIMIT 1`,
      [bed.id, ticket.id]
    );
    const [[openClean]] = await conn.execute(
      `SELECT id FROM bed_cleaning_tasks WHERE bed_id = ? AND status IN ('pending', 'in_progress', 'completed') LIMIT 1`,
      [bed.id]
    );
    const nextStatus = otherOpen ? 'maintenance' : (openClean ? 'cleaning' : 'available');
    await conn.execute(`UPDATE beds SET status = ? WHERE id = ?`, [nextStatus, bed.id]);
    await recordBedStatusHistoryTx(conn, {
      bedId: bed.id,
      facilityId: ticket.facility_id,
      fromStatus: bed.status,
      toStatus: nextStatus,
      reason: cleanNotes,
      referenceTable: 'bed_maintenance_tickets',
      referenceId: ticket.id,
      changedBy: actorId,
    });

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'bed_maintenance_tickets',
        recordId: ticket.id,
        oldValue: { status: ticket.status, bed_status: bed.status },
        newValue: { status: 'completed', bed_status: nextStatus },
        reason: 'Completed bed maintenance ticket',
      },
      conn
    );

    const [[updated]] = await conn.execute(`SELECT * FROM bed_maintenance_tickets WHERE id = ?`, [ticket.id]);
    return { ticket: updated, bed_status: nextStatus };
  });
}

async function createReservation({ bedId, patientId = null, admissionRequestId = null, reason, expiresAt = null, facilityIds = null, actorId }) {
  const cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (!cleanReason) throw new AppError(400, 'Reservation reason is required.', 'VALIDATION_ERROR');
  const effFacIds = resolveEffFacIds(null, facilityIds);

  return withTransaction(async (conn) => {
    await releaseExpiredReservationsTx(conn, { bedId });
    const bed = await resolveBedContextTx(conn, bedId, { lock: true });
    assertFacilityMatch(effFacIds, bed.effective_facility_id, 'bed');
    if (bed.status !== 'available') {
      throw new AppError(409, `Cannot reserve bed while status is "${bed.status}".`, 'BED_UNAVAILABLE');
    }

    const [ins] = await conn.execute(
      `INSERT INTO bed_reservations
         (bed_id, ward_id, facility_id, patient_id, admission_request_id, reason, status, reserved_by, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      [bed.id, bed.ward_id, bed.effective_facility_id, patientId || null, admissionRequestId || null, cleanReason.slice(0, 500), actorId, expiresAt || null]
    );

    await conn.execute(`UPDATE beds SET status = 'reserved' WHERE id = ?`, [bed.id]);
    await recordBedStatusHistoryTx(conn, {
      bedId: bed.id,
      facilityId: bed.effective_facility_id,
      fromStatus: 'available',
      toStatus: 'reserved',
      reason: cleanReason,
      referenceTable: 'bed_reservations',
      referenceId: ins.insertId,
      changedBy: actorId,
    });

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'bed_reservations',
        recordId: ins.insertId,
        newValue: { bed_id: bed.id, patient_id: patientId || null, reason: cleanReason, expires_at: expiresAt || null },
        reason: 'Reserved inpatient bed',
      },
      conn
    );

    const [[resRow]] = await conn.execute(`SELECT * FROM bed_reservations WHERE id = ?`, [ins.insertId]);
    return resRow;
  });
}

async function releaseReservation({ reservationId, releaseReason = 'Released by authorized staff', facilityIds = null, actorId }) {
  const effFacIds = resolveEffFacIds(null, facilityIds);
  return withTransaction(async (conn) => {
    const [[resRow]] = await conn.execute(`SELECT * FROM bed_reservations WHERE id = ? FOR UPDATE`, [Number(reservationId)]);
    if (!resRow) throw new AppError(404, 'Bed reservation not found.', 'NOT_FOUND');
    assertFacilityMatch(effFacIds, resRow.facility_id, 'bed reservation');
    if (resRow.status !== 'active') {
      throw new AppError(409, `Reservation is already "${resRow.status}".`, 'INVALID_STATUS');
    }

    const bed = await resolveBedContextTx(conn, resRow.bed_id, { lock: true });
    await conn.execute(
      `UPDATE bed_reservations SET status = 'released', released_by = ?, released_at = NOW(), release_reason = ? WHERE id = ?`,
      [actorId, String(releaseReason || 'Released').slice(0, 500), resRow.id]
    );

    let nextStatus = bed.status;
    if (bed.status === 'reserved') {
      const [[openMaint]] = await conn.execute(
        `SELECT id FROM bed_maintenance_tickets WHERE bed_id = ? AND status IN ('pending', 'in_progress') LIMIT 1`,
        [bed.id]
      );
      const [[openClean]] = await conn.execute(
        `SELECT id FROM bed_cleaning_tasks WHERE bed_id = ? AND status IN ('pending', 'in_progress', 'completed') LIMIT 1`,
        [bed.id]
      );
      nextStatus = openMaint ? 'maintenance' : (openClean ? 'cleaning' : 'available');
      await conn.execute(`UPDATE beds SET status = ? WHERE id = ?`, [nextStatus, bed.id]);
      await recordBedStatusHistoryTx(conn, {
        bedId: bed.id,
        facilityId: resRow.facility_id,
        fromStatus: 'reserved',
        toStatus: nextStatus,
        reason: releaseReason,
        referenceTable: 'bed_reservations',
        referenceId: resRow.id,
        changedBy: actorId,
      });
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'bed_reservations',
        recordId: resRow.id,
        oldValue: { status: 'active' },
        newValue: { status: 'released', bed_status: nextStatus },
        reason: String(releaseReason || 'Released bed reservation').slice(0, 255),
      },
      conn
    );

    const [[updated]] = await conn.execute(`SELECT * FROM bed_reservations WHERE id = ?`, [resRow.id]);
    return { reservation: updated, bed_status: nextStatus };
  });
}

async function getBedLifecycleBoard({ facilityId = null, facilityIds = null, status = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  await withTransaction(async (conn) => {
    await releaseExpiredReservationsTx(conn, { facilityIds: effFacIds });
  });

  const facWhere = effFacIds.length > 0 ? `IN (${effFacIds.map(() => '?').join(',')})` : null;
  const bedParams = effFacIds.length > 0 ? [...effFacIds] : [];
  const bedWhereClause = facWhere ? `WHERE COALESCE(b.facility_id, w.facility_id, d.facility_id) ${facWhere}` : '';
  const statusClause = status ? `${bedWhereClause ? 'AND' : 'WHERE'} b.status = ?` : '';
  if (status) bedParams.push(status);

  const [beds] = await pool.execute(
    `SELECT b.id, b.ward_id, b.bed_number, b.bed_type, b.status,
            COALESCE(b.facility_id, w.facility_id, d.facility_id) AS facility_id,
            w.ward_name, w.ward_type,
            a.id AS active_admission_id, a.patient_id, p.full_name AS patient_name, p.patient_no
     FROM beds b
     JOIN wards w ON w.id = b.ward_id
     LEFT JOIN departments d ON d.id = w.department_id
     LEFT JOIN admissions a ON a.bed_id = b.id AND a.status = 'admitted'
     LEFT JOIN patients p ON p.id = a.patient_id
     ${bedWhereClause} ${statusClause}
     ORDER BY w.ward_name ASC, b.bed_number ASC`,
    bedParams
  );

  const scopeSql = facWhere ? `WHERE facility_id ${facWhere}` : '';
  const [cleaningTasks] = await pool.execute(
    `SELECT t.*, b.bed_number, w.ward_name,
            req_u.full_name AS requested_by_name,
            comp_u.full_name AS completed_by_name,
            ver_u.full_name AS verified_by_name
     FROM bed_cleaning_tasks t
     JOIN beds b ON b.id = t.bed_id
     JOIN wards w ON w.id = t.ward_id
     LEFT JOIN users req_u ON req_u.id = t.requested_by
     LEFT JOIN users comp_u ON comp_u.id = t.completed_by
     LEFT JOIN users ver_u ON ver_u.id = t.verified_by
     ${facWhere ? `WHERE t.facility_id ${facWhere}` : ''}
     ORDER BY FIELD(t.status, 'pending', 'in_progress', 'completed', 'verified', 'cancelled'), t.id DESC
     LIMIT 100`,
    effFacIds
  );

  const [maintenanceTickets] = await pool.execute(
    `SELECT m.*, b.bed_number, w.ward_name,
            rep_u.full_name AS reported_by_name,
            comp_u.full_name AS completed_by_name
     FROM bed_maintenance_tickets m
     JOIN beds b ON b.id = m.bed_id
     JOIN wards w ON w.id = m.ward_id
     LEFT JOIN users rep_u ON rep_u.id = m.reported_by
     LEFT JOIN users comp_u ON comp_u.id = m.completed_by
     ${facWhere ? `WHERE m.facility_id ${facWhere}` : ''}
     ORDER BY FIELD(m.status, 'pending', 'in_progress', 'completed', 'cancelled'), m.id DESC
     LIMIT 100`,
    effFacIds
  );

  const [reservations] = await pool.execute(
    `SELECT r.*, b.bed_number, w.ward_name, p.full_name AS patient_name, p.patient_no,
            res_u.full_name AS reserved_by_name
     FROM bed_reservations r
     JOIN beds b ON b.id = r.bed_id
     JOIN wards w ON w.id = r.ward_id
     LEFT JOIN patients p ON p.id = r.patient_id
     LEFT JOIN users res_u ON res_u.id = r.reserved_by
     ${facWhere ? `WHERE r.facility_id ${facWhere}` : ''}
     ORDER BY FIELD(r.status, 'active', 'fulfilled', 'released', 'expired'), r.id DESC
     LIMIT 100`,
    effFacIds
  );

  const [history] = await pool.execute(
    `SELECT h.*, b.bed_number, u.full_name AS changed_by_name
     FROM bed_status_history h
     JOIN beds b ON b.id = h.bed_id
     LEFT JOIN users u ON u.id = h.changed_by
     ${facWhere ? `WHERE h.facility_id ${facWhere}` : ''}
     ORDER BY h.id DESC
     LIMIT 100`,
    effFacIds
  );

  const counts = { total: beds.length, available: 0, occupied: 0, cleaning: 0, maintenance: 0, reserved: 0 };
  for (const b of beds) {
    if (Object.prototype.hasOwnProperty.call(counts, b.status)) counts[b.status] += 1;
  }

  return {
    counts,
    beds,
    cleaning_tasks: cleaningTasks,
    maintenance_tickets: maintenanceTickets,
    reservations,
    history,
  };
}

module.exports = {
  releaseExpiredReservationsTx,
  releaseBedToCleaningTx,
  createCleaningTask,
  startCleaningTask,
  completeCleaningTask,
  verifyCleaningTask,
  reportMaintenance,
  startMaintenance,
  completeMaintenance,
  createReservation,
  releaseReservation,
  getBedLifecycleBoard,
};
