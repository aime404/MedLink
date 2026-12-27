const { pool, withTransaction } = require('../config/db');
const { AppError } = require('../middleware/error.middleware');
const { logAuditEvent } = require('./audit.service');
const rpmSvc = require('./rpm.service');

function csvEscape(val) {
  let s = val === null || val === undefined ? '' : String(val);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

function buildCsv(headers, rows) {
  const lines = [headers.map(csvEscape).join(',')];
  for (const row of rows) {
    lines.push(row.map(csvEscape).join(','));
  }
  return Buffer.from(lines.join('\n'), 'utf8');
}

function buildSimplePdf(title, lines = []) {
  const esc = (t) => String(t || '').replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)').replace(/[^\x20-\x7E]/g, ' ');
  const contentLines = ['BT', '/F1 12 Tf', '40 760 Td', `(${esc(title)}) Tj`, '/F1 9 Tf', '0 -20 Td'];
  for (const line of lines.slice(0, 48)) {
    contentLines.push(`(${esc(line).slice(0, 100)}) Tj`, '0 -14 Td');
  }
  contentLines.push('ET');
  const stream = contentLines.join('\n');
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
    `4 0 obj << /Length ${Buffer.byteLength(stream, 'utf8')} >> stream\n${stream}\nendstream endobj`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj + '\n';
  }
  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

function convertUnit(parameterType, val, fromUnit, toUnit) {
  if (val === null || val === undefined) return null;
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  if (!toUnit || fromUnit === toUnit) return n;
  if (parameterType === 'temperature') {
    if (fromUnit === 'F' && toUnit === 'C') return Number(((n - 32) * (5 / 9)).toFixed(2));
    if (fromUnit === 'C' && toUnit === 'F') return Number((n * (9 / 5) + 32).toFixed(2));
  }
  if (parameterType === 'blood_glucose') {
    if (fromUnit === 'mmol/L' && toUnit === 'mg/dL') return Number((n * 18.0182).toFixed(2));
    if (fromUnit === 'mg/dL' && toUnit === 'mmol/L') return Number((n / 18.0182).toFixed(2));
  }
  if (parameterType === 'sleep') {
    if (fromUnit === 'minutes' && toUnit === 'hours') return Number((n / 60).toFixed(2));
    if (fromUnit === 'hours' && toUnit === 'minutes') return Number((n * 60).toFixed(1));
  }
  return null;
}

