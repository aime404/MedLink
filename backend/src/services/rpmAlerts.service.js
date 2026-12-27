const crypto = require('node:crypto');
const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');

function makeCode(prefix) {
  return `${prefix}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
}

function normalizeValueToUnit(parameterType, value, fromUnit, toUnit) {
  if (value === null || value === undefined) return null;
  const v = Number(value);
  if (!Number.isFinite(v)) return null;
  if (fromUnit === toUnit) return v;

  if (parameterType === 'temperature') {
    if (fromUnit === 'F' && toUnit === 'C') return (v - 32) * (5 / 9);
    if (fromUnit === 'C' && toUnit === 'F') return v * (9 / 5) + 32;
  }
  if (parameterType === 'blood_glucose') {
    if (fromUnit === 'mmol/L' && toUnit === 'mg/dL') return v * 18.0182;
    if (fromUnit === 'mg/dL' && toUnit === 'mmol/L') return v / 18.0182;
  }
  if (parameterType === 'sleep' || parameterType === 'sleep_duration') {
    if (fromUnit === 'minutes' && toUnit === 'hours') return v / 60;
    if (fromUnit === 'hours' && toUnit === 'minutes') return v * 60;
  }
  return null;
}

async function createSafeRpmNotification(conn, { recipientUserId, facilityId, departmentId = null, category = 'clinical', severity = 'high', title, message, sourceTable, sourceId, actionUrl, eventKey }) {
  if (!recipientUserId) return null;
  const [ins] = await conn.execute(
    `INSERT IGNORE INTO notifications
       (facility_id, department_id, recipient_user_id, category, severity, title, message, source_module, source_table, source_id, action_url, event_key, is_mandatory)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'rpm', ?, ?, ?, ?, 1)`,
    [
      facilityId ? Number(facilityId) : null,
      departmentId ? Number(departmentId) : null,
      Number(recipientUserId),
      category,
      severity,
      String(title).slice(0, 180),
      String(message).slice(0, 500),
      sourceTable,
      sourceId ? Number(sourceId) : null,
      actionUrl || '/rpm',
      eventKey ? String(eventKey).slice(0, 160) : null,
    ]
  );
  if (ins.affectedRows === 0) return { deduplicated: true, event_key: eventKey };

  const notificationId = ins.insertId;
  const [[userRow]] = await conn.execute(`SELECT email FROM users WHERE id = ? LIMIT 1`, [Number(recipientUserId)]);
  const [[pref]] = await conn.execute(`SELECT email_enabled, sms_enabled FROM notification_preferences WHERE user_id = ? AND category = ? LIMIT 1`, [Number(recipientUserId), category]);

  if (pref?.email_enabled && userRow?.email) {
    const [[prov]] = await conn.execute(`SELECT provider_name, is_enabled, is_configured FROM notification_provider_configs WHERE channel = 'email' LIMIT 1`);
    if (prov && prov.is_enabled && prov.is_configured) {
      await conn.execute(
        `INSERT IGNORE INTO notification_deliveries (notification_id, facility_id, channel, recipient_address, provider_name, status)
         VALUES (?, ?, 'email', ?, ?, 'pending')`,
        [notificationId, facilityId || null, String(userRow.email).slice(0, 150), prov.provider_name]
      );
    }
  }
  return { id: notificationId, deduplicated: false };
}

async function notifyCareTeamTx(conn, { enrollment, alert }) {
  const recipients = new Set([Number(enrollment.clinician_user_id)]);
  const [staffRows] = await conn.execute(
    `SELECT user_id FROM rpm_staff_assignments WHERE enrollment_id = ? AND is_active = 1`,
    [enrollment.id]
  );
  for (const s of staffRows) recipients.add(Number(s.user_id));

  // Privacy-safe preview: omit raw clinical values or patient identifiers in notification preview
  const title = alert.alert_kind === 'missing_reading'
    ? 'RPM Missing/Delayed Reading Notice'
    : alert.alert_kind === 'data_quality_review'
      ? 'RPM Unvalidated Device Reading Review'
      : `RPM Clinical Alert (${String(alert.severity).toUpperCase()})`;
  const message = `Enrollment ${enrollment.enrollment_no} requires clinician review in MEDLINK RPM.`;

  const results = [];
  for (const uid of recipients) {
    const r = await createSafeRpmNotification(conn, {
      recipientUserId: uid,
      facilityId: enrollment.facility_id,
      departmentId: enrollment.department_id,
      category: 'clinical',
      severity: alert.severity,
      title,
      message,
      sourceTable: 'rpm_alerts',
      sourceId: alert.id,
      actionUrl: '/rpm',
      eventKey: `rpm_alert:${alert.id}:u:${uid}`,
    });
    if (r) results.push(r);
  }
  return results;
}

async function createOrUpdateAlertTx(conn, { enrollment, reading = null, threshold = null, alertKind, parameterType = null, severity = 'high', title, summary, measuredAt = null, isUnvalidatedDevice = false, dedupKey }) {
  const [[existing]] = await conn.execute(
    `SELECT * FROM rpm_alerts WHERE unresolved_dedup_key = ? LIMIT 1 FOR UPDATE`,
    [dedupKey]
  );
  if (existing) {
    await conn.execute(
      `UPDATE rpm_alerts SET reading_id = COALESCE(?, reading_id), measured_at = COALESCE(?, measured_at), updated_at = NOW() WHERE id = ?`,
      [reading ? reading.id : null, measuredAt, existing.id]
    );
    await conn.execute(
      `INSERT INTO rpm_alert_events (alert_id, previous_status, new_status, actor_user_id, actor_type, note)
       VALUES (?, ?, ?, NULL, 'system', ?)`,
      [existing.id, existing.status, existing.status, `Deduplicated event for reading #${reading?.id || 'n/a'}`]
    );
    const [[updated]] = await conn.execute(`SELECT * FROM rpm_alerts WHERE id = ?`, [existing.id]);
    return { alert: updated, created: false, deduplicated: true };
  }

  const opUnresolvedKey = `rpm:${dedupKey}`;
  const [opIns] = await conn.execute(
    `INSERT IGNORE INTO operational_alerts
       (facility_id, department_id, alert_type, severity, source_table, source_id, source_key, status, title, description, assigned_role, assigned_user_id)
     VALUES (?, ?, ?, ?, 'rpm_enrollments', ?, ?, 'open', ?, ?, 'doctor', ?)`,
    [
      enrollment.facility_id,
      enrollment.department_id || null,
      `rpm_${alertKind}`,
      severity,
      enrollment.id,
      opUnresolvedKey,
      String(title).slice(0, 180),
      String(summary).slice(0, 500),
      enrollment.clinician_user_id,
    ]
  );
  let operationalAlertId = opIns.insertId || null;
  if (!operationalAlertId) {
    const [[opRow]] = await conn.execute(`SELECT id FROM operational_alerts WHERE unresolved_key = ? LIMIT 1`, [opUnresolvedKey]);
    operationalAlertId = opRow?.id || null;
  }

  const alertNo = makeCode('RPMA');
  const [ins] = await conn.execute(
    `INSERT INTO rpm_alerts
       (alert_no, enrollment_id, patient_id, facility_id, department_id, reading_id, threshold_id, operational_alert_id, alert_kind, parameter_type, severity, status, title, summary, measured_at, detected_at, is_unvalidated_device, is_diagnostic, dedup_key, responsible_user_id, overdue_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, NOW(), ?, 0, ?, ?, DATE_ADD(NOW(), INTERVAL 4 HOUR))`,
    [
      alertNo,
      enrollment.id,
      enrollment.patient_id,
      enrollment.facility_id,
      enrollment.department_id || null,
      reading ? reading.id : null,
      threshold ? threshold.id : null,
      operationalAlertId,
      alertKind,
      parameterType,
      severity,
      String(title).slice(0, 180),
      String(summary).slice(0, 500),
      measuredAt,
      isUnvalidatedDevice ? 1 : 0,
      dedupKey,
      enrollment.clinician_user_id,
    ]
  );
  const alertId = ins.insertId;

  await conn.execute(
    `INSERT INTO rpm_alert_events (alert_id, previous_status, new_status, actor_user_id, actor_type, note)
     VALUES (?, NULL, 'open', NULL, 'system', ?)`,
    [alertId, summary.slice(0, 500)]
  );

  const [[alert]] = await conn.execute(`SELECT * FROM rpm_alerts WHERE id = ?`, [alertId]);
  await notifyCareTeamTx(conn, { enrollment, alert });
  return { alert, created: true, deduplicated: false };
}

