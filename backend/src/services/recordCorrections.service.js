const crypto = require('node:crypto');
const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const notifSvc = require('./stage5fNotifications.service');

const VALID_RECORD_TYPES = new Set([
  'patient_profile',
  'consultation',
  'diagnosis',
  'prescription',
  'triage',
  'diagnostic_report',
  'patient_document',
  'duplicate_patient',
]);

const VALID_ACTIONS = new Set(['amend', 'soft_delete', 'merge_duplicate']);
const SEALED_LEVELS = new Set(['restricted', 'confidential', 'sealed']);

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

function assertDepartmentScope(actorUser, permissionCode, departmentId) {
  if (!departmentId || !actorUser) return;
  const assignments = Array.isArray(actorUser.role_assignments) ? actorUser.role_assignments : [];
  const matching = assignments.filter(
    (a) => !Array.isArray(a.permissions) || a.permissions.length === 0 || a.permissions.includes(permissionCode)
  );
  const deptScoped = matching.filter((a) => a.scope_type === 'department');
  const broader = matching.some((a) => ['org_wide', 'facility'].includes(a.scope_type));
  if (deptScoped.length > 0 && !broader) {
    const allowedDepts = deptScoped.map((a) => Number(a.department_id)).filter((n) => Number.isInteger(n) && n > 0);
    if (!allowedDepts.includes(Number(departmentId))) {
      throw new AppError(403, 'Access denied: record belongs to an unauthorized department.', 'DEPARTMENT_SCOPE_FORBIDDEN');
    }
  }
}