async function getClinicianDashboard({
  actorId,
  actorRoles = [],
  facilityIds = null,
  departmentId = null,
  clinicianId = null,
  nurseId = null,
  parameterType = null,
  severity = null,
  status = null,
  from = null,
  to = null,
  page = 1,
  limit = 20,
}) {
  const roles = actorRoles.map((r) => String(r).toLowerCase());
  const isClinicalDirector = roles.includes('clinical_director');
  const params = [];
  const where = ['1=1'];

  if (Array.isArray(facilityIds)) {
    if (facilityIds.length === 0) return { kpis: {}, enrollments: [], recent_readings: [], pagination: { page: 1, limit: 20, total: 0 } };
    where.push(`e.facility_id IN (${facilityIds.map(() => '?').join(',')})`);
    params.push(...facilityIds);
  }
  if (!isClinicalDirector) {
    where.push(`(e.clinician_user_id = ? OR EXISTS (SELECT 1 FROM rpm_staff_assignments rsa WHERE rsa.enrollment_id = e.id AND rsa.user_id = ? AND rsa.is_active = 1))`);
    params.push(Number(actorId), Number(actorId));
  }
  if (departmentId) { where.push('e.department_id = ?'); params.push(Number(departmentId)); }
  if (clinicianId) { where.push('e.clinician_user_id = ?'); params.push(Number(clinicianId)); }
  if (nurseId) {
    where.push(`EXISTS (SELECT 1 FROM rpm_staff_assignments rsa2 WHERE rsa2.enrollment_id = e.id AND rsa2.user_id = ? AND rsa2.is_active = 1)`);
    params.push(Number(nurseId));
  }
  if (status) { where.push('e.status = ?'); params.push(status); }
  if (from) { where.push('e.enrolled_at >= ?'); params.push(new Date(from)); }
  if (to) { where.push('e.enrolled_at <= ?'); params.push(new Date(to)); }
  if (parameterType) {
    where.push(`EXISTS (SELECT 1 FROM rpm_monitoring_plans mp WHERE mp.enrollment_id = e.id AND mp.is_active = 1 AND mp.monitored_parameters_json LIKE ?)`);
    params.push(`%"${parameterType}"%`);
  }
  if (severity) {
    where.push(`EXISTS (SELECT 1 FROM rpm_alerts a WHERE a.enrollment_id = e.id AND a.severity = ? AND a.status IN ('open','acknowledged','under_review','action_recorded'))`);
    params.push(severity);
  }

  const whereSql = where.join(' AND ');
  const [[kpiRow]] = await pool.execute(
    `SELECT
       COUNT(*) AS total_enrolled,
       SUM(CASE WHEN e.status = 'active' THEN 1 ELSE 0 END) AS active_enrollments,
       SUM(CASE WHEN e.status IN ('draft','suspended','completed','withdrawn') THEN 1 ELSE 0 END) AS inactive_enrollments,
       SUM(CASE WHEN EXISTS (SELECT 1 FROM rpm_monitoring_plans mp WHERE mp.enrollment_id = e.id AND mp.is_active = 1) THEN 1 ELSE 0 END) AS active_plans,
       SUM(CASE WHEN EXISTS (SELECT 1 FROM rpm_alerts a WHERE a.enrollment_id = e.id AND a.alert_kind IN ('missing_reading','delayed_sync') AND a.status IN ('open','acknowledged','under_review','action_recorded')) THEN 1 ELSE 0 END) AS missing_or_delayed_patients,
       SUM(CASE WHEN EXISTS (SELECT 1 FROM rpm_alerts a WHERE a.enrollment_id = e.id AND a.status IN ('open','acknowledged','under_review','action_recorded')) THEN 1 ELSE 0 END) AS follow_up_required_patients
     FROM rpm_enrollments e
     WHERE ${whereSql}`,
    params
  );

  const [[alertKpi]] = await pool.execute(
    `SELECT COUNT(*) AS unresolved_alerts
     FROM rpm_alerts a
     JOIN rpm_enrollments e ON e.id = a.enrollment_id
     WHERE ${whereSql} AND a.status IN ('open','acknowledged','under_review','action_recorded')`,
    params
  );

  const [[devKpi]] = await pool.execute(
    `SELECT
       SUM(CASE WHEN d.connection_status = 'connected' THEN 1 ELSE 0 END) AS connected_devices,
       SUM(CASE WHEN d.connection_status = 'disconnected' THEN 1 ELSE 0 END) AS disconnected_devices
     FROM rpm_devices d
     JOIN rpm_enrollments e ON e.id = d.enrollment_id
     WHERE ${whereSql}`,
    params
  );

  const [[remKpi]] = await pool.execute(
    `SELECT
       COUNT(*) AS total_rem,
       SUM(CASE WHEN rem.status IN ('acknowledged','patient_reported_taken') THEN 1 ELSE 0 END) AS ack_rem
     FROM rpm_reminders rem
     JOIN rpm_enrollments e ON e.id = rem.enrollment_id
     WHERE ${whereSql}`,
    params
  );

  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
  const safePage = Math.max(1, Number(page) || 1);
  const offset = (safePage - 1) * safeLimit;

  const [enrollments] = await pool.execute(
    `SELECT e.*, p.full_name AS patient_name, p.patient_no, u.full_name AS clinician_name,
            (SELECT COUNT(*) FROM rpm_alerts a WHERE a.enrollment_id = e.id AND a.status IN ('open','acknowledged','under_review','action_recorded')) AS unresolved_alert_count,
            (SELECT MAX(r.measured_at) FROM rpm_readings r WHERE r.enrollment_id = e.id) AS last_reading_at
     FROM rpm_enrollments e
     JOIN patients p ON p.id = e.patient_id
     JOIN users u ON u.id = e.clinician_user_id
     WHERE ${whereSql}
     ORDER BY unresolved_alert_count DESC, e.id DESC
     LIMIT ${safeLimit} OFFSET ${offset}`,
    params
  );

  const [recentReadings] = await pool.execute(
    `SELECT r.id, r.enrollment_id, r.parameter_type, r.numeric_value, r.secondary_value, r.unit, r.source_type, r.quality_status, r.clinically_validated, r.is_delayed, r.measured_at, r.received_at,
            p.full_name AS patient_name, p.patient_no
     FROM rpm_readings r
     JOIN rpm_enrollments e ON e.id = r.enrollment_id
     JOIN patients p ON p.id = r.patient_id
     WHERE ${whereSql}
     ORDER BY r.measured_at DESC, r.id DESC
     LIMIT 25`,
    params
  );

  const totalRem = Number(remKpi?.total_rem || 0);
  const ackRem = Number(remKpi?.ack_rem || 0);

  return {
    kpis: {
      total_enrolled: Number(kpiRow?.total_enrolled || 0),
      active_enrollments: Number(kpiRow?.active_enrollments || 0),
      inactive_enrollments: Number(kpiRow?.inactive_enrollments || 0),
      active_plans: Number(kpiRow?.active_plans || 0),
      missing_or_delayed_patients: Number(kpiRow?.missing_or_delayed_patients || 0),
      unresolved_alerts: Number(alertKpi?.unresolved_alerts || 0),
      follow_up_required_patients: Number(kpiRow?.follow_up_required_patients || 0),
      connected_devices: Number(devKpi?.connected_devices || 0),
      disconnected_devices: Number(devKpi?.disconnected_devices || 0),
      adherence_pct: totalRem > 0 ? Number(((ackRem / totalRem) * 100).toFixed(1)) : null,
    },
    enrollments,
    recent_readings: recentReadings,
    pagination: { page: safePage, limit: safeLimit, total: Number(kpiRow?.total_enrolled || 0) },
  };
}