async function resolveMissingAlertsOnValidReadingTx(conn, { enrollment }) {
  const [openMissing] = await conn.execute(
    `SELECT * FROM rpm_alerts
     WHERE enrollment_id = ? AND alert_kind IN ('missing_reading', 'delayed_sync')
       AND status IN ('open', 'acknowledged', 'under_review', 'action_recorded')`,
    [enrollment.id]
  );
  for (const a of openMissing) {
    await conn.execute(
      `UPDATE rpm_alerts SET status = 'resolved', resolved_at = NOW(), resolution_reason = 'Resolved automatically upon receipt of valid RPM reading.' WHERE id = ?`,
      [a.id]
    );
    await conn.execute(
      `INSERT INTO rpm_alert_events (alert_id, previous_status, new_status, actor_user_id, actor_type, note)
       VALUES (?, ?, 'resolved', NULL, 'automation', 'Valid new reading received.')`,
      [a.id, a.status]
    );
    if (a.operational_alert_id) {
      await conn.execute(
        `UPDATE operational_alerts SET status = 'resolved', resolved_at = NOW(), resolution_notes = 'Valid RPM reading received.' WHERE id = ?`,
        [a.operational_alert_id]
      );
    }
  }
}

async function evaluateReadingThresholdsTx(conn, { enrollment, reading, device = null }) {
  if (!reading || reading.quality_status === 'quarantined') return null;

  await resolveMissingAlertsOnValidReadingTx(conn, { enrollment });

  const isUnvalidated = Number(reading.clinically_validated) === 0 || reading.quality_status === 'unreliable';
  if (isUnvalidated) {
    const res = await createOrUpdateAlertTx(conn, {
      enrollment,
      reading,
      alertKind: 'data_quality_review',
      parameterType: reading.parameter_type,
      severity: 'low',
      title: `Unvalidated ${reading.parameter_type} reading requires review`,
      summary: `Reading from unvalidated device (${device?.device_category || 'device'}) flagged for data-quality review; not a confirmed clinical finding.`,
      measuredAt: reading.measured_at,
      isUnvalidatedDevice: true,
      dedupKey: `rpm_dq:${enrollment.id}:${reading.parameter_type}`,
    });
    return res.alert;
  }

  const [[plan]] = await conn.execute(
    `SELECT * FROM rpm_monitoring_plans WHERE enrollment_id = ? AND is_active = 1 LIMIT 1`,
    [enrollment.id]
  );
  if (!plan) return null;

  const [thresholds] = await conn.execute(
    `SELECT * FROM rpm_thresholds
     WHERE plan_id = ? AND is_active = 1
       AND (effective_from IS NULL OR effective_from <= ?)
       AND (effective_to IS NULL OR effective_to >= ?)`,
    [plan.id, reading.measured_at, reading.measured_at]
  );
  if (!thresholds.length) return null;

  const checks = [];
  if (reading.parameter_type === 'blood_pressure') {
    checks.push({ tParam: 'blood_pressure_systolic', val: reading.numeric_value });
    checks.push({ tParam: 'blood_pressure_diastolic', val: reading.secondary_value });
  } else if (reading.parameter_type === 'sleep') {
    checks.push({ tParam: 'sleep_duration', val: reading.numeric_value });
  } else {
    checks.push({ tParam: reading.parameter_type, val: reading.numeric_value });
  }

  let triggered = null;
  for (const chk of checks) {
    const th = thresholds.find((t) => t.parameter_type === chk.tParam);
    if (!th || chk.val === null || chk.val === undefined) continue;
    const normVal = normalizeValueToUnit(reading.parameter_type, chk.val, reading.unit, th.unit);
    if (normVal === null) continue;

    let breach = null;
    let severity = th.severity || 'high';
    if (th.high_critical != null && normVal >= Number(th.high_critical)) {
      breach = `>= high critical (${th.high_critical} ${th.unit})`;
      severity = 'critical';
    } else if (th.low_critical != null && normVal <= Number(th.low_critical)) {
      breach = `<= low critical (${th.low_critical} ${th.unit})`;
      severity = 'critical';
    } else if (th.high_warning != null && normVal >= Number(th.high_warning)) {
      breach = `>= high warning (${th.high_warning} ${th.unit})`;
    } else if (th.low_warning != null && normVal <= Number(th.low_warning)) {
      breach = `<= low warning (${th.low_warning} ${th.unit})`;
    }
    if (!breach) continue;

    const minReadings = Number(th.min_persistence_readings || 1);
    if (minReadings > 1) {
      const [recent] = await conn.execute(
        `SELECT id FROM rpm_readings WHERE enrollment_id = ? AND parameter_type = ? AND quality_status = 'valid' ORDER BY measured_at DESC LIMIT ?`,
        [enrollment.id, reading.parameter_type, minReadings]
      );
      if (recent.length < minReadings) continue;
    }

    const res = await createOrUpdateAlertTx(conn, {
      enrollment,
      reading,
      threshold: th,
      alertKind: 'threshold_breach',
      parameterType: chk.tParam,
      severity,
      title: `RPM Threshold Breach: ${chk.tParam}`,
      summary: `Measured ${normVal.toFixed(1)} ${th.unit} (${breach}). Prompt for clinician review — not a confirmed diagnosis.`,
      measuredAt: reading.measured_at,
      isUnvalidatedDevice: false,
      dedupKey: `rpm_thresh:${enrollment.id}:${chk.tParam}`,
    });
    triggered = res.alert;
  }
  return triggered;
}

