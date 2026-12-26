const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const { emitBillingEventTx, resolveEffectiveUnitPriceTx } = require('./billingEngine.service');
const stage5e = require('./stage5eHospitalOps.service');
const stage5f = require('./stage5fNotifications.service');

const TRANSFER_ALLOWED_TRANSITIONS = {
  requested: ['approved', 'cancelled'],
  approved: ['in_transit', 'cancelled'],
  in_transit: ['received', 'cancelled'],
  received: [],
  cancelled: [],
};

function resolveEffFacIds(facilityId = null, facilityIds = null) {
  if (Array.isArray(facilityIds) && facilityIds.length > 0) {
    const clean = facilityIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0);
    if (facilityId !== null && facilityId !== undefined) {
      return clean.includes(Number(facilityId)) ? [Number(facilityId)] : [];
    }
    return clean;
  }
  if (facilityId !== null && facilityId !== undefined) return [Number(facilityId)];
  return [];
}

function assertFacilityMatch(allowedFacilityIds, targetFacilityId, label = 'record') {
  if (!Array.isArray(allowedFacilityIds) || allowedFacilityIds.length === 0) return;
  if (!targetFacilityId || !allowedFacilityIds.includes(Number(targetFacilityId))) {
    throw new AppError(403, `Access denied to ${label} outside your authorized facility scope.`, 'FORBIDDEN');
  }
}

async function attachTransferBillingTx(
  conn,
  { transferId, patientId, visitId, admissionId = null, departmentId = null, transferServiceId, quantity = 1, actorId }
) {
  const [[svc]] = await conn.execute(
    `SELECT id, name, is_active FROM services WHERE id = ? LIMIT 1`,
    [Number(transferServiceId)]
  );
  if (!svc || Number(svc.is_active) !== 1) {
    throw new AppError(404, 'Selected transfer service is not available or inactive.', 'SERVICE_NOT_FOUND');
  }

  const resolved = await resolveEffectiveUnitPriceTx(conn, {
    serviceId: Number(transferServiceId),
    visitId: Number(visitId),
  });
  if (!resolved || Number(resolved.unitPriceCents || 0) <= 0) {
    throw new AppError(
      422,
      `No configured facility tariff found for transfer service "${svc.name}".`,
      'TARIFF_NOT_CONFIGURED'
    );
  }

  const qty = Math.max(1, Number(quantity || 1));
  const be = await emitBillingEventTx(conn, {
    patientId: Number(patientId),
    visitId: Number(visitId),
    admissionId: admissionId ? Number(admissionId) : null,
    departmentId: departmentId ? Number(departmentId) : null,
    sourceModule: 'inpatient',
    sourceType: 'manual_service',
    sourceId: Number(transferId),
    activeSourceKey: `transfer_service:${Number(transferId)}`,
    serviceId: Number(transferServiceId),
    description: `Patient Transfer / ${svc.name}`,
    quantity: qty,
    performedBy: actorId,
    actorId,
  });

  const extraCost = Number(((resolved.unitPriceCents * qty) / 100).toFixed(2));
  await conn.execute(
    `UPDATE transfers
     SET transfer_service_id = ?, billing_event_id = ?, extra_cost = ?
     WHERE id = ?`,
    [Number(transferServiceId), be?.id || null, extraCost, Number(transferId)]
  );
  return { billing_event_id: be?.id || null, extra_cost: extraCost };
}