async function getPatientTrends({
  enrollmentId,
  parameterType = 'heart_rate',
  granularity = 'raw',
  from = null,
  to = null,
  targetUnit = null,
  actorId,
  actorRoles = [],
  facilityIds = null,
  isPortalUser = false,
  authorizedPatientIds = [],
}) {
  const details = await rpmSvc.getEnrollmentDetails({
    enrollmentId,
    actorId,
    actorRoles,
    facilityIds,
    isPortalUser,
    authorizedPatientIds,
  });

  const params = [Number(enrollmentId), parameterType];
  const where = ['r.enrollment_id = ?', 'r.parameter_type = ?'];
  if (from) { where.push('r.measured_at >= ?'); params.push(new Date(from)); }
  if (to) { where.push('r.measured_at <= ?'); params.push(new Date(to)); }

  const [rows] = await pool.execute(
    `SELECT r.*, d.device_name, d.device_category
     FROM rpm_readings r
     LEFT JOIN rpm_devices d ON d.id = r.device_id
     WHERE ${where.join(' AND ')}
     ORDER BY r.measured_at ASC, r.id ASC
     LIMIT 500`,
    params
  );

  // Preserve original units; only normalize if targetUnit is compatible
  const points = [];
  const validNumeric = [];
  let delayedCount = 0;
  let unreliableCount = 0;

  for (const r of rows) {
    if (r.is_delayed) delayedCount += 1;
    if (r.quality_status !== 'valid' || Number(r.clinically_validated) === 0) unreliableCount += 1;

    const normVal = targetUnit ? convertUnit(parameterType, r.numeric_value, r.unit, targetUnit) : Number(r.numeric_value);
    const displayUnit = targetUnit && normVal !== null ? targetUnit : r.unit;
    const val = normVal !== null ? normVal : (r.numeric_value !== null ? Number(r.numeric_value) : null);

    if (r.quality_status === 'valid' && val !== null && Number.isFinite(val)) {
      validNumeric.push(val);
    }

    points.push({
      id: r.id,
      measured_at: r.measured_at,
      received_at: r.received_at,
      value: val,
      secondary_value: r.secondary_value !== null ? Number(r.secondary_value) : null,
      unit: displayUnit,
      original_value: r.numeric_value !== null ? Number(r.numeric_value) : null,
      original_unit: r.unit,
      source_type: r.source_type,
      device_name: r.device_name || null,
      quality_status: r.quality_status,
      clinically_validated: Boolean(r.clinically_validated),
      is_delayed: Boolean(r.is_delayed),
      is_out_of_order: Boolean(r.is_out_of_order),
      is_diagnostic: false,
    });
  }

  // Group into daily/weekly/monthly buckets without interpolating missing buckets
  let series = points;
  if (['daily', 'weekly', 'monthly'].includes(granularity)) {
    const buckets = new Map();
    for (const pt of points) {
      const d = new Date(pt.measured_at);
      let key;
      if (granularity === 'daily') key = d.toISOString().slice(0, 10);
      else if (granularity === 'monthly') key = d.toISOString().slice(0, 7);
      else {
        const day = d.getUTCDay();
        const diff = d.getUTCDate() - day + (day === 0 ? -6 : 1);
        key = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), diff)).toISOString().slice(0, 10);
      }
      if (!buckets.has(key)) buckets.set(key, { period: key, values: [], units: new Set(), count: 0 });
      const b = buckets.get(key);
      if (pt.value !== null && pt.quality_status === 'valid') b.values.push(pt.value);
      b.units.add(pt.unit);
      b.count += 1;
    }
    series = Array.from(buckets.values()).map((b) => ({
      period: b.period,
      count: b.count,
      unit: b.units.size === 1 ? Array.from(b.units)[0] : 'mixed',
      min: b.values.length ? Math.min(...b.values) : null,
      max: b.values.length ? Math.max(...b.values) : null,
      avg: b.values.length ? Number((b.values.reduce((a, c) => a + c, 0) / b.values.length).toFixed(2)) : null,
    }));
  }

  // Detect missing measurement intervals (never interpolate!)
  const missingGaps = [];
  const expectedMins = Number(details.active_plan?.expected_interval_minutes || 1440);
  for (let i = 1; i < rows.length; i++) {
    const gapMins = (new Date(rows[i].measured_at) - new Date(rows[i - 1].measured_at)) / 60000;
    if (gapMins > expectedMins * 1.5) {
      missingGaps.push({
        from: rows[i - 1].measured_at,
        to: rows[i].measured_at,
        gap_minutes: Math.round(gapMins),
      });
    }
  }

  const thresholdParam = parameterType === 'sleep' ? 'sleep_duration' : parameterType;
  const thresholds = (details.active_plan?.thresholds || []).filter((t) =>
    parameterType === 'blood_pressure'
      ? ['blood_pressure_systolic', 'blood_pressure_diastolic'].includes(t.parameter_type)
      : t.parameter_type === thresholdParam
  );

  return {
    enrollment_id: Number(enrollmentId),
    parameter_type: parameterType,
    granularity,
    points,
    series,
    aggregates: {
      count: points.length,
      valid_count: validNumeric.length,
      delayed_count: delayedCount,
      unreliable_count: unreliableCount,
      min: validNumeric.length ? Math.min(...validNumeric) : null,
      max: validNumeric.length ? Math.max(...validNumeric) : null,
      avg: validNumeric.length ? Number((validNumeric.reduce((a, c) => a + c, 0) / validNumeric.length).toFixed(2)) : null,
    },
    thresholds,
    missing_gaps: missingGaps,
    disclaimer: parameterType === 'stress_estimate' ? 'Stress indicator is an estimate only and not a medical diagnosis.' : rpmSvc.RPM_GUIDANCE_DISCLAIMER,
  };
}