async function assertStaffAlertAccessTx(conn, { alertId, actorId, actorRoles = [], facilityIds = null, requireClinicianResolve = false }) {
  const [[alert]] = await conn.execute(
    `SELECT a.*, e.clinician_user_id, e.enrollment_no, e.condition_name, p.full_name AS patient_name, p.patient_no
     FROM rpm_alerts a
     JOIN rpm_enrollments e ON e.id = a.enrollment_id
     JOIN patients p ON p.id = a.patient_id
     WHERE a.id = ? LIMIT 1 FOR UPDATE`,
    [Number(alertId)]
  );
  if (!alert) throw new AppError(404, 'RPM alert not found.', 'RPM_ALERT_NOT_FOUND');

  if (Array.isArray(facilityIds) && facilityIds.length > 0 && !facilityIds.includes(Number(alert.facility_id))) {
    throw new AppError(403, 'Access denied to RPM alert outside your facility scope.', 'FORBIDDEN');
  }

  const roles = actorRoles.map((r) => String(r).toLowerCase());
  const isClinicalDirector = roles.includes('clinical_director');
  const isDoctor = roles.includes('doctor');
  const isAssignedClinician = Number(alert.clinician_user_id) === Number(actorId);

  if (requireClinicianResolve && !isClinicalDirector && !(isDoctor && isAssignedClinician)) {
    throw new AppError(403, 'Only the assigned clinician or Clinical Director may resolve or dismiss clinical alerts.', 'FORBIDDEN');
  }

  if (isClinicalDirector || isAssignedClinician) return alert;

  const [[assigned]] = await conn.execute(
    `SELECT id FROM rpm_staff_assignments WHERE enrollment_id = ? AND user_id = ? AND is_active = 1 LIMIT 1`,
    [alert.enrollment_id, Number(actorId)]
  );
  if (!assigned) {
    throw new AppError(403, 'Access denied: you are not assigned to this patient RPM care team.', 'FORBIDDEN');
  }
  return alert;
}