async function checkTransferBillingClearedTx(conn, { transfer }) {
  if (!transfer.transfer_service_id && !transfer.billing_event_id) {
    return { cleared: true, mode: 'no_billable_service' };
  }
  if (transfer.urgency === 'emergency' || transfer.transfer_type === 'emergency') {
    return { cleared: true, mode: 'emergency_exception' };
  }
  const [[visit]] = await conn.execute(
    `SELECT id, patient_id, payment_gate_enforced, is_emergency_exception, payer_type
     FROM visits WHERE id = ? LIMIT 1`,
    [transfer.visit_id]
  );
  if (!visit || Number(visit.payment_gate_enforced || 0) !== 1 || Number(visit.is_emergency_exception || 0) === 1) {
    return { cleared: true, mode: 'visit_exempt_or_legacy' };
  }

  const [[be]] = await conn.execute(
    `SELECT id, status, invoice_id, invoice_item_id, gross_amount, quantity
     FROM billing_events
     WHERE id = ? OR active_source_key = ?
     LIMIT 1`,
    [transfer.billing_event_id || 0, `transfer_service:${transfer.id}`]
  );
  if (!be) {
    throw new AppError(402, 'Transfer billing event is not cleared for dispatch.', 'PAYMENT_CLEARANCE_REQUIRED');
  }
  if (['paid', 'waived'].includes(be.status)) {
    return { cleared: true, mode: be.status };
  }
  if (be.invoice_id) {
    const [[inv]] = await conn.execute(
      `SELECT i.id, i.status, i.patient_due_amount,
              COALESCE((SELECT SUM(p.amount) FROM payments p
                        WHERE p.invoice_id = i.id AND p.approval_status = 'approved' AND p.status = 'completed'), 0) AS approved_paid
       FROM invoices i
       WHERE i.id = ? LIMIT 1`,
      [be.invoice_id]
    );
    if (inv && (inv.status === 'paid' || Number(inv.approved_paid || 0) >= Number(inv.patient_due_amount || 0))) {
      return { cleared: true, mode: 'approved_payment' };
    }
  }
  throw new AppError(
    402,
    'Approved payment or insurance authorization is required for the transfer service before dispatch.',
    'PAYMENT_CLEARANCE_REQUIRED'
  );
}

async function createDeteriorationAlertFromAssessmentTx(
  conn,
  {
    assessmentId,
    patientId,
    visitId,
    admissionId = null,
    facilityId,
    departmentId = null,
    findings,
    escalatedToDoctorId = null,
    actorId,
  }
) {
  if (!facilityId || !assessmentId) return null;
  const sourceKey = `na_deterioration:${Number(assessmentId)}`;
  const title = `Clinical deterioration escalated (Visit #${visitId}${admissionId ? `, Admission #${admissionId}` : ''})`;
  const description = String(findings || '').trim().slice(0, 500);

  const [ins] = await conn.execute(
    `INSERT IGNORE INTO operational_alerts
       (facility_id, department_id, alert_type, severity, source_table, source_id, source_key,
        status, title, description, assigned_role, assigned_user_id)
     VALUES (?, ?, 'clinical_deterioration', 'high', 'nursing_assessments', ?, ?, 'open', ?, ?, 'doctor', ?)`,
    [
      Number(facilityId),
      departmentId ? Number(departmentId) : null,
      Number(assessmentId),
      sourceKey,
      title.slice(0, 180),
      description,
      escalatedToDoctorId ? Number(escalatedToDoctorId) : null,
    ]
  );

  if (ins.affectedRows > 0) {
    await conn.execute(
      `INSERT INTO operational_alert_events (alert_id, action, notes, actor_id)
       VALUES (?, 'created', ?, ?)`,
      [ins.insertId, description || title, actorId]
    );
    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'operational_alerts',
        recordId: ins.insertId,
        newValue: {
          alert_type: 'clinical_deterioration',
          source_table: 'nursing_assessments',
          source_id: Number(assessmentId),
          patient_id: Number(patientId),
          visit_id: Number(visitId),
          admission_id: admissionId ? Number(admissionId) : null,
          escalated_to_doctor_id: escalatedToDoctorId ? Number(escalatedToDoctorId) : null,
        },
        reason: 'Inpatient clinical deterioration alert created from nursing assessment',
      },
      conn
    );
    return { id: ins.insertId, source_key: sourceKey };
  }
  return null;
}

async function dispatchDeteriorationNotificationSafe({
  assessmentId,
  visitId,
  admissionId = null,
  facilityId,
  findings,
  escalatedToDoctorId = null,
}) {
  if (!escalatedToDoctorId) return null;
  try {
    return await stage5f.createNotification({
      recipientUserId: Number(escalatedToDoctorId),
      facilityId: facilityId ? Number(facilityId) : null,
      category: 'clinical',
      severity: 'high',
      title: `Clinical Deterioration Alert — Visit #${visitId}`,
      message: String(findings || 'Nursing escalation requires immediate clinical review.').slice(0, 480),
      sourceModule: 'hospital_ops',
      sourceTable: 'nursing_assessments',
      sourceId: Number(assessmentId),
      actionUrl: admissionId ? `/admissions?admission_id=${admissionId}` : '/admissions',
      eventKey: `deterioration_na:${Number(assessmentId)}`,
      isMandatory: true,
    });
  } catch (err) {
    console.warn('[Stage2D] Non-blocking deterioration notification failed:', err.message);
    return { skipped: true, error: err.message };
  }
}