async function getPatientMonitoringReport({
  enrollmentId,
  from = null,
  to = null,
  actorId,
  actorRoles = [],
  facilityIds = null,
  isPortalUser = false,
  authorizedPatientIds = [],
}) {
  const details = await rpmSvc.getEnrollmentDetails({
    enrollmentId,
    actorId,
    actorRoles,
    facilityIds,
    isPortalUser,
    authorizedPatientIds,
  });

  const [plans] = await pool.execute(`SELECT * FROM rpm_monitoring_plans WHERE enrollment_id = ? ORDER BY version DESC`, [Number(enrollmentId)]);
  const [alerts] = await pool.execute(
    `SELECT id, alert_no, alert_kind, parameter_type, severity, status, title, measured_at, detected_at, resolved_at, is_unvalidated_device
     FROM rpm_alerts WHERE enrollment_id = ? ORDER BY id DESC LIMIT 100`,
    [Number(enrollmentId)]
  );
  const [interventions] = isPortalUser
    ? [[]]
    : await pool.execute(
        `SELECT i.id, i.alert_id, i.intervention_type, i.contact_outcome, i.clinical_assessment, i.action_taken, i.recorded_at, u.full_name AS recorded_by_name
         FROM rpm_interventions i JOIN users u ON u.id = i.recorded_by
         WHERE i.enrollment_id = ? ORDER BY i.id DESC LIMIT 100`,
        [Number(enrollmentId)]
      );
  const [reminders] = await pool.execute(
    `SELECT id, reminder_type, title, scheduled_for, status, acknowledged_at, patient_reported_note
     FROM rpm_reminders WHERE enrollment_id = ? ORDER BY scheduled_for DESC LIMIT 100`,
    [Number(enrollmentId)]
  );

  const remTotal = reminders.length;
  const remAck = reminders.filter((r) => ['acknowledged', 'patient_reported_taken'].includes(r.status)).length;
  const remSelfReportedTaken = reminders.filter((r) => r.status === 'patient_reported_taken').length;

  return {
    report_type: 'patient_rpm_monitoring_report',
    generated_at: new Date().toISOString(),
    reporting_period: { from: from || null, to: to || null },
    enrollment: details.enrollment,
    plan_history: plans,
    devices: details.devices,
    readings: details.readings,
    missing_and_delayed_summary: {
      delayed_readings: (details.readings || []).filter((r) => r.is_delayed).length,
      missing_reading_alerts: alerts.filter((a) => a.alert_kind === 'missing_reading').length,
    },
    alerts,
    interventions,
    reminder_adherence: {
      total_reminders: remTotal,
      acknowledged_or_reported: remAck,
      patient_reported_taken_count: remSelfReportedTaken,
      adherence_note: 'Patient-reported medication taken is self-reported and not independently verified administration.',
      reminders,
    },
    guidance_disclaimer: rpmSvc.RPM_GUIDANCE_DISCLAIMER,
  };
}