async function listStaffAlerts({ actorId, actorRoles = [], facilityIds = null, status = null, enrollmentId = null }) {
  const roles = actorRoles.map((r) => String(r).toLowerCase());
  const isClinicalDirector = roles.includes('clinical_director');
  const params = [];
  const where = ['1=1'];

  if (Array.isArray(facilityIds) && facilityIds.length > 0) {
    where.push(`a.facility_id IN (${facilityIds.map(() => '?').join(',')})`);
    params.push(...facilityIds);
  }
  if (!isClinicalDirector) {
    where.push(`(e.clinician_user_id = ? OR a.escalated_to_user_id = ? OR EXISTS (SELECT 1 FROM rpm_staff_assignments rsa WHERE rsa.enrollment_id = a.enrollment_id AND rsa.user_id = ? AND rsa.is_active = 1))`);
    params.push(Number(actorId), Number(actorId), Number(actorId));
  }
  if (status) {
    where.push('a.status = ?');
    params.push(status);
  }
  if (enrollmentId) {
    where.push('a.enrollment_id = ?');
    params.push(Number(enrollmentId));
  }

  const [rows] = await pool.execute(
    `SELECT a.*, e.enrollment_no, e.condition_name, p.full_name AS patient_name, p.patient_no,
            u.full_name AS responsible_name, r.numeric_value, r.secondary_value, r.unit
     FROM rpm_alerts a
     JOIN rpm_enrollments e ON e.id = a.enrollment_id
     JOIN patients p ON p.id = a.patient_id
     LEFT JOIN users u ON u.id = a.responsible_user_id
     LEFT JOIN rpm_readings r ON r.id = a.reading_id
     WHERE ${where.join(' AND ')}
     ORDER BY FIELD(a.status, 'open', 'acknowledged', 'under_review', 'action_recorded', 'resolved', 'dismissed'), a.id DESC
     LIMIT 100`,
    params
  );
  return rows;
}