async function listDeteriorationAlerts({ facilityId = null, facilityIds = null, status = null, visitId = null } = {}) {
  const effFacIds = resolveEffFacIds(facilityId, facilityIds);
  const clauses = [`a.alert_type = 'clinical_deterioration'`];
  const params = [];
  if (effFacIds.length > 0) {
    clauses.push(`a.facility_id IN (${effFacIds.map(() => '?').join(',')})`);
    params.push(...effFacIds);
  }
  if (status) {
    clauses.push(`a.status = ?`);
    params.push(String(status));
  }
  if (visitId) {
    clauses.push(`na.visit_id = ?`);
    params.push(Number(visitId));
  }
  const [rows] = await pool.execute(
    `SELECT a.*,
            f.name AS facility_name,
            d.name AS department_name,
            na.visit_id,
            na.admission_id,
            na.patient_id,
            p.full_name AS patient_name,
            p.patient_no,
            au.full_name AS assigned_user_name,
            acku.full_name AS acknowledged_by_name,
            resu.full_name AS resolved_by_name
     FROM operational_alerts a
     JOIN facilities f ON f.id = a.facility_id
     LEFT JOIN departments d ON d.id = a.department_id
     LEFT JOIN nursing_assessments na ON a.source_table = 'nursing_assessments' AND na.id = a.source_id
     LEFT JOIN patients p ON p.id = na.patient_id
     LEFT JOIN users au ON au.id = a.assigned_user_id
     LEFT JOIN users acku ON acku.id = a.acknowledged_by
     LEFT JOIN users resu ON resu.id = a.resolved_by
     WHERE ${clauses.join(' AND ')}
     ORDER BY FIELD(a.status, 'escalated', 'open', 'acknowledged', 'resolved'), a.id DESC
     LIMIT 100`,
    params
  );
  return rows;
}

async function transitionDeteriorationAlert({ alertId, action, notes = null, actorId, facilityIds = null, req }) {
  const effFacIds = resolveEffFacIds(null, facilityIds);
  const [[alertRow]] = await pool.execute(
    `SELECT id, alert_type, facility_id FROM operational_alerts WHERE id = ? LIMIT 1`,
    [Number(alertId)]
  );
  if (!alertRow || alertRow.alert_type !== 'clinical_deterioration') {
    throw new AppError(404, 'Clinical deterioration alert not found.', 'ALERT_NOT_FOUND');
  }
  assertFacilityMatch(effFacIds, alertRow.facility_id, 'deterioration alert');
  return stage5e.transitionAlert({
    alertId: Number(alertId),
    action,
    notes,
    actorId,
    facilityIds: effFacIds.length > 0 ? effFacIds : null,
    requestMeta: req ? { ip: req.ip } : {},
  });
}

async function listAdmissionNurseHistory(admissionId, { facilityIds = null } = {}) {
  const effFacIds = resolveEffFacIds(null, facilityIds);
  const [[adm]] = await pool.execute(
    `SELECT a.id, COALESCE(a.facility_id, v.facility_id) AS facility_id
     FROM admissions a
     LEFT JOIN visits v ON v.id = a.visit_id
     WHERE a.id = ? LIMIT 1`,
    [Number(admissionId)]
  );
  if (!adm) throw new AppError(404, 'Admission not found.', 'ADMISSION_NOT_FOUND');
  assertFacilityMatch(effFacIds, adm.facility_id, 'admission');

  const [rows] = await pool.execute(
    `SELECT ana.*,
            nu.full_name AS nurse_name,
            ab.full_name AS assigned_by_name,
            ub.full_name AS unassigned_by_name
     FROM admission_nurse_assignments ana
     JOIN users nu ON nu.id = ana.nurse_id
     JOIN users ab ON ab.id = ana.assigned_by
     LEFT JOIN users ub ON ub.id = ana.unassigned_by
     WHERE ana.admission_id = ?
     ORDER BY ana.id DESC`,
    [Number(admissionId)]
  );
  return rows;
}