function hashSnapshot(obj) {
  return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

async function loadSourceRecordSnapshot(conn, { recordType, recordId, lock = false }) {
  const lockSql = lock ? ' FOR UPDATE' : '';
  const rid = Number(recordId);

  if (recordType === 'patient_profile' || recordType === 'duplicate_patient') {
    const [[row]] = await conn.execute(
      `SELECT id, patient_no, full_name, sex, date_of_birth, national_id, phone,
              district, sector, cell, village, blood_group, allergies, chronic_diseases,
              registered_facility_id, is_archived, merged_into_patient_id
       FROM patients WHERE id = ?${lockSql}`,
      [rid]
    );
    if (!row) throw new AppError(404, 'Patient record not found.', 'NOT_FOUND');
    return {
      patientId: row.id,
      facilityId: row.registered_facility_id || null,
      departmentId: null,
      confidentialityLevel: 'standard',
      snapshot: row,
    };
  }

  if (recordType === 'consultation') {
    const [[row]] = await conn.execute(
      `SELECT c.id, c.visit_id, c.complaints, c.history_of_present_illness, c.medical_history,
              c.surgical_history, c.current_medications, c.assessment, c.treatment_plan,
              c.followup_instructions, c.status, c.amendment_count,
              v.patient_id, v.facility_id
       FROM consultations c
       JOIN visits v ON v.id = c.visit_id
       WHERE c.id = ?${lockSql}`,
      [rid]
    );
    if (!row) throw new AppError(404, 'Consultation record not found.', 'NOT_FOUND');
    const [[vq]] = await conn.execute(
      `SELECT department_id FROM visit_queues WHERE visit_id = ? ORDER BY id DESC LIMIT 1`,
      [row.visit_id]
    );
    return {
      patientId: row.patient_id,
      facilityId: row.facility_id,
      departmentId: vq?.department_id || null,
      confidentialityLevel: 'standard',
      snapshot: row,
    };
  }

  if (recordType === 'prescription') {
    const [[row]] = await conn.execute(
      `SELECT p.id, p.visit_id, p.consultation_id, p.drug_id, p.dose, p.frequency,
              p.duration_days, p.instructions, p.quantity, p.dispensed_quantity, p.status,
              v.patient_id, v.facility_id
       FROM prescriptions p
       JOIN visits v ON v.id = p.visit_id
       WHERE p.id = ?${lockSql}`,
      [rid]
    );
    if (!row) throw new AppError(404, 'Prescription record not found.', 'NOT_FOUND');
    return {
      patientId: row.patient_id,
      facilityId: row.facility_id,
      departmentId: null,
      confidentialityLevel: 'standard',
      snapshot: row,
    };
  }

  if (recordType === 'triage') {
    const [[row]] = await conn.execute(
      `SELECT t.id, t.visit_id, t.bp_systolic, t.bp_diastolic, t.heart_rate, t.temperature,
              t.spo2, t.urgency_category, t.notes, v.patient_id, v.facility_id
       FROM triage t
       JOIN visits v ON v.id = t.visit_id
       WHERE t.id = ?${lockSql}`,
      [rid]
    );
    if (!row) throw new AppError(404, 'Triage record not found.', 'NOT_FOUND');
    return {
      patientId: row.patient_id,
      facilityId: row.facility_id,
      departmentId: null,
      confidentialityLevel: 'standard',
      snapshot: row,
    };
  }

  if (recordType === 'diagnostic_report') {
    const [[row]] = await conn.execute(
      `SELECT dr.id, dr.service_order_id, dr.modality, dr.result_status, dr.result_text,
              dr.impression, dr.abnormal_flag, dr.amendment_count, v.patient_id,
              COALESCE(dr.facility_id, v.facility_id) AS facility_id
       FROM diagnostic_reports dr
       JOIN service_orders so ON so.id = dr.service_order_id
       JOIN visits v ON v.id = so.visit_id
       WHERE dr.id = ?${lockSql}`,
      [rid]
    );
    if (!row) throw new AppError(404, 'Diagnostic report not found.', 'NOT_FOUND');
    return {
      patientId: row.patient_id,
      facilityId: row.facility_id,
      departmentId: null,
      confidentialityLevel: 'standard',
      snapshot: row,
    };
  }

  if (recordType === 'patient_document') {
    const [[row]] = await conn.execute(
      `SELECT id, patient_id, visit_id, doc_type, title, description, confidentiality_level,
              is_archived, facility_id
       FROM patient_documents
       WHERE id = ?${lockSql}`,
      [rid]
    );
    if (!row) throw new AppError(404, 'Patient document not found.', 'NOT_FOUND');
    return {
      patientId: row.patient_id,
      facilityId: row.facility_id,
      departmentId: null,
      confidentialityLevel: row.confidentiality_level || 'standard',
      snapshot: row,
    };
  }

  throw new AppError(400, `Unsupported record_type: ${recordType}`, 'VALIDATION_ERROR');
}

async function assertProtectedRecordCanSoftDelete(conn, { recordType, recordId, actionType, snapshot }) {
  const rid = Number(recordId);

  if (recordType === 'patient_profile' && actionType === 'soft_delete') {
    const [[depInv]] = await conn.execute(
      `SELECT COUNT(*) AS cnt FROM invoices WHERE patient_id = ? AND status <> 'cancelled'`,
      [rid]
    );
    const [[depVisits]] = await conn.execute(
      `SELECT COUNT(*) AS cnt FROM visits WHERE patient_id = ? AND status <> 'cancelled'`,
      [rid]
    );
    if (Number(depInv.cnt) > 0 || Number(depVisits.cnt) > 0) {
      throw new AppError(
        409,
        'Cannot archive patient record with active clinical visits or non-cancelled financial invoices.',
        'PROTECTED_RECORD'
      );
    }
  }

  if (recordType === 'duplicate_patient' && actionType === 'merge_duplicate') {
    const [[depInv]] = await conn.execute(
      `SELECT COUNT(*) AS cnt FROM invoices WHERE patient_id = ? AND status <> 'cancelled'`,
      [rid]
    );
    const [[depAdm]] = await conn.execute(
      `SELECT COUNT(*) AS cnt FROM admissions WHERE patient_id = ? AND status = 'admitted'`,
      [rid]
    );
    if (Number(depInv.cnt) > 0 || Number(depAdm.cnt) > 0) {
      throw new AppError(
        409,
        'Cannot merge duplicate patient with active admissions or non-cancelled financial invoices.',
        'PROTECTED_RECORD'
      );
    }
  }

  if (recordType === 'prescription' && actionType === 'soft_delete') {
    if (['paid', 'partially_dispensed', 'dispensed'].includes(snapshot.status)) {
      throw new AppError(
        409,
        'Cannot delete or archive a paid or dispensed prescription.',
        'PROTECTED_RECORD'
      );
    }
  }

  if (['consultation', 'triage', 'diagnostic_report'].includes(recordType) && actionType === 'soft_delete') {
    throw new AppError(
      409,
      `${recordType} records cannot be deleted; submit an amendment request instead to preserve clinical continuity.`,
      'PROTECTED_RECORD'
    );
  }
}

async function createCorrectionRequest({
  recordType,
  recordId,
  actionType = 'amend',
  proposedChanges = {},
  reason,
  facilityId = null,
  departmentId = null,
  facilityIds = null,
  actorUser,
} = {}) {
  if (!VALID_RECORD_TYPES.has(recordType)) {
    throw new AppError(400, 'Invalid clinical record_type.', 'VALIDATION_ERROR');
  }
  if (!VALID_ACTIONS.has(actionType)) {
    throw new AppError(400, 'Invalid action_type.', 'VALIDATION_ERROR');
  }
  const cleanReason = typeof reason === 'string' ? reason.trim() : '';
  if (!cleanReason) {
    throw new AppError(400, 'A documented reason is required for correction requests.', 'VALIDATION_ERROR');
  }

  return withTransaction(async (conn) => {
    const src = await loadSourceRecordSnapshot(conn, { recordType, recordId, lock: true });
    let effectiveFacilityId = src.facilityId || facilityId;

    if (!effectiveFacilityId) {
      const [[v]] = await conn.execute(
        `SELECT facility_id FROM visits WHERE patient_id = ? AND facility_id IS NOT NULL ORDER BY id DESC LIMIT 1`,
        [src.patientId]
      );
      effectiveFacilityId = v?.facility_id || null;
    }
    if (!effectiveFacilityId) {
      const [[f]] = await conn.execute(`SELECT id FROM facilities ORDER BY id ASC LIMIT 1`);
      effectiveFacilityId = f?.id || 1;
    }

    const effFacIds = resolveEffFacIds(null, facilityIds);
    if (effFacIds.length > 0 && !effFacIds.includes(Number(effectiveFacilityId))) {
      throw new AppError(403, 'Access denied: record belongs to an unauthorized facility.', 'FORBIDDEN');
    }

    const effectiveDeptId = departmentId || src.departmentId || null;
    assertDepartmentScope(actorUser, 'records.correction.request', effectiveDeptId);

    if (actionType === 'soft_delete' || actionType === 'merge_duplicate') {
      await assertProtectedRecordCanSoftDelete(conn, {
        recordType,
        recordId,
        actionType,
        snapshot: src.snapshot,
      });
    }

    if (actionType === 'merge_duplicate') {
      const targetId = Number(proposedChanges?.merged_into_patient_id);
      if (!Number.isInteger(targetId) || targetId <= 0 || targetId === Number(recordId)) {
        throw new AppError(400, 'Valid merged_into_patient_id is required for duplicate merge.', 'VALIDATION_ERROR');
      }
      const [[targetPat]] = await conn.execute(
        `SELECT id, is_archived FROM patients WHERE id = ?`,
        [targetId]
      );
      if (!targetPat || Number(targetPat.is_archived) === 1) {
        throw new AppError(404, 'Target active patient record for merge not found.', 'NOT_FOUND');
      }
    }

    const snapHash = hashSnapshot(src.snapshot);
    const [ins] = await conn.execute(
      `INSERT INTO clinical_record_correction_requests
         (patient_id, facility_id, department_id, record_type, record_id, action_type,
          original_snapshot_json, original_snapshot_hash, proposed_changes_json, reason,
          confidentiality_level, status, requested_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      [
        src.patientId,
        Number(effectiveFacilityId),
        effectiveDeptId,
        recordType,
        Number(recordId),
        actionType,
        JSON.stringify(src.snapshot),
        snapHash,
        JSON.stringify(proposedChanges || {}),
        cleanReason.slice(0, 1000),
        src.confidentialityLevel,
        actorUser.id,
      ]
    );

    await logAuditEvent(
      {
        userId: actorUser.id,
        action: 'create',
        tableName: 'clinical_record_correction_requests',
        recordId: ins.insertId,
        oldValue: src.snapshot,
        newValue: {
          record_type: recordType,
          record_id: Number(recordId),
          action_type: actionType,
          proposed_changes: proposedChanges,
          status: 'pending',
        },
        reason: cleanReason,
      },
      conn
    );

    const [[created]] = await conn.execute(
      `SELECT r.*, p.patient_no, p.full_name AS patient_name, u.full_name AS requested_by_name
       FROM clinical_record_correction_requests r
       JOIN patients p ON p.id = r.patient_id
       LEFT JOIN users u ON u.id = r.requested_by
       WHERE r.id = ?`,
      [ins.insertId]
    );
    return created;
  });
}

async function applyApprovedCorrectionTx(conn, reqRow, actorId) {
  const proposed = JSON.parse(reqRow.proposed_changes_json || '{}');
  const rid = Number(reqRow.record_id);

  if (reqRow.record_type === 'patient_profile' && reqRow.action_type === 'amend') {
    const allowedFields = ['full_name', 'sex', 'date_of_birth', 'national_id', 'phone', 'district', 'sector', 'blood_group', 'allergies', 'chronic_diseases'];
    const sets = [];
    const params = [];
    for (const f of allowedFields) {
      if (Object.prototype.hasOwnProperty.call(proposed, f)) {
        sets.push(`${f} = ?`);
        params.push(proposed[f]);
      }
    }
    if (sets.length === 0) {
      throw new AppError(400, 'No valid patient profile fields provided to amend.', 'VALIDATION_ERROR');
    }
    params.push(rid);
    await conn.execute(`UPDATE patients SET ${sets.join(', ')} WHERE id = ?`, params);
    return { updated_fields: Object.keys(proposed).filter((k) => allowedFields.includes(k)) };
  }

  if (reqRow.record_type === 'duplicate_patient' && reqRow.action_type === 'merge_duplicate') {
    const targetId = Number(proposed.merged_into_patient_id);
    await conn.execute(
      `UPDATE patients SET is_archived = 1, archived_at = NOW(), merged_into_patient_id = ? WHERE id = ?`,
      [targetId, rid]
    );
    return { archived_patient_id: rid, merged_into_patient_id: targetId };
  }

  if (reqRow.record_type === 'patient_profile' && reqRow.action_type === 'soft_delete') {
    await conn.execute(
      `UPDATE patients SET is_archived = 1, archived_at = NOW() WHERE id = ?`,
      [rid]
    );
    return { archived_patient_id: rid };
  }

  if (reqRow.record_type === 'patient_document' && reqRow.action_type === 'soft_delete') {
    await conn.execute(`UPDATE patient_documents SET is_archived = 1 WHERE id = ?`, [rid]);
    return { archived_document_id: rid };
  }

  if (reqRow.record_type === 'patient_document' && reqRow.action_type === 'amend') {
    const sets = [];
    const params = [];
    if (proposed.title !== undefined) { sets.push('title = ?'); params.push(proposed.title); }
    if (proposed.description !== undefined) { sets.push('description = ?'); params.push(proposed.description); }
    if (sets.length === 0) throw new AppError(400, 'No valid document fields provided.', 'VALIDATION_ERROR');
    params.push(rid);
    await conn.execute(`UPDATE patient_documents SET ${sets.join(', ')} WHERE id = ?`, params);
    return { updated_document_id: rid };
  }

  if (reqRow.record_type === 'consultation' && reqRow.action_type === 'amend') {
    const allowedFields = ['complaints', 'history_of_present_illness', 'medical_history', 'surgical_history', 'current_medications', 'assessment', 'treatment_plan', 'followup_instructions'];
    const sets = [];
    const params = [];
    const amendedFields = {};
    for (const f of allowedFields) {
      if (Object.prototype.hasOwnProperty.call(proposed, f)) {
        sets.push(`${f} = ?`);
        params.push(proposed[f]);
        amendedFields[f] = proposed[f];
      }
    }
    if (sets.length === 0) {
      throw new AppError(400, 'No valid consultation fields provided to amend.', 'VALIDATION_ERROR');
    }
    await conn.execute(
      `INSERT INTO consultation_amendments (consultation_id, amended_by, reason, previous_snapshot, amended_fields)
       VALUES (?, ?, ?, ?, ?)`,
      [rid, actorId, reqRow.reason.slice(0, 500), reqRow.original_snapshot_json, JSON.stringify(amendedFields)]
    );
    sets.push('amendment_count = amendment_count + 1', 'last_amended_by = ?', 'last_amended_at = NOW()');
    params.push(actorId, rid);
    await conn.execute(`UPDATE consultations SET ${sets.join(', ')} WHERE id = ?`, params);
    return { amended_consultation_id: rid, amended_fields: Object.keys(amendedFields) };
  }

  throw new AppError(400, `Unsupported combination ${reqRow.record_type}/${reqRow.action_type}.`, 'VALIDATION_ERROR');
}

async function reviewCorrectionRequest({
  requestId,
  decision,
  reviewNotes = null,
  facilityIds = null,
  actorUser,
} = {}) {
  const reqId = Number(requestId);
  if (!Number.isInteger(reqId) || reqId <= 0) {
    throw new AppError(400, 'Invalid correction request ID.', 'VALIDATION_ERROR');
  }
  if (!['approved', 'rejected', 'cancelled'].includes(decision)) {
    throw new AppError(400, 'Decision must be approved, rejected, or cancelled.', 'VALIDATION_ERROR');
  }
  const cleanNotes = typeof reviewNotes === 'string' ? reviewNotes.trim() : '';
  if (decision === 'rejected' && !cleanNotes) {
    throw new AppError(400, 'A rejection reason is mandatory.', 'VALIDATION_ERROR');
  }

  const out = await withTransaction(async (conn) => {
    const [[row]] = await conn.execute(
      `SELECT * FROM clinical_record_correction_requests WHERE id = ? FOR UPDATE`,
      [reqId]
    );
    if (!row) {
      throw new AppError(404, 'Correction request not found.', 'NOT_FOUND');
    }
    if (row.status !== 'pending') {
      throw new AppError(409, `Correction request is already ${row.status}.`, 'ALREADY_DECIDED');
    }

    const effFacIds = resolveEffFacIds(null, facilityIds);
    if (effFacIds.length > 0 && !effFacIds.includes(Number(row.facility_id))) {
      throw new AppError(403, 'Access denied: correction request belongs to an unauthorized facility.', 'FORBIDDEN');
    }
    assertDepartmentScope(actorUser, 'records.correction.approve', row.department_id);

    if (decision !== 'cancelled' && Number(row.requested_by) === Number(actorUser.id)) {
      throw new AppError(403, 'Separation of duties violation: requester cannot approve or reject their own request.', 'SELF_APPROVAL_FORBIDDEN');
    }

    if (decision !== 'cancelled' && SEALED_LEVELS.has(row.confidentiality_level)) {
      const perms = new Set(actorUser.permissions || []);
      if (!perms.has('records.sealed.override')) {
        throw new AppError(403, 'Sealed/restricted record corrections require records.sealed.override permission.', 'SEALED_RECORD_FORBIDDEN');
      }
    }

    let appliedResult = null;
    if (decision === 'approved') {
      const liveSrc = await loadSourceRecordSnapshot(conn, {
        recordType: row.record_type,
        recordId: row.record_id,
        lock: true,
      });
      const liveHash = hashSnapshot(liveSrc.snapshot);
      if (liveHash !== row.original_snapshot_hash) {
        throw new AppError(
          409,
          'Source clinical record has changed since this correction request was submitted. Submit a fresh request.',
          'SOURCE_RECORD_CHANGED'
        );
      }

      if (row.action_type === 'soft_delete' || row.action_type === 'merge_duplicate') {
        await assertProtectedRecordCanSoftDelete(conn, {
          recordType: row.record_type,
          recordId: row.record_id,
          actionType: row.action_type,
          snapshot: liveSrc.snapshot,
        });
      }

      appliedResult = await applyApprovedCorrectionTx(conn, row, actorUser.id);
    }

    await conn.execute(
      `UPDATE clinical_record_correction_requests
       SET status = ?,
           reviewed_by = ?,
           reviewed_at = NOW(),
           review_notes = ?,
           applied_at = CASE WHEN ? = 'approved' THEN NOW() ELSE NULL END,
           applied_result_json = ?
       WHERE id = ?`,
      [
        decision,
        actorUser.id,
        cleanNotes ? cleanNotes.slice(0, 1000) : null,
        decision,
        appliedResult ? JSON.stringify(appliedResult) : null,
        reqId,
      ]
    );

    await logAuditEvent(
      {
        userId: actorUser.id,
        action: 'update',
        tableName: 'clinical_record_correction_requests',
        recordId: reqId,
        oldValue: { status: 'pending', original_snapshot_hash: row.original_snapshot_hash },
        newValue: { status: decision, applied_result: appliedResult, review_notes: cleanNotes || null },
        reason: cleanNotes || `Correction request ${decision}`,
      },
      conn
    );

    const [[updated]] = await conn.execute(
      `SELECT r.*, p.patient_no, p.full_name AS patient_name,
              req_u.full_name AS requested_by_name, rev_u.full_name AS reviewed_by_name
       FROM clinical_record_correction_requests r
       JOIN patients p ON p.id = r.patient_id
       LEFT JOIN users req_u ON req_u.id = r.requested_by
       LEFT JOIN users rev_u ON rev_u.id = r.reviewed_by
       WHERE r.id = ?`,
      [reqId]
    );
    return updated;
  });

  // Notify requester non-blockingly
  try {
    await notifSvc.createNotification({
      recipientUserId: out.requested_by,
      facilityId: out.facility_id,
      category: 'clinical',
      severity: decision === 'approved' ? 'medium' : 'low',
      title: `Record Correction ${decision.toUpperCase()}`,
      message: `Your ${out.action_type} request for ${out.record_type} #${out.record_id} was ${decision}.`,
      sourceModule: 'clinical_corrections',
      sourceTable: 'clinical_record_correction_requests',
      sourceId: out.id,
      actionUrl: `/patients/${out.patient_id}`,
      eventKey: `crcr-${out.id}-${decision}`,
      isMandatory: false,
    });
  } catch {
    // Non-blocking notification failure
  }

  return out;
}

async function listCorrectionRequests({ patientId = null, status = null, facilityId = null, facilityIds = null, actorUser = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const where = ['1 = 1'];
  const params = [];

  if (effFacIds.length > 0) {
    where.push(`r.facility_id IN (${effFacIds.map(() => '?').join(',')})`);
    params.push(...effFacIds);
  }
  if (patientId) {
    where.push('r.patient_id = ?');
    params.push(Number(patientId));
  }
  if (status && ['pending', 'approved', 'rejected', 'cancelled'].includes(status)) {
    where.push('r.status = ?');
    params.push(status);
  }

  const [rows] = await pool.execute(
    `SELECT r.*, p.patient_no, p.full_name AS patient_name,
            req_u.full_name AS requested_by_name, rev_u.full_name AS reviewed_by_name
     FROM clinical_record_correction_requests r
     JOIN patients p ON p.id = r.patient_id
     LEFT JOIN users req_u ON req_u.id = r.requested_by
     LEFT JOIN users rev_u ON rev_u.id = r.reviewed_by
     WHERE ${where.join(' AND ')}
     ORDER BY FIELD(r.status, 'pending', 'approved', 'rejected', 'cancelled'), r.requested_at DESC, r.id DESC
     LIMIT 100`,
    params
  );

  if (actorUser) {
    const assignments = Array.isArray(actorUser.role_assignments) ? actorUser.role_assignments : [];
    const deptScoped = assignments.filter((a) => a.scope_type === 'department');
    const broader = assignments.some((a) => ['org_wide', 'facility'].includes(a.scope_type));
    if (deptScoped.length > 0 && !broader) {
      const allowedDepts = new Set(deptScoped.map((a) => Number(a.department_id)));
      return rows.filter((r) => !r.department_id || allowedDepts.has(Number(r.department_id)));
    }
  }

  return rows;
}

module.exports = {
  createCorrectionRequest,
  reviewCorrectionRequest,
  listCorrectionRequests,
};