async function getAlertDetails({ alertId, actorId, actorRoles = [], facilityIds = null }) {
  return withTransaction(async (conn) => {
    const alert = await assertStaffAlertAccessTx(conn, { alertId, actorId, actorRoles, facilityIds });
    const [events] = await conn.execute(
      `SELECT ev.*, u.full_name AS actor_name FROM rpm_alert_events ev LEFT JOIN users u ON u.id = ev.actor_user_id WHERE ev.alert_id = ? ORDER BY ev.id ASC`,
      [alert.id]
    );
    const [interventions] = await conn.execute(
      `SELECT i.*, u.full_name AS recorded_by_name FROM rpm_interventions i JOIN users u ON u.id = i.recorded_by WHERE i.alert_id = ? ORDER BY i.id DESC`,
      [alert.id]
    );
    const [notifs] = await conn.execute(
      `SELECT n.id, n.recipient_user_id, u.full_name AS recipient_name, n.is_read, n.read_at, n.created_at
       FROM notifications n JOIN users u ON u.id = n.recipient_user_id
       WHERE n.source_table = 'rpm_alerts' AND n.source_id = ?`,
      [alert.id]
    );
    return { alert, events, interventions, notifications: notifs };
  });
}

async function transitionAlertStatus({ alertId, action, reason = null, escalateToUserId = null, actorId, actorRoles = [], facilityIds = null }) {
  const validActions = ['acknowledge', 'review', 'escalate', 'resolve', 'dismiss'];
  if (!validActions.includes(action)) {
    throw new AppError(400, `Invalid alert action '${action}'.`, 'VALIDATION_ERROR');
  }
  if (action === 'dismiss' && (!reason || !String(reason).trim())) {
    throw new AppError(400, 'Dismissal reason is mandatory.', 'REASON_REQUIRED');
  }

  return withTransaction(async (conn) => {
    const requireResolve = action === 'resolve' || action === 'dismiss';
    const alert = await assertStaffAlertAccessTx(conn, {
      alertId,
      actorId,
      actorRoles,
      facilityIds,
      requireClinicianResolve: requireResolve,
    });

    if (['resolved', 'dismissed'].includes(alert.status)) {
      throw new AppError(409, `Alert is already '${alert.status}'.`, 'ALERT_ALREADY_CLOSED');
    }

    const roles = actorRoles.map((r) => String(r).toLowerCase());
    const actorType = roles.includes('doctor') || roles.includes('clinical_director') ? 'clinician' : 'nurse';
    let nextStatus = alert.status;

    if (action === 'acknowledge') {
      nextStatus = 'acknowledged';
      await conn.execute(`UPDATE rpm_alerts SET status = 'acknowledged', acknowledged_by = ?, acknowledged_at = NOW() WHERE id = ?`, [actorId, alert.id]);
      if (alert.operational_alert_id) {
        await conn.execute(`UPDATE operational_alerts SET status = 'acknowledged', acknowledged_by = ?, acknowledged_at = NOW() WHERE id = ? AND status = 'open'`, [actorId, alert.operational_alert_id]);
      }
    } else if (action === 'review') {
      nextStatus = 'under_review';
      await conn.execute(`UPDATE rpm_alerts SET status = 'under_review', reviewed_by = ?, reviewed_at = NOW() WHERE id = ?`, [actorId, alert.id]);
    } else if (action === 'escalate') {
      if (!escalateToUserId) throw new AppError(400, 'escalate_to_user_id is required for escalation.', 'VALIDATION_ERROR');
      await conn.execute(
        `UPDATE rpm_alerts SET escalation_level = escalation_level + 1, escalated_to_user_id = ? WHERE id = ?`,
        [Number(escalateToUserId), alert.id]
      );
      if (alert.operational_alert_id) {
        await conn.execute(`UPDATE operational_alerts SET status = 'escalated', escalation_level = escalation_level + 1 WHERE id = ?`, [alert.operational_alert_id]);
      }
      await createSafeRpmNotification(conn, {
        recipientUserId: Number(escalateToUserId),
        facilityId: alert.facility_id,
        departmentId: alert.department_id,
        category: 'clinical',
        severity: alert.severity,
        title: 'Escalated RPM Alert',
        message: `RPM alert ${alert.alert_no} has been escalated to you for clinical review.`,
        sourceTable: 'rpm_alerts',
        sourceId: alert.id,
        actionUrl: '/rpm',
        eventKey: `rpm_esc:${alert.id}:${Date.now()}`,
      });
    } else if (action === 'resolve' || action === 'dismiss') {
      nextStatus = action === 'resolve' ? 'resolved' : 'dismissed';
      await conn.execute(
        `UPDATE rpm_alerts SET status = ?, resolved_by = ?, resolved_at = NOW(), resolution_reason = ? WHERE id = ?`,
        [nextStatus, actorId, reason ? String(reason).slice(0, 500) : 'Resolved after clinical review', alert.id]
      );
      if (alert.operational_alert_id) {
        await conn.execute(
          `UPDATE operational_alerts SET status = 'resolved', resolved_by = ?, resolved_at = NOW(), resolution_notes = ? WHERE id = ?`,
          [actorId, reason ? String(reason).slice(0, 500) : 'Resolved in RPM', alert.operational_alert_id]
        );
      }
    }

    await conn.execute(
      `INSERT INTO rpm_alert_events (alert_id, previous_status, new_status, actor_user_id, actor_type, note)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [alert.id, alert.status, nextStatus, actorId, actorType, reason ? String(reason).slice(0, 500) : `Action: ${action}`]
    );

    await logAuditEvent(
      {
        userId: actorId,
        action: 'update',
        tableName: 'rpm_alerts',
        recordId: alert.id,
        oldValue: { status: alert.status },
        newValue: { status: nextStatus, action, reason },
        reason: `RPM alert ${action}`,
      },
      conn
    );

    const [[updated]] = await conn.execute(`SELECT * FROM rpm_alerts WHERE id = ?`, [alert.id]);
    return updated;
  });
}

async function recordIntervention({
  alertId,
  interventionType,
  contactOutcome = null,
  clinicalAssessment,
  actionTaken = null,
  followUpAppointmentId = null,
  prescriptionId = null,
  referralId = null,
  escalateToUserId = null,
  actorId,
  actorRoles = [],
  facilityIds = null,
}) {
  if (!interventionType || !clinicalAssessment || !String(clinicalAssessment).trim()) {
    throw new AppError(400, 'intervention_type and clinical_assessment are required.', 'VALIDATION_ERROR');
  }
  const clinicianOnlyTypes = ['treatment_adjustment', 'plan_adjustment', 'resolution'];
  const requireClinician = clinicianOnlyTypes.includes(interventionType);

  return withTransaction(async (conn) => {
    const alert = await assertStaffAlertAccessTx(conn, {
      alertId,
      actorId,
      actorRoles,
      facilityIds,
      requireClinicianResolve: requireClinician,
    });

    const [ins] = await conn.execute(
      `INSERT INTO rpm_interventions
         (alert_id, enrollment_id, patient_id, facility_id, reading_id, intervention_type, contact_outcome, clinical_assessment, action_taken, follow_up_appointment_id, prescription_id, referral_id, escalated_to_user_id, recorded_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        alert.id,
        alert.enrollment_id,
        alert.patient_id,
        alert.facility_id,
        alert.reading_id || null,
        interventionType,
        contactOutcome ? String(contactOutcome).slice(0, 120) : null,
        String(clinicalAssessment).trim(),
        actionTaken ? String(actionTaken).trim() : null,
        followUpAppointmentId ? Number(followUpAppointmentId) : null,
        prescriptionId ? Number(prescriptionId) : null,
        referralId ? Number(referralId) : null,
        escalateToUserId ? Number(escalateToUserId) : null,
        actorId,
      ]
    );

    if (!['resolved', 'dismissed'].includes(alert.status)) {
      await conn.execute(`UPDATE rpm_alerts SET status = 'action_recorded' WHERE id = ?`, [alert.id]);
      await conn.execute(
        `INSERT INTO rpm_alert_events (alert_id, previous_status, new_status, actor_user_id, actor_type, note)
         VALUES (?, ?, 'action_recorded', ?, 'clinician', ?)`,
        [alert.id, alert.status, actorId, `Intervention recorded (${interventionType})`]
      );
    }

    await logAuditEvent(
      {
        userId: actorId,
        action: 'create',
        tableName: 'rpm_interventions',
        recordId: ins.insertId,
        newValue: { alert_id: alert.id, enrollment_id: alert.enrollment_id, intervention_type: interventionType },
        reason: 'Recorded RPM clinical intervention',
      },
      conn
    );

    const [[created]] = await conn.execute(`SELECT * FROM rpm_interventions WHERE id = ?`, [ins.insertId]);
    return created;
  });
}