async function exportPatientMonitoringReport(opts) {
  const report = await getPatientMonitoringReport(opts);
  const format = String(opts.format || 'csv').toLowerCase();
  if (!['csv', 'pdf'].includes(format)) {
    throw new AppError(400, "Supported export formats are 'csv' and 'pdf'.", 'INVALID_FORMAT');
  }

  await logAuditEvent({
    userId: opts.actorId,
    action: 'export',
    tableName: 'rpm_enrollments',
    recordId: Number(opts.enrollmentId),
    newValue: { report_type: 'patient_rpm', format },
    reason: `Exported patient RPM report (${format})`,
  });

  if (format === 'csv') {
    const body = buildCsv(
      ['ReadingID', 'Parameter', 'Value', 'SecondaryValue', 'Unit', 'Source', 'Quality', 'Delayed', 'MeasuredAt', 'ReceivedAt'],
      (report.readings || []).map((r) => [
        r.id,
        r.parameter_type,
        r.numeric_value,
        r.secondary_value ?? '',
        r.unit,
        r.source_type,
        r.quality_status,
        r.is_delayed ? 'yes' : 'no',
        r.measured_at,
        r.received_at,
      ])
    );
    return { filename: `rpm-patient-${report.enrollment.enrollment_no}.csv`, contentType: 'text/csv; charset=utf-8', body };
  }

  const lines = [
    `Generated: ${report.generated_at}`,
    `Patient: ${report.enrollment.patient_name} (${report.enrollment.patient_no})`,
    `Enrollment: ${report.enrollment.enrollment_no} | Condition: ${report.enrollment.condition_name} | Status: ${report.enrollment.status}`,
    `Readings: ${(report.readings || []).length} | Delayed: ${report.missing_and_delayed_summary.delayed_readings} | Alerts: ${(report.alerts || []).length}`,
    `Reminders: ${report.reminder_adherence.total_reminders} (Patient-reported taken: ${report.reminder_adherence.patient_reported_taken_count})`,
    '--- Recent Readings ---',
    ...(report.readings || []).slice(0, 20).map((r) =>
      `${String(r.measured_at).slice(0, 19)} | ${r.parameter_type}: ${r.numeric_value}${r.secondary_value != null ? '/' + r.secondary_value : ''} ${r.unit} [${r.source_type}, ${r.quality_status}]`
    ),
  ];
  return {
    filename: `rpm-patient-${report.enrollment.enrollment_no}.pdf`,
    contentType: 'application/pdf',
    body: buildSimplePdf(`MEDLINK Patient RPM Report - ${report.enrollment.enrollment_no}`, lines),
  };
}