async function assignAdmissionNurse({ admissionId, nurseId, handoverNotes = null, facilityIds = null, actorId, req }) {
  if (!admissionId || !nurseId) {
    throw new AppError(400, 'admission_id and nurse_id are required.', 'VALIDATION_ERROR');
  }
  const effFacIds = resolveEffFacIds(null, facilityIds);
  const assignmentId = await withTransaction(async (conn) => {
    const [[adm]] = await conn.execute(
      `SELECT a.*, COALESCE(a.facility_id, v.facility_id) AS resolved_facility_id
       FROM admissions a
       LEFT JOIN visits v ON v.id = a.visit_id
       WHERE a.id = ? FOR UPDATE`,
      [Number(admissionId)]
    );
    if (!adm) throw new AppError(404, 'Admission not found.', 'ADMISSION_NOT_FOUND');
    assertFacilityMatch(effFacIds, adm.resolved_facility_id, 'admission');
    if (adm.status !== 'admitted') {
      throw new AppError(409, 'Can only assign a responsible nurse to an active admitted patient.', 'INVALID_ADMISSION_STATUS');
    }

    const [[nurse]] = await conn.execute(
      `SELECT id, full_name, is_active, primary_facility_id FROM users WHERE id = ? LIMIT 1`,
      [Number(nurseId)]
    );
    if (!nurse || Number(nurse.is_active) !== 1) {
      throw new AppError(404, 'Selected nurse user not found or inactive.', 'NURSE_NOT_FOUND');
    }

    const [urRows] = await conn.execute(
      `SELECT facility_id, scope_type FROM user_roles WHERE user_id = ? AND is_active = 1`,
      [Number(nurseId)]
    );
    if (adm.resolved_facility_id) {
      const hasOrgWide = urRows.some((r) => r.scope_type === 'org_wide');
      const nurseFacs = new Set(
        [
          ...(nurse.primary_facility_id ? [Number(nurse.primary_facility_id)] : []),
          ...urRows.filter((r) => r.facility_id).map((r) => Number(r.facility_id)),
        ]
      );
      if (!hasOrgWide && nurseFacs.size > 0 && !nurseFacs.has(Number(adm.resolved_facility_id))) {
        throw new AppError(403, 'Selected nurse is not authorized for this admission facility.', 'FORBIDDEN');
      }
    }

    await conn.execute(
      `UPDATE admission_nurse_assignments
       SET is_active = 0, unassigned_by = ?, unassigned_at = NOW()
       WHERE admission_id = ? AND is_active = 1`,
      [actorId, Number(admissionId)]
    );

    const [ins] = await conn.execute(
      `INSERT INTO admission_nurse_assignments
         (admission_id, facility_id, nurse_id, assigned_by, handover_notes, is_active)
       VALUES (?, ?, ?, ?, ?, 1)`,
      [
        Number(admissionId),
        Number(adm.resolved_facility_id),
        Number(nurseId),
        actorId,
        handoverNotes ? String(handoverNotes).trim().slice(0, 1000) : null,
      ]
    );

    await conn.execute(
      `UPDATE admissions SET attending_nurse_id = ? WHERE id = ?`,
      [Number(nurseId), Number(admissionId)]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'admissions',
        recordId: Number(admissionId),
        newValue: {
          attending_nurse_id: Number(nurseId),
          assignment_id: ins.insertId,
          handover_notes: handoverNotes || null,
        },
        reason: 'Responsible nurse assigned/reassigned for inpatient admission',
        ip: req ? req.ip : undefined,
      },
      conn
    );

    return ins.insertId;
  });

  const history = await listAdmissionNurseHistory(admissionId, { facilityIds });
  return { assignment_id: assignmentId, admission_id: Number(admissionId), nurse_id: Number(nurseId), history };
}

module.exports = {
  TRANSFER_ALLOWED_TRANSITIONS,
  attachTransferBillingTx,
  checkTransferBillingClearedTx,
  createDeteriorationAlertFromAssessmentTx,
  dispatchDeteriorationNotificationSafe,
  listDeteriorationAlerts,
  transitionDeteriorationAlert,
  listAdmissionNurseHistory,
  assignAdmissionNurse,
};