async function runMissingReadingsCheckJob() {
  let processed = 0;
  await withTransaction(async (conn) => {
    const [activeEnrollments] = await conn.execute(
      `SELECT e.*, mp.expected_interval_minutes,
              (SELECT MAX(r.received_at) FROM rpm_readings r WHERE r.enrollment_id = e.id AND r.quality_status != 'quarantined') AS last_received_at
       FROM rpm_enrollments e
       JOIN rpm_monitoring_plans mp ON mp.enrollment_id = e.id AND mp.is_active = 1
       WHERE e.status = 'active'`
    );

    for (const enr of activeEnrollments) {
      const intervalMins = Number(enr.expected_interval_minutes || 1440);
      const graceMins = Math.max(60, Math.round(intervalMins * 0.5));
      const baseline = enr.last_received_at ? new Date(enr.last_received_at) : new Date(enr.activated_at || enr.created_at);
      const elapsedMins = (Date.now() - baseline.getTime()) / 60000;

      if (elapsedMins > intervalMins + graceMins) {
        const res = await createOrUpdateAlertTx(conn, {
          enrollment: enr,
          alertKind: 'missing_reading',
          severity: 'medium',
          title: 'Missing / Overdue RPM Reading',
          summary: `No valid reading received in ${Math.round(elapsedMins)} min (expected ${intervalMins} min + ${graceMins} min grace). Missing data is not classified as clinical deterioration.`,
          measuredAt: enr.last_received_at || null,
          dedupKey: `rpm_missing:${enr.id}`,
        });
        if (res.created) processed += 1;
      }

      const [discDevices] = await conn.execute(
        `SELECT id, device_name FROM rpm_devices WHERE enrollment_id = ? AND connection_status = 'disconnected'`,
        [enr.id]
      );
      for (const dev of discDevices) {
        const res = await createOrUpdateAlertTx(conn, {
          enrollment: enr,
          alertKind: 'device_disconnected',
          severity: 'low',
          title: `Disconnected RPM Device: ${dev.device_name}`,
          summary: `Device ${dev.device_name} is disconnected. Missing device sync does not indicate clinical deterioration.`,
          dedupKey: `rpm_dev_disc:${enr.id}:${dev.id}`,
        });
        if (res.created) processed += 1;
      }
    }

    // Also advance due reminders -> sent / overdue
    const [dueReminders] = await conn.execute(
      `SELECT rem.*, ppa.user_id AS patient_user_id
       FROM rpm_reminders rem
       LEFT JOIN patient_portal_accounts ppa ON ppa.patient_id = rem.patient_id AND ppa.is_active = 1
       WHERE rem.status = 'scheduled' AND rem.scheduled_for <= NOW()`
    );
    for (const rem of dueReminders) {
      let notifId = null;
      if (rem.patient_user_id) {
        const nRes = await createSafeRpmNotification(conn, {
          recipientUserId: rem.patient_user_id,
          facilityId: rem.facility_id,
          category: rem.reminder_type === 'appointment' ? 'appointments' : 'clinical',
          severity: 'low',
          title: rem.reminder_type === 'medication' ? 'Medication Reminder' : 'Appointment Follow-Up Reminder',
          message: `You have a scheduled ${rem.reminder_type} reminder in your MEDLINK Patient Portal.`,
          sourceTable: 'rpm_reminders',
          sourceId: rem.id,
          actionUrl: '/patient-portal',
          eventKey: `rpm_rem:${rem.id}`,
        });
        notifId = nRes?.id || null;
      }
      await conn.execute(
        `UPDATE rpm_reminders SET status = 'sent', sent_at = NOW(), notification_id = COALESCE(?, notification_id) WHERE id = ?`,
        [notifId, rem.id]
      );
      processed += 1;
    }

    // Mark sent reminders > 4 hours past scheduled_for as overdue
    await conn.execute(
      `UPDATE rpm_reminders SET status = 'overdue' WHERE status = 'sent' AND scheduled_for < DATE_SUB(NOW(), INTERVAL 4 HOUR)`
    );
  });
  return processed;
}