async function getManagementReport({ facilityIds = null, departmentId = null, parameterType = null, from = null, to = null, actorId = null }) {
  const params = [];
  const where = ['1=1'];
  if (Array.isArray(facilityIds)) {
    if (facilityIds.length === 0) return { generated_at: new Date().toISOString(), aggregates: { total_enrolled: 0 }, department_comparisons: [] };
    where.push(`e.facility_id IN (${facilityIds.map(() => '?').join(',')})`);
    params.push(...facilityIds);
  }
  if (departmentId) { where.push('e.department_id = ?'); params.push(Number(departmentId)); }
  if (from) { where.push('e.enrolled_at >= ?'); params.push(new Date(from)); }
  if (to) { where.push('e.enrolled_at <= ?'); params.push(new Date(to)); }
  if (parameterType) {
    where.push(`EXISTS (SELECT 1 FROM rpm_monitoring_plans mp WHERE mp.enrollment_id = e.id AND mp.is_active = 1 AND mp.monitored_parameters_json LIKE ?)`);
    params.push(`%"${parameterType}"%`);
  }
  const whereSql = where.join(' AND ');

  const [[enrAgg]] = await pool.execute(
    `SELECT COUNT(*) AS total_enrolled,
            SUM(CASE WHEN e.status = 'active' THEN 1 ELSE 0 END) AS active_enrollments,
            SUM(CASE WHEN EXISTS (SELECT 1 FROM rpm_monitoring_plans mp WHERE mp.enrollment_id = e.id AND mp.is_active = 1) THEN 1 ELSE 0 END) AS active_plans
     FROM rpm_enrollments e WHERE ${whereSql}`,
    params
  );

  const [paramDist] = await pool.execute(
    `SELECT r.parameter_type, COUNT(*) AS reading_count,
            SUM(CASE WHEN r.is_delayed = 1 THEN 1 ELSE 0 END) AS delayed_count
     FROM rpm_readings r
     JOIN rpm_enrollments e ON e.id = r.enrollment_id
     WHERE ${whereSql}
     GROUP BY r.parameter_type`,
    params
  );

  const [alertsBySeverity] = await pool.execute(
    `SELECT a.severity,
            COUNT(*) AS total,
            SUM(CASE WHEN a.status IN ('open','acknowledged','under_review','action_recorded') THEN 1 ELSE 0 END) AS unresolved,
            SUM(CASE WHEN a.status IN ('open','acknowledged','under_review','action_recorded') AND a.overdue_at < NOW() THEN 1 ELSE 0 END) AS overdue,
            AVG(CASE WHEN a.acknowledged_at IS NOT NULL THEN TIMESTAMPDIFF(MINUTE, a.detected_at, a.acknowledged_at) ELSE NULL END) AS avg_ack_minutes
     FROM rpm_alerts a
     JOIN rpm_enrollments e ON e.id = a.enrollment_id
     WHERE ${whereSql}
     GROUP BY a.severity`,
    params
  );

  const [deptComp] = await pool.execute(
    `SELECT d.id AS department_id, d.name AS department_name, COUNT(DISTINCT e.id) AS enrolled_patients,
            COUNT(DISTINCT a.id) AS alert_count
     FROM rpm_enrollments e
     LEFT JOIN departments d ON d.id = e.department_id
     LEFT JOIN rpm_alerts a ON a.enrollment_id = e.id
     WHERE ${whereSql}
     GROUP BY d.id, d.name`,
    params
  );

  const [[devStats]] = await pool.execute(
    `SELECT COUNT(*) AS total_devices,
            SUM(CASE WHEN d.connection_status = 'connected' THEN 1 ELSE 0 END) AS connected_devices,
            SUM(CASE WHEN d.connection_status = 'disconnected' THEN 1 ELSE 0 END) AS disconnected_devices
     FROM rpm_devices d JOIN rpm_enrollments e ON e.id = d.enrollment_id WHERE ${whereSql}`,
    params
  );

  const [[remStats]] = await pool.execute(
    `SELECT COUNT(*) AS total_reminders,
            SUM(CASE WHEN rem.status IN ('acknowledged','patient_reported_taken') THEN 1 ELSE 0 END) AS adhered_reminders
     FROM rpm_reminders rem JOIN rpm_enrollments e ON e.id = rem.enrollment_id WHERE ${whereSql}`,
    params
  );

  if (actorId) {
    await logAuditEvent({
      userId: actorId,
      action: 'view',
      tableName: 'rpm_enrollments',
      recordId: 0,
      newValue: { report_type: 'management_rpm_aggregate', facility_ids: facilityIds, department_id: departmentId },
      reason: 'Viewed aggregate RPM management report',
    });
  }

  return {
    report_type: 'management_rpm_aggregate_report',
    generated_at: new Date().toISOString(),
    reporting_period: { from: from || null, to: to || null },
    aggregates: {
      total_enrolled: Number(enrAgg?.total_enrolled || 0),
      active_enrollments: Number(enrAgg?.active_enrollments || 0),
      active_plans: Number(enrAgg?.active_plans || 0),
      total_devices: Number(devStats?.total_devices || 0),
      connected_devices: Number(devStats?.connected_devices || 0),
      disconnected_devices: Number(devStats?.disconnected_devices || 0),
      reminder_adherence_pct: Number(remStats?.total_reminders || 0) > 0
        ? Number(((Number(remStats.adhered_reminders || 0) / Number(remStats.total_reminders)) * 100).toFixed(1))
        : null,
    },
    parameter_distribution: paramDist,
    alerts_by_severity: alertsBySeverity,
    department_comparisons: deptComp,
  };
}