async function createReminder({ enrollmentId, reminderType, prescriptionId = null, appointmentId = null, title, instructions = null, scheduledFor, actorId, actorRoles = [], facilityIds = null }) {
  if (!['medication', 'appointment'].includes(reminderType) || !title || !scheduledFor) {
    throw new AppError(400, 'reminder_type, title, and scheduled_for are required.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [[enr]] = await conn.execute(`SELECT * FROM rpm_enrollments WHERE id = ? LIMIT 1`, [Number(enrollmentId)]);
    if (!enr) throw new AppError(404, 'RPM enrollment not found.', 'RPM_ENROLLMENT_NOT_FOUND');
    if (Array.isArray(facilityIds) && facilityIds.length > 0 && !facilityIds.includes(Number(enr.facility_id))) {
      throw new AppError(403, 'Access denied outside your facility scope.', 'FORBIDDEN');
    }

    if (prescriptionId) {
      const [[rx]] = await conn.execute(`SELECT id, patient_id FROM prescriptions WHERE id = ? LIMIT 1`, [Number(prescriptionId)]);
      if (!rx || Number(rx.patient_id) !== Number(enr.patient_id)) {
        throw new AppError(400, 'Prescription does not belong to this patient.', 'INVALID_PRESCRIPTION');
      }
    }
    if (appointmentId) {
      const [[appt]] = await conn.execute(`SELECT id, patient_id FROM appointments WHERE id = ? LIMIT 1`, [Number(appointmentId)]);
      if (!appt || Number(appt.patient_id) !== Number(enr.patient_id)) {
        throw new AppError(400, 'Appointment does not belong to this patient.', 'INVALID_APPOINTMENT');
      }
    }

    const [ins] = await conn.execute(
      `INSERT INTO rpm_reminders (enrollment_id, patient_id, facility_id, reminder_type, prescription_id, appointment_id, title, instructions, scheduled_for, status, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?)`,
      [
        enr.id,
        enr.patient_id,
        enr.facility_id,
        reminderType,
        prescriptionId ? Number(prescriptionId) : null,
        appointmentId ? Number(appointmentId) : null,
        String(title).trim().slice(0, 180),
        instructions ? String(instructions).trim().slice(0, 500) : null,
        new Date(scheduledFor),
        actorId,
      ]
    );
    const [[created]] = await conn.execute(`SELECT * FROM rpm_reminders WHERE id = ?`, [ins.insertId]);
    return created;
  });
}

async function listEnrollmentReminders({ enrollmentId }) {
  const [rows] = await pool.execute(`SELECT * FROM rpm_reminders WHERE enrollment_id = ? ORDER BY scheduled_for DESC, id DESC`, [Number(enrollmentId)]);
  return rows;
}

async function listPortalAlerts({ authorizedPatientIds = [] }) {
  if (!authorizedPatientIds.length) return [];
  const [rows] = await pool.execute(
    `SELECT a.id, a.alert_no, a.enrollment_id, a.alert_kind, a.parameter_type, a.severity, a.status, a.title, a.measured_at, a.detected_at, a.is_unvalidated_device
     FROM rpm_alerts a
     WHERE a.patient_id IN (${authorizedPatientIds.map(() => '?').join(',')})
     ORDER BY a.id DESC LIMIT 50`,
    authorizedPatientIds
  );
  return rows;
}

async function listPortalReminders({ authorizedPatientIds = [] }) {
  if (!authorizedPatientIds.length) return [];
  const [rows] = await pool.execute(
    `SELECT * FROM rpm_reminders WHERE patient_id IN (${authorizedPatientIds.map(() => '?').join(',')}) ORDER BY scheduled_for DESC, id DESC LIMIT 50`,
    authorizedPatientIds
  );
  return rows;
}

async function acknowledgePortalReminder({ reminderId, action = 'acknowledged', note = null, actorId, authorizedPatientIds = [] }) {
  if (!['acknowledged', 'patient_reported_taken'].includes(action)) {
    throw new AppError(400, 'Invalid reminder acknowledgement action.', 'VALIDATION_ERROR');
  }
  return withTransaction(async (conn) => {
    const [[rem]] = await conn.execute(`SELECT * FROM rpm_reminders WHERE id = ? LIMIT 1 FOR UPDATE`, [Number(reminderId)]);
    if (!rem) throw new AppError(404, 'RPM reminder not found.', 'REMINDER_NOT_FOUND');
    if (!authorizedPatientIds.includes(Number(rem.patient_id))) {
      throw new AppError(403, 'Access denied to reminder outside your authorized patient scope.', 'CROSS_PATIENT_FORBIDDEN');
    }
    if (rem.status === 'cancelled') throw new AppError(409, 'Cancelled reminder cannot be acknowledged.', 'REMINDER_CANCELLED');

    await conn.execute(
      `UPDATE rpm_reminders SET status = ?, acknowledged_at = NOW(), acknowledged_by_user_id = ?, patient_reported_note = ? WHERE id = ?`,
      [action, actorId, note ? String(note).slice(0, 255) : null, rem.id]
    );
    const [[updated]] = await conn.execute(`SELECT * FROM rpm_reminders WHERE id = ?`, [rem.id]);
    return updated;
  });
}

module.exports = {
  evaluateReadingThresholdsTx,
  listStaffAlerts,
  getAlertDetails,
  transitionAlertStatus,
  recordIntervention,
  runMissingReadingsCheckJob,
  createReminder,
  listEnrollmentReminders,
  listPortalAlerts,
  listPortalReminders,
  acknowledgePortalReminder,
};