async function exportManagementReport(opts) {
  const report = await getManagementReport({ ...opts, actorId: null });
  const format = String(opts.format || 'csv').toLowerCase();
  if (!['csv', 'pdf'].includes(format)) {
    throw new AppError(400, "Supported export formats are 'csv' and 'pdf'.", 'INVALID_FORMAT');
  }

  await logAuditEvent({
    userId: opts.actorId,
    action: 'export',
    tableName: 'rpm_enrollments',
    recordId: 0,
    newValue: { report_type: 'management_rpm_aggregate', format, facility_ids: opts.facilityIds },
    reason: `Exported aggregate RPM management report (${format})`,
  });

  if (format === 'csv') {
    const body = buildCsv(
      ['Department', 'EnrolledPatients', 'AlertCount'],
      (report.department_comparisons || []).map((d) => [d.department_name || 'Unassigned', d.enrolled_patients, d.alert_count])
    );
    return { filename: 'rpm-management-aggregate.csv', contentType: 'text/csv; charset=utf-8', body };
  }

  const lines = [
    `Generated: ${report.generated_at}`,
    `Total Enrolled: ${report.aggregates.total_enrolled} | Active: ${report.aggregates.active_enrollments} | Active Plans: ${report.aggregates.active_plans}`,
    `Devices: ${report.aggregates.total_devices} (Connected: ${report.aggregates.connected_devices}, Disconnected: ${report.aggregates.disconnected_devices})`,
    '--- Department Comparisons (Aggregate Only) ---',
    ...(report.department_comparisons || []).map((d) => `${d.department_name || 'Unassigned'}: ${d.enrolled_patients} patients, ${d.alert_count} alerts`),
  ];
  return { filename: 'rpm-management-aggregate.pdf', contentType: 'application/pdf', body: buildSimplePdf('MEDLINK Aggregate RPM Report', lines) };
}

module.exports = {
  getClinicianDashboard,
  getPatientTrends,
  getPatientMonitoringReport,
  exportPatientMonitoringReport,
  getManagementReport,
  exportManagementReport,
};
